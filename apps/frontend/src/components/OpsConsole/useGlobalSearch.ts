import { useContext } from 'react';
import { useQuery } from '@tanstack/react-query';

import { axiosInstance } from '../../api/axiosConfig';
import { AuthContext } from '../../contexts/AuthContext';
import { useDebounce } from '../../hooks/useDebounce';
import { getSessionGeneration } from '../../utils/authStore';

export type GlobalSearchResult = {
  type: 'order' | 'variant' | 'batch' | 'location';
  id: string;
  label: string;
  secondary: string | null;
  meta: string | null;
  match: string;
};

/** MI-D27 — 'all' or one backend source (the existing `type` contract). */
export type GlobalSearchCategory = 'all' | GlobalSearchResult['type'];

/**
 * The single Global Search authority. The category is filtered at the backend
 * source, and the cache identity carries tenant, user, session generation and
 * category so no result can be served across any of them.
 */
export function useGlobalSearch(query: string, enabled: boolean, category: GlobalSearchCategory = 'all') {
  const debouncedQuery = useDebounce(query, 175);
  const trimmedQuery = debouncedQuery.trim();
  const user = useContext(AuthContext)?.user ?? null;
  const shopId = user?.shop_id ?? null;
  const userId = user?.id ?? null;

  const result = useQuery<{ results: GlobalSearchResult[] }>({
    queryKey: ['global-search', shopId, userId, getSessionGeneration(), category, trimmedQuery],
    queryFn: async () => {
      const { data } = await axiosInstance.get('/api/v1/search', {
        params: category === 'all' ? { q: trimmedQuery } : { q: trimmedQuery, type: category },
      });
      return data;
    },
    enabled: enabled && shopId != null && userId != null && trimmedQuery.length >= 2,
  });
  // C01–C03: while the typed query is still debouncing, the cached result
  // belongs to the previous text. Never show it (or "No results") as if it
  // answered the current query.
  if (trimmedQuery !== query.trim()) return { ...result, data: undefined, isLoading: true };
  return result;
}
