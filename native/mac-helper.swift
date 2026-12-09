import Foundation
import Vision
import PDFKit
import AppKit
import ImageIO

struct ExtractInput: Decodable {
    let path: String
    let kind: String // "image" | "pdf"
}

struct ExtractOutput: Encodable {
    let path: String
    let text: String
    let width: Int?
    let height: Int?
    let pageCount: Int?
    let ocrUsed: Bool
    let error: String?
}

struct ThumbnailOutput: Encodable {
    let mimeType: String?
    let dataUrl: String?
    let width: Int?
    let height: Int?
    let error: String?
}

struct TrashItemResult: Encodable {
    let original: String
    let trashedPath: String?
    let error: String?
}

func runVisionOCR(cgImage: CGImage) -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]

    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([request])
        guard let observations = request.results else { return "" }
        let lines = observations.compactMap { $0.topCandidates(1).first?.string }
        let joined = lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        if joined.count > 1200 {
            return String(joined.prefix(1200))
        }
        return joined
    } catch {
        return ""
    }
}

func extractImage(path: String) -> ExtractOutput {
    let url = URL(fileURLWithPath: path)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
        return ExtractOutput(path: path, text: "", width: nil, height: nil, pageCount: nil, ocrUsed: false, error: "Cannot open image")
    }

    var width: Int? = nil
    var height: Int? = nil
    if let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] {
        width = props[kCGImagePropertyPixelWidth] as? Int
        height = props[kCGImagePropertyPixelHeight] as? Int
    }

    // Downscale huge images for faster Vision OCR while keeping text crisp
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 1600
    ]
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
            ?? CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        return ExtractOutput(path: path, text: "", width: width, height: height, pageCount: nil, ocrUsed: false, error: "Cannot decode image")
    }

    let text = runVisionOCR(cgImage: cgImage)
    return ExtractOutput(path: path, text: text, width: width, height: height, pageCount: nil, ocrUsed: true, error: nil)
}

func extractPDF(path: String) -> ExtractOutput {
    let url = URL(fileURLWithPath: path)
    guard let doc = PDFDocument(url: url) else {
        return ExtractOutput(path: path, text: "", width: nil, height: nil, pageCount: nil, ocrUsed: false, error: "Cannot open PDF")
    }
    let pageCount = doc.pageCount
    var collected = ""
    let maxPages = min(pageCount, 3)
    for idx in 0..<maxPages {
        if let page = doc.page(at: idx), let pageText = page.string {
            collected += pageText + "\n"
        }
        if collected.count >= 1200 { break }
    }
    let trimmed = collected.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.count >= 20 {
        let outText = trimmed.count > 1200 ? String(trimmed.prefix(1200)) : trimmed
        return ExtractOutput(path: path, text: outText, width: nil, height: nil, pageCount: pageCount, ocrUsed: false, error: nil)
    }

    // Fallback: scanned PDF — render page 1 and run Vision OCR
    if let firstPage = doc.page(at: 0) {
        let thumb = firstPage.thumbnail(of: NSSize(width: 1200, height: 1600), for: .cropBox)
        var rect = NSRect(origin: .zero, size: thumb.size)
        if let cgImage = thumb.cgImage(forProposedRect: &rect, context: nil, hints: nil) {
            let ocrText = runVisionOCR(cgImage: cgImage)
            return ExtractOutput(path: path, text: ocrText, width: nil, height: nil, pageCount: pageCount, ocrUsed: true, error: nil)
        }
    }
    return ExtractOutput(path: path, text: trimmed, width: nil, height: nil, pageCount: pageCount, ocrUsed: false, error: nil)
}

func jpegDataFromCGImage(_ cgImage: CGImage, quality: CGFloat = 0.72) -> Data? {
    let rep = NSBitmapImageRep(cgImage: cgImage)
    return rep.representation(using: .jpeg, properties: [.compressionFactor: quality])
}

