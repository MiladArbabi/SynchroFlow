// apps/frontend/src/pages/ft2-pages/ShopSettingsShared.tsx
//
// Shared primitives for all ShopSettings sub-pages.
// SettingsCard · SectionLabel · SaveButton

import { createContext, useContext, useEffect, useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Box, Typography, Button } from '@mui/material';
import { useAppTheme } from '../../hooks/useAppTheme';

export function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <Typography sx={{
      fontSize: 11, fontWeight: 600, color: 'var(--ink-3)',
      textTransform: 'uppercase', letterSpacing: '0.08em', mb: 0.75,
    }}>
      {children}
    </Typography>
  );
}

/** Inside a SettingsGroup every SettingsCard is a disclosure of that group; one is open at a time. */
const GroupContext = createContext<{ open: string | null; setOpen: (title: string | null) => void } | null>(null);

/** A titled column of settings (MAP-05 P6-B). On a wide screen it scrolls inside itself, on a narrow one with the page. */
export function SettingsGroup({ title, description, defaultOpen = null, notice, children }: {
  title: string; description: string; defaultOpen?: string | null; notice?: React.ReactNode; children: React.ReactNode;
}) {
  const [open, setOpen] = useState<string | null>(defaultOpen);
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} sx={{ minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 1.25 }}>
      <Box>
        <Typography id={id} component="h2" sx={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)', lineHeight: 1.3 }}>{title}</Typography>
        <Typography sx={{ fontSize: 12, color: 'var(--ink-3)', mt: '2px' }}>{description}</Typography>
      </Box>
      <Box sx={{ minHeight: 0, display: 'flex', flexDirection: 'column', gap: 1, overflowY: { lg: 'auto' }, '& > *': { flexShrink: 0 } }}>
        <GroupContext.Provider value={{ open, setOpen }}>{children}</GroupContext.Provider>
        {notice}
      </Box>
    </Box>
  );
}

function SettingsDisclosure({ icon, title, description, status, attentionLabel, children }: Omit<SettingsCardProps, 'onHeaderClick' | 'headerActionLabel'>) {
  const group = useContext(GroupContext)!;
  const id = useId();
  const open = group.open === title;
  const { setOpen } = group;
  // What stops work opens by itself, once; closing it stays possible.
  useEffect(() => { if (attentionLabel) setOpen(title); }, [attentionLabel, setOpen, title]);
  return (
    <Box sx={{ bgcolor: 'var(--surface)', border: '1px solid var(--rule)', borderRadius: '8px' }}>
      <Typography component="h3" aria-label={title} sx={{ m: 0 }}>
        <Box component="button" type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(open ? null : title)}
          sx={{ width: '100%', minHeight: 48, px: 2, py: 1, display: 'flex', alignItems: 'center', gap: 1.25, border: 0, borderRadius: '8px', bgcolor: 'transparent', color: 'var(--ink)', font: 'inherit', textAlign: 'left', cursor: 'pointer',
            '&:hover': { bgcolor: 'var(--bg-2)' }, '&:focus-visible': { outline: '2px solid var(--ink)', outlineOffset: -3 } }}>
          <Box component="span" aria-hidden sx={{ display: 'flex', color: 'var(--ink-3)', flexShrink: 0 }}>{icon}</Box>
          <Box component="span" sx={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 600, lineHeight: 1.3 }}>{title}</Box>
          {(attentionLabel ?? status) && <Box component="span" sx={{ fontSize: 12, fontWeight: attentionLabel ? 600 : 400, textAlign: 'right', color: attentionLabel ? 'error.main' : 'var(--ink-3)' }}>{attentionLabel ?? status}</Box>}
          <Box component="span" aria-hidden sx={{ display: 'flex', color: 'var(--ink-3)', flexShrink: 0, transform: open ? 'rotate(180deg)' : 'none' }}><ChevronDown size={16} /></Box>
        </Box>
      </Typography>
      {/* Stays mounted, so what was typed survives closing. */}
      <Box id={id} hidden={!open} sx={{ px: 2, pb: 2, borderTop: '1px solid var(--rule)', pt: 1.25 }}>
        <Typography sx={{ fontSize: 12, color: 'var(--ink-3)', mb: 1.5 }}>{description}</Typography>
        {children}
      </Box>
    </Box>
  );
}

interface SettingsCardProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  children: React.ReactNode;
  onHeaderClick?: () => void;
  headerActionLabel?: string;
  attentionLabel?: string;
  /** In a SettingsGroup: what is set, readable while the item is closed. */
  status?: string;
}

export function SettingsCard(props: SettingsCardProps) {
  return useContext(GroupContext) ? <SettingsDisclosure {...props} /> : <PlainSettingsCard {...props} />;
}

