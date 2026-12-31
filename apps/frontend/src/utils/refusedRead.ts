// MAP-05 P6-B C1 (PB-6). A refusal is kept as the answer of a query, as P5-B S4 does: it replaces the figures and outlasts failed
// reads. Only a successful read replaces it.
import type { UseQueryResult } from '@tanstack/react-query';

export type Refused = { refused: true };
const isRefused = (data: unknown): data is Refused => typeof data === 'object' && data !== null && (data as Refused).refused === true;

export async function readUnlessRefused<T>(read: () => Promise<T>): Promise<T | Refused> {
  try {
    return await read();
  } catch (error) {
    if ((error as { response?: { status?: number } } | null)?.response?.status === 403) return { refused: true };
    throw error;
  }
}

/** The query for a screen: refused, it has no figures and counts as failed. */
export function hideRefused<T>(query: UseQueryResult<T | Refused>) {
  const refused = isRefused(query.data);
  return { data: refused ? undefined : (query.data as T | undefined), refused, isError: query.isError || refused, isPending: query.isPending, isLoading: query.isLoading, isFetching: query.isFetching,
    error: query.error, dataUpdatedAt: query.dataUpdatedAt, refetch: query.refetch };
}