func makeThumbnail(path: String, maxSize: Int) -> ThumbnailOutput {
    let url = URL(fileURLWithPath: path)
    let ext = url.pathExtension.lowercased()

    if ext == "pdf" {
        guard let doc = PDFDocument(url: url), let firstPage = doc.page(at: 0) else {
            return ThumbnailOutput(mimeType: nil, dataUrl: nil, width: nil, height: nil, error: "Cannot open PDF for thumbnail")
        }
        let target = NSSize(width: CGFloat(maxSize), height: CGFloat(maxSize))
        let img = firstPage.thumbnail(of: target, for: .cropBox)
        var rect = NSRect(origin: .zero, size: img.size)
        guard let cgImage = img.cgImage(forProposedRect: &rect, context: nil, hints: nil),
              let data = jpegDataFromCGImage(cgImage) else {
            return ThumbnailOutput(mimeType: nil, dataUrl: nil, width: nil, height: nil, error: "Failed to encode PDF thumbnail")
        }
        let b64 = data.base64EncodedString()
        return ThumbnailOutput(
            mimeType: "image/jpeg",
            dataUrl: "data:image/jpeg;base64,\(b64)",
            width: cgImage.width,
            height: cgImage.height,
            error: nil
        )
    }

    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
        return ThumbnailOutput(mimeType: nil, dataUrl: nil, width: nil, height: nil, error: "Cannot open image for thumbnail")
    }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: maxSize
    ]
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
          let data = jpegDataFromCGImage(cgImage) else {
        return ThumbnailOutput(mimeType: nil, dataUrl: nil, width: nil, height: nil, error: "Failed to encode image thumbnail")
    }
    let b64 = data.base64EncodedString()
    return ThumbnailOutput(
        mimeType: "image/jpeg",
        dataUrl: "data:image/jpeg;base64,\(b64)",
        width: cgImage.width,
        height: cgImage.height,
        error: nil
    )
}

func handleExtract() {
    let stdinData = FileHandle.standardInput.readDataToEndOfFile()
    let decoder = JSONDecoder()
    guard let items = try? decoder.decode([ExtractInput].self, from: stdinData) else {
        fputs("Invalid JSON input for extract\n", stderr)
        exit(1)
    }
    var outputs: [ExtractOutput] = []
    outputs.reserveCapacity(items.count)
    for item in items {
        autoreleasepool {
            if item.kind == "pdf" {
                outputs.append(extractPDF(path: item.path))
            } else {
                outputs.append(extractImage(path: item.path))
            }
        }
    }
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(outputs), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
}

func handleThumbnail(args: [String]) {
    guard args.count >= 3 else {
        fputs("Usage: tidyplace-mac-helper thumbnail <path> [maxSize]\n", stderr)
        exit(1)
    }
    let path = args[2]
    let maxSize = args.count >= 4 ? (Int(args[3]) ?? 240) : 240
    let result = makeThumbnail(path: path, maxSize: maxSize)
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(result), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
}

func handleTrash() {
    let stdinData = FileHandle.standardInput.readDataToEndOfFile()
    guard let paths = try? JSONDecoder().decode([String].self, from: stdinData) else {
        fputs("Invalid JSON input for trash\n", stderr)
        exit(1)
    }
    var results: [TrashItemResult] = []
    for path in paths {
        let url = URL(fileURLWithPath: path)
        var trashedURL: NSURL? = nil
        do {
            try FileManager.default.trashItem(at: url, resultingItemURL: &trashedURL)
            results.append(TrashItemResult(original: path, trashedPath: trashedURL?.path, error: nil))
        } catch {
            results.append(TrashItemResult(original: path, trashedPath: nil, error: error.localizedDescription))
        }
    }
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(results), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
}

let args = CommandLine.arguments
if args.count < 2 {
    fputs("Usage: tidyplace-mac-helper <extract|thumbnail|trash>\n", stderr)
    exit(1)
}

switch args[1] {
case "extract":
    handleExtract()
case "thumbnail":
    handleThumbnail(args: args)
case "trash":
    handleTrash()
default:
    fputs("Unknown command: \(args[1])\n", stderr)
    exit(1)
}
