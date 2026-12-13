import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';

const root = path.resolve(__dirname, '../..');
const sync = require('../../scripts/ci/local-integration-sync.js');
const broker = require('../../scripts/ci/local-docker-inspection-proxy.js');

const tmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const write = (dir: string, file: string, content = 'x') => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
};
const toolchain = { node: 'v20.20.0', npm: '10.8.2', image: 'sha256:aaa', arch: 'arm64' };

describe('RC1 sanitized source inputs', () => {
  it.each([
    '.env', '.env.local', 'apps/backend/.env', 'apps/backend/.env.production', '.npmrc', 'packages/x/.npmrc',
    'shopify.app.toml', 'shopify.app.development.toml', 'shopify.web.toml', 'apps/backend/shopify.app.toml',
    'node_modules/a/index.js', 'apps/backend/dist/index.js', 'apps/backend/tsconfig.tsbuildinfo',
    'apps/frontend/src/App.tsx', 'apps/mobile/app.json', 'docs/notes.md', 'README.md', '.git/config',
    '../etc/passwd', '/etc/passwd', 'apps/../.env', 'apps//x.ts', 'coverage/lcov.info',
  ])('excludes %s', file => expect(sync.allowed(file)).toBe(false));

  it.each([
    'package.json', 'package-lock.json', 'tsconfig.json', 'jest.config.js', 'apps/backend/src/index.ts',
    'apps/frontend/package.json', 'packages/backend-core/src/index.ts', 'modules/wms/src/x.ts',
    'scripts/with-test-db.js', 'tests/integration/wms/a.test.ts',
  ])('includes %s', file => expect(sync.allowed(file)).toBe(true));

  it('lists only allowed tracked/untracked files and never ignored or credential files', () => {
    const repo = tmp('rc1-list-');
    execFileSync('git', ['init', '-q', repo]);
    write(repo, '.gitignore', 'secret.json\n');
    for (const file of ['package.json', 'apps/backend/src/a.ts', 'apps/frontend/package.json', 'apps/frontend/src/b.tsx',
      '.env', 'apps/backend/.env.local', '.npmrc', 'shopify.app.development.toml', 'secret.json',
      'node_modules/x/index.js', 'tests/integration/c.test.ts']) write(repo, file);
    fs.symlinkSync('/etc/hosts', path.join(repo, 'apps/backend/src/link.ts'));
    expect(sync.listSanitized(repo)).toEqual(['apps/backend/src/a.ts', 'apps/frontend/package.json',
      'package.json', 'tests/integration/c.test.ts']);
  });

  it('syncs, removes deleted sources, and refuses credential files present in the source copy', () => {
    const source = tmp('rc1-src-'), target = tmp('rc1-work-');
    write(source, 'package.json', '{}');
    write(source, 'apps/backend/src/a.ts', 'a');
    write(source, '.env', 'SECRET=1');
    expect(sync.sync({ source, target, toolchain })).toMatchObject({ copied: 2, removed: 0, files: 2 });
    expect(fs.existsSync(path.join(target, '.env'))).toBe(false);
    fs.rmSync(path.join(source, 'apps/backend/src/a.ts'));
    expect(sync.sync({ source, target, toolchain })).toMatchObject({ copied: 0, removed: 1, files: 1 });
    expect(fs.existsSync(path.join(target, 'apps/backend/src/a.ts'))).toBe(false);
  });

  it('re-copies everything when a previous sync was interrupted (manifest invalidated first)', () => {
    const source = tmp('rc1-src-'), target = tmp('rc1-work-');
    write(source, 'package.json', '{}');
    sync.sync({ source, target, toolchain });
    fs.rmSync(path.join(target, '.rc1-source-manifest.json'));
    expect(sync.sync({ source, target, toolchain }).copied).toBe(1);
  });
});

