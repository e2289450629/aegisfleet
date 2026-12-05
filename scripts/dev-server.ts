import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { app } from '../api/app.js';

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[k]) process.env[k] = v;
  }
}

loadEnvLocal();
const PORT = Number(process.env.API_PORT || 8787);

const server = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const bodyBuf = Buffer.concat(chunks);
  const url = `http://127.0.0.1:${PORT}${req.url || '/'}`;

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) headers.set(k, v.join(', '));
    else if (typeof v === 'string') headers.set(k, v);
  }

  const webReq = new Request(url, {
    method: req.method || 'GET',
    headers,
    body: req.method && req.method !== 'GET' && req.method !== 'HEAD' ? bodyBuf : undefined,
  });

  const webRes = await app.fetch(webReq);
  res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
  const out = Buffer.from(await webRes.arrayBuffer());
  res.end(out);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[AegisFleet API] Listening on http://127.0.0.1:${PORT}`);
});
