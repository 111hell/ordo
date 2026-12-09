import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { OrdoStore } from '@ordo/core';
import { dispatchUiAction, readUiHtml } from './uiActions.js';

export interface LocalUiOptions {
  store: OrdoStore;
  planId?: string;
  port?: number;
  openBrowser?: boolean;
  uiHtmlPath?: string;
}

export interface LocalUiHandle {
  url: string;
  port: number;
  token: string;
  close: () => Promise<void>;
}

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  return hostHeader === `127.0.0.1:${port}` || hostHeader === `localhost:${port}`;
}

function isAllowedOrigin(originHeader: string | undefined, port: number): boolean {
  if (!originHeader) return true;
  return originHeader === `http://127.0.0.1:${port}` || originHeader === `http://localhost:${port}`;
}

function timingSafeTokenEqual(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function openInDefaultBrowser(url: string): void {
  try {
    if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    }
  } catch {
    // Non-fatal: user can open printed URL manually
  }
}

function escapeInlineJson(obj: unknown): string {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export async function startLocalUiServer(options: LocalUiOptions): Promise<LocalUiHandle> {
  const token = crypto.randomBytes(32).toString('hex');
  const requestedPort = options.port ?? 0;

  let actualPort = requestedPort;

  const server = http.createServer(async (req, res) => {
    if (!isAllowedHost(req.headers.host, actualPort)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Forbidden Host header' }));
      return;
    }

    const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${actualPort}`);

    if (req.method === 'GET' && (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html')) {
      const planIdParam = reqUrl.searchParams.get('planId') || options.planId || null;
      const html = await readUiHtml(options.uiHtmlPath);
      const bridgeScript = `<script>window.__ORDO_LOCAL_BRIDGE__=${escapeInlineJson({
        token,
        initialPlanId: planIdParam,
      })};</script>`;
      const injected = html.includes('</head>')
        ? html.replace('</head>', `${bridgeScript}</head>`)
        : `${bridgeScript}${html}`;

      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(injected);
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/tool') {
      if (!isAllowedOrigin(req.headers.origin, actualPort)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden Origin' }));
        return;
      }
      const headerToken = typeof req.headers['x-ordo-token'] === 'string' ? req.headers['x-ordo-token'] : undefined;
      if (!timingSafeTokenEqual(headerToken, token)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid session token' }));
        return;
      }

      try {
        const raw = await readBody(req);
        const parsed = JSON.parse(raw) as { name?: unknown; args?: unknown };
        if (typeof parsed.name !== 'string') {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'Missing tool name' }));
          return;
        }
        const args =
          parsed.args && typeof parsed.args === 'object' && !Array.isArray(parsed.args)
            ? (parsed.args as Record<string, unknown>)
            : {};
        const structuredContent = await dispatchUiAction(options.store, parsed.name, args);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ ok: true, structuredContent }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: message }));
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address() as AddressInfo | null;
      actualPort = addr?.port ?? requestedPort;
      resolve();
    });
  });

  const query = options.planId ? `?planId=${encodeURIComponent(options.planId)}` : '';
  const url = `http://127.0.0.1:${actualPort}/${query}`;

  if (options.openBrowser !== false) {
    openInDefaultBrowser(url);
  }

  return {
    url,
    port: actualPort,
    token,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
