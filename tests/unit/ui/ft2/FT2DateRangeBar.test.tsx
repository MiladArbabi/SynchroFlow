import React from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { renderWithTheme } from 'test-utils';
import { FT2DateRangeBar } from '@lasyncro/ui-ft2';

import type { FT2DateRange } from '@lasyncro/ui-ft2';

/**
 * Current FT2DateRangeBar contract: an always-visible preset button group
 * (no expand/collapse menu). Preset selection is preset-only authority
 * ({ preset, from: null, to: null } — concrete dates are resolved by the
 * backend); Custom emits nothing until a valid range is applied.
 */
const BASE_RANGE: FT2DateRange = {
  preset: 'past_7_days',
  from: null,
  to: null,
};

const PRESET_LABELS = ['Today', 'This week', 'Past 7 days', 'This month', 'Past 30 days', 'Custom…'];

describe('FT2DateRangeBar — behavior contract', () => {
  it('renders every supported preset with the active one pressed', () => {
    renderWithTheme(<FT2DateRangeBar value={BASE_RANGE} onChange={jest.fn()} />);

    for (const label of PRESET_LABELS) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Past 7 days' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Today' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('does not emit onChange on mount', () => {
    const onChange = jest.fn();
    renderWithTheme(<FT2DateRangeBar value={BASE_RANGE} onChange={onChange} />);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('emits exactly one preset-only FT2DateRange on preset selection', async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    renderWithTheme(<FT2DateRangeBar value={BASE_RANGE} onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'Today' }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ preset: 'today', from: null, to: null });
  });

  it('does not emit onChange when selecting custom range (until confirmed)', async () => {
    const user = userEvent.setup();
    const onChange = jest.fn();
    renderWithTheme(<FT2DateRangeBar value={BASE_RANGE} onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'Custom…' }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });
});
