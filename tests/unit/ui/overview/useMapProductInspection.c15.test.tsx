// UX-C15 — the map seam opens the canonical variant inspection and exposes thumbnails.
import { renderHook, act } from '@testing-library/react';
const mockInspect = jest.fn();
jest.mock('components/OpsConsole/useEntityInspection', () => ({
  useEntityInspection: () => ({ inspect: mockInspect, active: false, modal: 'MODAL' }),
}));
jest.mock('pages/products/useProductsCatalog', () => ({
  useProductsCatalog: () => ({ data: { variants: [
    { lasyncro_variant_id: 'v-1', image_url: 'https://cdn.example/1.png' }, { lasyncro_variant_id: 'v-2', image_url: null },
  ] } }),
}));
import { useMapProductInspection } from 'components/OpsConsole/useMapProductInspection';

it('opens the canonical variant inspection and lists only real thumbnails', () => {
  const { result } = renderHook(() => useMapProductInspection());
  expect(result.current.thumbnails).toEqual({ 'v-1': 'https://cdn.example/1.png' });
  expect(result.current.modal).toBe('MODAL');
  act(() => result.current.inspectVariant('v-2'));
  expect(mockInspect).toHaveBeenCalledWith({ type: 'variant', id: 'v-2' });
});
