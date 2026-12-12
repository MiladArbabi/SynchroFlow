import React from 'react';
import { renderWithTheme } from 'test-utils';
import { FT2TimeSeries } from '@lasyncro/ui-ft2';

// Current FT2TimeSeries contract: `points: { x, y }[] | null`. Values render in
// the provided order; a null `y` is an explicit gap ("—"), never interpolated;
// null or empty input renders the empty timeseries marker.
const points = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-ft2-timeseries-point]'));

describe('FT2TimeSeries', () => {
  test('renders points in provided order', () => {
    const { container } = renderWithTheme(
      <FT2TimeSeries points={[{ x: '2024-01-01', y: 1 }, { x: '2024-01-02', y: 2 }]} />
    );

    expect(points(container).map((p) => p.textContent)).toEqual(['1', '2']);
  });

  test('renders gaps when values are null (no interpolation)', () => {
    const { container } = renderWithTheme(
      <FT2TimeSeries
        points={[{ x: '2024-01-01', y: 1 }, { x: '2024-01-02', y: null }, { x: '2024-01-03', y: 3 }]}
      />
    );

    expect(points(container).map((p) => p.textContent)).toEqual(['1', '—', '3']);
  });

  test.each([[[]], [null]])('renders the empty marker for %p', (input) => {
    const { container } = renderWithTheme(<FT2TimeSeries points={input as any} />);

    expect(container.querySelector('[data-testid="ft2-timeseries-empty"]')).toBeInTheDocument();
    expect(points(container)).toHaveLength(0);
  });

  test('renders zero values explicitly', () => {
    const { container } = renderWithTheme(<FT2TimeSeries points={[{ x: '2024-01-01', y: 0 }]} />);

    expect(points(container).map((p) => p.textContent)).toEqual(['0']);
  });

  test('is deterministic across renders', () => {
    const props = { points: [{ x: '2024-01-01', y: 1 }, { x: '2024-01-02', y: 2 }] };

    const { container: a } = renderWithTheme(<FT2TimeSeries {...props} />);
    const { container: b } = renderWithTheme(<FT2TimeSeries {...props} />);

    expect(a.innerHTML).toEqual(b.innerHTML);
  });
});
