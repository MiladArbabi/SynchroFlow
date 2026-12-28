// modules/shared/src/ui/EntityDetailModal.tsx
//
// ENTITY DETAIL MODAL (shared shell)
// -----------------------------------
// Centered, large overlay for viewing/acting on a single entity (order,
// member, product) without navigating away from the current module.
//
// This is intentionally a SHELL ONLY — header chrome, sizing, loading/error
// states. Each consumer (Orders, Members, Products) supplies its own body
// content as children. No entity-specific logic belongs here.
//
// Precedent check (2026-06-28): no existing large centered-dialog pattern
// exists in this codebase — every prior <Dialog> usage found (ProblemCenter,
// MembersPage) was a small action-form dialog (maxWidth sm/xs). This is the
// first content-rich detail surface. Uses app surface/rule tokens rather
// than MUI's default Paper styling, to match the FT2 card shell convention
// (modules-ux-playbook.md) rather than inventing a second visual language.
//
// RULES (per modules-ux-playbook.md):
// - CSS variable tokens only, never hardcoded hex
// - borderRadius '14px' (FT2 card shell standard), not Dialog's MUI default
// - fontWeight max 500 for body/title text per playbook convention

import { useId, type ReactNode } from 'react';
import {
  Dialog,
  DialogContent,
  Box,
  Typography,
  CircularProgress,
  IconButton,
} from '@mui/material';
import { X } from 'lucide-react';

export interface EntityDetailModalProps {
  /** Drives both open state and remount-on-change — pass the entity id. */
  entityId: string | number | null;
  onClose: () => void;
  /** Primary header text, e.g. "Order #1048" */
  title: ReactNode;
  /** Optional header sub-line, e.g. status phrase or member role */
  subtitle?: ReactNode;
  /** Optional header-right content (status badges, etc.) — renders before the close button */
  headerActions?: ReactNode;
  /** True while any underlying query is loading */
  isLoading?: boolean;
  /** Non-null renders an error state instead of children */
  errorMessage?: string | null;
  /** Body content — each module supplies its own */
  children?: ReactNode;
  /**
   * FOOTER ACTIONS (2026-07-02)
   * ---------------------------
   * Optional fixed footer region, visually --bg-2 (matches header) to
   * frame the --surface-toned body per target design. Consumer supplies
   * its own CTA row — shell has zero entity-specific button logic, same
   * separation as the rest of this file. Omit for entities with no
   * footer actions; the region simply doesn't render.
   */
  footerActions?: ReactNode;
  /** Default 'lg' — override only with a specific reason */
  maxWidth?: 'md' | 'lg' | 'xl';
  /** Compact framing for short contextual history surfaces. */
  compact?: boolean;
  /** 'bottom' is a sheet across the foot of a phone, for one hand. Default: a centred window. */
  placement?: 'center' | 'bottom';
  /**
   * PARENT NAVIGATION (BATCH-DETAIL-HANDOFF-01)
   * --------------------------------------------
   * Optional generic back affordance for an entity reached from another
   * entity's detail (e.g. Order Detail opened from Batch Detail). Renders
   * "← {label}" above the title in the header's identity column. It only
   * calls onNavigate — never onClose — so returning to the parent and closing
   * the whole inspection flow stay separate. The consumer owns the label and
   * what "parent" means; the shell has no entity-specific knowledge.
   */
  parentNavigation?: {
    label: ReactNode;
    onNavigate: () => void;
  };
  /** OPS-UX-01: a request is pending, so Close, Back and Escape do nothing. */
  dismissDisabled?: boolean;
}

