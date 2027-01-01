import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { parse } = require('../../scripts/privacy/complete-shopify-privacy.cjs');
const id = '11111111-1111-4111-8111-111111111111';
const env = { PRIVACY_COMPLETION_FOUNDERS: 'founder-milad', PGMIGRATION_USER: 'sf_user', PGMIGRATION_PASSWORD: 'test-only' };
let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-completion-'));
  file = path.join(dir, 'evidence.json');
  fs.writeFileSync(file, '{}', { mode: 0o600 });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const args = () => ['--shop-id', '1', '--request-id', id, '--confirm-request-id', id,
  '--operator', 'founder-milad', '--evidence-file', file];

it('allows only an allowlisted founder with migration credentials and exact request confirmation', () => {
  expect(parse(args(), env)).toMatchObject({ id, shop: 1, operator: 'founder-milad' });
  expect(() => parse(args(), { ...env, PRIVACY_COMPLETION_FOUNDERS: '' })).toThrow(/NOT_AUTHORIZED/);
  expect(() => parse(args(), { ...env, PGMIGRATION_USER: 'sf_app' })).toThrow(/NOT_AUTHORIZED/);
  expect(() => parse(args().map((a, i) => i === 5 ? '22222222-2222-4222-8222-222222222222' : a), env))
    .toThrow(/NOT_AUTHORIZED/);
});

it('rejects a readable-by-others evidence file', () => {
  fs.chmodSync(file, 0o644);
  expect(() => parse(args(), env)).toThrow(/EVIDENCE_FILE_UNSAFE/);
});

it('keeps identity recovery and withheld content behind the same founder authority, one action at a time', () => {
  const act = (action: string, flag = '--evidence-file', value = file) => [...args().slice(0, 8), '--action', action, flag, value];
  expect(parse(act('verify-identity'), env)).toMatchObject({ action: 'verify-identity' });
  expect(parse(act('withheld', '--output-file', '/private/new.json'), env)).toMatchObject({ action: 'withheld', output: '/private/new.json' });
  for (const action of ['verify-identity', 'withheld']) {
    const good = action === 'withheld' ? act(action, '--output-file', '/private/new.json') : act(action);
    expect(() => parse(good, { ...env, PRIVACY_COMPLETION_FOUNDERS: 'other' })).toThrow(/NOT_AUTHORIZED/);
    expect(() => parse(good, { ...env, PGMIGRATION_USER: 'sf_app' })).toThrow(/NOT_AUTHORIZED/);
  }
  expect(() => parse(act('withheld'), env)).toThrow(/NOT_AUTHORIZED/);
  expect(() => parse(act('verify-identity', '--output-file', '/private/new.json'), env)).toThrow(/NOT_AUTHORIZED/);
  expect(() => parse(act('erase'), env)).toThrow(/NOT_AUTHORIZED/);
});
