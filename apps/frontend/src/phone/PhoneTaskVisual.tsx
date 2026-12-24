/**
 * GH-1392 — what a worker looks for now: the bin on the warehouse map, or the product. It shows what it is given: it
 * fetches nothing and decides nothing. The map is the one the computer uses, with the same colours and highlight, read-only.
 */
import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { isLocationOnMap } from '@lasyncro/shared';
import { IsometricCanvas, type WarehouseZone } from '@lasyncro/shared/ui';
import { ScanProductImage } from '@lasyncro/wms';

export type PhoneTaskVisualProps =
  | { show: 'location'; code: string; zones?: WarehouseZone[];
    /** The server has accepted the scan of this bin. */
    accepted: boolean }
  | { show: 'product'; name: string; imageUrl: string | null;
    /** The number the task asks for. Leave it out where the worker must not see one (Count). */
    quantity?: number };

const frame = { borderRadius: '12px', border: '1px solid var(--rule)', overflow: 'hidden', minWidth: 0 };

function LocationVisual({ code, zones, accepted }: Extract<PhoneTaskVisualProps, { show: 'location' }>) {
  const only = useMemo(() => new Set([code]), [code]);
  const highlight = useMemo(() => ({ locationCode: code, tone: accepted ? 'confirmed' as const : 'suggested' as const }), [accepted, code]);
  if (!zones || !isLocationOnMap(code, zones)) return (
    <Box data-testid="phone-visual-code" aria-hidden="true" sx={{ ...frame, display: 'grid', placeItems: 'center', bgcolor: 'var(--bg-2)', p: 1 }}>
      <Typography component="span" sx={{ fontSize: 'min(56px, 40cqh)', fontWeight: 500, lineHeight: 1.1, textAlign: 'center', overflowWrap: 'anywhere' }}>{code}</Typography>
    </Box>
  );
  return (
    <Box role="img" aria-label={`Map of ${code}`} data-testid="phone-visual-map" sx={{ ...frame, pointerEvents: 'none' }}>
      <IsometricCanvas zones={zones} selectedLocationCode={code} inspectableLocationCodes={only} destinationHighlight={highlight}
        showLegend={false} showControls={false} disablePan autoFit fitPadding={0.95} minDestinationWidth={24} />
    </Box>
  );
}

export function PhoneTaskVisual(props: PhoneTaskVisualProps) {
  if (props.show === 'location') return <LocationVisual {...props} />;
  const { name, imageUrl, quantity } = props;
  return (
    <Box data-testid="phone-visual-product" sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 2, minWidth: 0,
      '& > div:first-of-type': { width: 'auto', height: '100%', maxWidth: '75%', aspectRatio: '1', flexShrink: 1, minWidth: 0 } }}>
      <ScanProductImage src={imageUrl} name={name} />
      {quantity !== undefined && <Typography component="span" aria-hidden="true" sx={{ fontSize: 40, fontWeight: 500, lineHeight: 1, flexShrink: 0,
        fontVariantNumeric: 'tabular-nums' }}>{`× ${quantity}`}</Typography>}
    </Box>
  );
}
