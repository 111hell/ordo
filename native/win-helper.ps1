param(
    [Parameter(Mandatory=$true, Position=0)]
    [ValidateSet("pick-folder", "ocr", "thumbnail")]
    [string]$Command,

    [Parameter(Position=1)]
    [string]$TargetPath = "",

    [Parameter(Position=2)]
    [int]$MaxSize = 200
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if ($Command -eq "pick-folder") {
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = "Select a folder to authorize for TidyPlace"
    $dialog.ShowNewFolderButton = $false
    $result = $dialog.ShowDialog()
    if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
        Write-Output $dialog.SelectedPath
    }
    exit 0
}

if ($Command -eq "thumbnail") {
    if (-not (Test-Path -LiteralPath $TargetPath)) {
        Write-Output '{"error":"File not found"}'
        exit 0
    }
    Add-Type -AssemblyName System.Drawing
    $img = [System.Drawing.Image]::FromFile($TargetPath)
    try {
        $origW = $img.Width
        $origH = $img.Height
        $scale = [Math]::Min(1.0, [Math]::Min($MaxSize / [double]$origW, $MaxSize / [double]$origH))
        $newW = [Math]::Max(1, [int][Math]::Round($origW * $scale))
        $newH = [Math]::Max(1, [int][Math]::Round($origH * $scale))

        $bmp = New-Object System.Drawing.Bitmap($newW, $newH)
        try {
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            try {
                $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $g.DrawImage($img, 0, 0, $newW, $newH)
            } finally {
                $g.Dispose()
            }
            $ms = New-Object System.IO.MemoryStream
            try {
                $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
                $b64 = [Convert]::ToBase64String($ms.ToArray())
                $out = @{
                    mimeType = "image/jpeg"
                    dataUrl  = "data:image/jpeg;base64,$b64"
                    width    = $newW
                    height   = $newH
                } | ConvertTo-Json -Compress
                Write-Output $out
            } finally {
                $ms.Dispose()
            }
        } finally {
            $bmp.Dispose()
        }
    } finally {
        $img.Dispose()
    }
    exit 0
}

if ($Command -eq "ocr") {
    if (-not (Test-Path -LiteralPath $TargetPath)) {
        Write-Output '{"text":"","ocrUsed":false,"error":"File not found"}'
        exit 0
    }
    try {
        Add-Type -AssemblyName System.Runtime.WindowsRuntime
        $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
        $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
        $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]

        $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
            $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
        })[0]

        function Await-WinRT($WinRtTask, $ResultType) {
            $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
            $netTask.Wait(-1) | Out-Null
            return $netTask.Result
        }

        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
        if ($null -eq $engine) {
            Write-Output '{"text":"","ocrUsed":false,"error":"No Windows OCR language pack installed"}'
            exit 0
        }

        $file = Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($TargetPath)) ([Windows.Storage.StorageFile])
        $stream = Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $ocrResult = Await-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

        $text = ($ocrResult.Text -as [string])
        if ($text.Length -gt 1200) { $text = $text.Substring(0, 1200) }
        $out = @{
            text    = $text
            width   = [int]$decoder.PixelWidth
            height  = [int]$decoder.PixelHeight
            ocrUsed = $true
        } | ConvertTo-Json -Compress
        Write-Output $out
    } catch {
        $errOut = @{
            text    = ""
            ocrUsed = $false
            error   = $_.Exception.Message
        } | ConvertTo-Json -Compress
        Write-Output $errOut
    }
    exit 0
}
