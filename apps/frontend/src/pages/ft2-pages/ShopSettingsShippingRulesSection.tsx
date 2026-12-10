// SF-SHIP-S3-LABEL-INTELLIGENCE-001 (S3-2) — merchant shipping-label rules, set once.
//
// Each delivery service customers actually chose at checkout (from Shopify) is mapped once to what SynchroFlow
// does in Pack: buy that carrier service, let the carrier's own shipping rules decide (only when authorized here),
// or no label (pickup / local delivery). Operators never pick a service. Unmapped services are refused unless the
// owner explicitly lets the carrier's own rules handle them.
import { useEffect, useMemo, useState } from 'react';
import { Alert, Box, FormControl, MenuItem, Select, Switch, TextField, Typography } from '@mui/material';
import { Route as RouteIcon } from 'lucide-react';
import { axiosInstance } from 'api/axiosConfig';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useToast } from '../../contexts/ToastContext';
import { SaveButton, SectionLabel, SettingsCard } from './ShopSettingsShared';

type Action = 'service' | 'provider_rules' | 'no_label' | 'unmapped';
interface Mapping { match: { code?: string | null; title?: string | null; source?: string | null }; action: Exclude<Action, 'unmapped'>;
  carrier_code?: string | null; service_code?: string | null }
interface RulesResponse {
  configured: boolean;
  rules: { allow_provider_rules: boolean; unmapped_action: 'refuse' | 'provider_rules'; optimize: 'cheapest' | 'fastest'; mappings: Mapping[];
    preferred_provider?: string | null; shopify_shipping_confirmed?: boolean; transit_stall_hours?: number | null;
    collection_overdue_hours?: number | null;
    initial_movement_hours?: number | null };
  /** S4: the provider that buys new labels now, or why none can. */
  purchasing_authority?: { decision: 'authority'; carrierCode: string; basis: string } | { decision: 'refuse'; code: string; message: string };
  observed_services: Array<{ service_code: string | null; service_title: string | null; service_source: string | null; orders: number }>;
  active_carriers: string[];
}
type Row = { key: string; code: string | null; title: string | null; source: string | null; orders: number | null;
  action: Action; carrier_code: string; service_code: string };

const keyOf = (code: string | null | undefined, title: string | null | undefined) => `${(code ?? '').toLowerCase()}|${(title ?? '').toLowerCase()}`;

