import type { VercelRequest, VercelResponse } from '@vercel/node';
import { app } from './app.ts';

function resolveRequestPath(req: VercelRequest): string {
  const rawUrl = req.url || '/api/health';
  // If Vercel rewrote /api/* -> /api/index?__path=... restore original pathname cleanly
  try {
    const parsed = new URL(rawUrl, 'https://localhost');
    if (parsed.pathname === '/api/index' && parsed.searchParams.has('__path')) {
      const origPath = parsed.searchParams.get('__path') || '';
      parsed.searchParams.delete('__path');
      const qs = parsed.searchParams.toString();
      return `/api/${origPath.replace(/^\/+/, '')}${qs ? `?${qs}` : ''}`;
    }
    return `${parsed.pathname}${parsed.search}`;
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
    if (Array.isArray(v)) {
      headers.set(k, v.join(', '));
    } else if (typeof v === 'string') {
      headers.set(k, v);
    }
  }

  let body: BodyInit | undefined;
  if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
    if (typeof req.body === 'string') {
      body = req.body;
    } else if (req.body !== undefined && req.body !== null) {
      body = JSON.stringify(req.body);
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
