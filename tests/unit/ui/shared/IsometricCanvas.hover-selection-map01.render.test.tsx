/** MAP-01 — hover and selection: intent delay, persistent emphasis, and every way of putting a selection away. */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';

const zone = (location_code: string, x: number, y: number, over: Partial<WarehouseZone> & { rack_level?: number } = {}): WarehouseZone => ({
  location_code, type: 'bin', parent_location_code: null, barcode: null, active: true, children_count: 0,
  position_x: x, position_y: y, width: 1, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'storage',
  last_printed_at: null, warehouse_name: null, ...over } as WarehouseZone);
const zones = [zone('FLOOR', 0, 0, { type: 'warehouse', width: 12, depth: 12, zone_type: null }),
  zone('A', 1, 1, { rack_levels: 4 }), zone('A-L2', 0, 0, { parent_location_code: 'A', rack_level: 2, position_x: null, position_y: null }),
  zone('B', 5, 1), zone('BAD', 9, 1)];
const pulse = Object.fromEntries(zones.map(z => [z.location_code, { title: z.location_code, subtitle: 's', rows: [{ label: 'Available', value: '0' }] }]));
delete (pulse as Record<string, unknown>).FLOOR;

const draw = (onSelect = jest.fn()) => ({ onSelect, ...render(<IsometricCanvas zones={zones} enableHoverFocus showLegend={false}
  locationPulseByCode={pulse} problemByLocation={{ BAD: 1 }} onSelect={onSelect} />) });
type View = ReturnType<typeof draw>;
const box = (v: View, code: string) => v.container.querySelector(`[data-location-code="${code}"]`)!;
const opacity = (v: View, code: string) => box(v, code).getAttribute('opacity');
const card = (v: View) => v.queryByTestId('isometric-pulse-card');
const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });
const click = (el: Element) => { fireEvent.mouseDown(el, { clientX: 5, clientY: 5 }); fireEvent.click(el, { clientX: 5, clientY: 5 }); };

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('pointer hover emphasises at once, but the card and the dimming wait for intent', () => {
  const v = draw();
  fireEvent.mouseEnter(box(v, 'B'));
  wait(100);
  expect(card(v)).toBeNull();
  expect(opacity(v, 'A')).toBe('1');
  wait(100);
  expect(card(v)).not.toBeNull();
  expect(opacity(v, 'A')).toBe('0.55');
  fireEvent.mouseLeave(box(v, 'B'));
  expect(card(v)).toBeNull();
  expect(opacity(v, 'A')).toBe('1');
});

it('a pointer that only passes over shows nothing', () => {
  const v = draw();
  fireEvent.mouseEnter(box(v, 'B'));
  wait(60);
  fireEvent.mouseLeave(box(v, 'B'));
  wait(500);
  expect(card(v)).toBeNull();
});

it('keyboard focus needs no delay', () => {
  const v = draw();
  fireEvent.focus(v.getByRole('button', { name: 'Inspect location B' }));
  expect(card(v)).not.toBeNull();
});

it('selection keeps its emphasis, dims the unrelated, and never dims a problem location', () => {
  const v = draw();
  click(box(v, 'B'));
  wait(500);
  expect(card(v)!.getAttribute('data-pinned')).toBe('true');
  expect([opacity(v, 'B'), opacity(v, 'A'), opacity(v, 'BAD')]).toEqual(['1', '0.4', '1']); // P6-A: 0.55 before, when an outline also showed it.
});

it('a selected level keeps its rack at full strength', () => {
  const v = draw();
  click(v.getByRole('button', { name: 'Inspect level 2 · A-L2' }));
  expect(opacity(v, 'A')).toBe('1');
});

it.each([
  ['the floor', (v: View) => click(box(v, 'FLOOR'))],
  ['empty canvas', (v: View) => click(v.container.querySelector('svg')!)],
  ['Escape from anywhere', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
])('%s dismisses the selection and does not leave a hover card behind', (_way, dismiss) => {
  const v = draw();
  fireEvent.mouseEnter(box(v, 'B'));
  click(box(v, 'B'));
  dismiss(v);
  wait(500);
  expect(card(v)).toBeNull();
  expect(v.onSelect).toHaveBeenLastCalledWith(null);
  expect(opacity(v, 'A')).toBe('1');
});

it('dragging the floor keeps the selection; choosing another location moves it', () => {
  const v = draw();
  click(box(v, 'B'));
  fireEvent.mouseDown(box(v, 'FLOOR'), { clientX: 5, clientY: 5 });
  fireEvent.click(box(v, 'FLOOR'), { clientX: 60, clientY: 40 });
  expect(card(v)).not.toBeNull();
  click(box(v, 'A'));
  expect(v.onSelect).toHaveBeenLastCalledWith('A');
});
