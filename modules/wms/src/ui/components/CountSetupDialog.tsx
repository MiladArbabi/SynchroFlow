// L1.3 OD-1 — reusable Reconcile Inventory (Count) setup, extracted verbatim
// from WmsModuleFT2. Shared by the Warehouse Reconcile entry and the global
// Free Scan host. Creating a count is the only write; Count execution stays
// the existing assigned-task session (FS-D42).
import { useEffect, useState } from 'react';
import { Box, CircularProgress, MenuItem, TextField, Typography } from '@mui/material';
import { ActionButton, EntityDetailModal, InlineNotice } from '@lasyncro/shared/ui';
import { BinPicker, type PickerGroup } from './BinPicker.js';
import { IsometricCanvas, type WarehouseLocation } from '@lasyncro/shared/ui';
import {
  buildCountSetupFloor,
  classifyRecountBinAvailability,
  toggleRecountBinSelection,
  type RecountPreviewBin,
} from '../pages/recountSelection.js';
import { RecountEmptyState } from './RecountEmptyState.js';

export interface CountSetupAssignee {
  user_id: number;
  first_name: string | null;
  last_name: string | null;
  role: string;
}

export interface CountSetupCreateInput {
  scope: 'location' | 'locations' | 'suggested';
  location_code?: string;
  location_codes?: string[];
  assigned_to?: number | null;
  notes?: string;
}

export interface CountSetupDialogProps {
  /** The window carries the name of the action that opened it. */
  title?: string;
  gridLocations?: WarehouseLocation[];
  onFetchPreview: () => Promise<RecountPreviewBin[]>;
  onFetchAssignees: () => Promise<CountSetupAssignee[]>;
  onCreate: (input: CountSetupCreateInput) => Promise<void>;
  onSetupBinsClick: () => void;
  onClose: () => void;
  onBack?: () => void;
  /** Signed truth per location; undefined = unknown (never selectable). */
  inventoryInspection?: Record<string, { on_hand_quantity: number }>;
  /** MI-D04: present while opening inventory, not ordinary reconciliation, is due. */
  openingGuidance?: CountSetupOpeningGuidance | null;
}

export interface CountSetupOpeningGuidance {
  title: string;
  body: string;
  action?: { label: string; onOpen: () => void };
}

