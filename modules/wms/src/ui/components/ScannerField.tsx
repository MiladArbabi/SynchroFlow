// modules/wms/src/ui/components/ScannerField.tsx
//
// SF-SHIP-S2 — shared scanner field. Same visual language as the Operations Quick Scan input
// (accent icon tile · borderless input · live "Listening" pill), without a visible label:
// the accessible name comes from `ariaLabel`. Scanner-first: autofocus when enabled, Enter submits.
import { useEffect, useRef, type Ref } from 'react';
import { Box, CircularProgress, TextField, Typography } from '@mui/material';
import { ScanBarcode } from 'lucide-react';

export function ScannerField({
  value, onChange, onSubmit, placeholder, ariaLabel, disabled = false, loading = false, error = false,
  statusLabel, inputRef: externalRef, testId, allowEmptySubmit = false, autoFocus = true,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: (v: string) => void;
  placeholder: string;
  ariaLabel: string;
  disabled?: boolean;
  loading?: boolean;
  error?: boolean;
  /** Pill text; defaults to Listening / Working… / Hold / Paused. */
  statusLabel?: string;
  inputRef?: Ref<HTMLInputElement>;
  testId?: string;
  /** Use when the workflow gives explicit feedback for an empty scan. */
  allowEmptySubmit?: boolean;
  /** Off on phones, where focus would raise the keyboard over the camera. */
  autoFocus?: boolean;
}) {
  const localRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (disabled || !autoFocus) return;
    const t = setTimeout(() => localRef.current?.focus(), 50);
    return () => clearTimeout(t);
  }, [disabled, autoFocus]);
  const setRef = (el: HTMLInputElement | null) => {
    (localRef as { current: HTMLInputElement | null }).current = el;
    if (typeof externalRef === 'function') externalRef(el);
    else if (externalRef) (externalRef as { current: HTMLInputElement | null }).current = el;
  };
  return (
    <Box data-testid={testId} sx={scannerFrameSx({ error, disabled, loading })}>
      <ScannerIconTile error={error} loading={loading} />
      <TextField
        inputRef={setRef} fullWidth variant="standard" value={value} disabled={disabled} placeholder={placeholder}
        inputProps={{ 'aria-label': ariaLabel, autoCorrect: 'off', autoCapitalize: 'off', spellCheck: false }} autoComplete="off" InputProps={{ disableUnderline: true }}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault(); e.stopPropagation();
          const v = value.trim();
          if ((v || allowEmptySubmit) && !disabled) onSubmit(v);
        }}
        sx={{ minWidth: 0, '& .MuiInputBase-input': { fontSize: 16, color: 'var(--ink)', '&::placeholder': { color: 'var(--ink-4)', opacity: 1 } } }}
      />
      <ScannerStatusPill error={error} loading={loading} disabled={disabled} statusLabel={statusLabel} />
    </Box>
  );
}

// L2.8 UX-01 — the scanner chrome, shared so a unified scan/search combobox
// keeps the established scanner appearance without a second implementation.
export function scannerFrameSx({ error = false, disabled = false, loading = false }: { error?: boolean; disabled?: boolean; loading?: boolean }) {
  return {
    display: 'flex', alignItems: 'center', gap: 1, minHeight: 56, width: '100%', boxSizing: 'border-box' as const,
    pl: 1.25, pr: 1, bgcolor: 'var(--surface)', border: '1.5px solid',
    borderColor: error ? 'var(--critical-border)' : disabled ? 'var(--rule)' : 'var(--accent-border)',
    borderRadius: '12px', minWidth: 0, opacity: disabled && !loading ? 0.7 : 1,
    '&:focus-within': { borderColor: error ? 'var(--critical-ink)' : 'var(--accent)', boxShadow: '0 0 0 3px var(--accent-ghost)' },
  };
}

export function ScannerIconTile({ error = false, loading = false }: { error?: boolean; loading?: boolean }) {
  const tone = error ? 'critical' : 'accent';
  return (
    <Box sx={{ width: 36, height: 36, borderRadius: '9px', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
      bgcolor: `var(--${tone}-ghost)` }}>
      {loading ? <CircularProgress size={16} sx={{ color: 'var(--accent-text)' }} />
        : <ScanBarcode size={20} color={error ? 'var(--critical-ink)' : 'var(--accent)'} />}
    </Box>
  );
}

export function ScannerStatusPill({ error = false, loading = false, disabled = false, statusLabel }: {
  error?: boolean; loading?: boolean; disabled?: boolean; statusLabel?: string;
}) {
  const tone = error ? 'critical' : 'accent';
  const pill = statusLabel ?? (loading ? 'Working…' : error ? 'Hold' : disabled ? 'Paused' : 'Listening');
  const live = !error && !loading && !disabled;
  return (
    <Box aria-hidden sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexShrink: 0, borderRadius: '100px', px: { xs: 0.75, sm: 1.375 }, py: { xs: 0.75, sm: 0.5 },
      border: `1px solid var(--${tone}-border)` }}>
      <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: error ? 'var(--critical-ink)' : 'var(--accent)',
        ...(live && { '@keyframes sfListenPulse': { '0%,100%': { opacity: 1 }, '50%': { opacity: 0.35 } }, animation: 'sfListenPulse 1.6s ease-in-out infinite' }) }} />
      {/* Narrow screens: the pulsing dot alone, so the placeholder keeps its room. */}
      <Typography sx={{ display: { xs: 'none', sm: 'block' }, fontSize: 11.5, fontWeight: 500, color: error ? 'var(--critical-ink)' : 'var(--accent-text)' }}>{pill}</Typography>
    </Box>
  );
}
