// L1.3 OD-1 — reusable Reconcile Inventory (Count) setup, extracted verbatim
// from WmsModuleFT2. Shared by the Warehouse Reconcile entry and the global
// Free Scan host. Creating a count is the only write; Count execution stays
// the existing assigned-task session (FS-D42).
import { useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, MenuItem, TextField, Typography } from '@mui/material';
import { EntityDetailModal } from '@lasyncro/shared/ui';
import { IsometricCanvas, type WarehouseLocation } from '@lasyncro/shared/ui';
import {
  buildCountSetupFloor,
  classifyRecountBinAvailability,
  selectAllRecountBins,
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

  const selectAllSuggestedCountBins = () => {
    setSelectedCountBins(selectAllRecountBins(countPreviewBins));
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

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <EntityDetailModal entityId="reconcile-inventory" title="Reconcile inventory" maxWidth="md"
      onClose={() => { if (!countCreating) onClose(); }}
      parentNavigation={onBack ? { label: 'Free Scan', onNavigate: () => { if (!countCreating) onBack(); } } : undefined}
      footerActions={<Box sx={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 1 }}>
        <Button onClick={onClose} disabled={countCreating} sx={{ color: 'var(--accent-text)' }}>Cancel</Button>
        <Button variant="outlined" onClick={selectAllSuggestedCountBins}
          disabled={countDialogLoading || countCreating || countPreviewBins.length === 0}
          sx={{ borderColor: 'var(--rule)', color: 'var(--ink)', borderRadius: '6px', fontWeight: 600 }}>
          Select all suggested bins
        </Button>
        <Button variant="contained" onClick={() => { void createCount(); }}
          disabled={countDialogLoading || countCreating || selectedCountBins.length === 0}>
          {`Create count · ${selectedCountBins.length} ${selectedCountBins.length === 1 ? 'bin' : 'bins'}`}
        </Button>
      </Box>}>
      <Box sx={{ display: 'grid', gap: 2 }}>
        <Typography sx={{ fontSize: 13, color: 'var(--ink-3)', mb: 2 }}>
          Count what’s physically in your warehouse and compare it with system stock.
        </Typography>

        {countDialogLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
            <CircularProgress size={24} />
          </Box>
        )}

        {countDialogError && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {countDialogError}
          </Alert>
        )}

        {!countDialogLoading && (
          <>
            {openingGuidance && (
              <Alert severity="info" sx={{ mb: 1 }}
                action={openingGuidance.action && (
                  <Button color="inherit" size="small" onClick={openingGuidance.action.onOpen}>
                    {openingGuidance.action.label}
                  </Button>
                )}>
                <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{openingGuidance.title}</Typography>
                <Typography sx={{ fontSize: 12.5 }}>{openingGuidance.body}</Typography>
              </Alert>
            )}

            {!(openingGuidance && recountBinAvailability === 'no_suggestions') && (
              <RecountEmptyState
                availability={recountBinAvailability}
                onSetupBinsClick={onSetupBinsClick}
              />
            )}

            {recountBinAvailability === 'suggestions_available' && (
              <Typography
                sx={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-3)', mb: 1 }}
              >
                Suggested bins
              </Typography>
            )}

            {countBinCanvasSelection.canvasZones.length > 0 && (
              <>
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
                  <Typography role="status" sx={{ fontSize: 12, color: 'var(--ink-3)', mb: 2 }}>
                    {floorSelectionHint}
                  </Typography>
                )}
              </>
            )}

              {countBinCanvasSelection.fallbackBins.length > 0 && (
                <Box sx={{ display: 'grid', gap: 0.75, mb: 2.5 }}>
                  {countBinCanvasSelection.fallbackBins.map((bin) => {
                    const selected = selectedCountBins.includes(bin.location_code);

                    return (
                      <Box
                        key={bin.location_code}
                        component="button"
                        type="button"
                        onClick={() => toggleCountBin(bin.location_code)}
                        sx={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 2,
                          px: 1.5,
                          py: 1.25,
                          borderRadius: '10px',
                          border: selected
                            ? '2px solid var(--accent)'
                            : '1px solid var(--rule)',
                          bgcolor: selected
                            ? 'var(--bg-3)'
                            : 'var(--bg-2)',
                          color: 'var(--ink)',
                          font: 'inherit',
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <Box>
                          <Typography sx={{ fontSize: 14, fontWeight: 600 }}>
                            {bin.location_code}
                          </Typography>
                          <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
                            {bin.variant_count} variant{bin.variant_count === 1 ? '' : 's'}
                            {' · '}
                            {bin.reason.replace(/_/g, ' ')}
                          </Typography>
                        </Box>

                        <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
                          {bin.units} units
                        </Typography>
                      </Box>
                    );
                  })}
                </Box>
              )}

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
              sx={{ mb: 2 }}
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
              minRows={2}
              value={countNotes}
              onChange={(event) => setCountNotes(event.target.value)}
            />
          </>
        )}
      </Box>
    </EntityDetailModal>
  );
}
