// MAP-05 P4 — the one place on the map that says a higher plan shows more: a line among the layer controls.
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { IsometricCanvas } from '../../../../modules/shared/src/ui/IsometricCanvas';

const zone = (code: string, type: string, x: number, extra = {}) => ({ location_code: code, type, parent_location_code: null, barcode: null, active: true, children_count: 0,
  position_x: x, position_y: 0, width: 1, depth: 1, orientation: 0, rack_levels: 1, zone_type: 'pick', last_printed_at: null, warehouse_name: null, ...extra });
const map = (legendOffer?: { label: string; plan: string; note: string; onOpen?: () => void }) => render(
  <IsometricCanvas zones={[zone('A-1', 'bin', 1)] as never} legend={[{ mark: 'stocked', label: 'Stock recorded', shown: true, onToggle: jest.fn() }]} legendOffer={legendOffer} />,
);

it('the owner opens the plans from the layer controls; it is not a layer that can be switched on', () => {
  const onOpen = jest.fn();
  map({ label: 'Live activity', plan: 'Growth', note: 'See plans', onOpen });
  const layers = screen.getByRole('group', { name: 'Show on map' });
  const offer = within(layers).getByRole('button', { name: /Live activity.*Growth/ });
  expect(offer).not.toHaveAttribute('aria-pressed');
  fireEvent.click(offer);
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it('someone who cannot change the plan reads it, without a control', () => {
  map({ label: 'Live activity', plan: 'Growth', note: 'Contact your shop owner to change the plan.' });
  expect(screen.getByText('Live activity')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Live activity/ })).toBeNull();
});

it('without an offer nothing is added', () => {
  map();
  expect(screen.queryByText('Live activity')).toBeNull();
});
