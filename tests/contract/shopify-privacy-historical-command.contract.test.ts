import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const { parse } = require('../../scripts/privacy/authorize-historical-erasure.cjs');
const env = { PRIVACY_COMPLETION_FOUNDERS: 'founder-milad', PGMIGRATION_USER: 'sf_user', PGMIGRATION_PASSWORD: 'test-only' };
let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-historical-'));
  file = path.join(dir, 'case.json');
  fs.writeFileSync(file, '{"case_id":"private-reference"}', { mode: 0o600 });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const args = (...extra: string[]) => ['--shop-id', '24', '--installation-id', '25',
  '--operator', 'founder-milad', '--case-file', file, ...extra];

it('is a dry run unless execution and the exact shop are both confirmed', () => {
  expect(parse(args(), env)).toMatchObject({ shop: 24, installation: 25, execute: false });
  expect(parse(args('--execute', 'yes', '--confirm-shop-id', '24'), env)).toMatchObject({ execute: true });
  for (const extra of [['--execute', 'yes'], ['--execute', 'yes', '--confirm-shop-id', '14'],
    ['--execute', 'true', '--confirm-shop-id', '24'], ['--confirm-shop-id', '24']]) {
    expect(() => parse(args(...extra), env)).toThrow(/NOT_CONFIRMED/);
  }
  expect(() => parse(args('--excute', 'yes'), env)).toThrow(/INVALID_ARGUMENTS/);
});

it('allows only an allowlisted founder with migration credentials', () => {
  for (const bad of [{ PRIVACY_COMPLETION_FOUNDERS: '' }, { PRIVACY_COMPLETION_FOUNDERS: 'someone-else' },
    { PGMIGRATION_USER: 'sf_app' }, { PGMIGRATION_PASSWORD: '' }]) {
    expect(() => parse(args(), { ...env, ...bad })).toThrow(/NOT_AUTHORIZED/);
  }
});

it('rejects an unsafe or malformed case file and never prints its content', () => {
  fs.chmodSync(file, 0o644);
  expect(() => parse(args(), env)).toThrow(/CASE_FILE_UNSAFE/);
  fs.chmodSync(file, 0o600);
  fs.writeFileSync(file, 'private-reference is not json');
  expect(() => parse(args(), env)).toThrow(/^PRIVACY_HISTORICAL_EVIDENCE$/);
  const run = spawnSync(process.execPath, ['scripts/privacy/authorize-historical-erasure.cjs', ...args()],
    { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  expect(run.status).toBe(1);
  expect(`${run.stdout}${run.stderr}`.trim()).toBe('PRIVACY_HISTORICAL_EVIDENCE');
});

it('the read-only inventory refuses the runtime role', () => {
  const run = spawnSync(process.execPath, ['scripts/privacy/list-erased-identity-candidates.cjs'],
    { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', env: { PATH: process.env.PATH, ...env, PGMIGRATION_USER: 'sf_app' } });
  expect(run.status).toBe(1);
  expect(run.stderr.trim()).toBe('PRIVACY_INVENTORY_NOT_AUTHORIZED');
});
