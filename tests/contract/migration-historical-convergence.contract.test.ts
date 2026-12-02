import crypto from 'crypto';
import {
  resolveHistoricalConvergence,
  type ConvergenceInput,
  type ConvergencePlan,
} from '../../apps/backend/src/scripts/historicalMigrationConvergence';

const a = '001_common.js';
const p = '002_pack.js';
const r = '003_registry.js';
const g = '004_registry_guard.js';
const t = '005_pack_tail.js';
const f = '006_future.js';
const f2 = '007_future.js';

const files = [a, p, r, g, t, f, f2];

const pin = (name: string) => ({
  name,
  checksum: crypto.createHash('sha256')
    .update(name).digest('hex'),
});

const dependencies = [
  { before: p, after: t },
  { before: r, after: g },
];

const registry: ConvergencePlan = {
  id: 'registry-first',
  initial: [a, r, g].map(pin),
  append: [p, t].map(pin),
  dependencies,
};

const pack: ConvergencePlan = {
  id: 'pack-first',
  initial: [a, p, t].map(pin),
  append: [r, g].map(pin),
  dependencies,
};

function check(
  completed: string[],
  overrides: Partial<ConvergenceInput> = {}
) {
  return resolveHistoricalConvergence({
    files,
    completed,
    checksums: completed.map(pin),
    artifactChecksums: new Map(
      files.map(name => [name, pin(name).checksum])
    ),
    plans: [registry, pack],
    ...overrides,
  });
}

const invalid = '[HISTORICAL_CONVERGENCE_INVALID]';

it('accepts Registry-first history', () => {
  expect(check([a, r, g])).toEqual({
    planId: 'registry-first',
    pending: [p, t, f, f2],
  });
});

it('accepts Pack-first history', () => {
  expect(check([a, p, t])).toEqual({
    planId: 'pack-first',
    pending: [r, g, f, f2],
  });
});

it('resumes interrupted convergence', () => {
  expect(check([a, r, g, p]).pending)
    .toEqual([t, f, f2]);
});

it('preserves canonical future append order', () => {
  expect(check([a, r, g, p, t, f]).pending)
    .toEqual([f2]);
});

it('rejects unknown history', () => {
  expect(() => check([a, g, r])).toThrow(invalid);
});

it('rejects historical gaps', () => {
  expect(() => check([a, r, g, t])).toThrow(invalid);
});

it('rejects premature future migrations', () => {
  expect(() => check([a, r, g, p, f])).toThrow(invalid);
});

it('rejects future-tail gaps', () => {
  expect(() => check([a, r, g, p, t, f2])).toThrow(invalid);
});

it('rejects missing checksum evidence', () => {
  expect(() => check([a, r, g], {
    checksums: [a, r].map(pin),
  })).toThrow(invalid);
});

it('rejects changed ledger checksums', () => {
  expect(() => check([a, r, g], {
    checksums: [
      pin(a), pin(r),
      { name: g, checksum: 'f'.repeat(64) },
    ],
  })).toThrow(invalid);
});

it('rejects drift in pending historical artifacts', () => {
  const hashes = new Map(
    files.map(name => [name, pin(name).checksum])
  );
  hashes.set(p, 'f'.repeat(64));

  expect(() => check([a, r, g], {
    artifactChecksums: hashes,
  })).toThrow(invalid);
});

it('rejects unapproved historical artifacts', () => {
  expect(() => check([a, r, g], {
    files: [...files, '003_extra.js'].sort(),
  })).toThrow(invalid);
});

it('rejects inverted dependencies', () => {
  expect(() => check([a, r, g], {
    plans: [{
      ...registry,
      append: [...registry.append].reverse(),
    }],
  })).toThrow(invalid);
});

it('rejects duplicate checksum records', () => {
  expect(() => check([a, r, g], {
    checksums: [a, r, g, g].map(pin),
  })).toThrow(invalid);
});

it('rejects unregistered checksum records', () => {
  expect(() => check([a, r, g], {
    checksums: [a, r, g, f].map(pin),
  })).toThrow(invalid);
});
