#!/usr/bin/env node
'use strict';
// RC1 local integration source handling.
//   host:   node local-integration-sync.js list <repoRoot>   -> NUL-separated sanitized file list
//   runner: node local-integration-sync.js                   -> sync /source (sanitized copy) into /work
// Only the sanitized list ever leaves the host: local credentials (.env*, shopify.*.toml,
// .npmrc, ignored files) are never streamed into the runner.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const SKIPPED_APPS = new Set(['apps/marketing', 'apps/frontend', 'apps/mobile']);
const BUILD_WORKSPACES = ['modules/shared', 'packages/epistemic', 'packages/commercial-policy',
  'packages/backend-core', 'apps/backend'];

function allowed(file) {
  if (typeof file !== 'string' || !file || file.startsWith('/') || file.includes('\\')) return false;
  const parts = file.split('/');
  if (parts.some(part => part === '' || part === '.' || part === '..')) return false;
  if (parts.some(part => part === '.env' || part.startsWith('.env.') || part === '.npmrc'
    || part === 'node_modules' || part === 'dist' || part === '.git' || part === '.next'
    || part === 'coverage' || part === '.turbo')) return false;
  if (file.endsWith('.tsbuildinfo') || /(^|\/)shopify\.[^/]*\.toml$/.test(file)) return false;
  const app = parts.slice(0, 2).join('/');
  if (SKIPPED_APPS.has(app)) return parts.length === 3 && parts[2] === 'package.json';
  if (/^(apps|packages|modules|scripts|tests)\//.test(file)) return true;
  return parts.length === 1 && /\.(json|js|cjs|mjs|ts|yaml|yml|config)$/.test(file);
}

function listSanitized(root) {
  const raw = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const files = [...new Set(raw.split('\0').filter(Boolean))].filter(allowed).filter(file => {
    try { return fs.lstatSync(path.join(root, file)).isFile(); } catch { return false; }
  });
  return files.sort();
}

function walk(source, dir, out) {
  for (const entry of fs.readdirSync(path.join(source, dir), { withFileTypes: true })) {
    const file = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(source, file, out);
    else if (entry.isFile()) out.push(file);
  }
  return out;
}

function computeKeys(manifest, toolchain) {
  if (!toolchain || !toolchain.node || !toolchain.npm || !toolchain.image) throw new Error('RC1_TOOLCHAIN_UNKNOWN');
  const entries = Object.entries(manifest).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const packages = entries.filter(([file]) => file === 'package-lock.json' || file === 'package.json'
    || file.endsWith('/package.json'));
  const dependencies = sha(JSON.stringify({ toolchain, packages }));
  const buildSources = entries.filter(([file]) => /^(apps\/backend|packages|modules)\//.test(file)
    || (!file.includes('/') && /^(tsconfig|jest\.config|babel\.config|package\.json$|package-lock\.json$)/.test(file)));
  const build = sha(JSON.stringify({ dependencies, workspaces: BUILD_WORKSPACES, buildSources }));
  return { dependencies, build };
}

function sync({ source = '/source', target = '/work', toolchain } = {}) {
  const stateFile = path.join(target, '.rc1-source-manifest.json');
  const listed = walk(source, '', []).filter(allowed);
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
  // Invalidate the manifest first: an interrupted sync is re-copied in full next time.
  fs.rmSync(stateFile, { force: true });
  const current = {};
  let copied = 0, removed = 0;
  for (const file of listed) {
    const from = path.join(source, file), to = path.join(target, file);
    const content = fs.readFileSync(from), digest = sha(content);
    current[file] = digest;
    if (previous[file] !== digest || !fs.existsSync(to)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, content, { mode: fs.statSync(from).mode & 0o777 });
      copied++;
    }
  }
  for (const file of Object.keys(previous)) {
    if (current[file] || !allowed(file)) continue;
    fs.rmSync(path.join(target, file), { force: true });
    removed++;
  }
  const keys = computeKeys(current, toolchain);
  fs.writeFileSync(path.join(target, '.rc1-input-keys.json'), JSON.stringify(keys));
  fs.writeFileSync(stateFile + '.tmp', JSON.stringify(current));
  fs.renameSync(stateFile + '.tmp', stateFile);
  return { copied, removed, files: Object.keys(current).length, keys };
}

module.exports = { allowed, listSanitized, computeKeys, sync, BUILD_WORKSPACES };

if (require.main === module) {
  if (process.argv[2] === 'list') {
    const root = process.argv[3];
    if (!root) { console.error('Usage: local-integration-sync.js list <repoRoot>'); process.exit(2); }
    process.stdout.write(listSanitized(root).map(file => file + '\0').join(''));
  } else {
    const toolchain = { node: process.version,
      npm: execFileSync('npm', ['-v'], { encoding: 'utf8' }).trim(),
      image: process.env.RC1_IMAGE_ID, arch: process.arch };
    const result = sync({ toolchain });
    console.log(`SOURCE_SYNC copied=${result.copied} removed=${result.removed} files=${result.files}`);
  }
}
