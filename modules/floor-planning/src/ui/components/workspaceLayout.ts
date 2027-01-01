// modules/floor-planning/src/ui/components/workspaceLayout.ts
// MAP-02 08.2: panel sizes. No space is kept for the inspector (MAP-05 P2-6b).
export const PALETTE_WIDTH = 176;
export const PALETTE_STRIP_WIDTH = 56;
export const INSPECTOR_WIDTH = 288;
export const PANEL_GAP = 12;
export const NARROW_WORKSPACE_QUERY = '(max-width: 1100px)';
export const PANEL_SX = { border: '1px solid var(--rule)', borderRadius: '10px', bgcolor: 'var(--bg)', boxShadow: '0 4px 16px rgba(0,0,0,0.12)' } as const;
