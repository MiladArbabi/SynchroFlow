// modules/shared/src/ui/tableDensity.ts
//
// UX-COMPLIANCE-01 canonical table density, as measured from the Items ledger.
// A two-line row is 40px of content plus 3px padding and a hairline rule; on
// touch the content is 44px.
import { CARD_RADIUS } from './pageFrame.js';

export const TABLE_DENSITY = {
  fontSize: 12,
  secondarySize: 11,
  lineHeight: 1.35,
  contentHeight: 40,
  touchHeight: 44,
  cellPy: '3px',
  cellPx: '8px',
  headerPy: '2px',
  rule: '0.5px solid var(--rule)',
  panel: { border: '0.5px solid var(--rule)', borderRadius: CARD_RADIUS, bgcolor: 'var(--surface)' },
} as const;