export function ShippingRulesSection() {
  const qc = useQueryClient();
  const { show } = useToast();
  const { data, isLoading } = useQuery<RulesResponse>({
    queryKey: ['wms-shipping-rules'],
    queryFn: async () => (await axiosInstance.get('/api/v1/wms/shipping-rules')).data,
  });
  const [rows, setRows] = useState<Row[]>([]);
  const [allowProviderRules, setAllowProviderRules] = useState(false);
  const [unmapped, setUnmapped] = useState<'refuse' | 'provider_rules'>('refuse');
  const [optimize, setOptimize] = useState<'cheapest' | 'fastest'>('cheapest');
  const [preferred, setPreferred] = useState<string>('');
  const [shopifyConfirmed, setShopifyConfirmed] = useState(false);
  const [transitThreshold, setTransitThreshold] = useState('');
  const [handoffThresholds, setHandoffThresholds] = useState({
    collection: '', movement: '',
  });
  // SF-SHIP-S4: optional write_orders permission, requested only when the merchant enables Shopify Shipping.
  const { data: perm } = useQuery<{ connected: boolean; granted: boolean | null; request_url: string | null }>({
    queryKey: ['wms-shopify-shipping-permission'], enabled: shopifyConfirmed,
    queryFn: async () => (await axiosInstance.get('/api/v1/wms/shopify-shipping/permission')).data });
  const [dirty, setDirty] = useState(false);
  const defaultCarrier = data?.active_carriers?.[0] ?? '';

  useEffect(() => {
    if (!data?.rules) return; // malformed or absent response: render nothing rather than crash Settings
    const byKey = new Map<string, Row>();
    for (const m of data.rules.mappings) {
      byKey.set(keyOf(m.match.code, m.match.title), { key: keyOf(m.match.code, m.match.title), code: m.match.code ?? null,
        title: m.match.title ?? null, source: m.match.source ?? null, orders: null, action: m.action,
        carrier_code: m.carrier_code ?? defaultCarrier, service_code: m.service_code ?? '' });
    }
    for (const o of data.observed_services) {
      const k = keyOf(o.service_code, o.service_title);
      const existing = byKey.get(k);
      if (existing) existing.orders = o.orders;
      else byKey.set(k, { key: k, code: o.service_code, title: o.service_title, source: o.service_source, orders: o.orders,
        action: 'unmapped', carrier_code: defaultCarrier, service_code: '' });
    }
    setRows([...byKey.values()]);
    setAllowProviderRules(data.rules.allow_provider_rules);
    setUnmapped(data.rules.unmapped_action);
    setOptimize(data.rules.optimize);
    setPreferred(data.rules.preferred_provider ?? '');
    setShopifyConfirmed(data.rules.shopify_shipping_confirmed === true);
    setTransitThreshold(data.rules.transit_stall_hours == null
      ? '' : String(data.rules.transit_stall_hours));
    setHandoffThresholds({
      collection: String(data.rules.collection_overdue_hours ?? ''),
      movement: String(data.rules.initial_movement_hours ?? ''),
    });
    setDirty(false);
  }, [data, defaultCarrier]);

  const invalid = useMemo(() => rows.some((r) => r.action === 'service' && (!r.service_code.trim() || !r.carrier_code))
    || rows.some((r) => r.action === 'provider_rules' && !allowProviderRules), [rows, allowProviderRules]);

  const transitHours = transitThreshold.trim();
  const invalidTransit = transitHours !== '' &&
    (!/^\d+$/.test(transitHours) ||
      Number(transitHours) < 1 ||
      Number(transitHours) > 8760);

  const invalidHandoff = Object.values(handoffThresholds).some(
    value => value.trim() !== '' &&
      (!/^\d+$/.test(value.trim()) ||
        Number(value) < 1 || Number(value) > 8760)
  );

  const { mutate: save, isPending: saving } = useMutation({
    mutationFn: async () => axiosInstance.put('/api/v1/wms/shipping-rules', {
      allow_provider_rules: allowProviderRules,
      unmapped_action: allowProviderRules ? unmapped : 'refuse',
      optimize,
      preferred_provider: preferred || null,
      shopify_shipping_confirmed: shopifyConfirmed,
      transit_stall_hours: transitHours === '' ? null : Number(transitHours),
      collection_overdue_hours: handoffThresholds.collection.trim() === ''
        ? null : Number(handoffThresholds.collection),
      initial_movement_hours: handoffThresholds.movement.trim() === ''
        ? null : Number(handoffThresholds.movement),
      mappings: rows.filter((r) => r.action !== 'unmapped').map((r) => ({
        match: { code: r.code, title: r.code ? null : r.title }, action: r.action,
        ...(r.action === 'service' ? { carrier_code: r.carrier_code, service_code: r.service_code.trim() } : {}),
      })),
    }),
    onSuccess: () => { show('Shipping-label rules saved', 'success'); qc.invalidateQueries({ queryKey: ['wms-shipping-rules'] }); },
    onError: (e: any) => show(e?.response?.data?.message ?? 'Could not save shipping-label rules', 'error'),
  });

  const update = (key: string, patch: Partial<Row>) => { setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r))); setDirty(true); };

  return (
    <SettingsCard icon={<RouteIcon size={16} />} title="Shipping-label rules"
      description="Map each delivery option your customers choose at checkout once. Pack then buys the matching label automatically — operators never pick a service.">
      <Box data-testid="shipping-rules-section" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {isLoading && <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>Loading…</Typography>}
        {!isLoading && rows.length === 0 && (
          <Alert severity="info" sx={{ fontSize: 12 }}>No delivery options seen on orders yet. They appear here as orders arrive from Shopify.</Alert>
        )}
        {rows.length > 0 && <SectionLabel>Customer delivery options</SectionLabel>}
        {rows.map((r) => (
          <Box key={r.key} data-testid="shipping-rule-row" sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            <Box sx={{ flex: '1 1 200px', minWidth: 0 }}>
              <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{r.title ?? r.code ?? 'Unnamed'}</Typography>
              <Typography sx={{ fontSize: 11, color: 'var(--ink-4)' }}>
                {[r.code && `code ${r.code}`, r.source && `via ${r.source}`, r.orders != null && `${r.orders} order${r.orders === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
              </Typography>
            </Box>
            <FormControl size="small" sx={{ width: 210 }}>
              <Select value={r.action} onChange={(e) => update(r.key, { action: e.target.value as Action })} sx={{ fontSize: 13 }}
                inputProps={{ 'data-testid': 'shipping-rule-action' }}>
                <MenuItem value="unmapped">Not set — refuse</MenuItem>
                <MenuItem value="service">Buy carrier service</MenuItem>
                <MenuItem value="provider_rules" disabled={!allowProviderRules}>Carrier’s own rules</MenuItem>
                <MenuItem value="no_label">No label (pickup / local)</MenuItem>
              </Select>
            </FormControl>
            {r.action === 'service' && (
              <>
                <FormControl size="small" sx={{ width: 130 }}>
                  <Select value={r.carrier_code} onChange={(e) => update(r.key, { carrier_code: String(e.target.value) })} sx={{ fontSize: 13 }}>
                    <MenuItem value="shopify_shipping">shopify_shipping</MenuItem>
                    {(data?.active_carriers ?? []).map((c) => <MenuItem key={c} value={c}>{c}</MenuItem>)}
                  </Select>
                </FormControl>
                <TextField size="small" placeholder="Carrier service code" value={r.service_code}
                  onChange={(e) => update(r.key, { service_code: e.target.value })}
                  inputProps={{ style: { fontSize: 13 }, 'data-testid': 'shipping-rule-service-code' }} sx={{ width: 200 }} />
              </>
            )}
          </Box>
        ))}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Switch size="small" checked={allowProviderRules}
            onChange={(e) => { setAllowProviderRules(e.target.checked); if (!e.target.checked) setUnmapped('refuse'); setDirty(true); }} />
          <Typography sx={{ fontSize: 13 }}>Allow the carrier’s own shipping rules (e.g. Sendcloud rules) to choose a service</Typography>
        </Box>
        {allowProviderRules && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography sx={{ fontSize: 13 }}>Delivery options without a rule:</Typography>
            <FormControl size="small" sx={{ width: 220 }}>
              <Select value={unmapped} onChange={(e) => { setUnmapped(e.target.value as 'refuse' | 'provider_rules'); setDirty(true); }} sx={{ fontSize: 13 }}>
                <MenuItem value="refuse">Refuse (no label)</MenuItem>
                <MenuItem value="provider_rules">Use the carrier’s own rules</MenuItem>
              </Select>
            </FormControl>
          </Box>
        )}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography sx={{ fontSize: 13 }}>Within the chosen service, prefer:</Typography>
          <FormControl size="small" sx={{ width: 160 }}>
            <Select value={optimize} onChange={(e) => { setOptimize(e.target.value as 'cheapest' | 'fastest'); setDirty(true); }} sx={{ fontSize: 13 }}>
              <MenuItem value="cheapest">Lowest cost</MenuItem>
              <MenuItem value="fastest">Fastest delivery</MenuItem>
            </Select>
          </FormControl>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography sx={{ fontSize: 13 }}>Buy labels with:</Typography>
          <FormControl size="small" sx={{ width: 220 }}>
            <Select value={preferred} displayEmpty onChange={(e) => { setPreferred(e.target.value as string); setDirty(true); }} sx={{ fontSize: 13 }}>
              <MenuItem value="">Automatic (the connected carrier)</MenuItem>
              <MenuItem value="shopify_shipping">Shopify Shipping</MenuItem>
              {(data?.active_carriers ?? []).map((c) => <MenuItem key={c} value={c}>{c}</MenuItem>)}
            </Select>
          </FormControl>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Switch size="small" checked={shopifyConfirmed} inputProps={{ 'aria-label': 'Shopify Shipping confirmed' }}
            onChange={(e) => { setShopifyConfirmed(e.target.checked); setDirty(true); }} />
          <Typography sx={{ fontSize: 13 }}>Shopify Shipping is set up for this store (terms accepted). Service codes use carrier:service.</Typography>
        </Box>
        {shopifyConfirmed && perm && perm.granted !== true && (
          <Alert severity="info" sx={{ fontSize: 12 }}>
            Shopify Shipping needs the “write orders” permission. Until it is granted, labels are bought with your connected carrier.
            {perm.request_url && <> <a href={perm.request_url} target="_blank" rel="noopener noreferrer">Grant permission in Shopify</a></>}
          </Alert>
        )}
        {data?.purchasing_authority?.decision === 'refuse' && !dirty && (
          <Alert severity="warning" sx={{ fontSize: 12 }}>{data.purchasing_authority.message}</Alert>
        )}
        {invalid && <Alert severity="warning" sx={{ fontSize: 12 }}>Every “Buy carrier service” rule needs a carrier and a service code.</Alert>}
        <SectionLabel>Shipment monitoring</SectionLabel>
        <TextField
          size="small"
          label="Transit inactivity (hours)"
          value={transitThreshold}
          error={invalidTransit}
          onChange={(e) => {
            setTransitThreshold(e.target.value);
            setDirty(true);
          }}
          inputProps={{ inputMode: 'numeric', 'aria-label': 'Transit inactivity threshold' }}
          helperText={invalidTransit
            ? 'Enter whole hours between 1 and 8760.'
            : 'Leave empty to disable inactivity alerts. Carrier-reported exceptions remain active.'}
          sx={{ maxWidth: 360 }}
        />
        {([
          ['collection', 'Overdue collection (hours)'],
          ['movement', 'No initial carrier update (hours)'],
        ] as const).map(([key, label]) => (
          <TextField
            key={key}
            size="small"
            label={label}
            value={handoffThresholds[key]}
            error={handoffThresholds[key].trim() !== '' &&
              (!/^\d+$/.test(handoffThresholds[key].trim()) ||
                Number(handoffThresholds[key]) < 1 ||
                Number(handoffThresholds[key]) > 8760)}
            onChange={(e) => {
              setHandoffThresholds(previous => ({
                ...previous, [key]: e.target.value,
              }));
              setDirty(true);
            }}
            inputProps={{ inputMode: 'numeric' }}
            helperText="Leave empty to disable."
            sx={{ maxWidth: 360 }}
          />
        ))}
        <SaveButton dirty={dirty && !invalid && !invalidTransit && !invalidHandoff}
          saving={saving} onSave={() => save()} />
      </Box>
    </SettingsCard>
  );
}
