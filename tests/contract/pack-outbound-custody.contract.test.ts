import fs from 'fs';
import * as ts from 'typescript';

const source = fs.readFileSync(
  'apps/backend/src/services/inventory/problemBinRegistration.service.ts',
  'utf8'
);

const ast = ts.createSourceFile(
  'registration.ts', source, ts.ScriptTarget.Latest, true
);

const writer = ast.statements.find(
  node => ts.isFunctionDeclaration(node) &&
    node.name?.text === 'registerExactUnit'
);

if (!writer) throw new Error('Registration writer missing');

const compiled = ts.transpileModule(
  writer.getText(ast), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS
    }
  }
).outputText.replace(
  /Object\.defineProperty\(exports,[^\n]*\n/g, ''
).replace(
  /^exports\.registerExactUnit\s*=.*$/gm, ''
);

const body = {
  operation_id: '00000000-0000-4000-8000-000000000001',
  mode: 'exact',
  lasyncro_unit_id: 'LSU-TEST-1',
  problem_bin_location: 'PROBLEM-01',
  custody_version: 'version-1'
};

function harness(options: {
  outbound?: boolean;
  status?: string;
  membership?: boolean;
  enabled?: boolean;
  moved?: number;
  prior?: any;
} = {}) {
  const writes: {
    table: string;
    action: string;
    data: any;
  }[] = [];

  const proof = {
    variant_id: 'variant-1',
    source_location: 'PICK-01',
    source_status: options.status ?? 'picked',
    problem_bin_location: body.problem_bin_location,
    custody_version: body.custody_version,
    lasyncro_unit_id: body.lasyncro_unit_id,
    ...(options.outbound === false
      ? {}
      : { custody_basis: 'outbound' })
  };

  const trx = Object.assign(
    (table: string) => {
      const q: any = {};

      for (const method of [
        'where', 'whereRaw', 'whereNull',
        'whereIn', 'orderBy', 'forUpdate', 'forShare'
      ]) {
        q[method] = () => q;
      }

      q.first = async () => {
        if (table === 'shop_memberships') {
          return options.membership === false
            ? undefined
            : { role: 'operator' };
        }
        if (table === 'problem_bin_registration_operations') {
          return options.prior;
        }
        return undefined;
      };

      q.select = async () => [];

      q.update = async (data: any) => {
        writes.push({ table, action: 'update', data });

        return table === 'inventory_units'
          ? options.moved ?? 1
          : 1;
      };

      q.insert = (data: any) => {
        writes.push({ table, action: 'insert', data });

        return Object.assign(Promise.resolve(), {
          onConflict: () => ({
            merge: async () => undefined
          })
        });
      };

      return q;
    },
    { raw: (value: string) => value }
  );

  const inspectRegistration = jest.fn(
    async () => proof
  );

  const assertProblemBinBacking = jest.fn(
    async () => undefined
  );

  const dependencies = {
    registrationEnabled: () => options.enabled !== false,
    lockStowDestinationHierarchy: async () => undefined,
    problemBinError: (message: string) => new Error(message),
    inspectRegistration,
    assertProblemBinBacking,
    writeAuditLog: async () => undefined,
    // Scan & Act terminal-noncommitment guard (composed into registerExactUnit):
    // the operation is open; the guard itself is covered by Scan & Act's suites.
    assertScanActOperationOpen: async () => undefined,
    uuidv5: (value: string) => value,
    NS: 'namespace'
  };

  const register = new Function(
    ...Object.keys(dependencies),
    compiled + '\nreturn registerExactUnit;'
  )(...Object.values(dependencies));

  return {
    run: () => register(trx, 1, 7, body),
    writes,
    inspectRegistration,
    assertProblemBinBacking
  };
}

it.each(['picked', 'packed'])(
  'registers %s outbound custody with zero stock movements',
  async status => {
    const h = harness({ status });
    const result = await h.run();

    expect(result.custody_basis).toBe('outbound');
    expect(result.movement_ids).toEqual([]);

    expect(h.writes.map(w => w.table)).toEqual([
      'problem_bin_registration_operations',
      'inventory_units'
    ]);

    expect(h.writes[1].data).toMatchObject({
      status: 'quarantined',
      quarantined_from_status: status,
      current_location_code: body.problem_bin_location
    });

    expect(h.assertProblemBinBacking).not.toHaveBeenCalled();
  }
);

it('preserves ordinary stock-backed registration', async () => {
  const h = harness({
    outbound: false,
    status: 'stowed'
  });

  const result = await h.run();

  expect(result.movement_ids).toHaveLength(2);

  expect(h.writes.filter(
    w => w.table === 'inventory_truth'
  )).toHaveLength(2);

  expect(h.writes.filter(
    w => w.table === 'inventory_movements'
  ).map(w => w.data.quantity_delta)).toEqual([-1, 1]);

  expect(h.assertProblemBinBacking).toHaveBeenCalledTimes(1);
});

it('replays an existing matching receipt without writes', async () => {
  const result = {
    custody_basis: 'outbound',
    movement_ids: []
  };

  const h = harness({
    prior: {
      operator_id: 7,
      request: body,
      result
    }
  });

  expect(await h.run()).toEqual(result);
  expect(h.writes).toEqual([]);
  expect(h.inspectRegistration).not.toHaveBeenCalled();
});

it('rejects conflicting replay', async () => {
  const h = harness({
    prior: {
      operator_id: 8,
      request: body
    }
  });

  await expect(h.run()).rejects.toThrow(
    'PROBLEM_BIN_REPLAY_CONFLICT'
  );

  expect(h.writes).toEqual([]);
});

it('rejects unauthorized membership', async () => {
  const h = harness({ membership: false });

  await expect(h.run()).rejects.toThrow(
    'PROBLEM_BIN_REGISTRATION_FORBIDDEN'
  );

  expect(h.writes).toEqual([]);
});

it('rejects a failed outbound custody transition', async () => {
  const h = harness({ moved: 0 });

  await expect(h.run()).rejects.toThrow(
    'PACK_OUTBOUND_CUSTODY_CHANGED'
  );

  expect(h.writes.filter(w =>
    ['inventory_truth', 'inventory_movements'].includes(w.table)
  )).toEqual([]);
});

it('preserves the registration feature gate', async () => {
  const h = harness({ enabled: false });

  await expect(h.run()).rejects.toThrow(
    'PROBLEM_BIN_REGISTRATION_DISABLED'
  );

  expect(h.writes).toEqual([]);
});
