// Disposable Vite for GH-1392 M3.2b acceptance. Own port and cache; the API proxy points at a closed port.
import { pathToFileURL } from 'node:url'; import { existsSync } from 'node:fs';
const root = process.env.REPO_ROOT ?? process.cwd();
const v = [`${root}/apps/frontend/node_modules/vite`, `${root}/node_modules/vite`].find(existsSync);
process.env.LASYNCRO_VITE_PORT = '5491'; process.env.LASYNCRO_VITE_API_PROXY_TARGET = 'http://127.0.0.1:13992';
process.chdir(`${root}/apps/frontend`);
const { createServer } = await import(pathToFileURL(`${v}/dist/node/index.js`));
const s = await createServer({ root: `${root}/apps/frontend`, configFile: `${root}/apps/frontend/vite.config.ts`,
  cacheDir: new URL('./vite-cache', import.meta.url).pathname, server: { host: '127.0.0.1', hmr: false, watch: null } });
await s.listen(); console.log('READY', process.pid);
