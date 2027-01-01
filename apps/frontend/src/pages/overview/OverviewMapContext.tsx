// The one temporary context beside the Overview map: a location or its history; and the Locations & labels window (UNIFIED-MAP-01).
// Loaded when it is first needed. It never loads the floor editor.
import { useState } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { ArrowLeft } from 'lucide-react';
import { BinLogEvents, LocationRail, LocationsWorkspace, areaStock } from '@lasyncro/floor-planning/inspection';
import type { MapLocationWork } from '@lasyncro/floor-planning/inspection';
import { formatLocationAddress } from '@lasyncro/shared';
import type { LocationStockDetail, WarehouseZone } from '@lasyncro/shared/ui';
import { useBinLog } from '../floor-planning/useBinLog';
import { useBinStats } from '../floor-planning/useBinStats';
import { useLabelPrinting } from '../floor-planning/useLabelPrinting';
import { useDeleteZone, useDeleteZones, useSetZonesActive, useUpdateZone } from '../floor-planning/useZoneManagement';

export type OverviewMapContextProps = {
  code: string | null;
  zones: WarehouseZone[];
  inspection: Record<string, LocationStockDetail> | undefined;
  absentStock?: 'Not counted' | 'No stock record' | 'Loading…' | 'Unavailable';
  /** The quantities are an earlier answer: the latest refresh failed. */
  lastLoaded?: boolean;
  work?: MapLocationWork;
  /** Said where the map does not show the location as usual. */
  placement?: string;
  activity: readonly { label: string; value: string; action?: { label: string; to: string } }[];
  /** Plan and role, decided by the page. Without them nothing is requested. */
  picks: boolean;
  history: boolean;
  canPrint: boolean;
  productQuery: string | null;
  thumbnails?: Readonly<Record<string, string | null | undefined>>;
  onInspectProduct: (variantId: string) => void;
  onOpenWork: (to: string) => void;
  onSelectLocation: (code: string) => void;
  onClose: () => void;
  /** Opens Locations & labels with the inspected location ready to print. */
  onPrint: () => void;
};

function Location({ lastLoaded, absentStock, code, zones, inspection, work, placement, activity, picks, history, canPrint, productQuery, thumbnails, onInspectProduct, onOpenWork, onSelectLocation, onClose, onPrint }: OverviewMapContextProps & { code: string }) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const stats = useBinStats(picks ? code : undefined);
  const log = useBinLog(history && historyOpen ? code : undefined);
  const address = formatLocationAddress(code, zones);
  if (historyOpen) return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Box sx={{ p: '12px 18px', borderBottom: '0.5px solid var(--rule)', flexShrink: 0 }}>
        <Button size="small" autoFocus startIcon={<ArrowLeft size={14} />} onClick={() => setHistoryOpen(false)}
          sx={{ textTransform: 'none', fontSize: 12, color: 'var(--ink-3)', px: 0.75, ml: -0.75, minWidth: 0 }}>Back to location</Button>
        <Typography component="h2" sx={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)', overflowWrap: 'anywhere' }}>{`History · ${address}`}</Typography>
      </Box>
      {log.isError ? (
        <Typography role="status" sx={{ p: '18px', fontSize: 12.5, color: 'var(--ink-3)' }}>We couldn’t load the history. Go back and try again.</Typography>
      ) : <BinLogEvents events={log.data?.events ?? []} isLoading={log.isLoading} />}
    </Box>
  );
  return (
    <LocationRail
      code={code}
      address={address}
      zone={zones.find((zone) => zone.location_code === code)}
      absentStock={absentStock}
      lastLoaded={lastLoaded}
      occupancy={inspection?.[code]}
      inside={areaStock(code, zones, inspection)}
      binStats={stats.data}
      workloadIndicators={picks}
      onClear={onClose}
      onPrintBarcode={canPrint ? onPrint : undefined}
      onOpenLog={history ? () => setHistoryOpen(true) : undefined}
      productQuery={productQuery}
      onInspectProduct={onInspectProduct}
      productThumbnails={thumbnails}
      work={work}
      placement={placement}
      onOpenWork={onOpenWork}
      activity={activity}
      onSelectLocation={onSelectLocation}
    />
  );
}

/** The same services as the floor editor; `bulk` is the plan's right to change several locations at once, which the server checks too. */
export function OverviewLocations({ zones, initialSelection, bulk, onClose, onShowOnMap, onOpenEditor }: {
  zones: WarehouseZone[]; initialSelection: readonly string[]; bulk: boolean; onClose: () => void; onShowOnMap: (code: string) => void; onOpenEditor: (code?: string) => void;
}) {
  const { printSingle, printLocations, checkFormats } = useLabelPrinting();
  const updateZone = useUpdateZone(), setActive = useSetZonesActive(), deleteZone = useDeleteZone(), deleteZones = useDeleteZones();
  return (
    <LocationsWorkspace zones={zones} initialSelection={initialSelection} onClose={onClose} onShowOnMap={onShowOnMap} onOpenEditor={onOpenEditor}
      onPrintSingle={printSingle} onBatchPrintBarcodes={printLocations} onCheckLabelFormats={checkFormats}
      onUpdateZone={(locationCode, change) => updateZone.mutateAsync({ locationCode, ...change })} onDeleteZone={(code) => deleteZone.mutateAsync(code)}
      onSetZonesActive={bulk ? async (locationCodes, active) => { await setActive.mutateAsync({ locationCodes, active }); } : undefined}
      onDeleteZones={bulk ? (locationCodes, moveChildrenTo) => deleteZones.mutateAsync({ locationCodes, moveChildrenTo }) : undefined} />
  );
}

export default function OverviewMapContext(props: OverviewMapContextProps) {
  return (
    <Box component="aside" aria-label={`Location ${props.code}`} sx={{ height: '100%', minHeight: 0, minWidth: 0 }}>
      {props.code != null && <Location key={props.code} {...props} code={props.code} />}
    </Box>
  );
}
