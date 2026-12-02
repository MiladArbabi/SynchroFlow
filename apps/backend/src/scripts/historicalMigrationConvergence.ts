export type MigrationPin = {
  name: string;
  checksum: string;
};

export type ConvergencePlan = {
  id: string;
  initial: readonly MigrationPin[];
  append: readonly MigrationPin[];
  dependencies: readonly {
    before: string;
    after: string;
  }[];
};

export type ConvergenceInput = {
  files: readonly string[];
  completed: readonly string[];
  checksums: readonly MigrationPin[];
  artifactChecksums: ReadonlyMap<string, string>;
  plans: readonly ConvergencePlan[];
};

export function resolveHistoricalConvergence(
  input: ConvergenceInput
): { planId: string; pending: string[] } {
  const { files, completed, checksums, artifactChecksums, plans } = input;

  const refuse = (): never => {
    throw new Error('[HISTORICAL_CONVERGENCE_INVALID]');
  };

  const matchesPrefix = (
    actual: readonly string[],
    expected: readonly string[]
  ): boolean =>
    actual.length <= expected.length &&
    actual.every((name, index) => name === expected[index]);

  if (
    new Set(files).size !== files.length ||
    files.some((name, index) =>
      index > 0 && name <= files[index - 1])
  ) refuse();

  const candidates = plans.filter(plan =>
    plan.initial.length > 0 &&
    completed.length >= plan.initial.length &&
    matchesPrefix(
      plan.initial.map(pin => pin.name),
      completed
    )
  );

  if (candidates.length !== 1) refuse();

  const plan = candidates[0];
  const historicalPins = [...plan.initial, ...plan.append];
  const historical = historicalPins.map(pin => pin.name);

  if (
    new Set(historical).size !== historical.length ||
    plan.append.length === 0 ||
    !matchesPrefix([...historical].sort(), files)
  ) refuse();

  for (const pin of historicalPins) {
    if (
      !/^[a-f0-9]{64}$/.test(pin.checksum) ||
      artifactChecksums.get(pin.name) !== pin.checksum
    ) refuse();
  }

  for (const dependency of plan.dependencies) {
    const before = historical.indexOf(dependency.before);
    const after = historical.indexOf(dependency.after);

    if (before < 0 || after < 0 || before >= after) refuse();
  }

  const future = files.slice(historical.length);
  const expectedOrder = [...historical, ...future];

  if (!matchesPrefix(completed, expectedOrder)) refuse();

  const ledgerChecksums = new Map(
    checksums.map(row => [row.name, row.checksum])
  );

  if (
    checksums.length !== completed.length ||
    ledgerChecksums.size !== checksums.length
  ) refuse();

  for (const name of completed) {
    const actual = artifactChecksums.get(name);

    if (
      !actual ||
      !/^[a-f0-9]{64}$/.test(actual) ||
      ledgerChecksums.get(name) !== actual
    ) refuse();
  }

  return {
    planId: plan.id,
    pending: expectedOrder.slice(completed.length),
  };
}
