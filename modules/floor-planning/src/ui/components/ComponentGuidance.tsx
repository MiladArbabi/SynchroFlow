// modules/floor-planning/src/ui/components/ComponentGuidance.tsx
import { Box } from '@mui/material';
import { ArrowDownToLine, Boxes, ExternalLink, MoveHorizontal, Package, Rows3, ShieldAlert, TriangleAlert, Truck, Undo2 } from 'lucide-react';
import { SpotlightCoachMark } from '@lasyncro/shared/ui';
import { helpArticleUrl, type ComponentGuidance } from './floorPlanningComponents.js';

export const COMPONENT_ICONS: Record<string, typeof Package> = {
  pick: Rows3, aisle: MoveHorizontal, pack: Package, receive: ArrowDownToLine, ship: Truck,
  'problem-area': TriangleAlert, returns: Undo2, quarantine: ShieldAlert, materials: Boxes,
};

/** Whether setup needs the component, and where to read more. Help opens beside the editor, so drafts stay. */
export function GuidanceFooter({ status, helpArticle, label }: Pick<ComponentGuidance, 'status' | 'helpArticle'> & { label: string }) {
  const required = status === 'Required';
  return (
    <Box sx={{ mt: 0.75, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
      <Box component="span" sx={{ fontSize: 11, fontWeight: 600, px: 0.75, py: 0.125, borderRadius: '100px', border: '1px solid',
        borderColor: required ? 'var(--accent-border)' : 'var(--rule)', color: required ? 'var(--accent-text)' : 'var(--ink-3)' }}>{status}</Box>
      <Box component="a" href={helpArticleUrl(helpArticle)} target="_blank" rel="noopener noreferrer" aria-label={`Help: ${label} (opens in a new tab)`}
        sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontSize: 11, fontWeight: 500, color: 'var(--accent-text)', textDecoration: 'none',
          '&:hover': { textDecoration: 'underline' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } }}>
        Help <ExternalLink size={11} aria-hidden />
      </Box>
    </Box>
  );
}

/** Holds the existing coach mark and its footer in one card, at rest: a moving card would leave its footer behind. */
export const COACH_CARD_SX = {
  border: '1px solid var(--accent-border)', borderRadius: '8px', p: '10px 12px',
  background: 'linear-gradient(var(--accent-ghost), var(--accent-ghost)), var(--surface)', boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
  '& > div:first-of-type': { animation: 'none', border: 0, background: 'none', p: 0, position: 'static' },
  position: 'relative',
} as const;

/** 11.14: the shop's first stock location. Part of the inspector, so it covers neither the plan nor a field. */
export function FirstLocationSpotlight({ onDismiss }: { onDismiss: () => void }) {
  return (
    <Box data-testid="first-location-guidance" sx={{ ...COACH_CARD_SX, m: 1, mb: 0, boxShadow: 'none' }}>
      <SpotlightCoachMark isDismissed={false} onDismiss={onDismiss} floating
        title="Your first stock location"
        body="The name is on its label. Make the size match your real rack or shelf, and set how many shelves it has. Changes are saved as you go." />
    </Box>
  );
}
