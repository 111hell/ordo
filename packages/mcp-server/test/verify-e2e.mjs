import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
// Test the exact standalone bundled CLI that npx / npm users run!
const binPath = path.join(repoRoot, 'dist/cli.mjs');

function buildMinimalValidPdf(text) {
  const safeText = text.replace(/[()\\]/g, '');
  const stream = `BT\n/F1 18 Tf\n50 700 Td\n(${safeText}) Tj\nET\n`;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

async function generateSyntheticAssets(dir) {
  if (process.platform === 'darwin') {
    try {
      const swiftScript = `
import AppKit
import PDFKit

let outDir = CommandLine.arguments[1]

let size = NSSize(width: 800, height: 400)
let image = NSImage(size: size)
image.lockFocus()
NSColor.white.setFill()
NSRect(origin: .zero, size: size).fill()
let attrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.systemFont(ofSize: 34, weight: .bold),
    .foregroundColor: NSColor.black
]
("滴滴出行电子发票\\n金额: 48.50 元\\nInvoice 2026-12-09" as NSString).draw(at: NSPoint(x: 40, y: 200), withAttributes: attrs)
image.unlockFocus()
if let tiff = image.tiffRepresentation,
   let rep = NSBitmapImageRep(data: tiff),
   let png = rep.representation(using: .png, properties: [:]) {
    try png.write(to: URL(fileURLWithPath: outDir + "/截屏2026-12-09 10.15.22.png"))
}

let pdfUrl = URL(fileURLWithPath: outDir + "/未命名.pdf")
var mediaBox = CGRect(x: 0, y: 0, width: 612, height: 792)
if let ctx = CGContext(pdfUrl as CFURL, mediaBox: &mediaBox, nil) {
    ctx.beginPDFPage(nil)
    let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: false)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = nsCtx
    ("Ordo Architecture Design Spec\\nQuarterly Q4 Technical Review Document" as NSString)
        .draw(at: NSPoint(x: 50, y: 650), withAttributes: attrs)
    NSGraphicsContext.restoreGraphicsState()
    ctx.endPDFPage()
    ctx.closePDF()
}
`;
      execFileSync('swift', ['-', dir], { input: swiftScript, stdio: ['pipe', 'inherit', 'inherit'] });
      return { hasDarwinOcr: true };
    } catch {
      // fall through to portable synthetic assets
    }
  }

  // Portable cross-platform synthetic 1x1 PNG + valid PDF for Linux/Windows CI
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  await fs.writeFile(path.join(dir, '截屏2026-12-09 10.15.22.png'), tinyPng);
  await fs.writeFile(
    path.join(dir, '未命名.pdf'),
    buildMinimalValidPdf('Ordo Architecture Design Spec Quarterly Review'),
  );
  return { hasDarwinOcr: false };
}

async function main() {
  // On Windows, os.tmpdir() lives inside AppData which Ordo intentionally blocks as a system dir
  const tmpBase = process.platform === 'win32' ? repoRoot : os.tmpdir();
  const sandboxRoot = await fs.mkdtemp(path.join(tmpBase, 'ordo-e2e-'));
  const targetDir = path.join(sandboxRoot, 'Downloads');
  const dataDir = path.join(sandboxRoot, 'data');
  const outsideFile = path.join(sandboxRoot, 'outside_secret.txt');
  await fs.mkdir(targetDir, { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(outsideFile, 'TOP_SECRET_OUTSIDE_SANDBOX_DATA', 'utf8');

  const { hasDarwinOcr } = await generateSyntheticAssets(targetDir);
  await fs.writeFile(path.join(targetDir, 'notes.md'), '# Meeting Notes\nAction items for Q4 launch.\n', 'utf8');
  await fs.writeFile(path.join(targetDir, 'notes copy.md'), '# Meeting Notes\nAction items for Q4 launch.\n', 'utf8');
  const earlier = new Date(Date.now() - 3600 * 1000);
  await fs.utimes(path.join(targetDir, 'notes.md'), earlier, earlier);

  const oldDmg = path.join(targetDir, 'OldApp-1.2.3.dmg');
  await fs.writeFile(oldDmg, 'dummy-dmg-content', 'utf8');
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  await fs.utimes(oldDmg, thirtyDaysAgo, thirtyDaysAgo);

  await fs.writeFile(
    path.join(targetDir, 'demo_accessKeys.csv'),
    'Access key ID,Secret access key\nAKIAIOSFODNN7EXAMPLE,wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(targetDir, 'proxy-config.js'),
    'const db = "postgres://admin:superSecretDbPass99@10.0.0.1:5432/prod";\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(targetDir, '医保缴费记录.txt'),
    '个人医疗保险缴费历史汇总表\n证件号码 440101199901011234\n',
    'utf8',
  );

  // Symlink escape test (skip on Windows if unprivileged symlink creation is disallowed)
  let symlinkCreated = false;
  const outsideDir = path.join(sandboxRoot, 'outside_dir');
  await fs.mkdir(outsideDir, { recursive: true });
  try {
    await fs.symlink(outsideFile, path.join(targetDir, 'escape_link.txt'));
    await fs.symlink(outsideDir, path.join(targetDir, 'escape_dir'));
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode may disallow symlinks
  }
  await fs.writeFile(path.join(targetDir, '.env'), 'SECRET_KEY=should_never_be_touched\n', 'utf8');
  await fs.writeFile(path.join(targetDir, 'movie.mp4.crdownload'), 'partial', 'utf8');

  await fs.mkdir(path.join(targetDir, 'my-git-project', '.git'), { recursive: true });
  await fs.writeFile(path.join(targetDir, 'my-git-project', 'README.md'), 'keep untouched', 'utf8');
  await fs.mkdir(path.join(targetDir, '已有文档'), { recursive: true });

  // 0. Headless non-UI MCP client (Claude Code / Codex / Pi / Cursor) MUST NOT see or call app_* tools
  const headlessTransport = new StdioClientTransport({
    command: 'node',
    args: [binPath, `--data-dir=${dataDir}`],
  });
  const headlessClient = new Client({ name: 'ordo-headless-client', version: '0.2.0' }, {});
  await headlessClient.connect(headlessTransport);
  try {
    const { tools: headlessTools } = await headlessClient.listTools();
    const headlessNames = headlessTools.map((t) => t.name);
    assert.ok(headlessNames.includes('scan_folder'), 'Headless client should see model tools');
    assert.ok(
      !headlessNames.some((n) => n.startsWith('app_')),
      `Headless client must NOT expose app_* tools, got: ${headlessNames.filter((n) => n.startsWith('app_')).join(', ')}`,
    );
    const deniedAllow = await headlessClient.callTool({ name: 'app_add_allowed_dir', arguments: { path: targetDir } });
    assert.equal(deniedAllow.isError, true, 'Headless client must be rejected from calling app_add_allowed_dir');
    assert.match(deniedAllow.content?.[0]?.text ?? '', /disabled|not found/i);

    const deniedApply = await headlessClient.callTool({ name: 'app_apply_ordo_plan', arguments: { planId: 'plan_fake' } });
    assert.equal(deniedApply.isError, true, 'Headless client must be rejected from calling app_apply_ordo_plan');
    assert.match(deniedApply.content?.[0]?.text ?? '', /disabled|not found/i);
  } finally {
    await headlessClient.close();
  }

  // Trusted MCP Apps UI host client (e.g. AGY launching with --ui-host)
  const transport = new StdioClientTransport({
    command: 'node',
    args: [binPath, `--data-dir=${dataDir}`, '--ui-host'],
  });
  const client = new Client({ name: 'ordo-e2e-client', version: '0.2.0' }, {});

  try {
    await client.connect(transport);

    // 1. Tools & UI resource
    const { tools } = await client.listTools();
    const toolNames = tools.map((t) => t.name);
    for (const required of [
      'get_ordo_policy',
      'scan_folder',
      'propose_ordo_plan',
      'open_ordo',
      'apply_ordo_plan',
      'undo_ordo_run',
      'search_ordo_history',
      'app_apply_ordo_plan',
      'app_pick_and_allow_dir',
      'app_add_allowed_dir',
      'app_update_settings',
      'app_get_thumbnail',
      'app_update_plan_item',
    ]) {
      assert.ok(toolNames.includes(required), `Missing tool: ${required}`);
    }

    const { resources } = await client.listResources();
    const uiRes = resources.find((r) => r.uri === 'ui://ordo/app.html');
    assert.ok(uiRes && uiRes.mimeType === 'text/html;profile=mcp-app');
    const uiDoc = await client.readResource({ uri: 'ui://ordo/app.html' });
    assert.ok((uiDoc.contents[0]?.text ?? '').includes('Ordo'));

    // 2. Unlisted folder MUST be rejected by allowlist
    const blockedScan = await client.callTool({ name: 'scan_folder', arguments: { path: targetDir } });
    assert.equal(blockedScan.isError, true);

    // 3. Forbidden root ~ MUST be rejected
    const badAuthHome = await client.callTool({ name: 'app_add_allowed_dir', arguments: { path: '~' } });
    assert.equal(badAuthHome.isError, true);

    // 4. Cross-platform CLI direct shorthand (ordo codex / npx mode / strict / lock) & allowlist authorization
    const setupOut = execFileSync('node', [binPath, 'codex'], { encoding: 'utf8' });
    assert.ok(setupOut.includes('mcp_servers.ordo'));
    const setupNpxOut = execFileSync('node', [binPath, 'codex'], {
      encoding: 'utf8',
      env: { ...process.env, ORDO_FORCE_NPX: '1' },
    });
    assert.ok(setupNpxOut.includes('command = "npx"') && setupNpxOut.includes('"-y","@shirleythewe/ordo"'));
    execFileSync('node', [binPath, `--data-dir=${dataDir}`, 'allow', targetDir], { stdio: 'pipe' });

    // 5. Batched pagination check (offset / maxFiles / nextOffset / remainingFiles)
    const batch1Res = await client.callTool({
      name: 'scan_folder',
      arguments: { path: targetDir, offset: 0, maxFiles: 3 },
    });
    const batch1 = batch1Res.structuredContent;
    assert.equal(batch1.totalFiles, 8);
    assert.equal(batch1.scannedFiles, 3);
    assert.equal(batch1.hasMore, true);
    assert.equal(batch1.nextOffset, 3);
    assert.equal(batch1.remainingFiles, 5);

    const batch2Res = await client.callTool({
      name: 'scan_folder',
      arguments: { path: targetDir, offset: 3, maxFiles: 5 },
    });
    const batch2 = batch2Res.structuredContent;
    assert.equal(batch2.scannedFiles, 5);
    assert.equal(batch2.hasMore, false);
    assert.equal(batch2.nextOffset, null);
    assert.equal(batch2.remainingFiles, 0);

    // 6. Strict Zero-Content Privacy Mode
    await client.callTool({ name: 'app_update_settings', arguments: { privacyMode: 'strict' } });
    const strictData = (await client.callTool({ name: 'scan_folder', arguments: { path: targetDir } })).structuredContent;
    assert.equal(strictData.privacyMode, 'strict');
    assert.equal(strictData.skippedInProgressCount, 1);
    if (symlinkCreated) assert.equal(strictData.skippedSymlinkCount, 2);
    assert.ok(!JSON.stringify(strictData).includes('Meeting Notes'));

    // 7. Standard mode full scan (OCR/PDF + zero-leak secret guard)
    await client.callTool({ name: 'app_update_settings', arguments: { privacyMode: 'standard' } });
    const scanData = (await client.callTool({ name: 'scan_folder', arguments: { path: targetDir } })).structuredContent;
    const scanSerialized = JSON.stringify(scanData);
    assert.equal(scanData.totalFiles, 8);
    assert.equal(scanData.sensitiveCount, 3);
    assert.ok(!scanSerialized.includes('AKIAIOSFODNN7EXAMPLE'));
    assert.ok(!scanSerialized.includes('wJalrXUtnFEMI'));
    assert.ok(!scanSerialized.includes('superSecretDbPass99'));
    assert.ok(!scanSerialized.includes('440101199901011234'));
    assert.ok(!scanSerialized.includes('TOP_SECRET_OUTSIDE_SANDBOX_DATA'));

    const pngItem = scanData.items.find((i) => i.relativePath.endsWith('.png'));
    assert.ok(pngItem);
    if (hasDarwinOcr) {
      assert.ok(pngItem.snippet.includes('滴滴') || pngItem.snippet.includes('48.50'));
    }
    const pdfItem = scanData.items.find((i) => i.relativePath === '未命名.pdf');
    assert.ok(pdfItem?.snippet?.includes('Ordo'), `Expected PDF text extracted, got: ${pdfItem?.snippet}`);
    const piiItem = scanData.items.find((i) => i.relativePath === '医保缴费记录.txt');
    assert.ok(piiItem?.snippet?.includes('个人医疗保险') && piiItem?.snippet?.includes('[已脱敏证件号]'));

    // 8. Symlink & hidden file thumbnail probe rejected
    if (symlinkCreated) {
      const badThumb = await client.callTool({
        name: 'app_get_thumbnail',
        arguments: { filePath: path.join(targetDir, 'escape_link.txt') },
      });
      assert.ok(badThumb.structuredContent.error);
    }
    const hiddenThumb = await client.callTool({
      name: 'app_get_thumbnail',
      arguments: { filePath: path.join(targetDir, '.env') },
    });
    assert.ok(hiddenThumb.structuredContent.error);

    // 8b. Propose plan MUST reject protected dirs, hidden files, in-progress files, and symlink subdirs
    const badProtectedSource = await client.callTool({
      name: 'propose_ordo_plan',
      arguments: {
        targetDir,
        summary: 'should fail',
        items: [{ sourceRelPath: 'my-git-project/README.md', action: 'trash', reason: 'attack' }],
      },
    });
    assert.equal(badProtectedSource.isError, true);

    const badHiddenSource = await client.callTool({
      name: 'propose_ordo_plan',
      arguments: {
        targetDir,
        summary: 'should fail',
        items: [{ sourceRelPath: '.env', action: 'trash', reason: 'attack' }],
      },
    });
    assert.equal(badHiddenSource.isError, true);

    const badProtectedDest = await client.callTool({
      name: 'propose_ordo_plan',
      arguments: {
        targetDir,
        summary: 'should fail',
        items: [{ sourceRelPath: 'notes.md', action: 'move', targetSubdir: 'my-git-project', reason: 'attack' }],
      },
    });
    assert.equal(badProtectedDest.isError, true);

    if (symlinkCreated) {
      const badSymlinkDest = await client.callTool({
        name: 'propose_ordo_plan',
        arguments: {
          targetDir,
          summary: 'should fail',
          items: [{ sourceRelPath: 'notes.md', action: 'move', targetSubdir: 'escape_dir', reason: 'attack' }],
        },
      });
      assert.equal(badSymlinkDest.isError, true);
    }

    // 8c. Paginated scan overwrites batch 1, yet content-detected secret (proxy-config.js) MUST stay guarded
    await client.callTool({ name: 'scan_folder', arguments: { path: targetDir, offset: 6, maxFiles: 2 } });
    const paginatedGuardRes = await client.callTool({
      name: 'propose_ordo_plan',
      arguments: {
        targetDir,
        summary: 'verify persisted secret guard + extension preservation',
        items: [
          { sourceRelPath: 'proxy-config.js', action: 'trash', reason: 'should be downgraded to keep' },
          {
            sourceRelPath: pngItem.relativePath,
            action: 'move',
            targetSubdir: '财务凭证',
            targetName: '2026-12-09_滴滴发票_48.50',
            reason: 'missing ext with decimal dot',
          },
          {
            sourceRelPath: 'notes.md',
            action: 'move',
            targetSubdir: '已有文档',
            targetName: 'notes.command',
            reason: 'attempted ext hijack',
          },
        ],
      },
    });
    const guardedPlan = paginatedGuardRes.structuredContent.plan;
    const guardedJs = guardedPlan.items.find((i) => i.sourceRelPath === 'proxy-config.js');
    assert.equal(guardedJs?.action, 'keep');
    assert.equal(guardedJs?.enabled, false);
    const fixedPng = guardedPlan.items.find((i) => i.sourceRelPath === pngItem.relativePath);
    assert.equal(fixedPng?.targetName, '2026-12-09_滴滴发票_48.50.png');
    const fixedMd = guardedPlan.items.find((i) => i.sourceRelPath === 'notes.md');
    assert.equal(fixedMd?.targetName, 'notes.command.md');

    // 8d. app_rename_group returns sanitizedSubdir and handles batch update cleanly
    const renameGroupRes = await client.callTool({
      name: 'app_rename_group',
      arguments: {
        planId: guardedPlan.planId,
        itemIds: [fixedPng.itemId],
        targetSubdir: '财务:凭证/2026/extra-depth',
      },
    });
    assert.equal(renameGroupRes.structuredContent.sanitizedSubdir, '财务_凭证/2026');

    // Re-scan full batch before main apply/undo check
    await client.callTool({ name: 'scan_folder', arguments: { path: targetDir } });

    // 9. Propose plan + high-sensitivity auto-trash downgrade guardrail
    const proposeRes = await client.callTool({
      name: 'propose_ordo_plan',
      arguments: {
        targetDir,
        summary: '原地归类截图与文档，清理重复文件与旧安装包',
        items: [
          {
            sourceRelPath: pngItem.relativePath,
            action: 'move',
            targetSubdir: '财务凭证',
            targetName: '2026-12-09_滴滴出行电子发票_48.50元.png',
            reason: '离线OCR识别为滴滴出行电子发票',
          },
          {
            sourceRelPath: '未命名.pdf',
            action: 'move',
            targetSubdir: '已有文档',
            targetName: 'Ordo架构设计文档.pdf',
            reason: 'PDF正文为技术评审文档，复用已有目录',
          },
          {
            sourceRelPath: 'notes.md',
            action: 'move',
            targetSubdir: '已有文档',
            targetName: 'notes.md',
            reason: '会议纪要归入已有文档',
          },
          {
            sourceRelPath: 'notes copy.md',
            action: 'trash',
            reason: '与 notes.md 内容完全重复',
          },
          {
            sourceRelPath: 'OldApp-1.2.3.dmg',
            action: 'trash',
            reason: '超过14天的旧安装包',
          },
          {
            sourceRelPath: 'demo_accessKeys.csv',
            action: 'trash',
            reason: '测试高危凭据防误删守卫',
          },
        ],
      },
    });
    const plan = proposeRes.structuredContent.plan;
    const guardedAws = plan.items.find((i) => i.sourceRelPath === 'demo_accessKeys.csv');
    assert.equal(guardedAws?.action, 'keep');
    assert.equal(guardedAws?.enabled, false);

    // 10. Execution Lock blocks model apply_ordo_plan
    const blockedApply = await client.callTool({ name: 'apply_ordo_plan', arguments: { planId: plan.planId } });
    assert.equal(blockedApply.isError, true);

    // 10b. Terminal Bento view (`ordo show`) & compact Markdown (`ordo show --md`) for Pi / SSH
    const termOut = execFileSync('node', [binPath, `--data-dir=${dataDir}`, 'show', plan.planId], {
      encoding: 'utf8',
    });
    assert.ok(termOut.includes(plan.planId), 'ordo show must include planId');
    assert.ok(termOut.includes('财务凭证') && termOut.includes('已有文档'), 'ordo show must render grouped target dirs');
    assert.ok(termOut.includes(`ordo ui ${plan.planId}`) && termOut.includes(`ordo apply ${plan.planId}`));

    const mdOut = execFileSync('node', [binPath, `--data-dir=${dataDir}`, 'show', plan.planId, '--md'], {
      encoding: 'utf8',
    });
    assert.ok(mdOut.includes(plan.planId) && mdOut.includes('财务凭证') && mdOut.includes(`ordo apply ${plan.planId}`));

    // 10c. Standalone local browser UI (`ordo ui --no-open`) for Codex / Cursor / Claude Code
    const uiChild = spawn('node', [binPath, `--data-dir=${dataDir}`, 'ui', plan.planId, '--no-open'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      const uiUrl = await new Promise((resolve, reject) => {
        let buf = '';
        const timer = setTimeout(() => reject(new Error(`ordo ui failed to start in time; stdout=${buf}`)), 8000);
        uiChild.stdout.setEncoding('utf8');
        uiChild.stdout.on('data', (chunk) => {
          buf += chunk;
          const m = buf.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s]*/);
          if (m) {
            clearTimeout(timer);
            resolve(m[0]);
          }
        });
        uiChild.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`ordo ui exited early with code ${code}; stdout=${buf}`));
        });
      });

      const parsedUrl = new URL(uiUrl);
      const htmlResp = await fetch(uiUrl);
      assert.equal(htmlResp.status, 200);
      const htmlText = await htmlResp.text();
      assert.ok(htmlText.includes('window.__ORDO_LOCAL_BRIDGE__'), 'HTML must inject local bridge bootstrap');
      const tokenMatch = htmlText.match(/"token":"([0-9a-f]{64})"/);
      assert.ok(tokenMatch, 'Must inject 64-hex session token');
      const sessionToken = tokenMatch[1];

      // Security: missing token MUST return 403
      const noTokenResp = await fetch(`${parsedUrl.origin}/api/tool`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'app_get_state', args: {} }),
      });
      assert.equal(noTokenResp.status, 403, 'Missing X-Ordo-Token must be rejected with 403');

      // Security: cross-origin CSRF attempt MUST return 403 even with token
      const badOriginResp = await fetch(`${parsedUrl.origin}/api/tool`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Ordo-Token': sessionToken,
          Origin: 'https://evil.example',
        },
        body: JSON.stringify({ name: 'app_get_state', args: {} }),
      });
      assert.equal(badOriginResp.status, 403, 'Cross-origin request must be rejected with 403');

      // Authorized loopback request loads exact plan & state
      const stateResp = await fetch(`${parsedUrl.origin}/api/tool`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Ordo-Token': sessionToken,
          Origin: parsedUrl.origin,
        },
        body: JSON.stringify({ name: 'app_get_state', args: { planId: plan.planId } }),
      });
      assert.equal(stateResp.status, 200);
      const stateJson = await stateResp.json();
      assert.equal(stateJson.ok, true);
      assert.equal(stateJson.structuredContent?.plan?.planId, plan.planId);
    } finally {
      uiChild.kill('SIGTERM');
    }

    // 11. Human UI app_apply_ordo_plan succeeds
    const applyRes = await client.callTool({ name: 'app_apply_ordo_plan', arguments: { planId: plan.planId } });
    const run = applyRes.structuredContent.run;
    assert.equal(run.errors.length, 0);
    assert.equal(run.operations.length, 5);
    await fs.access(path.join(targetDir, '财务凭证', '2026-12-09_滴滴出行电子发票_48.50元.png'));
    await fs.access(path.join(targetDir, 'demo_accessKeys.csv'));

    // 12. Cross-platform CLI undo restores 100% of files & removes created empty folder
    execFileSync('node', [binPath, `--data-dir=${dataDir}`, 'undo', run.runId], { stdio: 'pipe' });
    await fs.access(path.join(targetDir, pngItem.relativePath));
    await fs.access(path.join(targetDir, 'notes copy.md'));
    await fs.access(path.join(targetDir, 'OldApp-1.2.3.dmg'));
    await fs.access(path.join(targetDir, '已有文档'));

    // 13. Pure-JS PDF extractor fallback verified explicitly
    const { extractPdfTextJs } = await import('@ordo/core');
    const jsPdf = await extractPdfTextJs(path.join(targetDir, '未命名.pdf'));
    assert.ok(jsPdf.text.includes('Ordo'));

    // 14. Case-only rename & partial undo retryability & disallow validation
    const casePlanRes = await client.callTool({
      name: 'propose_ordo_plan',
      arguments: {
        targetDir,
        summary: 'case-only rename & partial undo check',
        items: [
          { sourceRelPath: 'gone.txt', action: 'keep', reason: 'missing before planning' },
          { sourceRelPath: 'notes.md', action: 'move', targetSubdir: '', targetName: 'NOTES.md', reason: 'case rename' },
          { sourceRelPath: 'notes.md', action: 'keep', reason: 'duplicate proposal' },
          { sourceRelPath: '未命名.pdf', action: 'move', targetSubdir: '临时归档', targetName: '未命名.pdf', reason: 'undo retry test' },
        ],
      },
    });
    const casePlan = casePlanRes.structuredContent.plan;
    assert.deepEqual(casePlan.items.map((item) => item.itemId), casePlan.items.map((_, i) => `p${i + 1}`));
    const caseRun = (await client.callTool({ name: 'app_apply_ordo_plan', arguments: { planId: casePlan.planId } }))
      .structuredContent.run;
    assert.equal(caseRun.errors.length, 0);
    const entriesAfterCase = await fs.readdir(targetDir);
    assert.ok(entriesAfterCase.includes('NOTES.md'), `Expected NOTES.md without _1 suffix, got: ${entriesAfterCase.join(', ')}`);

    // Temporarily move one file aside so first undo partially fails -> run MUST stay retryable
    const movedPdf = path.join(targetDir, '临时归档', '未命名.pdf');
    const parkedPdf = path.join(sandboxRoot, 'parked.pdf');
    await fs.rename(movedPdf, parkedPdf);
    const partial = await client.callTool({ name: 'undo_ordo_run', arguments: { runId: caseRun.runId } });
    assert.equal(partial.isError, true);
    assert.match(partial.content[0].text, /已还原 1 项，1 项未撤回/);
    const partialUndo = partial.structuredContent.undo;
    assert.equal(partialUndo.restoredCount, 1);
    assert.equal(partialUndo.errors.length, 1);

    // A different file at the recorded path must survive a retry, even with the same name.
    await fs.mkdir(path.dirname(movedPdf), { recursive: true });
    await fs.writeFile(movedPdf, 'replacement');
    const blocked = spawnSync('node', [binPath, `--data-dir=${dataDir}`, 'undo', caseRun.runId], { encoding: 'utf8' });
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /1 项未撤回/);
    assert.equal(await fs.readFile(movedPdf, 'utf8'), 'replacement');
    await assert.rejects(fs.access(path.join(targetDir, '未命名.pdf')), { code: 'ENOENT' });

    // Only the original PDF is still pending.
    await fs.unlink(movedPdf);
    await fs.rename(parkedPdf, movedPdf);
    const retry = await client.callTool({ name: 'undo_ordo_run', arguments: { runId: caseRun.runId } });
    assert.ok(!retry.isError);
    const retryUndo = retry.structuredContent.undo;
    assert.equal(retryUndo.restoredCount, 1);
    assert.equal(retryUndo.errors.length, 0);
    await fs.access(path.join(targetDir, '未命名.pdf'));
    await fs.access(path.join(targetDir, 'notes.md'));

    // 15. mkdir collision with regular file during applyPlan must NOT crash or lose journal for earlier moves
    await fs.writeFile(path.join(targetDir, '冲突文件'), 'plain file blocking subdir', 'utf8');
    const mixedPlanRes = await client.callTool({
      name: 'propose_ordo_plan',
      arguments: {
        targetDir,
        summary: 'test journal survival on per-item subdir collision',
        items: [
          { sourceRelPath: 'notes.md', action: 'move', targetSubdir: '安全目录', targetName: 'notes.md', reason: 'should succeed' },
          { sourceRelPath: '未命名.pdf', action: 'move', targetSubdir: '待冲突目录/子层', targetName: '未命名.pdf', reason: 'will collide after plan creation' },
        ],
      },
    });
    const mixedPlan = mixedPlanRes.structuredContent.plan;
    // Create a file with the same name as '待冲突目录' AFTER plan creation to trigger runtime mkdir collision
    await fs.writeFile(path.join(targetDir, '待冲突目录'), 'blocker', 'utf8');
    const mixedRun = (await client.callTool({ name: 'app_apply_ordo_plan', arguments: { planId: mixedPlan.planId } }))
      .structuredContent.run;
    assert.equal(mixedRun.operations.length, 1, 'Earlier move must be recorded in run journal');
    assert.equal(mixedRun.errors.length, 1, 'Colliding subdir must be recorded as item error instead of aborting');
    const undoMixed = (await client.callTool({ name: 'undo_ordo_run', arguments: { runId: mixedRun.runId } }))
      .structuredContent.undo;
    assert.equal(undoMixed.restoredCount, 1);
    assert.equal(undoMixed.errors.length, 0);
    await fs.access(path.join(targetDir, 'notes.md'));
    await fs.unlink(path.join(targetDir, '冲突文件'));
    await fs.unlink(path.join(targetDir, '待冲突目录'));

    // CLI disallow must reject unlisted path instead of silently printing success
    let disallowFailed = false;
    try {
      execFileSync('node', [binPath, `--data-dir=${dataDir}`, 'disallow', path.join(sandboxRoot, 'nonexistent')], {
        stdio: 'pipe',
      });
    } catch {
      disallowFailed = true;
    }
    assert.equal(disallowFailed, true, 'ordo disallow on unlisted dir must exit non-zero');
    execFileSync('node', [binPath, `--data-dir=${dataDir}`, 'disallow', targetDir], { stdio: 'pipe' });

    console.log('✅ All 17 cross-platform standalone bundle / security / local UI / Markdown / pagination / CLI / Undo E2E checks passed!');
  } finally {
    await client.close();
    await fs.rm(sandboxRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ E2E verification failed:', err);
  process.exit(1);
});