describe('RC1 cache keys', () => {
  const base = { 'package.json': 'p', 'package-lock.json': 'l', 'tsconfig.json': 't',
    'apps/backend/src/a.ts': 'a', 'modules/wms/src/m.ts': 'm', 'tests/integration/x.test.ts': 'x' };
  const keys = (manifest = base, tc = toolchain) => sync.computeKeys(manifest, tc);

  it('fails closed when the toolchain is unknown', () => {
    expect(() => keys(base, { ...toolchain, image: undefined } as any)).toThrow('RC1_TOOLCHAIN_UNKNOWN');
  });
  it.each([['node', 'v20.21.0'], ['npm', '11.0.0'], ['image', 'sha256:bbb'], ['arch', 'x64']])(
    'toolchain %s change invalidates dependencies and build', (field, value) => {
      const changed = keys(base, { ...toolchain, [field]: value });
      expect(changed.dependencies).not.toBe(keys().dependencies);
      expect(changed.build).not.toBe(keys().build);
    });
  it.each(['package-lock.json', 'package.json'])('%s change invalidates dependencies and build', file => {
    const changed = keys({ ...base, [file]: 'changed' });
    expect(changed.dependencies).not.toBe(keys().dependencies);
    expect(changed.build).not.toBe(keys().build);
  });
  it.each(['apps/backend/src/a.ts', 'modules/wms/src/m.ts', 'tsconfig.json', 'packages/backend-core/src/new.ts'])(
    '%s change invalidates build only', file => {
      const changed = keys({ ...base, [file]: 'changed' });
      expect(changed.dependencies).toBe(keys().dependencies);
      expect(changed.build).not.toBe(keys().build);
    });
  it('test-only changes keep both caches valid', () => {
    expect(keys({ ...base, 'tests/integration/x.test.ts': 'changed' })).toEqual(keys());
  });
});

describe('RC1 inspection broker', () => {
  const ids = { RC1_POSTGRES_ID: 'a'.repeat(64), RC1_RUNNER_ID: 'b'.repeat(64), RC1_NETWORK_ID: 'c'.repeat(64) };
  let dir: string, upstream: http.Server, server: http.Server, hits: string[];
  const request = (method: string, url: string, body?: string) => new Promise<number>((resolve, reject) => {
    const r = http.request({ socketPath: path.join(dir, 'broker.sock'), method, path: url }, res => {
      res.resume(); resolve(res.statusCode || 0);
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });

  beforeAll(async () => {
    dir = tmp('rc1-broker-');
    hits = [];
    upstream = http.createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.end('{}'); });
    await new Promise<void>(r => upstream.listen(path.join(dir, 'upstream.sock'), r));
    server = broker.createBroker({ env: ids, upstream: path.join(dir, 'upstream.sock') });
    await new Promise<void>(r => server.listen(path.join(dir, 'broker.sock'), r));
  });
  afterAll(async () => {
    await new Promise(r => server.close(r));
    await new Promise(r => upstream.close(r));
  });

  it.each([{}, { ...ids, RC1_RUNNER_ID: 'short' }, { ...ids, RC1_NETWORK_ID: 'C'.repeat(64) }])(
    'refuses to start with invalid identities', env => expect(() => broker.allowedPaths(env)).toThrow('RC1_BROKER_IDENTITY_INVALID'));

  it('forwards exactly the allowlisted read-only inspections', async () => {
    for (const url of [`/containers/${'a'.repeat(64)}/json`, `/containers/${'b'.repeat(64)}/json`,
      `/containers/${'b'.repeat(12)}/json`, `/networks/${'c'.repeat(64)}`]) {
      expect(await request('GET', url)).toBe(200);
    }
    expect(hits).toHaveLength(4);
  });

  it.each([
    ['POST', `/containers/${'a'.repeat(64)}/json`], ['DELETE', `/containers/${'a'.repeat(64)}/json`],
    ['GET', '/containers/json'], ['GET', '/version'], ['GET', '/networks'], ['GET', `/containers/${'a'.repeat(12)}/json`],
    ['GET', `/containers/${'a'.repeat(64)}/json?size=1`], ['GET', `/v1.43/containers/${'a'.repeat(64)}/json`],
    ['GET', `/containers/${'a'.repeat(64)}/exec`], ['GET', `/containers/${'a'.repeat(64)}/json/../../../version`],
    ['POST', '/containers/create'],
  ])('rejects %s %s without contacting Docker', async (method, url) => {
    const before = hits.length;
    expect(await request(method, url)).toBe(403);
    expect(hits.length).toBe(before);
  });

  it('rejects an allowlisted path carrying a request body', async () => {
    const before = hits.length;
    expect(await request('GET', `/containers/${'a'.repeat(64)}/json`, '{"x":1}')).toBeGreaterThanOrEqual(400);
    expect(hits.length).toBe(before);
  });
});

