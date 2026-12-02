import type { Knex } from 'knex';

/**
 * Read-only validation mode for Pack resolution and replacement previews.
 *
 * A previewing transaction is declared READ ONLY by PostgreSQL itself, so any
 * write fails closed at the database. PostgreSQL also refuses row locks in a
 * read-only transaction; the shared validators therefore skip row locks for a
 * registered preview transaction and take them for every executing one.
 */
const previews = new WeakSet<Knex.Transaction>();

export async function beginPackReadOnlyValidation(trx: Knex.Transaction): Promise<void> {
  await trx.raw('SET TRANSACTION READ ONLY');
  previews.add(trx);
}

export function isPackReadOnlyValidation(trx: Knex.Transaction): boolean {
  return previews.has(trx);
}

/** FOR UPDATE when executing; a plain read in read-only validation. */
export function lockForUpdate<T extends Knex.QueryBuilder>(trx: Knex.Transaction, query: T): T {
  return (previews.has(trx) ? query : query.forUpdate()) as T;
}

/** FOR SHARE when executing; a plain read in read-only validation. */
export function lockForShare<T extends Knex.QueryBuilder>(trx: Knex.Transaction, query: T): T {
  return (previews.has(trx) ? query : query.forShare()) as T;
}
