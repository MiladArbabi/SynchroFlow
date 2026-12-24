/* eslint-disable @typescript-eslint/no-unused-vars */
// apps/frontend/src/pages/ft2-pages/MemberDetailPage.tsx
//
// MEMBER DETAIL PAGE — /team/:userId
// -----------------------------------
// Owner/admin: full view — identity, cost & shift, schedule, performance, activity, notes.
// Operator (own record only): identity + performance + schedule. No cost, no notes.

import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Box, Typography, Skeleton, Chip, TextField, Alert,
  Switch, FormControlLabel, Button, FormControl, InputLabel, Select, MenuItem,
} from '@mui/material';
import { useTheme, alpha } from '@mui/material/styles';
import { ArrowLeft, Clock, Package, CheckCircle } from 'lucide-react';
import { useAppTheme } from '../../hooks/useAppTheme';
import { useAuth } from 'contexts/AuthContext';
import { useEntitlements } from '../../contexts/EntitlementsContext';
import { useExchangeRates } from '../../hooks/useExchangeRates';
import { formatCurrencyCompact, EntityDetailModal } from '@lasyncro/shared/ui';
import { axiosInstance } from '../../api/axiosConfig';
import { getSessionGeneration } from '../../utils/authStore';
import {
  useMemberDetail,
  usePatchMemberDetail,
  useMemberSchedule,
  usePutMemberSchedule,
  type MemberRole,
  type MemberDetailResponse,
} from '../members/useMembers';

// ─── HELPERS ──────────────────────────────────────────────────

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ACTIVITY_LABELS: Record<string, string> = {
  'receive_inspect': 'Inspected received items',
  'receive_reconcile_finalize': 'Reconciled receiving',
  'receive_close': 'Closed receiving',
  'stow_claim': 'Claimed putaway',
  'stow_assign': 'Assigned putaway',
  'stow_exception': 'Reported putaway exception',
  'stow_confirm': 'Confirmed putaway',
  'stow_reconcile': 'Reconciled putaway',
  'pick_claim': 'Claimed picking',
  'pick_scan': 'Scanned pick',
  'pick_complete': 'Completed picking',
  'pack_scan': 'Scanned pack',
  'pack_complete': 'Completed packing',
  'ship_confirm': 'Confirmed shipment',
  'exception_report': 'Reported exception',
  'return_job_create': 'Created return',
  'return_job_claim': 'Claimed return',
  'return_line_process': 'Processed return',
  'return_job_complete': 'Completed return',
  'return_decision_set': 'Made return decision',
  'recount_create': 'Created inventory count',
  'recount_claim': 'Claimed inventory count',
  'recount_close': 'Closed inventory count',
  'recount_line_review': 'Reviewed inventory count',
  'recount_shopify_check': 'Compared a counted quantity with Shopify',
  'recount_commit': 'Committed inventory count',
};

function isSyntheticInternalEmail(email?: string | null): boolean {
  return typeof email === 'string'
    && /^shopify-install\+[^@]+@lasyncro\.internal$/i.test(email);
}

function fmtName(first: string | null, last: string | null, email?: string | null, role?: MemberRole): string {
  const legitimateEmail = email && !isSyntheticInternalEmail(email) ? email : '';
  return [first, last].filter(Boolean).join(' ').trim()
    || legitimateEmail
    || (role === 'owner' ? 'Store Owner' : 'Member');
}

function fmtDuration(seconds: number | null): string {
  if (seconds == null) return '—';
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

const ROLE_COLORS: Record<MemberRole, 'default' | 'primary' | 'secondary'> = {
  owner: 'primary',
  admin: 'secondary',
  operator: 'default',
};

// ─── SUB-COMPONENTS ───────────────────────────────────────────

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <Typography sx={{
      fontSize: 11, fontWeight: 700, color: 'var(--ink-3)',
      textTransform: 'uppercase', letterSpacing: '0.08em', mb: 1.25,
    }}>
      {children}
    </Typography>
  );
}

function DetailCard({ children, sx = {} }: { children: React.ReactNode; sx?: object }) {
  const pal = useAppTheme();
  return (
    <Box sx={{
      background: pal.surface,
      border: `0.5px solid ${pal.rule}`,
      borderRadius: '8px',
      p: 2,
      ...sx,
    }}>
      {children}
    </Box>
  );
}