describe('RC1 runner static guarantees', () => {
  const runner = fs.readFileSync(path.join(root, 'scripts/ci/local-integration.sh'), 'utf8');
  it('never mounts the worktree or the host Docker socket into the runner', () => {
    expect(runner).not.toMatch(/\$root:/);
    const runnerRun = runner.slice(runner.indexOf('docker run -d --name "$runner"'));
    expect(runnerRun.slice(0, runnerRun.indexOf('sleep infinity'))).not.toContain('docker.sock');
    expect(runner).toContain('-v "$broker_volume:/var/run:ro"');
    expect(runner.match(/\/var\/run\/docker\.sock:/g)).toHaveLength(1);
    expect(runner).toContain('--network none --cap-drop ALL');
  });
  it('invalidates success markers before installing or building', () => {
    expect(runner.indexOf('rm -f /work/.rc1-dependencies /work/.rc1-build')).toBeLessThan(runner.indexOf('npm ci'));
    expect(runner.indexOf('docker exec "$runner" rm -f /work/.rc1-build')).toBeLessThan(runner.indexOf('npm run build'));
    expect(runner.indexOf('outputs_present ||')).toBeLessThan(runner.indexOf('write_marker .rc1-build'));
  });
  it('refuses resources without the RC1 ownership label', () => {
    expect(runner).toContain('RC1 refuses foreign');
  });
  it('rejects non-exact suite selections before touching Docker', () => {
    for (const arg of ['tests/integration/wms', 'tests/unit/x.test.ts', '--all']) {
      const r = spawnSync('bash', [path.join(root, 'scripts/ci/local-integration.sh'), arg], { encoding: 'utf8' });
      expect(r.status).toBe(2);
    }
  });
});

describe('check-conflict-usage.sh negative cases', () => {
  const run = (repo: string) => spawnSync('bash', [path.join(repo, 'scripts/check-conflict-usage.sh')], { encoding: 'utf8' });
  const fakeRepo = () => {
    const repo = tmp('rc1-conflict-');
    write(repo, 'package.json', '{}');
    fs.mkdirSync(path.join(repo, 'scripts'));
    fs.copyFileSync(path.join(root, 'scripts/check-conflict-usage.sh'), path.join(repo, 'scripts/check-conflict-usage.sh'));
    write(repo, 'apps/backend/src/ok.ts', 'export const a = 1;\n');
    write(repo, 'apps/backend/src/conflict.types.ts', "export const C = 'MERGE';\n");
    return repo;
  };

  it('passes on a clean tree (allowed definitions file only)', () => {
    const r = run(fakeRepo());
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('No raw conflict string violations found');
  });
  it('fails with 1 and names the violation', () => {
    const repo = fakeRepo();
    write(repo, 'apps/backend/src/bad.ts', "if (x === 'RETRY') {}\n");
    const r = run(repo);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('bad.ts');
  });
  it('fails with 2 when the source root is missing', () => {
    const repo = fakeRepo();
    fs.rmSync(path.join(repo, 'apps'), { recursive: true });
    expect(run(repo).status).toBe(2);
  });
  it('fails with 2 when the repository root is invalid', () => {
    const repo = fakeRepo();
    fs.rmSync(path.join(repo, 'package.json'));
    expect(run(repo).status).toBe(2);
  });
  (process.getuid?.() === 0 ? it.skip : it)('fails with 2 (not 0) when the scan itself errors', () => {
    const repo = fakeRepo();
    const unreadable = path.join(repo, 'apps/backend/src/locked');
    write(repo, 'apps/backend/src/locked/x.ts', "'FAIL'\n");
    fs.chmodSync(unreadable, 0o000);
    try { expect(run(repo).status).toBe(2); } finally { fs.chmodSync(unreadable, 0o755); }
  });
});
