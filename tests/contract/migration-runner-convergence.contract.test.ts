import fs from 'fs';
import path from 'path';
import * as ts from 'typescript';

import {
  resolveHistoricalConvergence,
} from '../../apps/backend/src/scripts/historicalMigrationConvergence';

import {
  HISTORICAL_CONVERGENCE_PLANS,
} from '../../apps/backend/src/scripts/historicalMigrationPlans';

const runner = fs.readFileSync(
  path.resolve(
    'apps/backend/src/scripts/runMigrationsWithChecksum.ts'
  ),
  'utf8'
);

const ast = ts.createSourceFile(
  'runner.ts', runner,
  ts.ScriptTarget.Latest, true
);

function extract(name: string): string {
  const declaration = ast.statements.find(
    node =>
      ts.isFunctionDeclaration(node) &&
      node.name?.text === name
  );

  if (!declaration) throw new Error(`Missing ${name}`);

  return declaration.getText(ast);
}

const plan = HISTORICAL_CONVERGENCE_PLANS.find(
  p => p.id === 'isolated_pack_validation'
)!;

const initial = plan.initial.map(p => p.name);
const append = plan.append.map(p => p.name);

const pins = new Map(
  [...plan.initial, ...plan.append].map(
    p => [p.name, p.checksum]
  )
);

const future = '20269999999999_future_test.js';
pins.set(future, 'a'.repeat(64));

const files = [...pins.keys()].sort();

const boundary =
  '20261016120000_0212_authorize_shopify_reconnect_sync_reset.js';

const correction =
  '20261016150000_0215_harden_reconnect_and_priority_function_authority.js';

function harness(options: {
  completed?: string[];
  requested?: string;
  environment?: string;
  cluster?: string;
  missingChecksum?: string;
  drift?: string;
  missingTable?: boolean;
} = {}) {
  const completed = options.completed ?? initial;
  const artifacts = new Map(pins);

  if (options.drift) {
    artifacts.set(options.drift, 'b'.repeat(64));
  }

  const checksums = completed
    .filter(name => name !== options.missingChecksum)
    .map(name => ({
      name,
      checksum: pins.get(name)!
    }));

  const environment = options.environment ?? 'test';

  const connection = Object.assign(
    (table: string) => {
      if (table !== 'public.migration_checksums') {
        throw new Error(`Unexpected table: ${table}`);
      }

      return {
        select: async () => checksums
      };
    },
    {
      schema: {
        withSchema: () => ({
          hasTable: async () => !options.missingTable
        })
      },
      raw: async () => ({
        rows: [{
          database: 'synchroflow_test_pack_b21',
          cluster: options.cluster ??
            '7712883809973899303'
        }]
      })
    }
  );

  // Execute the actual runner functions without loading
  // its executable main(), Knex pool or database config.
  const source = [
    extract('assertProtectedOrder'),
    extract('resolveMigrationOrder')
  ].join('\n');

  const js = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS
    }
  }).outputText;

  const dependencies = {
    RECONNECT_BOUNDARY: boundary,
    RECONNECT_CORRECTION: correction,
    resolveHistoricalConvergence,
    HISTORICAL_CONVERGENCE_PLANS,
    env: environment,
    process: {
      env: {
        SF_HISTORICAL_CONVERGENCE_PLAN: options.requested
      }
    },
    knexConfig: {
      [environment]: {
        connection: {
          host: '127.0.0.1',
          port: 55432,
          database: 'synchroflow_test_pack_b21'
        }
      }
    },
    MIGRATIONS_DIR: '/virtual/migrations',
    path,
    hashFile: (file: string) =>
      artifacts.get(path.basename(file))
  };

  const resolve = new Function(
    ...Object.keys(dependencies),
    js + '\nreturn resolveMigrationOrder;'
  )(...Object.values(dependencies));

  return (available = files) =>
    resolve(connection, available, completed);
}

const admitted = 'isolated_pack_validation';

it('selects the exact Pack convergence plan', async () => {
  await expect(
    harness({ requested: admitted })()
  ).resolves.toEqual({
    protectedPending: [],
    pendingTail: [...append, future],
    planId: admitted
  });
});

it('resumes an exact interrupted convergence', async () => {
  await expect(harness({
    requested: admitted,
    completed: [...initial, ...append.slice(0, 3)]
  })()).resolves.toMatchObject({
    pendingTail: [...append.slice(3), future]
  });
});

