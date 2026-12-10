import { useState } from 'react';
import { Box, Button, TextField, Typography } from '@mui/material';

/**
 * SF-SHIP-S3-LABEL-INTELLIGENCE-001 (S3-3) — asked ONLY when a package has no reliable weight or size.
 * The operator enters what the scale / tape measure shows; nothing is prefilled or assumed. Weight alone is enough
 * when the package size is known from its packaging; size is asked only when it is missing.
 */
export type MissingMeasurement =
  | { kind: 'packaging_tare' } | { kind: 'dimensions' }
  | { kind: 'packaging_unsuitable'; max_load_g: number; weight_g: number }
  | { kind: 'variant_weight'; lasyncro_variant_id: string; sku: string | null; title: string | null };

export interface ParcelMeasurementPromptProps {
  parcelSequence: number;
  missing: MissingMeasurement[];
  onSubmit: (m: { weight_g?: number; length_mm?: number; width_mm?: number; height_mm?: number }) => Promise<void>;
}

const positive = (v: string) => (v.trim() === '' ? null : Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : NaN);

export function ParcelMeasurementPrompt({ parcelSequence, missing, onSubmit }: ParcelMeasurementPromptProps) {
  // Weight is asked only when it cannot be calculated; size only when the packaging gives none (or does not fit).
  const needsWeight = missing.some((m) => m.kind === 'packaging_tare' || m.kind === 'variant_weight');
  const needsSize = missing.some((m) => m.kind === 'dimensions' || m.kind === 'packaging_unsuitable');
  const unsuitable = missing.find((m): m is Extract<MissingMeasurement, { kind: 'packaging_unsuitable' }> => m.kind === 'packaging_unsuitable');
  const [weight, setWeight] = useState('');
  const [l, setL] = useState(''); const [w, setW] = useState(''); const [h, setH] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unweighed = missing.filter((m): m is Extract<MissingMeasurement, { kind: 'variant_weight' }> => m.kind === 'variant_weight');

  const submit = async () => {
    const kg = positive(weight);
    const dims = [positive(l), positive(w), positive(h)];
    if ((needsWeight && (kg === null || Number.isNaN(kg))) || (kg !== null && Number.isNaN(kg))) {
      setError('Enter the package weight in kg.'); return;
    }
    if (needsSize && dims.some((d) => d === null || Number.isNaN(d))) { setError('Enter length, width and height in cm.'); return; }
    setBusy(true); setError(null);
    try {
      await onSubmit({
        ...(kg !== null ? { weight_g: Math.round(kg * 1000) } : {}),
        ...(needsSize ? { length_mm: Math.round(dims[0]! * 10), width_mm: Math.round(dims[1]! * 10), height_mm: Math.round(dims[2]! * 10) } : {}),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The measurement was not saved.');
    } finally { setBusy(false); }
  };

  return (
    <Box data-testid="parcel-measurement-prompt" sx={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography variant="body2" fontWeight={600}>
        Package {parcelSequence}: {needsWeight && needsSize ? 'weigh and measure it' : needsWeight ? 'weigh it' : 'measure it'}
      </Typography>
      {unsuitable && (
        <Typography variant="caption" sx={{ color: 'var(--ink-3)' }}>
          The contents weigh {(unsuitable.weight_g / 1000).toFixed(2)} kg — more than this packaging holds ({(unsuitable.max_load_g / 1000).toFixed(2)} kg). Measure the package you used.
        </Typography>
      )}
      {unweighed.length > 0 && (
        <Typography variant="caption" sx={{ color: 'var(--ink-3)' }}>
          No weight in Shopify for {unweighed.map((u) => u.sku ?? u.title ?? 'a product').join(', ')}. Adding it in Shopify avoids this step next time.
        </Typography>
      )}
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
        {needsWeight && (
          <TextField size="small" label="Weight (kg)" value={weight} onChange={(e) => setWeight(e.target.value)}
            inputProps={{ inputMode: 'decimal', 'data-testid': 'parcel-weight-kg' }} sx={{ width: 130 }} autoFocus />
        )}
        {needsSize && (['Length', 'Width', 'Height'] as const).map((name, i) => (
          <TextField key={name} size="small" label={`${name} (cm)`} value={[l, w, h][i]}
            onChange={(e) => [setL, setW, setH][i](e.target.value)}
            inputProps={{ inputMode: 'decimal', 'data-testid': `parcel-${name.toLowerCase()}-cm` }} sx={{ width: 110 }} />
        ))}
        <Button size="small" variant="contained" disabled={busy} onClick={() => void submit()} data-testid="parcel-measurement-save">
          Save and get label
        </Button>
      </Box>
      {error && <Typography variant="caption" sx={{ color: 'var(--error, #b91c1c)' }}>{error}</Typography>}
    </Box>
  );
}
