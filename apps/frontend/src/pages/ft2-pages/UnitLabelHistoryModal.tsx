import { useEffect, useState } from 'react';
import { Box, MenuItem, TextField, Typography } from '@mui/material';
import { ActionButton } from '@lasyncro/problem-center';
import { EntityDetailModal } from '@lasyncro/shared/ui';
import { getUnitLabelHistory, getUnitLabelsPdf, type LabelHistoryPage } from '../../wms/unitLabelIssuanceApi';

const formatDate = (value: string) => new Date(value).toLocaleString();

export default function UnitLabelHistoryModal({ variantId, operatorId, onClose }: { variantId?: string; operatorId?: number; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [pdf, setPdf] = useState<{ id: string; url: string } | null>(null);
  const [openingPdf, setOpeningPdf] = useState(false);
  const [pdfError, setPdfError] = useState(false);

  useEffect(() => () => {
    if (pdf) URL.revokeObjectURL(pdf.url);
  }, [pdf]);

  async function reopen(id: string) {
    setOpeningPdf(true); setPdfError(false);
    try {
      const blob = await getUnitLabelsPdf(id);
      setPdf({ id, url: URL.createObjectURL(blob) });
    } catch { setPdfError(true); }
    finally { setOpeningPdf(false); }
  }
  const [operator, setOperator] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<LabelHistoryPage | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => { setSearch(query.trim()); setPage(1); }, 250);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    let active = true;
    setError(false);
    void getUnitLabelHistory({ page, q: search || undefined,
      operator_id: operator ? Number(operator) : undefined, from: from || undefined, to: to || undefined,
      variant_id: variantId }).then(result => { if (active) setData(result); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [page, search, operator, from, to, variantId]);

  return <EntityDetailModal entityId="unit-label-history" onClose={onClose} title="LSU label history"
    subtitle="Label issuance history" maxWidth="md">
    <Box sx={{ display: 'grid', gap: 1.5 }}>
      <TextField label="Search product, barcode, SKU, LSP or LSU" size="small" value={query}
        autoComplete="off" onChange={event => setQuery(event.target.value)} />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(3, 1fr)' }, gap: 1 }}>
        <TextField select label="Operator" size="small" value={operator} onChange={event => { setOperator(event.target.value); setPage(1); }}>
          <MenuItem value="">All operators</MenuItem>
          {(data?.operators ?? []).map(person => <MenuItem key={person.id} value={String(person.id)}>
            {person.name ?? 'Name unavailable'}
          </MenuItem>)}
        </TextField>
        <TextField label="From" type="date" size="small" value={from} slotProps={{ inputLabel: { shrink: true } }}
          onChange={event => { setFrom(event.target.value); setPage(1); }} />
        <TextField label="To" type="date" size="small" value={to} slotProps={{ inputLabel: { shrink: true } }}
          onChange={event => { setTo(event.target.value); setPage(1); }} />
      </Box>
      {pdfError && <Typography role="alert" sx={{ fontSize: 13 }}>
        These labels could not be reopened safely. Check the current stock.
      </Typography>}
      {error && <Typography role="alert" sx={{ fontSize: 13 }}>History could not be loaded. Try adjusting the filters.</Typography>}
      {!data && !error && <Typography sx={{ fontSize: 13 }}>Loading label history…</Typography>}
      {data && !error && <>
        {data.items.length === 0 && <Typography sx={{ fontSize: 13 }}>No matching label issuances.</Typography>}
        {data.items.map(item => <Box key={item.operation_id} sx={{
          py: 1.25,
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', sm: 'minmax(0, 1fr) auto' },
          alignItems: 'center',
          gap: 2,
          borderBottom: '1px solid var(--rule)',
        }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography sx={{ fontSize: 13, fontWeight: 600 }}>
              {item.product_name ?? 'Product name unavailable'}{item.variant_name ? ` · ${item.variant_name}` : ''}
            </Typography>
            <Typography sx={{ fontSize: 12 }}>
              {item.lifecycle_stage === 'stored_inventory' ? 'Stored inventory' : 'Stage unavailable'} · {item.location_code} · {item.quantity} issued
            </Typography>
            <Typography sx={{ fontSize: 12 }}>
              {item.operator_name ?? 'Operator name unavailable'} · {formatDate(item.issued_at)}
            </Typography>
          </Box>
          <Box sx={{ justifySelf: 'end', whiteSpace: 'nowrap' }}>
            {item.operator_id === operatorId &&
              (pdf?.id === item.operation_id
                ? <a href={pdf.url} target="_blank" rel="noopener noreferrer">Open label PDF</a>
                : <ActionButton tone="secondary" disabled={openingPdf}
                    onClick={() => void reopen(item.operation_id)}>
                    Reopen labels
                  </ActionButton>)}
          </Box>
        </Box>)}
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
          <ActionButton tone="secondary" disabled={page <= 1} onClick={() => setPage(n => n - 1)}>Previous</ActionButton>
          <Typography sx={{ fontSize: 12 }}>Page {page} of {Math.max(1, Math.ceil(data.total / data.page_size))}</Typography>
          <ActionButton tone="secondary" disabled={page * data.page_size >= data.total} onClick={() => setPage(n => n + 1)}>Next</ActionButton>
        </Box>
      </>}
    </Box>
  </EntityDetailModal>;
}
