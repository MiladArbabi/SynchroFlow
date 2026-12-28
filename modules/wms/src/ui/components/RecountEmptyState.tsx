// RECOUNT-FRESH-NOBINS-40
//
// Distinguishes "nothing configured yet" from "nothing currently needs
// reconciliation" in the Reconcile Inventory dialog. Both states used to
// render the identical "No suggested bins right now." copy, leaving a
// merchant with zero bins no path forward and a fully-configured merchant
// no reassurance that the empty result was expected.
//
// Extracted as its own component (rather than inlined in WmsModuleFT2) so
// its DOM contract can be proven with a direct render — WmsModuleFT2's
// 30+ prop surface is unrelated to this issue.
import { Box, Typography } from '@mui/material';
import { ActionButton, InlineNotice } from '@lasyncro/shared/ui';
import type { RecountBinAvailability } from '../pages/recountSelection';

export interface RecountEmptyStateProps {
  availability: RecountBinAvailability;
  onSetupBinsClick: () => void;
}

export function RecountEmptyState({
  availability,
  onSetupBinsClick,
}: RecountEmptyStateProps) {
  // 'suggestions_available': the canvas/fallback suggestion UI owns this
  // state. 'unknown': the warehouse-grid query has not resolved yet — do
  // not guess at bin configuration before it does.
  if (availability === 'suggestions_available' || availability === 'unknown') {
    return null;
  }

  if (availability === 'no_bins_configured') {
    return (
      <Box sx={{ mb: 2 }}>
        <InlineNotice tone="info">Set up your warehouse bins before creating an inventory count.</InlineNotice>
        <Typography sx={{ fontSize: 12, color: 'var(--ink-3)', my: 1.5 }}>
          Recounts check quantities at physical storage locations — bins,
          shelves, and lanes — not products in the abstract.
        </Typography>
        <ActionButton tone="primary" size="adaptive" onClick={onSetupBinsClick}>Set up bins</ActionButton>
      </Box>
    );
  }

  return (
    <InlineNotice tone="info">No bins currently need reconciliation.</InlineNotice>
  );
}
