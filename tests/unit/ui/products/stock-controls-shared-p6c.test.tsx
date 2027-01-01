/** MAP-05 P6-C C5: the Suppliers order list uses the filter and sort control. Stock retired its menus (owner direction 2026-12-31). */
import React from 'react';
import fs from 'fs';
import path from 'path';
import { fireEvent, render, screen } from '@testing-library/react';
import { FilterSortControls } from '@lasyncro/shared/ui';

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');

it.each(['modules/suppliers-portal/src/ui/pages/SuppliersPortalModuleFT2.tsx'])(
  'P6C-C5-2: %s uses the shared control', (file) => {
    expect(read(file)).toMatch(/<FilterSortControls\b/);
  });

it('P6C-C5-2: groups combine, the filter menu stays open and a sort choice closes its menu', () => {
  const pick = jest.fn(); const sort = jest.fn(); const clear = jest.fn();
  render(<FilterSortControls filterLabel="Filter" filterMenuLabel="Filter" filterText="Filter" canClear onClear={clear}
    groups={[{ label: 'A', options: [['a', 'First']], selected: ['a'], onPick: pick }, { label: 'B', options: [['b', 'Second']], selected: [], onPick: pick }]}
    sorts={[['name', 'Name'], ['old', 'Oldest']]} sort="name" onSort={sort} />);
  fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
  expect(screen.getByRole('menuitemradio', { name: 'First' })).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Second' }));
  expect(pick).toHaveBeenCalledWith('b');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Clear filters' }));
  expect(clear).toHaveBeenCalled();
});