function StatPill({ label, value, tone }: {
  label: string; value: string;
  tone?: 'positive' | 'negative' | 'warning' | 'neutral';
}) {
  const theme = useTheme();
  const color =
    tone === 'positive' ? theme.palette.success.main :
    tone === 'negative' ? theme.palette.error.main :
    tone === 'warning'  ? theme.palette.warning.main :
    'var(--ink)';
  return (
    <Box sx={{ flex: 1, minWidth: 0, p: 1.25, background: 'var(--bg-2)', borderRadius: '6px' }}>
      <Typography sx={{ fontSize: 10, fontWeight: 700, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '0.06em', mb: 0.4 }}>
        {label}
      </Typography>
      <Typography sx={{ fontSize: 18, fontWeight: 700, color, fontVariantNumeric: 'tabular-nums', lineHeight: 1.2 }}>
        {value}
      </Typography>
    </Box>
  );
}

// ─── SCHEDULE GRID ────────────────────────────────────────────

interface ScheduleEntry { start_time: string; end_time: string; }
type DraftSchedule = Record<number, ScheduleEntry | null>;

function ScheduleGrid({
  userId,
  canWrite,
}: {
  userId: number;
  canWrite: boolean;
}) {
  const { data, isLoading, isError, refetch } = useMemberSchedule(userId);
  const { mutate: putSchedule, isPending } = usePutMemberSchedule();

  const [draft, setDraft] = useState<DraftSchedule | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!data || !Array.isArray(data.schedule)) {
      setDraft(null);
      setDirty(false);
      return;
    }
    const init: DraftSchedule = {};
    for (let d = 0; d <= 6; d++) {
      const row = data.schedule.find((r) => r.weekday === d);
      init[d] = row ? { start_time: row.start_time.slice(0, 5), end_time: row.end_time.slice(0, 5) } : null;
    }
    setDraft(init);
    setDirty(false);
  }, [data]);

  const toggle = (day: number) => {
    if (!canWrite || !draft || isError || isPending) return;
    setSaveError(null);
    setDraft((prev) => prev ? ({
      ...prev,
      [day]: prev[day] ? null : { start_time: '09:00', end_time: '17:00' },
    }) : prev);
    setDirty(true);
  };

  const updateTime = (day: number, field: 'start_time' | 'end_time', val: string) => {
    if (!canWrite || !draft?.[day] || isError || isPending) return;
    setSaveError(null);
    setDraft((prev) => prev?.[day]
      ? ({ ...prev, [day]: { ...prev[day], [field]: val } })
      : prev);
    setDirty(true);
  };

  const save = () => {
    if (!canWrite || !draft || isError || !dirty || isPending) return;
    setSaveError(null);
    const schedule = Object.entries(draft)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => ({ weekday: Number(k), start_time: v!.start_time, end_time: v!.end_time }));
    putSchedule({ userId, schedule }, {
      onSuccess: () => setDirty(false),
      onError: () => setSaveError('Unable to save schedule. Please try again.'),
    });
  };

  if (isError || (!isLoading && !Array.isArray(data?.schedule))) {
    return (
      <Alert severity="error"
        action={<Button onClick={() => void refetch()}>Retry</Button>}>
        Schedule unavailable. Please try again.
      </Alert>
    );
  }

  if (isLoading || !draft) {
    return <Skeleton height={120} sx={{ borderRadius: '6px' }} />;
  }

  return (
    <Box>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
        {WEEKDAYS.map((label, day) => {
          const entry = draft[day];
          const active = entry != null;
          return (
            <Box key={day} sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
              <Box
                onClick={canWrite ? () => toggle(day) : undefined}
                sx={{
                  width: 36, textAlign: 'center',
                  fontSize: 11, fontWeight: 600,
                  color: active ? 'var(--accent)' : 'var(--ink-4)',
                  cursor: canWrite ? 'pointer' : 'default',
                  userSelect: 'none',
                  py: 0.25,
                  borderRadius: '4px',
                  bgcolor: active ? 'var(--accent-ghost)' : 'transparent',
                  border: `0.5px solid ${active ? 'var(--accent-border)' : 'transparent'}`,
                  transition: 'all 0.1s',
                }}
              >
                {label}
              </Box>
              {active ? (
                canWrite ? (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <TextField
                      type="time" size="small" value={entry!.start_time}
                      onChange={(e) => updateTime(day, 'start_time', e.target.value)}
                      inputProps={{ style: { fontSize: 12, padding: '3px 6px' } }}
                      sx={{ width: 110 }}
                    />
                    <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>to</Typography>
                    <TextField
                      type="time" size="small" value={entry!.end_time}
                      onChange={(e) => updateTime(day, 'end_time', e.target.value)}
                      inputProps={{ style: { fontSize: 12, padding: '3px 6px' } }}
                      sx={{ width: 110 }}
                    />
                  </Box>
                ) : (
                  <Typography sx={{ fontSize: 12, color: 'var(--ink)' }}>
                    {entry!.start_time} – {entry!.end_time}
                  </Typography>
                )
              ) : (
                <Typography sx={{ fontSize: 12, color: 'var(--ink-4)' }}>Off</Typography>
              )}
            </Box>
          );
        })}
      </Box>
      {saveError && <Alert severity="error">{saveError}</Alert>}
      {canWrite && dirty && (
        <Box sx={{ mt: 1.5, display: 'flex', justifyContent: 'flex-end' }}>
          <Button
            size="small" variant="contained" onClick={save} disabled={isPending}
            sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88 }, fontSize: 12 }}
          >
            {isPending ? 'Saving…' : 'Save schedule'}
          </Button>
        </Box>
      )}
    </Box>
  );
}

