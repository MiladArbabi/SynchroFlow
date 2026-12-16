// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C12 — compact suggestions while typing.
import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ProductSearchField } from '@lasyncro/shared/ui';

const SUGGESTIONS = [
  { variantId: 'v1', title: 'Blue Mug', detail: 'Large · SKU MUG-L', locations: 2, onHand: 8 },
  { variantId: 'v2', title: 'Blue Mug', detail: 'Small · SKU MUG-S', locations: 1, onHand: 0 },
];
function Harness({ onSelect }: { onSelect: (id: string) => void }) {
  const [q, setQ] = useState('');
  return <ProductSearchField value={q} onChange={setQ} suggestions={q.trim().length >= 2 ? SUGGESTIONS : []} onSelectSuggestion={onSelect} />;
}
const box = () => screen.getByRole('combobox', { name: 'Find product' });

it('shows no suggestions below two characters', () => {
  render(<Harness onSelect={jest.fn()} />);
  fireEvent.change(box(), { target: { value: 'm' } });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(box()).toHaveAttribute('aria-expanded', 'false');
});

it('lists compact variant suggestions with location count and total', () => {
  render(<Harness onSelect={jest.fn()} />);
  fireEvent.change(box(), { target: { value: 'mug' } });
  const options = screen.getAllByRole('option');
  expect(options).toHaveLength(2);
  expect(options[0]).toHaveTextContent('Blue Mug');
  expect(options[0]).toHaveTextContent('Large · SKU MUG-L');
  expect(options[0]).toHaveTextContent('2 locations · 8 on hand');
  expect(box()).toHaveAttribute('aria-expanded', 'true');
});

it('keyboard: ArrowDown + Enter selects the exact variant; the query is kept', () => {
  const onSelect = jest.fn();
  render(<Harness onSelect={onSelect} />);
  fireEvent.change(box(), { target: { value: 'mug' } });
  fireEvent.keyDown(box(), { key: 'ArrowDown' });
  fireEvent.keyDown(box(), { key: 'ArrowDown' });
  expect(box()).toHaveAttribute('aria-activedescendant', expect.stringContaining('v2'));
  fireEvent.keyDown(box(), { key: 'Enter' });
  expect(onSelect).toHaveBeenCalledWith('v2');
  expect(box()).toHaveValue('mug');
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('click selects; Escape closes suggestions without clearing', () => {
  const onSelect = jest.fn();
  render(<Harness onSelect={onSelect} />);
  fireEvent.change(box(), { target: { value: 'mug' } });
  fireEvent.keyDown(box(), { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(box()).toHaveValue('mug');
  fireEvent.change(box(), { target: { value: 'mug ' } });
  fireEvent.mouseDown(screen.getAllByRole('option')[0]);
  expect(onSelect).toHaveBeenCalledWith('v1');
});
