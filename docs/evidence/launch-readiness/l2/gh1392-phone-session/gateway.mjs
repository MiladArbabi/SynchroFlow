// GH-1392 phone session. Two doors to the same test server, both on this Mac only:
//   5491 for the computer (whole app), 5492 for the secure address (phone page and phone calls only).
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const [root, bundle, log] = process.argv.slice(2);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.json': 'application/json' };
const PHOTO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#e9e2d6"/><path d="M70 30h50v80l40 30-20 30-70-40z" fill="#a4553a"/></svg>';
// The product's own list of phone routes, read from its source so the two cannot drift, plus the four calls made before a session exists.
const src = fs.readFileSync(`${root}/packages/backend-core/src/services/phone-session.service.ts`, 'utf8');
const list = src.split('const PHONE_ROUTES = [')[1]?.split('].map(')[0]; if (!list) throw new Error('PHONE_ROUTES not found');
const API = '/api/v1/phone', ID = '[0-9A-Fa-f-]{36}';
const routes = [...list.matchAll(/^\s*['`](.+)['`],$/gm)].map(m => m[1].replaceAll('${PHONE_API_PATH}', API).replaceAll('${ID}', ID));
if (routes.length !== 11 || routes.some(r => r.includes('$'))) throw new Error(`PHONE_ROUTES changed: ${routes.length}`);
const allowed = [...routes, `POST ${API}/codes/(preview|verify)`, `POST ${API}/sessions/(start|refresh)`].map(r => new RegExp(`^${r}$`));
const door = isPublic => http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  res.on('finish', () => fs.appendFile(log, `${new Date().toISOString()} ${isPublic ? 'phone' : 'computer'} ${req.method} ${p} ${res.statusCode}\n`, () => {}));
  const no = (code = 404) => { res.statusCode = code; res.end(code === 404 ? 'Not found' : 'Test page not built'); };
  if (p.startsWith('/api/')) {
    if (isPublic && !allowed.some(r => r.test(`${req.method} ${p}`))) return no();
    const up = http.request({ host: '127.0.0.1', port: 13992, path: req.url, method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); }); return req.pipe(up);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return no();
  if (p === '/test-photo.svg') { res.setHeader('content-type', TYPES['.svg']); return res.end(PHOTO); }
  const file = path.resolve(bundle, `.${p}`), inside = file.startsWith(path.resolve(bundle) + path.sep);
  const page = p === '/phone' || p.startsWith('/phone/');
  if (inside && !page && fs.existsSync(file) && fs.statSync(file).isFile() && !(isPublic && p === '/index.html')) { res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream'); return fs.createReadStream(file).pipe(res); }
  if (isPublic && !page) return no();
  if (!fs.existsSync(`${bundle}/index.html`)) return no(503);
  res.setHeader('content-type', TYPES['.html']); res.setHeader('cache-control', 'no-store'); fs.createReadStream(`${bundle}/index.html`).pipe(res);
});
door(false).listen(5491, '127.0.0.1'); door(true).listen(5492, '127.0.0.1', () => console.log('GATEWAY_READY', allowed.length));
