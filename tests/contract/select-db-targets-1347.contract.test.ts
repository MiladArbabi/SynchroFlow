// GH-1347 (SF-CI-EFFICIENCY-001) — targeted selection fails closed and runs
// only the exact test argv of comprehensive certification steps, without a shell.
import fs from 'node:fs';
import path from 'node:path';

const { loadAllowlist, parseTargets, runTargets, main } = require('../../scripts/ci/select-db-targets.js');
const workflow = require('js-yaml').load(
  fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/ci-security.yml'), 'utf8'));
const allowlist = loadAllowlist();
const { regressionGroups = {} } = require('../../scripts/ci/db-regression-targets.json');

// Splits a step's `run` into argv per line (whitespace; single quotes group).
function words(line: string) {
  const out: string[] = [];
  let cur = '', quoted = false, open = false;
  for (const ch of line) {
    if (open) { if (ch === "'") open = false; else cur += ch; }
    else if (ch === "'") { open = true; quoted = true; }
    else if (/\s/.test(ch)) { if (cur || quoted) out.push(cur); cur = ''; quoted = false; }
    else cur += ch;
  }
  if (cur || quoted) out.push(cur);
  return out;
}

function silenced<T>(fn: () => T): T {
  const err = jest.spyOn(console, 'error').mockImplementation(() => {});
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  try { return fn(); } finally { err.mockRestore(); log.mockRestore(); }
}

describe('allowlist is exactly a subset of comprehensive certification steps', () => {
  const targetedRun = workflow.jobs['targeted-regression'].steps.find((s: any) => s.name === 'Run targeted regressions');

  it.each(Object.entries(allowlist))('%s mirrors its certification step', (_, entry: any) => {
    const step = workflow.jobs[entry.job].steps.find((s: any) => s.name === entry.step);
    expect([...Object.keys(regressionGroups), 'opening-inventory-cutover']).toContain(entry.job);
    expect(step).toBeDefined();
    expect(entry.commands).toEqual(step.run.split('\n').map((l: string) => l.trim())
      .filter((line: string) => line && line !== 'set -euo pipefail').map(words));
    // Same roles, credentials and isolated shell as the certified step.
    const { SYNCHROFLOW_TARGETED_SELECTION, ...env } = targetedRun.env;
    expect(SYNCHROFLOW_TARGETED_SELECTION)
      .toBe("${{ github.event_name == 'workflow_dispatch' && inputs.targets || needs.impact-scope.outputs.targets }}");
    expect(step.env).toEqual(env);
    expect(step.shell).toBe(targetedRun.shell);
  });

  it('excludes the OAuth preflight step and the service-database live RLS step', () => {
    const steps = Object.values<any>(allowlist).map((e) => e.step);
    expect(steps).not.toContain('Run OAuth callback regression with external egress blocked');
    expect(steps).not.toContain('Run live RLS and endpoint regressions');
    expect(new Set(steps).size).toBe(steps.length);
  });

  // Run 48058839501: the isolated shell forwards only allowlisted variables, so
  // a selection variable outside that allowlist reached the selector empty.
  it('the selection survives the isolated shell environment filter unchanged', () => {
    const { childEnv } = require('../../scripts/ci/test-network-isolation');
    const forwarded = childEnv({ testPath: '/usr/bin', id: '1_1', service: 's' },
      { ...targetedRun.env, SYNCHROFLOW_TARGETED_SELECTION: 'stow-barcode-projection' });
    expect(forwarded.SYNCHROFLOW_TARGETED_SELECTION).toBe('stow-barcode-projection');
  });
});

describe('selection fails closed before any command runs', () => {
  it.each([
    ['undefined', undefined, /no targets/],
    ['empty', '', /no targets/],
    ['whitespace', '   ', /no targets/],
    ['lone comma', ',', /empty target/],
    ['empty element', 'fresh-install,,stow-barcode-projection', /empty target/],
    ['uppercase', 'Fresh-Install', /malformed/],
    ['shell metacharacters', 'fresh-install;id', /malformed/],
    ['command substitution', '$(id)', /malformed/],
    ['path', '../fresh-install', /malformed/],
    ['inner space', 'fresh install', /malformed/],
    ['test pattern instead of id', 'wms/.*', /malformed/],
    ['duplicate', 'fresh-install, fresh-install', /duplicate/],
    ['unknown', 'not-a-target', /unknown target/],
    ['excluded OAuth', 'oauth-callback', /unknown target/],
    ['prototype key', 'constructor', /unknown target/],
    ['too many', Array.from({ length: 21 }, (_, i) => `t${i}`).join(','), /too many/],
  ])('rejects %s', (_, raw, reason) => {
    expect(() => parseTargets(raw, allowlist)).toThrow(reason);
    const spawn = jest.fn();
    for (const mode of ['validate', 'run']) {
      expect(silenced(() => main([mode], { SYNCHROFLOW_TARGETED_SELECTION: raw }, { spawn }))).toBe(2);
    }
    expect(spawn).not.toHaveBeenCalled();
  });

  it('rejects an unknown mode without running anything', () => {
    const spawn = jest.fn();
    expect(silenced(() => main(['exec'], { SYNCHROFLOW_TARGETED_SELECTION: 'fresh-install' }, { spawn }))).toBe(2);
    expect(silenced(() => main([], { SYNCHROFLOW_TARGETED_SELECTION: 'fresh-install' }, { spawn }))).toBe(2);
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('valid selections run allowlisted argv only, without a shell', () => {
  it('validate accepts a trimmed, ordered selection and spawns nothing', () => {
    expect(parseTargets(' smb-merchant-stress ,fresh-install', allowlist)).toEqual(['smb-merchant-stress', 'fresh-install']);
    const spawn = jest.fn();
    expect(silenced(() => main(['validate'], { SYNCHROFLOW_TARGETED_SELECTION: 'fresh-install' }, { spawn }))).toBe(0);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('run executes every command of every selected id in order with shell: false', () => {
    const spawn = jest.fn(() => ({ status: 0 }));
    expect(silenced(() => main(['run'], { SYNCHROFLOW_TARGETED_SELECTION: 'smb-merchant-stress,fresh-install' }, { spawn }))).toBe(0);
    const calls = spawn.mock.calls.map(([cmd, args, opts]: any) => {
      expect(opts.shell).toBe(false);
      return [cmd, ...args];
    });
    expect(calls).toEqual([...allowlist['smb-merchant-stress'].commands, ...allowlist['fresh-install'].commands]);
  });

  it('reports failure when any command fails, a spawn error, or a signal kill', () => {
    // The last command of the first target fails; its number of commands follows the registry.
    const passing = allowlist['smb-merchant-stress'].commands.slice(1).map(() => ({ status: 0 }));
    const total = passing.length + 3;
    const outcomes = [...passing, { status: 3 }, { error: new Error('ENOENT'), status: null }, { status: null, signal: 'SIGKILL' }];
    const spawn = jest.fn(() => outcomes.shift());
    const lines: string[] = [];
    const ids = ['smb-merchant-stress', 'fresh-install', 'stow-barcode-projection'];
    expect(runTargets(ids, allowlist, { spawn, log: (l: string) => lines.push(l) })).toBe(3);
    expect(lines.filter((l) => / status=FAIL /.test(l))).toHaveLength(3);
    expect(lines.filter((l) => l.startsWith('TARGETED_REPRODUCE '))).toHaveLength(3);
    expect(spawn).toHaveBeenCalledTimes(total);
  });
});