it('preserves canonical future order after convergence', async () => {
  await expect(harness({
    requested: admitted,
    completed: [...initial, ...append]
  })()).resolves.toMatchObject({
    pendingTail: [future]
  });
});

it('refuses missing historical checksum evidence', async () => {
  await expect(harness({
    requested: admitted,
    missingChecksum: initial[0]
  })()).rejects.toThrow('HISTORICAL_CONVERGENCE_INVALID');
});

it('refuses a missing checksum ledger', async () => {
  await expect(harness({
    requested: admitted,
    missingTable: true
  })()).rejects.toThrow(
    'HISTORICAL_CONVERGENCE_CHECKSUM_LEDGER_MISSING'
  );
});

it('refuses pending artifact drift', async () => {
  await expect(harness({
    requested: admitted,
    drift: append[0]
  })()).rejects.toThrow('HISTORICAL_CONVERGENCE_INVALID');
});

it.each(['production', 'staging'])(
  'refuses divergent convergence in %s',
  async environment => {
    await expect(harness({
      requested: admitted,
      environment
    })()).rejects.toThrow(
      'HISTORICAL_CONVERGENCE_TARGET_NOT_ADMITTED'
    );
  }
);

it('refuses the wrong database cluster', async () => {
  await expect(harness({
    requested: admitted,
    cluster: 'wrong'
  })()).rejects.toThrow(
    'HISTORICAL_CONVERGENCE_TARGET_NOT_ADMITTED'
  );
});

it('refuses divergence without explicit admission', async () => {
  await expect(harness()()).rejects.toThrow(
    'HISTORICAL_CONVERGENCE_TARGET_NOT_ADMITTED'
  );
});

it('refuses the currently disabled development plan', async () => {
  await expect(harness({
    requested: 'development'
  })()).rejects.toThrow(
    'HISTORICAL_CONVERGENCE_TARGET_NOT_ADMITTED'
  );
});

it('refuses incomplete artifacts on explicit request', async () => {
  await expect(harness({
    requested: admitted
  })([...initial, future].sort())).rejects.toThrow(
    'HISTORICAL_CONVERGENCE_HISTORY_MISMATCH'
  );
});

it('preserves ordinary chronological execution', async () => {
  await expect(harness({
    completed: files.slice(0, -1)
  })()).resolves.toEqual({
    protectedPending: [],
    pendingTail: [future],
    planId: null
  });
});

it('refuses an explicit plan on canonical history', async () => {
  await expect(harness({
    completed: files.slice(0, -1),
    requested: admitted
  })()).rejects.toThrow(
    'HISTORICAL_CONVERGENCE_HISTORY_MISMATCH'
  );
});

it('validates divergence before historical backfill', () => {
  const body = extract('migrateWithProtectedTail');

  expect(body.indexOf(
    'await resolveMigrationOrder(db'
  )).toBeGreaterThan(-1);

  expect(body.indexOf(
    'await resolveMigrationOrder(db'
  )).toBeLessThan(
    body.indexOf('await db.migrate.before')
  );

  expect(body.indexOf(
    'await resolveMigrationOrder(\n      trx'
  )).toBeGreaterThan(-1);

  expect(body).toMatch(
    /if \(order\.planId === null\) \{\s*for \(const name of ledger\)/
  );
});

it('selects the next migration under the existing lock', () => {
  const body = extract('migrateAfterCorrection');

  const lock = body.indexOf(
    'LOCK TABLE public.knex_migrations_lock'
  );

  const validate = body.indexOf(
    'await resolveMigrationOrder(trx, completed'
  ) >= 0
    ? body.indexOf(
        'await resolveMigrationOrder(trx, completed'
      )
    : body.indexOf(
        'await resolveMigrationOrder(trx, files, completed'
      );

  const select = body.indexOf(
    'const name = order.pendingTail[0]'
  );

  const execute = body.indexOf(
    'await migration.up(migrationConnection)'
  );

  const revalidate = body.indexOf(
    'await resolveMigrationOrder(trx, files, registered)'
  );

  expect(lock).toBeGreaterThan(-1);
  expect(validate).toBeGreaterThan(lock);
  expect(select).toBeGreaterThan(validate);
  expect(execute).toBeGreaterThan(select);
  expect(revalidate).toBeGreaterThan(execute);
});
