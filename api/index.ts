import type { VercelRequest, VercelResponse } from '@vercel/node';
import { app } from './app.js';

const MAX_BODY_BYTES = 32_768;

function resolveRequestPath(req: VercelRequest): string {
  const rawUrl = req.url || '/api/health';
  try {
    const parsed = new URL(rawUrl, 'https://localhost');
    const rewrittenPath = parsed.searchParams.get('__path');
    parsed.searchParams.delete('__path');
    const qs = parsed.searchParams.toString();

    if (parsed.pathname === '/api/index' && rewrittenPath) {
      return `/api/${rewrittenPath.replace(/^\/+/, '')}${qs ? `?${qs}` : ''}`;
    }
    return `${parsed.pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return rawUrl;
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const protocol = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const normalizedPath = resolveRequestPath(req);
  const url = `${protocol}://${host}${normalizedPath}`;

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    const lower = k.toLowerCase();
    // Strip hop-by-hop / length headers that conflict after Vercel body parsing
    if (lower === 'content-length' || lower === 'transfer-encoding' || lower === 'host') {
      continue;
    }
    if (Array.isArray(v)) {
      headers.set(k, v.join(', '));
    } else if (typeof v === 'string') {
      headers.set(k, v);
    }
  }

  let body: string | undefined;
  if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
    if (typeof req.body === 'string') {
      body = req.body;
    } else if (Buffer.isBuffer(req.body)) {
      body = req.body.toString('utf8');
    } else if (req.body !== undefined && req.body !== null) {
      body = JSON.stringify(req.body);
    }
    if (body && Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
      res.status(413).json({ error: 'Request payload exceeds 32 KB limit.' });
      return;
    }
  }

  const webReq = new Request(url, {
    method: req.method || 'GET',
    headers,
    body,
  });

  const webRes = await app.fetch(webReq);
  res.status(webRes.status);
  webRes.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const text = await webRes.text();
  res.send(text);
}
