// Minimal static server for the built page in web/dist, on 127.0.0.1 (PORT, default 4193).
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = fileURLToPath(new URL('../web/dist/', import.meta.url)), port = Number(process.env.PORT ?? 4193);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
createServer((q, r) => {
  let p = normalize(decodeURIComponent(new URL(q.url ?? '/', 'http://x').pathname));
  if (p.endsWith('/')) p += 'index.html';
  const f = join(site, p);
  if (!f.startsWith(site) || !existsSync(f) || !statSync(f).isFile()) { r.writeHead(404).end('not found'); return; }
  r.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  createReadStream(f).pipe(r);
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));
