// modules/floor-planning/src/ui/components/MultiplyPanel.tsx
//
// MAP-02 M02 — the one way to copy locations: one copy or many. It stands beside
// the plan instead of over it, so the preview stays visible while values change.
import { useEffect, useId, useRef } from 'react';
import { Box, Button, TextField, Typography } from '@mui/material';
import { describeCodes, type MultiplyForm, type MultiplyPlan } from './multiplyPlan.js';

const FIELDS = [
  { field: 'rows', label: 'Rows', gap: false },
  { field: 'rowGap', label: 'Gap between rows (m)', gap: true },
  { field: 'columns', label: 'Columns', gap: false },
  { field: 'columnGap', label: 'Gap between columns (m)', gap: true },
] as const;

export function MultiplyPanel({ title, form, plan, codedPositions, saveError, pending, canSave, onChange, onConfirm, onCancel }: {
  title: string;
  form: MultiplyForm;
  plan: MultiplyPlan;
  /** Levels and positions with their own code inside the selection; they are not copied. */
  codedPositions: number;
  saveError: string | null;
  pending: boolean;
  canSave: boolean;
  onChange: (change: Partial<MultiplyForm>) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const firstField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    firstField.current?.focus();
    firstField.current?.select();
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, []);

  // A held key must not confirm, for example the Enter that opened this panel.
  const onFieldKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (!event.repeat) onConfirm();
  };
  const problem = saveError ?? plan.problem;
  const showsResult = plan.copies.length > 0;

  return (
    <Box role="dialog" aria-modal="false" aria-labelledby={titleId} data-testid="multiply-panel"
      onKeyDown={event => { if (event.key === 'Escape' && !pending) { event.stopPropagation(); onCancel(); } }}
      sx={{ p: 1.5, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1.25, bgcolor: 'var(--bg)' }}>
      <Typography id={titleId} component="h2" sx={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)', overflowWrap: 'anywhere' }}>{title}</Typography>
      {plan.named && (
        <TextField size="small" fullWidth label="New name" value={form.name} inputRef={firstField}
          onChange={event => onChange({ name: event.target.value.toUpperCase() })} onKeyDown={onFieldKeyDown}
          error={!!plan.errors.name} helperText={plan.errors.name}
          InputLabelProps={{ shrink: true }} inputProps={{ style: { fontFamily: 'monospace' } }} />
      )}
      <Box sx={{ display: 'grid', gridTemplateColumns: '76px minmax(0, 1fr)', columnGap: 1, rowGap: 1.5, alignItems: 'start' }}>
        {FIELDS.map(({ field, label, gap }) => (
          <TextField key={field} size="small" label={label} value={form[field]}
            inputRef={field === 'rows' && !plan.named ? firstField : undefined}
            onChange={event => onChange({ [field]: event.target.value })} onKeyDown={onFieldKeyDown}
            error={!!plan.errors[field]} helperText={plan.errors[field]}
            InputLabelProps={{ shrink: true }}
            inputProps={{ inputMode: gap ? 'decimal' : 'numeric', style: { fontFamily: 'monospace' } }} />
        ))}
      </Box>
      <Typography role="status" sx={{ fontSize: 11, color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>
        {showsResult && <>Creates <strong>{plan.total} new location{plan.total === 1 ? '' : 's'}</strong>{!plan.named && <> · {describeCodes(plan.copies)}</>}</>}
      </Typography>
      {codedPositions > 0 && (
        <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>
          Shelves and positions with their own code ({codedPositions}) are not copied.
        </Typography>
      )}
      {plan.guidance && <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>{plan.guidance}</Typography>}
      {problem && <Typography role="alert" sx={{ fontSize: 11, color: 'error.main' }}>{problem}</Typography>}
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
        <Button size="small" sx={{ textTransform: 'none' }} disabled={pending} onClick={onCancel}>Cancel</Button>
        <Button size="small" sx={{ textTransform: 'none' }} variant="contained" disabled={!canSave || !plan.ready || pending} onClick={onConfirm}>
          {pending ? 'Creating…' : plan.total ? `Create ${plan.total} ${plan.total === 1 ? 'copy' : 'copies'}` : 'Create copies'}
        </Button>
      </Box>
    </Box>
  );
}
