// modules/shared/src/ui/ActionButton.tsx
//
// The canonical action button. Moved here from the Problem Center module
// (OPS-UX-01, 2026-12-26) so every module can follow the component rule;
// '@lasyncro/problem-center' still exports it.
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { Box } from '@mui/material';

export type ActionButtonProps = Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'aria-haspopup' | 'aria-expanded' | 'id'> & {
  tone: 'primary' | 'secondary' | 'destructive';
  /** 'adaptive' is 36px with a mouse on a wide screen, 44px otherwise. */
  size?: 'md' | 'lg' | 'adaptive';
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
  grow?: boolean;
  ref?: Ref<HTMLButtonElement>;
};

export function ActionButton({ ref, tone, size = 'md', disabled, onClick, children, grow, ...rest }: ActionButtonProps) {
  return (
    <Box
      component="button"
      type="button"
      ref={ref}
      disabled={disabled}
      onClick={onClick}
      {...rest}
      sx={{
        flex: grow ? 1 : undefined, height: size === 'lg' ? 44 : 36, px: 1.5, borderRadius: '6px',
        fontFamily: 'inherit', cursor: 'pointer', fontSize: size === 'lg' ? 15 : 13,
        fontWeight: tone === 'primary' ? 600 : 500, whiteSpace: 'nowrap',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 1,
        ...(size === 'adaptive' && { '@media (max-width: 1099.95px), (pointer: coarse)': { height: 44 } }),
        ...(tone === 'primary'
          ? { border: 'none', bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover:not(:disabled)': { bgcolor: 'var(--accent-hover)' } }
          : tone === 'destructive'
            ? { border: '1px solid var(--critical-border)', bgcolor: 'transparent', color: 'var(--critical-text)', '&:hover:not(:disabled)': { bgcolor: 'var(--critical-ghost)' } }
            : { border: '1px solid var(--rule-2)', bgcolor: 'transparent', color: 'var(--ink-2)', '&:hover:not(:disabled)': { bgcolor: 'var(--tile-hover)' } }),
        '&:disabled': { cursor: 'not-allowed', opacity: 0.55 },
        '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' },
      }}
    >
      {children}
    </Box>
  );
}