// ─── PAGE ─────────────────────────────────────────────────────

export default function MemberDetailPage() {
  const { userId: rawId } = useParams<{ userId: string }>();
  const userId = Number(rawId);
  const navigate = useNavigate();
  const pal = useAppTheme();
  const theme = useTheme();
  const { user } = useAuth();
  const { displayCurrency, locale } = useEntitlements();
  const { rates } = useExchangeRates();
  const fmt = (n: number | null) => formatCurrencyCompact(n, displayCurrency, locale, rates);

  const requesterRole = user?.role ?? 'operator';
  const isOwnerOrAdmin = requesterRole === 'owner' || requesterRole === 'admin';
  const isSelf = user?.id === userId;
  const canWrite = requesterRole === 'owner' && !isSelf;

  const { data, isLoading, isError } = useMemberDetail(userId);
  const [activityOpen, setActivityOpen] = useState(false);
  const [activityPage, setActivityPage] = useState(0);
  const [activitySearch, setActivitySearch] = useState('');
  const [activityCategory, setActivityCategory] = useState('');
  const [activityFrom, setActivityFrom] = useState('');
  const [activityTo, setActivityTo] = useState('');
  const [activityDirty, setActivityDirty] = useState(false);
  const [pageData, setPageData] = useState<{ scope: string; value: MemberDetailResponse } | null>(null);
  const [activityError, setActivityError] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const activityScope = `${user?.shop_id}:${user?.id}:${getSessionGeneration()}:${userId}:${activityPage}:${activitySearch}:${activityCategory}:${activityFrom}:${activityTo}`;
  const currentPageData = pageData?.scope === activityScope ? pageData.value : null;
  useEffect(() => {
    if (!activityOpen || !user?.id || !user?.shop_id) return;
    if (activityPage === 0 && !activityDirty) return;
    let active = true;
    const generation = getSessionGeneration();
    setPageData(null);
    setActivityLoading(true); setActivityError(false);
    const timer = window.setTimeout(() => {
      axiosInstance.get(`/api/v1/members/${userId}`, {
        params: {
          activity_page: activityPage,
          activity_search: activitySearch.trim() || undefined,
          activity_category: activityCategory || undefined,
          activity_from: activityFrom || undefined,
          activity_to: activityTo || undefined,
        },
        _sessionGeneration: generation,
      } as any)
      .then(({ data: next }) => {
        if (!Array.isArray(next?.recent_activity) || typeof next?.recent_activity_has_more !== 'boolean') throw new Error('Invalid activity response');
        if (active && generation === getSessionGeneration()) setPageData({ scope: activityScope, value: next });
      })
      .catch(() => { if (active && generation === getSessionGeneration()) setActivityError(true); })
      .finally(() => { if (active && generation === getSessionGeneration()) setActivityLoading(false); });
    }, 150);
    return () => { active = false; window.clearTimeout(timer); };
  }, [activityOpen, activityPage, activitySearch, activityCategory, activityFrom, activityTo, userId, user?.id, user?.shop_id, activityScope]);
  const { mutate: patch, isPending: isPatching } = usePatchMemberDetail();

  const [hourlyCost, setHourlyCost] = useState<string>('');
  const [displayHidden, setDisplayHidden] = useState(false);
  const [notes, setNotes] = useState('');
  const [notesDirty, setNotesDirty] = useState(false);
  const [costDirty, setCostDirty] = useState(false);

  useEffect(() => {
    if (!data?.cost_and_shift) return;
    setHourlyCost(data.cost_and_shift.hourly_cost != null ? String(data.cost_and_shift.hourly_cost) : '');
    setDisplayHidden(data.cost_and_shift.display_hidden ?? false);
  }, [data?.cost_and_shift]);

  useEffect(() => {
    if (data?.notes != null) setNotes(data.notes ?? '');
  }, [data?.notes]);

  if (isLoading) {
    return (
      <Box sx={{ p: 3 }}>
        <Skeleton height={32} width={200} sx={{ mb: 2 }} />
        <Skeleton height={120} sx={{ borderRadius: '8px', mb: 2 }} />
        <Skeleton height={200} sx={{ borderRadius: '8px' }} />
      </Box>
    );
  }

  if (!data) {
    return (
      <Box sx={{ p: 3 }}>
        <Typography sx={{ fontSize: 14, color: 'var(--ink-3)' }}>{isError ? 'Member activity unavailable. Please try again.' : 'Member not found.'}</Typography>
      </Box>
    );
  }

  if (!Array.isArray(data.recent_activity)) {
    return <Alert severity="error">Member activity unavailable. Please try again.</Alert>;
  }
  const { identity, performance, recent_activity } = data;

  const uphTone = performance.uph_30d == null ? 'neutral'
    : performance.uph_30d >= 40 ? 'positive'
    : performance.uph_30d >= 25 ? 'warning' : 'negative';

  const accTone = performance.accuracy_30d_pct == null ? 'neutral'
    : performance.accuracy_30d_pct >= 95 ? 'positive'
    : performance.accuracy_30d_pct >= 85 ? 'warning' : 'negative';

  const saveCost = () => {
    const parsed = hourlyCost === '' ? null : parseFloat(hourlyCost);
    patch({ userId, hourly_cost: parsed, display_hidden: displayHidden }, {
      onSuccess: () => setCostDirty(false),
    });
  };

  const saveNotes = () => {
    patch({ userId, owner_notes: notes || null }, {
      onSuccess: () => setNotesDirty(false),
    });
  };

  return (
    <Box sx={{ bgcolor: 'var(--bg)', minHeight: '100%', p: 2.5 }}>

      {/* BACK */}
      <Button onClick={() => navigate('/team')} startIcon={<ArrowLeft size={14} />} size="small">Team</Button>

      {/* IDENTITY HEADER */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 2.5 }}>
        <Box sx={{
          width: 48, height: 48, borderRadius: '50%', flexShrink: 0,
          bgcolor: alpha(theme.palette.primary.main, 0.15),
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <Typography sx={{ fontSize: 18, fontWeight: 700, color: theme.palette.primary.main }}>
            {(identity.first_name?.[0] ?? (!isSyntheticInternalEmail(identity.email) ? identity.email?.[0] : null) ?? 'U').toUpperCase()}
          </Typography>
        </Box>
        <Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography sx={{ fontSize: 20, fontWeight: 400, color: 'var(--ink)', lineHeight: 1.2 }}>
              {fmtName(identity.first_name, identity.last_name, identity.email, identity.role)}
            </Typography>
            <Chip label={identity.role} size="small" color={ROLE_COLORS[identity.role]} variant="outlined" />
          </Box>
          <Typography sx={{ fontSize: 12, color: 'var(--ink-3)', mt: '2px' }}>
            {isSyntheticInternalEmail(identity.email) ? '' : `${identity.email} · `}Member since {fmtDate(identity.member_since)}
          </Typography>
        </Box>
      </Box>

      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 2 }}>
          {/* PERFORMANCE */}
          <DetailCard>
            <SectionLabel>30-day Performance</SectionLabel>
            <Box sx={{ display: 'flex', gap: 1, mb: 1.5 }}>
              <StatPill
                label="UPH"
                value={performance.uph_30d != null ? String(performance.uph_30d) : '—'}
                tone={uphTone}
              />
              <StatPill
                label="Accuracy"
                value={performance.accuracy_30d_pct != null ? `${performance.accuracy_30d_pct}%` : '—'}
                tone={accTone}
              />
              <StatPill
                label="Exceptions"
                value={String(performance.exception_count_30d)}
                tone={performance.exception_count_30d === 0 ? 'positive' : performance.exception_count_30d < 5 ? 'warning' : 'negative'}
              />
            </Box>
            {Object.keys(performance.scan_source_mix).length > 0 && (
              <Box>
                <Typography sx={{ fontSize: 10, fontWeight: 700, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '0.06em', mb: 0.75 }}>
                  Scan source mix
                </Typography>
                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                  {Object.entries(performance.scan_source_mix).map(([src, count]) => (
                    <Box key={src} sx={{
                      px: 1, py: 0.25, borderRadius: '4px',
                      bgcolor: 'var(--bg-2)', border: `0.5px solid ${pal.rule}`,
                    }}>
                      <Typography sx={{ fontSize: 11, color: 'var(--ink)' }}>
                        {src} <Typography component="span" sx={{ fontWeight: 700 }}>{count}</Typography>
                      </Typography>
                    </Box>
                  ))}
                </Box>
              </Box>
            )}
          </DetailCard>

        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2, alignItems: 'stretch' }}>
          {/* SCHEDULE */}
          <DetailCard>
            <SectionLabel>Weekly Schedule</SectionLabel>
            <Typography sx={{ fontSize: 11, color: 'var(--ink-3)', mb: 1.25 }}>
              {canWrite ? 'Click a day to toggle. Times are in shop timezone.' : 'Your schedule this week.'}
            </Typography>
            <ScheduleGrid key={userId} userId={userId} canWrite={canWrite} />
          </DetailCard>

          <DetailCard sx={{ height: '100%', boxSizing: 'border-box' }}>
          {/* COST & SHIFT — owner/admin only */}
          {isOwnerOrAdmin && data.cost_and_shift !== undefined && (
            <>
              <SectionLabel>Labour cost & private notes</SectionLabel>
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                <Box>
                  <Typography sx={{ fontSize: 11, color: 'var(--ink-3)', mb: 0.5 }}>
                    Hourly cost ({displayCurrency})
                  </Typography>
                  <TextField
                    type="number"
                    size="small"
                    value={hourlyCost}
                    placeholder="e.g. 14.50"
                    disabled={!canWrite}
                    onChange={(e) => { setHourlyCost(e.target.value); setCostDirty(true); }}
                    inputProps={{ min: 0, step: 0.01, style: { fontSize: 13 } }}
                    sx={{ width: 160 }}
                  />
                  <Typography sx={{ fontSize: 10, color: 'var(--ink-4)', mt: 0.4 }}>
                    Used for cost-per-order in Warehouse Analytics. Never shown to the operator.
                  </Typography>
                </Box>
                {canWrite && (
                  <FormControlLabel
                    control={
                      <Switch
                        size="small"
                        checked={displayHidden}
                        onChange={(e) => { setDisplayHidden(e.target.checked); setCostDirty(true); }}
                      />
                    }
                    label={
                      <Typography sx={{ fontSize: 12, color: 'var(--ink)' }}>
                        Hide from Floor Display
                      </Typography>
                    }
                  />
                )}
                {canWrite && costDirty && (
                  <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <Button
                      size="small" variant="contained" onClick={saveCost} disabled={isPatching}
                      sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88 }, fontSize: 12 }}
                    >
                      {isPatching ? 'Saving…' : 'Save'}
                    </Button>
                  </Box>
                )}
              </Box>
            </>
          )}

          {/* NOTES — owner/admin only, never shown to operator */}
          {isOwnerOrAdmin && (
            <>
              <SectionLabel>Private notes</SectionLabel>
              <Typography sx={{ fontSize: 11, color: 'var(--ink-3)', mb: 1 }}>
                Private — never visible to the operator.
              </Typography>
              <TextField
                multiline minRows={3} maxRows={6} fullWidth size="small"
                placeholder="Performance notes, context, reminders…"
                value={notes}
                disabled={!canWrite}
                onChange={(e) => { setNotes(e.target.value); setNotesDirty(true); }}
                inputProps={{ style: { fontSize: 13 } }}
              />
              {canWrite && notesDirty && (
                <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 1 }}>
                  <Button
                    size="small" variant="contained" onClick={saveNotes} disabled={isPatching}
                    sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88 }, fontSize: 12 }}
                  >
                    {isPatching ? 'Saving…' : 'Save notes'}
                  </Button>
                </Box>
              )}
            </>
          )}
          </DetailCard>
        </Box>
        <DetailCard>
          <SectionLabel>Recent activity</SectionLabel>
          <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
            {data.recent_activity_available === false ? 'Activity is unavailable for your current access.' : 'Recorded actions for workflows you can access.'}
          </Typography>
          {data.recent_activity_available !== false && <Button size="small" onClick={() => { setActivityPage(0); setActivityDirty(false); setPageData(null); setActivityOpen(true); }}>View activity</Button>}
        </DetailCard>
      </Box>
      <EntityDetailModal entityId={activityOpen ? userId : null} onClose={() => { setActivityOpen(false); setActivityDirty(false); setActivityLoading(false); setActivityError(false); }} title="Recent activity"
        subtitle="Recorded actions; history may be incomplete" errorMessage={activityError ? 'Activity unavailable. Please try again.' : null}
        compact
        maxWidth="md"
        footerActions={<Box sx={{ display: 'flex', gap: 1 }}>
          <Button disabled={activityPage === 0 || activityLoading} onClick={() => { setActivityDirty(true); setActivityPage(p => p - 1); }}>Previous page</Button>
          <Button disabled={activityLoading || !(activityPage === 0 ? (currentPageData?.recent_activity_has_more ?? data.recent_activity_has_more) : currentPageData?.recent_activity_has_more)}
            onClick={() => { setActivityDirty(true); setActivityPage(p => p + 1); }}>Next page</Button>
        </Box>}>
        <Box sx={{ display: 'flex', gap: 1, mb: 1.25, flexWrap: 'wrap' }}>
          <TextField
            type="search"
            size="small"
            inputProps={{ 'aria-label': 'Search activity' }}
            label="Search activity"
            value={activitySearch}
            onChange={(event) => { setActivityPage(0); setActivityDirty(true); setActivitySearch(event.target.value); }}
            sx={{ flex: '1 1 180px' }}
          />
          <FormControl size="small" sx={{ minWidth: 150 }}>
            <InputLabel id="activity-category-label">Activity category</InputLabel>
            <Select labelId="activity-category-label" label="Activity category" value={activityCategory}
              inputProps={{ 'aria-label': 'Activity category' }}
              onChange={(event) => { setActivityPage(0); setActivityDirty(true); setActivityCategory(event.target.value); }}>
              <MenuItem value="">All workflows</MenuItem>
              <MenuItem value="Receiving">Receiving</MenuItem>
              <MenuItem value="Warehouse">Warehouse</MenuItem>
              <MenuItem value="Returns">Returns</MenuItem>
              <MenuItem value="Inventory">Inventory counts</MenuItem>
            </Select>
          </FormControl>
          <TextField type="date" size="small" label="From date" InputLabelProps={{ shrink: true }} value={activityFrom}
            onChange={(event) => { setActivityPage(0); setActivityDirty(true); setActivityFrom(event.target.value); }} inputProps={{ 'aria-label': 'From date' }} />
          <TextField type="date" size="small" label="To date" InputLabelProps={{ shrink: true }} value={activityTo}
            onChange={(event) => { setActivityPage(0); setActivityDirty(true); setActivityTo(event.target.value); }} inputProps={{ 'aria-label': 'To date' }} />
        </Box>
        {activityLoading ? (
          <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>Loading activity…</Typography>
        ) : (() => {
          const records = currentPageData?.recent_activity ?? (activityPage === 0 ? recent_activity : []);
          return records.length === 0
            ? <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>No recorded activity yet.</Typography>
            : records.map((entry, index: number) => (
            <Box key={entry.activity_id ?? entry.pick_batch_id ?? index} sx={{ display: 'flex', alignItems: 'center', minHeight: 36, px: 0.5, borderBottom: `1px solid ${pal.rule}` }}>
              <Typography sx={{ fontSize: 12, color: 'var(--ink)' }}>
                {entry.pick_batch_id ? 'Completed picking' : (ACTIVITY_LABELS[entry.action ?? ''] ?? 'Recorded action')}
              </Typography>
              {entry.pick_batch_id && <Typography sx={{ fontSize: 12, ml: 1 }}>{entry.units_picked}/{entry.total_units}</Typography>}
              {entry.pick_batch_id && entry.exception_count != null && (
                <Typography sx={{ fontSize: 12, ml: 1, color: 'var(--ink-3)' }}>{entry.exception_count} exceptions</Typography>
              )}
              <Typography variant="caption" sx={{ ml: 'auto', textAlign: 'right', whiteSpace: 'nowrap', color: 'var(--ink-3)' }}>
                {fmtDate(entry.occurred_at ?? entry.pick_claimed_at)}
              </Typography>
            </Box>
          ));
        })()}
      </EntityDetailModal>
    </Box>
  );
}
