/** @jest-environment jsdom */
// Order Pool is the canonical list sort: one header, one ordering rule.
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { SortHeader, nextSort, sortRows } from '../../../../modules/shared/src/ui/ListSort';

it('a sortable header is a button and shows the direction only when active', () => {
  const sort = jest.fn();
  const view = render(<SortHeader label="Age" active={false} dir="asc" onClick={sort} />);
  const header = screen.getByRole('button', { name: 'Age' });
  fireEvent.click(header);
  expect(sort).toHaveBeenCalled();
  view.rerender(<SortHeader label="Age" active dir="desc" onClick={sort} />);
  expect(header).toHaveTextContent('Age↓');
});

it('a new column starts ascending and the same column turns round', () => {
  expect(nextSort({ key: 'age', dir: 'desc' }, 'units')).toEqual({ key: 'units', dir: 'asc' });
  expect(nextSort({ key: 'units', dir: 'asc' }, 'units')).toEqual({ key: 'units', dir: 'desc' });
});

it('sorts the whole list, leaves unknown values last both ways and does not mutate', () => {
  const rows = [{ n: 2 }, { n: null }, { n: 10 }, { n: 1 }];
  expect(sortRows(rows, (r) => r.n, 'asc').map((r) => r.n)).toEqual([1, 2, 10, null]);
  expect(sortRows(rows, (r) => r.n, 'desc').map((r) => r.n)).toEqual([10, 2, 1, null]);
  expect(sortRows([{ s: 'b2' }, { s: 'B10' }, { s: '' }], (r) => r.s, 'asc').map((r) => r.s)).toEqual(['b2', 'B10', '']);
  expect(rows[0].n).toBe(2);
});
