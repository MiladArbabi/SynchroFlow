/** Release D, D6 — with nothing counted, the phone must not call stock healthy. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { DemandView } from '../src/intelligence/views/DemandView';

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

const show = (tracked: number) => render(<DemandView data={{ variants: [], summary: {
  total_variants_tracked: tracked, critical_reorder_count: 0, warning_reorder_count: 0, stockout_count: 0,
  avg_days_of_stock: null, total_inventory_value: 0,
} } as never} loading={false} error={null} onRetry={() => undefined} />);

it('says nothing is counted yet, with no healthy or all-clear claim', () => {
  show(0);
  expect(screen.getByText('No counted stock to monitor yet')).toBeTruthy();
  expect(screen.queryByText(/healthy|No reorder alerts/)).toBeNull();
});

it('keeps the healthy wording once stock is monitored', () => {
  show(3);
  expect(screen.getByText('3 SKUs monitored · all healthy')).toBeTruthy();
  expect(screen.getByText('No reorder alerts')).toBeTruthy();
});
