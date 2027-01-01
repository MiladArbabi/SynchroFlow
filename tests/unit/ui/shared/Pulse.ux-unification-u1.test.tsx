/** @jest-environment jsdom */
// UX-UNIFICATION-01 U1: the shared Pulse container and its Ops Console row.
import '@testing-library/jest-dom';
import fs from 'fs';
import path from 'path';
import { fireEvent, render, screen } from '@testing-library/react';
import { MetricGrid } from '../../../../modules/shared/src/ui/MetricGrid';
import { PulseActionRow, PulseGroup, PulsePanel } from '../../../../modules/shared/src/ui/Pulse';

const source = (file: string) => fs.readFileSync(path.join(__dirname, '../../../../modules/shared/src/ui', file), 'utf8');

it('a setup or problem row is one control and opens its destination', () => {
  const open = jest.fn();
  render(<PulsePanel title="Shipping state"><PulseActionRow state="required" label="Connect a carrier" onClick={open} /></PulsePanel>);
  const row = screen.getByRole('button', { name: /required setup: connect a carrier/i });
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(row);
  expect(open).toHaveBeenCalledTimes(1);
});

it.each(['loading', 'unavailable'] as const)('%s is never clickable', (state) => {
  render(<PulseActionRow state={state} label="Carrier setup" onClick={jest.fn()} />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByRole('status')).toHaveAttribute('data-pulse-state', state);
});

it('without a destination a row is plain text with no chevron', () => {
  const { container } = render(<PulseActionRow state="optional" label="Connect a carrier" />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(container.querySelector('svg')).toBeNull();
});

it('nothing in the Pulse moves on hover', () => {
  for (const file of ['Pulse.tsx', 'MetricGrid.tsx']) expect(source(file)).not.toMatch(/transform:|translate/);
});

it('figures are static, neutral label and value pairs', () => {
  const { container } = render(<MetricGrid metrics={[{ label: 'Missing SKU', value: 3 }, { label: 'Products', value: 2 }]} />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(Array.from(container.querySelectorAll('dt'), (n) => n.textContent)).toEqual(['Missing SKU', 'Products']);
  expect(source('MetricGrid.tsx')).not.toMatch(/critical|warning|--good|hover/);
});

it('a group title is the way to the work and leaves the figures outside the button', () => {
  const open = jest.fn();
  render(<PulseGroup label="Suppliers" openLabel="View suppliers" onOpen={open} metrics={[{ label: 'Margin lost', value: 1 }]} />);
  const button = screen.getByRole('button', { name: 'View suppliers' });
  expect(button).not.toHaveTextContent('Margin lost');
  fireEvent.click(button);
  expect(open).toHaveBeenCalled();
});

// MUI reads width: 1 as 100%: a hidden label sized that way spans the page and makes it scroll.
it('the spoken prefix of an action row is one pixel, held inside its row', () => {
  render(<PulseActionRow state="required" label="Set shop timezone" onClick={() => {}} />);
  const row = screen.getByRole('button');
  const spoken = screen.getByText('Required setup:');
  expect(getComputedStyle(spoken).width).toBe('1px');
  expect(getComputedStyle(spoken).height).toBe('1px');
  expect(getComputedStyle(row).position).toBe('relative');
});
