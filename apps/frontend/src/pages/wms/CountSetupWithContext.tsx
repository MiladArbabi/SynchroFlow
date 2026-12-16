// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 MI-D03/MI-D04 — the one frontend host
// for Reconcile (Count) setup. Both the Warehouse entry and the global Free
// Scan host mount it only while setup is open, so the canonical stock and
// readiness reads are acquired lazily and shared through their existing
// query keys (no new request, no new poll owner).
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import CountSetupDialog, {
  type CountSetupDialogProps,
  type CountSetupOpeningGuidance,
} from '../../../../../modules/wms/src/ui/components/CountSetupDialog';
import { FIRST_ENTRY_COUNT_KEY, useActivationChecklist } from '../../hooks/useActivationChecklist';
import { useWarehouseGridOccupancy } from '../floor-planning/useWarehouseGrid';

const OPENING_BODY = 'Opening stock is counted in its own workflow. Recount bins here once opening stock is approved.';

export default function CountSetupWithContext(props: Omit<CountSetupDialogProps, 'inventoryInspection' | 'openingGuidance'>) {
  const navigate = useNavigate();
  const occupancy = useWarehouseGridOccupancy(true);
  const { firstEntry, firstEntryItems = [] } = useActivationChecklist();
  const { onClose } = props;

  // MI-D04: only canonical first entry (readiness says opening reconciliation
  // is required and incomplete) is opening inventory; everything else is
  // ordinary reconciliation and gets no guidance.
  const openingGuidance = useMemo<CountSetupOpeningGuidance | null>(() => {
    if (!firstEntry) return null;
    const count = firstEntryItems.find(item => item.key === FIRST_ENTRY_COUNT_KEY);
    if (!count || count.complete) return null;
    const action = count.action?.kind === 'navigate' ? count.action : undefined;
    return {
      title: 'Count opening stock',
      body: count.subtitle ?? OPENING_BODY,
      ...(action ? { action: { label: action.label, onOpen: () => { onClose(); navigate(action.route); } } } : {}),
    };
  }, [firstEntry, firstEntryItems, navigate, onClose]);

  return (
    <CountSetupDialog
      {...props}
      inventoryInspection={occupancy.data?.inventoryInspection}
      openingGuidance={openingGuidance}
    />
  );
}