export function EntityDetailModal({
  entityId,
  onClose,
  title,
  subtitle,
  headerActions,
  isLoading,
  errorMessage,
  children,
  footerActions,
  maxWidth = 'lg',
  compact = false,
  placement = 'center',
  parentNavigation,
  dismissDisabled = false,
}: EntityDetailModalProps) {
  const titleId = useId();
  const open = entityId !== null;
  const sheet = placement === 'bottom';

  return (
    <Dialog
      open={open}
      onClose={() => { if (!dismissDisabled) onClose(); }}
      aria-labelledby={titleId}
      fullWidth
      maxWidth={maxWidth}
      sx={sheet ? { '& .MuiDialog-container': { alignItems: 'flex-end' } } : undefined}
      PaperProps={{
        sx: {
          bgcolor: 'var(--surface)',
          border: '1px solid var(--rule)',
          borderRadius: '14px',
          backgroundImage: 'none',
          maxHeight: compact ? '72vh' : undefined,
          ...(sheet && { m: 0, width: '100%', maxWidth: '100%', maxHeight: 'calc(100% - 48px)', borderWidth: '1px 0 0', borderRadius: '18px 18px 0 0' }),
        },
      }}
    >
      {/*
        HEADER — bg-3 per target design (2026-07-02): header/footer read
        as a slightly different tone framing the surface-toned body,
        matching the target mockup. Was uniformly --surface throughout.
        NOTE: originally used --bg-2, but --bg-2 and --surface share the
        identical hex value in dark mode (#1C2740 == #1C2740, confirmed
        live) — --bg-3 is the correct token, already established
        elsewhere for this exact "framing a surface card" purpose (see
        ModuleTabBar.tsx's active/inactive tab treatment, OrderDetailPage.tsx).
      */}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          px: compact ? 2 : 3,
          pt: compact ? 1.5 : 2.5,
          pb: compact ? 1 : 2,
          bgcolor: 'var(--bg-3)',
          borderBottom: '1px solid var(--rule)',
          ...(sheet && { alignItems: 'center', flexShrink: 0, pl: 2.5, pr: 1.5, pt: 1.5, pb: 0.5, bgcolor: 'transparent', borderBottom: 0 }),
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          {parentNavigation && (
            <Box
              component="button"
              type="button"
              onClick={parentNavigation.onNavigate}
              disabled={dismissDisabled}
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 0.5,
                minHeight: 32,
                mt: -0.75,
                mb: 0.25,
                p: 0,
                pr: 1,
                '@media (pointer: coarse), (max-width: 600px)': { minHeight: 44 },
                '&:disabled': { cursor: 'not-allowed', opacity: 0.55 },
                border: 'none',
                bgcolor: 'transparent',
                fontFamily: 'inherit',
                fontSize: 12,
                fontWeight: 500,
                color: 'var(--ink-3)',
                cursor: 'pointer',
                '&:hover:not(:disabled)': { color: 'var(--accent-text)' },
                '&:focus-visible': {
                  outline: '2px solid var(--accent)',
                  outlineOffset: '2px',
                  borderRadius: '4px',
                },
              }}
            >
              <Box component="span" aria-hidden="true">←</Box>
              {parentNavigation.label}
            </Box>
          )}
          <Typography
            id={titleId}
            sx={{ fontSize: 18, fontWeight: 500, color: 'var(--ink)', lineHeight: 1.2, ...(sheet && { fontSize: 22, overflowWrap: 'anywhere' }) }}
          >
            {title}
          </Typography>
          {subtitle && (
            <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-3)', mt: 0.375 }}>
              {subtitle}
            </Typography>
          )}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0, ml: 2 }}>
          {headerActions}
          <IconButton
            aria-label="Close"
            onClick={onClose}
            disabled={dismissDisabled}
            size="small"
            // WS-UX-01 S5 — touch target on coarse pointers; fine pointers keep 28px.
            sx={{ color: 'var(--ink-4)', '@media (pointer: coarse)': { width: 44, height: 44 }, ...(sheet && { width: 48, height: 48, color: 'var(--ink-2)' }) }}
          >
            <X size={18} />
          </IconButton>
        </Box>
      </Box>

      {/* BODY */}
      <DialogContent tabIndex={sheet ? 0 : undefined} sx={{ p: compact ? 2 : 3, ...(sheet && { px: 2.5, pt: 0.5, pb: footerActions ? 1.5 : 'max(24px, env(safe-area-inset-bottom, 0px))',
        '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '-2px' } }) }}>
        {isLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
            <CircularProgress size={28} sx={{ color: 'var(--accent-text)' }} />
          </Box>
        )}

        {!isLoading && errorMessage && (
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 1.5,
              px: 2,
              py: 1.25,
              bgcolor: 'var(--accent-ghost)',
              border: '1px solid var(--accent-border)',
              borderRadius: '10px',
            }}
          >
            <Typography sx={{ fontSize: 13, fontWeight: 300, color: 'var(--ink-2)' }}>
              {errorMessage}
            </Typography>
          </Box>
        )}

        {!isLoading && !errorMessage && children}
      </DialogContent>
      {/*
        FOOTER — bg-2, matching header, per target design (2026-07-02).
        Only renders when a consumer supplies footerActions — entities
        with no footer CTA (e.g. Members, if it never needs one) simply
        omit the prop and get no empty bar.
      */}
      {footerActions && (
        <Box
          sx={{
            px: compact ? 2 : 3,
            py: compact ? 1 : 2,
            bgcolor: 'var(--bg-3)',
            borderTop: '1px solid var(--rule)',
            ...(sheet && { flexShrink: 0, px: 2.5, pt: 1, pb: 'max(16px, env(safe-area-inset-bottom, 0px))', bgcolor: 'transparent', borderTop: 0 }),
          }}
        >
          {footerActions}
        </Box>
      )}
    </Dialog>
  );
}