/** Mounted only while open; it loads its setup data on mount. */
export default function CountSetupDialog({
  title = 'Reconcile inventory',
  gridLocations, onFetchPreview, onFetchAssignees, onCreate, onSetupBinsClick, onClose, onBack,
  inventoryInspection, openingGuidance,
}: CountSetupDialogProps) {
  const [countDialogLoading, setCountDialogLoading] = useState(false);
  const [countDialogError, setCountDialogError] = useState<string | null>(null);
  const [countPreviewBins, setCountPreviewBins] = useState<RecountPreviewBin[]>([]);
  const [countAssignees, setCountAssignees] = useState<CountSetupAssignee[]>([]);
  const [selectedCountBins, setSelectedCountBins] = useState<string[]>([]);
  const [countAssignedTo, setCountAssignedTo] = useState<number | ''>('');
  const [countNotes, setCountNotes] = useState('');
  const [countCreating, setCountCreating] = useState(false);
  const [binGroup, setBinGroup] = useState<'suggested' | 'stocked'>('suggested');

  const load = async () => {
    setCountDialogLoading(true);
    setCountDialogError(null);
    setSelectedCountBins([]);
    setCountAssignedTo('');
    setCountNotes('');

    try {
      const [bins, assignees] = await Promise.all([
        onFetchPreview(),
        onFetchAssignees(),
      ]);
      setCountPreviewBins(bins);
      setCountAssignees(assignees);
    } catch (error) {
      setCountDialogError(
        error instanceof Error ? error.message : 'Failed to load count setup.'
      );
    } finally {
      setCountDialogLoading(false);
    }
  };

  const toggleCountBin = (locationCode: string) => {
    setSelectedCountBins((current) =>
      toggleRecountBinSelection(current, locationCode)
    );
  };

  const createCount = async () => {
    if (selectedCountBins.length === 0) return;

    setCountCreating(true);
    setCountDialogError(null);

    try {
      await onCreate({
        scope: 'locations',
        location_codes: selectedCountBins,
        assigned_to: countAssignedTo === '' ? null : countAssignedTo,
        ...(countNotes.trim() ? { notes: countNotes.trim() } : {}),
      });
      onClose();
    } catch (error) {
      setCountDialogError(
        error instanceof Error ? error.message : 'Failed to create count.'
      );
    } finally {
      setCountCreating(false);
    }
  };

  // MI-D03: the map follows placed geometry; suggestions only highlight.
  const countBinCanvasSelection = buildCountSetupFloor(
    gridLocations,
    countPreviewBins,
    inventoryInspection
  );
  const selectedCanvasBins = selectedCountBins.filter((locationCode) =>
    countBinCanvasSelection.selectableCodes.has(locationCode)
  );
  const stockedCount = countBinCanvasSelection.stockedCodes.length;
  const floorSelectionHint = inventoryInspection === undefined
    ? 'Stock records are unavailable, so only suggested bins can be selected.'
    : stockedCount > 0
      ? `${stockedCount} ${stockedCount === 1 ? 'bin can' : 'bins can'} be counted. Bins without recorded stock are counted in opening inventory.`
      : countBinCanvasSelection.suggestedCodes.length > 0 ? null : 'No bins have recorded stock to recount yet.';
  const recountBinAvailability = classifyRecountBinAvailability(
    gridLocations,
    countPreviewBins
  );

  // OPS-UX-01: the same picker as the opening count. The map and the list share one
  // selection, so every selectable bin can also be reached by keyboard.
  const units = (n: number) => `${n} ${n === 1 ? 'unit' : 'units'}`;
  const binGroups: PickerGroup<'suggested' | 'stocked'>[] = [
    { key: 'suggested', label: 'Suggested', bins: countPreviewBins.map((bin) => ({
      code: bin.location_code,
      detail: `${bin.variant_count} variant${bin.variant_count === 1 ? '' : 's'} · ${units(bin.units)} · ${bin.reason.replace(/_/g, ' ')}`,
    })) },
    { key: 'stocked', label: 'With stock', bins: countBinCanvasSelection.stockedCodes.map((code) => ({
      code, detail: units(inventoryInspection?.[code]?.on_hand_quantity ?? 0),
    })) },
  ];
  const hasBins = binGroups.some((group) => group.bins.length > 0);
  const hasMap = countBinCanvasSelection.canvasZones.length > 0;
  const narrow = typeof window !== 'undefined' && window.innerWidth <= 600;

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <EntityDetailModal entityId="reconcile-inventory" title={title} maxWidth="md"
      onClose={onClose}
      dismissDisabled={countCreating}
      placement={narrow ? 'bottom' : 'center'}
      parentNavigation={onBack ? { label: 'Free Scan', onNavigate: onBack } : undefined}
      footerActions={<Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1.25 }}>
        <Typography role="status" sx={{ flex: '1 1 200px', fontSize: 13, color: 'var(--ink-2)' }}>
          {`${selectedCountBins.length} selected. Creating a count changes no stock.`}
        </Typography>
        <Box sx={{ ml: 'auto' }}>
        <ActionButton tone="primary" size="adaptive" onClick={() => { void createCount(); }}
          disabled={countDialogLoading || countCreating || selectedCountBins.length === 0}>
          {`Create count · ${selectedCountBins.length} ${selectedCountBins.length === 1 ? 'bin' : 'bins'}`}
        </ActionButton>
        </Box>
      </Box>}>
      <Box sx={{ display: 'grid', gap: 1.5, minWidth: 0 }}>
        {countDialogLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
            <CircularProgress size={24} />
          </Box>
        )}

        {countDialogError && (
          <InlineNotice tone="error">{countDialogError}</InlineNotice>
        )}

        {!countDialogLoading && (
          <>
            {openingGuidance && (
              <InlineNotice tone="info" action={openingGuidance.action && (
                <ActionButton tone="secondary" size="adaptive" onClick={openingGuidance.action.onOpen}>{openingGuidance.action.label}</ActionButton>
              )}>
                <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{openingGuidance.title}</Typography>
                <Typography sx={{ fontSize: 12.5 }}>{openingGuidance.body}</Typography>
              </InlineNotice>
            )}

            {!(openingGuidance && recountBinAvailability === 'no_suggestions') && (
              <RecountEmptyState
                availability={recountBinAvailability}
                onSetupBinsClick={onSetupBinsClick}
              />
            )}

            <Box sx={{ display: 'grid', gap: 2, minWidth: 0, gridTemplateColumns: hasMap && hasBins ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)',
              '@media (max-width: 760px)': { gridTemplateColumns: 'minmax(0, 1fr)' } }}>
            {hasMap && (
              <Box sx={{ minWidth: 0 }}>
                <Box
                  aria-label="Warehouse map"
                  sx={{
                    height: 260,
                    border: '1px solid var(--rule)',
                    borderRadius: '8px',
                    bgcolor: 'var(--bg-2)',
                    overflow: 'hidden',
                    mb: 1,
                  }}
                >
                  <IsometricCanvas
                    zones={countBinCanvasSelection.canvasZones}
                    onZoneClick={(locationCode) => {
                      if (
                        countBinCanvasSelection.selectableCodes.has(locationCode)
                      ) {
                        toggleCountBin(locationCode);
                      }
                    }}
                    focusedBins={
                      selectedCanvasBins.length > 0
                        ? selectedCanvasBins
                        : countBinCanvasSelection.suggestedCodes.length > 0
                          ? countBinCanvasSelection.suggestedCodes
                          : undefined
                    }
                    focusTone="risk"
                    focusDimOpacity={0.58}
                    showLegend={false}
                    showControls={false}
                    disablePan
                    autoFit
                    fitPhysicalFloorFirst
                    fitPadding={0.82}
                  />
                </Box>
                {floorSelectionHint && (
                  <Typography role="status" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
                    {floorSelectionHint}
                  </Typography>
                )}
              </Box>
            )}
            {hasBins && (
              <Box sx={{ minWidth: 0 }}>
                {countPreviewBins.length > 0 && countBinCanvasSelection.stockedCodes.length === 0 && (
                  <Typography sx={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-3)', mb: 1 }}>Suggested bins</Typography>
                )}
                <BinPicker<'suggested' | 'stocked'> groups={binGroups} group={binGroup} onGroup={setBinGroup} disabled={countCreating}
                  selected={new Set(selectedCountBins)} onChange={(next) => setSelectedCountBins([...next])} />
              </Box>
            )}
            </Box>

            <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', '@media (max-width: 600px)': { gridTemplateColumns: 'minmax(0, 1fr)' } }}>
            <TextField
              select
              fullWidth
              size="small"
              label="Assign to"
              value={countAssignedTo}
              onChange={(event) => {
                const value = event.target.value;
                setCountAssignedTo(value === '' ? '' : Number(value));
              }}
            >
              <MenuItem value="">Anyone can claim</MenuItem>
              {countAssignees.map((operator) => {
                const name =
                  `${operator.first_name ?? ''} ${operator.last_name ?? ''}`.trim() ||
                  `Operator ${operator.user_id}`;

                return (
                  <MenuItem key={operator.user_id} value={operator.user_id}>
                    {name} · {operator.role}
                  </MenuItem>
                );
              })}
            </TextField>

            <TextField
              fullWidth
              size="small"
              label="Notes"
              placeholder="Optional note"
              multiline
              maxRows={3}
              value={countNotes}
              onChange={(event) => setCountNotes(event.target.value)}
            />
            </Box>
          </>
        )}
      </Box>
    </EntityDetailModal>
  );
}
