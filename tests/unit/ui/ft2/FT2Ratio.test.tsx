import { screen } from '@testing-library/react';
import { renderWithTheme } from 'test-utils';
import { FT2Ratio } from '@lasyncro/ui-ft2';

// Current presentation: raw numerator, then the denominator with a
// presentational "/ " separator; values are never combined or computed.
const part = (c: HTMLElement, name: 'numerator' | 'denominator') =>
  c.querySelector(`[data-ft2-ratio-${name}]`);
const emptyState = (c: HTMLElement) => c.querySelector('[data-ft2-empty-state="true"]');

describe('FT2Ratio', () => {
  test('renders numerator and denominator when both present', () => {
    const { container } = renderWithTheme(<FT2Ratio numerator={5} denominator={10} />);
    expect(part(container, 'numerator')).toHaveTextContent(/^5$/);
    expect(part(container, 'denominator')).toHaveTextContent(/^\/ 10$/);
  });

  test('renders label when provided', () => {
    renderWithTheme(
      <FT2Ratio numerator={3} denominator={7} label="Coverage" />
    );
    expect(screen.getByText('Coverage')).toBeInTheDocument();
  });

  test('renders numerator when denominator is null', () => {
    renderWithTheme(<FT2Ratio numerator={5} denominator={null} />);
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.queryByText('null')).not.toBeInTheDocument();
  });

  test('renders denominator when numerator is null', () => {
    const { container } = renderWithTheme(<FT2Ratio numerator={null} denominator={10} />);
    expect(part(container, 'numerator')).toBeNull();
    expect(part(container, 'denominator')).toHaveTextContent(/^\/ 10$/);
  });

  test('renders empty state when both values are null', () => {
    const { container } = renderWithTheme(<FT2Ratio numerator={null} denominator={null} />);
    expect(emptyState(container)).toBeInTheDocument();
  });

  test('does not compute or infer a ratio', () => {
    const { container } = renderWithTheme(<FT2Ratio numerator={1} denominator={2} />);
    expect(part(container, 'numerator')).toHaveTextContent(/^1$/);
    expect(part(container, 'denominator')).toHaveTextContent(/^\/ 2$/);
    expect(container).not.toHaveTextContent(/50%|0\.5|:/);
  });

  test('is deterministic across renders', () => {
    const { container: a } = renderWithTheme(
      <FT2Ratio numerator={2} denominator={4} />
    );
    const { container: b } = renderWithTheme(
      <FT2Ratio numerator={2} denominator={4} />
    );
    expect(a.innerHTML).toEqual(b.innerHTML);
  });
});