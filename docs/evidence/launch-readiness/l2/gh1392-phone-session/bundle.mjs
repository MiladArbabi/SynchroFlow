// GH-1392 phone session. Builds the app as merchants would get it, into a folder outside the repository, with one
// difference: Pick and Count are opened for the phone. The product file stays closed. Needs the owner's OK (BUILD-01).
import { pathToFileURL } from 'node:url'; import { existsSync } from 'node:fs';
const [root, outDir] = process.argv.slice(2); if (!outDir || outDir.startsWith(root)) throw new Error('outDir must be outside the repository');
for (const k of Object.keys(process.env)) if (k.startsWith('VITE_')) delete process.env[k]; // no analytics or push keys
process.env.NODE_ENV = 'production'; process.chdir(`${root}/apps/frontend`);
const v = [`${root}/apps/frontend/node_modules/vite`, `${root}/node_modules/vite`].find(existsSync);
const { build } = await import(pathToFileURL(`${v}/dist/node/index.js`)); let opened = 0;
await build({ root: `${root}/apps/frontend`, configFile: `${root}/apps/frontend/vite.config.ts`, logLevel: 'warn', build: { outDir, emptyOutDir: true, sourcemap: false },
  plugins: [{ name: 'phone-session-entry', enforce: 'pre', load(id) { if (!id.split('?')[0].endsWith('/src/phone/phoneWorkflows.ts')) return null; opened++;
    return "import { PhonePickPage } from './PhonePickPage'; import { PhoneCountPage } from './PhoneCountPage'; export const PHONE_WORKFLOWS = { pick: PhonePickPage, count: PhoneCountPage };"; } }] });
if (opened !== 1) throw new Error(`phone entry replaced ${opened} times`); console.log('BUNDLE_READY');
