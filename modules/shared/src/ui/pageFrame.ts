// modules/shared/src/ui/pageFrame.ts
//
// The one source for page framing (UX-COMPLIANCE-01). Outbound is the reference
// for gutters, card radius and surfaces. Import from
// '@lasyncro/shared/ui/pageFrame', not the barrel, so test stand-ins of the
// barrel cannot drop these values.
export const CARD_RADIUS = '14px';

/** Page padding: 40px gutters on desktop, 16px below `md`. */
export const PAGE_FRAME = { p: { xs: 2, md: '24px 40px' } } as const;

/** Put on an h1. One size on every page. */
export const PAGE_TITLE = { m: 0, fontSize: 26, fontWeight: 700, color: 'var(--ink)', lineHeight: 1.1, letterSpacing: '-0.02em' } as const;
