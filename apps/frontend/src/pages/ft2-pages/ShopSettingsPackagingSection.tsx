// SF-SHIP-S3-LABEL-INTELLIGENCE-001 (C02) — merchant packaging and the optional default.
//
// New packages start with the default packaging; Pack can still change it per package. Tare and size let labels be
// bought without weighing; max load guards against using a too-small box's size. Nothing here is assumed: empty
// fields stay unknown, and Pack asks for a measurement only when it cannot calculate one.
import { useState } from 'react';
import { Alert, Box, Button, Radio, TextField, Typography } from '@mui/material';
import { Package } from 'lucide-react';
import { axiosInstance } from 'api/axiosConfig';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useToast } from '../../contexts/ToastContext';
import { SectionLabel, SettingsCard } from './ShopSettingsShared';

interface Profile { id: string; name: string; packaging_type: string; length_mm: number | null; width_mm: number | null; height_mm: number | null;
  tare_weight_g: number | null; max_load_g: number | null; active: boolean; is_default: boolean }

const cm = (mm: number | null) => (mm == null ? null : mm / 10);
const describe = (p: Profile) => [
  p.length_mm != null ? `${cm(p.length_mm)}×${cm(p.width_mm)}×${cm(p.height_mm)} cm` : 'size not set',
  p.tare_weight_g != null ? `${p.tare_weight_g} g empty` : 'empty weight not set',
  p.max_load_g != null ? `holds up to ${p.max_load_g / 1000} kg` : null,
].filter(Boolean).join(' · ');
const numOrNull = (v: string, factor: number) => (v.trim() === '' ? null : Math.round(Number(v) * factor));

export function PackagingSection() {
  const qc = useQueryClient();
  const { show } = useToast();
  const { data } = useQuery<Profile[]>({ queryKey: ['wms-packaging-profiles'],
    queryFn: async () => ((await axiosInstance.get('/api/v1/wms/packaging-profiles')).data.profiles ?? []).filter((p: Profile) => p.active) });
  const [form, setForm] = useState({ name: '', l: '', w: '', h: '', tare: '', max: '' });
  const refresh = () => qc.invalidateQueries({ queryKey: ['wms-packaging-profiles'] });
  const setDefault = useMutation({
    mutationFn: async (p: { id: string; on: boolean }) => axiosInstance.patch(`/api/v1/wms/packaging-profiles/${p.id}`, { is_default: p.on }),
    onSuccess: refresh, onError: (e: any) => show(e?.response?.data?.message ?? 'Could not change the default packaging', 'error'),
  });
  const create = useMutation({
    mutationFn: async () => axiosInstance.post('/api/v1/wms/packaging-profiles', {
      name: form.name.trim(), packaging_type: 'box',
      length_mm: numOrNull(form.l, 10), width_mm: numOrNull(form.w, 10), height_mm: numOrNull(form.h, 10),
      tare_weight_g: numOrNull(form.tare, 1), max_load_g: numOrNull(form.max, 1000),
    }),
    onSuccess: () => { setForm({ name: '', l: '', w: '', h: '', tare: '', max: '' }); show('Packaging added', 'success'); refresh(); },
    onError: (e: any) => show(e?.response?.data?.message ?? 'Could not add packaging', 'error'),
  });
  const dimsPartial = [form.l, form.w, form.h].some((v) => v.trim() !== '') && [form.l, form.w, form.h].some((v) => v.trim() === '');
  const field = (key: keyof typeof form, label: string, width = 96) => (
    <TextField size="small" label={label} value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
      inputProps={{ inputMode: key === 'name' ? 'text' : 'decimal', 'data-testid': `packaging-${key}` }} sx={{ width }} />
  );
  const profiles = data ?? [];
  const hasDefault = profiles.some((p) => p.is_default);

  return (
    <SettingsCard icon={<Package size={16} />} title="Packaging"
      description="The boxes and mailers you pack in. New packages start with the default; packers can still change it per package.">
      <Box data-testid="packaging-section" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {profiles.length === 0 && <Alert severity="info" sx={{ fontSize: 12 }}>No packaging yet. Add the box you use most and make it the default.</Alert>}
        {profiles.map((p) => (
          <Box key={p.id} data-testid="packaging-row" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Radio size="small" checked={p.is_default} inputProps={{ 'aria-label': `Default packaging: ${p.name}` }}
              onChange={() => setDefault.mutate({ id: p.id, on: true })} />
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{p.name}{p.is_default ? ' · default' : ''}</Typography>
              <Typography sx={{ fontSize: 11, color: 'var(--ink-4)' }}>{describe(p)}</Typography>
            </Box>
          </Box>
        ))}
        {hasDefault && (
          <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => {
            const d = profiles.find((p) => p.is_default); if (d) setDefault.mutate({ id: d.id, on: false });
          }}>No default packaging</Button>
        )}
        <SectionLabel>Add packaging</SectionLabel>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
          {field('name', 'Name', 160)}{field('l', 'Length (cm)')}{field('w', 'Width (cm)')}{field('h', 'Height (cm)')}
          {field('tare', 'Empty weight (g)', 130)}{field('max', 'Holds up to (kg)', 130)}
          <Button size="small" variant="contained" disabled={!form.name.trim() || dimsPartial || create.isPending}
            onClick={() => create.mutate()} data-testid="packaging-add">Add</Button>
        </Box>
        {dimsPartial && <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>Enter all three sides, or none.</Typography>}
      </Box>
    </SettingsCard>
  );
}