function PlainSettingsCard({
  icon,
  title,
  description,
  children,
  onHeaderClick,
  headerActionLabel,
  attentionLabel,
}: SettingsCardProps) {
  const pal = useAppTheme();
  const headerContent = (
    <>
      <Box sx={{ color: 'var(--ink-3)', flexShrink: 0 }}>{icon}</Box>
      <Box sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
          <Typography sx={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)', lineHeight: 1.3 }}>
            {title}
          </Typography>
          {attentionLabel && (
            <Box
              role="status"
              aria-label={attentionLabel}
              sx={{
                width: 8,
                height: 8,
                flexShrink: 0,
                borderRadius: '50%',
                bgcolor: 'var(--critical, #c33)',
              }}
            />
          )}
        </Box>
        <Typography sx={{ fontSize: 12, color: 'var(--ink-3)', mt: '1px' }}>
          {description}
        </Typography>
      </Box>
    </>
  );
  return (
    <Box sx={{
      background: pal.surface,
      border: `0.5px solid ${pal.rule}`,
      borderRadius: '8px',
      overflow: 'hidden',
    }}>
      {onHeaderClick ? (
        <Box
          component="button"
          type="button"
          aria-label={headerActionLabel ?? `Open ${title}`}
          onClick={onHeaderClick}
          sx={{
        px: 2.5, py: 1.75,
        borderBottom: `0.5px solid ${pal.rule}`,
        display: 'flex', alignItems: 'center', gap: 1.25,
            width: '100%',
            textAlign: 'left',
            border: 0,
            borderTop: 0,
            borderLeft: 0,
            borderRight: 0,
            bgcolor: 'transparent',
            font: 'inherit',
            cursor: 'pointer',
            '&:hover': { bgcolor: 'var(--bg-2)' },
            '&:focus-visible': { outline: '2px solid var(--ink)', outlineOffset: -3 },
          }}
        >
          {headerContent}
        </Box>
      ) : (
        <Box sx={{
          px: 2.5, py: 1.75,
          borderBottom: `0.5px solid ${pal.rule}`,
          display: 'flex', alignItems: 'center', gap: 1.25,
        }}>
          {headerContent}
        </Box>
      )}
      <Box sx={{ px: 2.5, py: 2 }}>
        {children}
      </Box>
    </Box>
  );
}

export function SaveButton({
  dirty,
  saving,
  onSave,
}: {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
}) {
  if (!dirty) return null;
  return (
    <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 1.5 }}>
      <Button
        size="small" variant="contained" onClick={onSave} disabled={saving}
        sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88 }, fontSize: 12 }}
      >
        {saving ? 'Saving…' : 'Save'}
      </Button>
    </Box>
  );
}

export function SettingsPageWrapper({ children }: { children: React.ReactNode }) {
  return (
    <Box sx={{ bgcolor: 'var(--bg)', minHeight: '100%', p: 2.5 }}>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 640 }}>
        {children}
      </Box>
    </Box>
  );
}

// Inline confirm — replaces window.confirm() across Settings pages.
// Renders inline below the trigger, not a modal — matches the
// Collapse-based confirm pattern used for bulk backfill (Outbound).
function InlineConfirm({
  open,
  message,
  onConfirm,
  onCancel,
  confirmLabel = 'Confirm',
  destructive = false,
}: {
  open: boolean;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
  confirmLabel?: string;
  destructive?: boolean;
}) {
  if (!open) return null;
  return (
    <Box sx={{ p: 1.25, bgcolor: 'var(--bg-2)', border: '0.5px solid var(--rule)', borderRadius: '6px', mt: 1 }}>
      <Typography sx={{ fontSize: 12, color: 'var(--ink)', mb: 1 }}>{message}</Typography>
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Box
          onClick={onConfirm}
          sx={{
            px: 1.25, py: 0.5, fontSize: 11, fontWeight: 600, border: 'none', borderRadius: '6px', cursor: 'pointer',
            bgcolor: destructive ? 'error.main' : 'var(--accent)',
            color: destructive ? 'error.contrastText' : 'var(--accent-ink)',
          }}
        >
          {confirmLabel}
        </Box>
        <Box onClick={onCancel} sx={{ px: 1.25, py: 0.5, fontSize: 11, color: 'var(--ink-3)', border: '0.5px solid var(--rule)', borderRadius: '6px', cursor: 'pointer' }}>
          Cancel
        </Box>
      </Box>
    </Box>
  );
}

export { InlineConfirm };


export const destructiveOutlineSx = {
  borderRadius: '6px', fontSize: 12, fontWeight: 600, textTransform: 'none', minHeight: 40,
  width: { xs: '100%', sm: 'auto' }, color: 'error.main', borderColor: 'error.main',
  '&:focus-visible': { outline: '2px solid var(--ink)', outlineOffset: 3 },
};
