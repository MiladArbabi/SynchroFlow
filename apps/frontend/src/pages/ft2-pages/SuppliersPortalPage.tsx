// apps/frontend/src/pages/ft2-pages/SuppliersPortalPage.tsx
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Route, Routes, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Box } from '@mui/material';
import { useSpotlight } from '../../hooks/useSpotlight';
import { SuppliersPortalModuleFT2 } from '@lasyncro/suppliers-portal';
import { CommercialGate } from '../../components/CommercialGate';
import type {
  PurchaseOrderStatus,
  PoLineItem,
  CreateSupplierInput,
  CreatePoInput,
  Supplier,
  PreferenceRow,
  SupplierAccumulation,
  SuppliersPortalPageProps,
} from '@lasyncro/suppliers-portal';

type ReceiveAssigneesStatus = NonNullable<SuppliersPortalPageProps['receiveAssigneesStatus']>;

type ReceiveTeamMember = {
  user_id: number;
  first_name: string | null;
  last_name: string | null;
  role: string;
};

type ExistingReceiveJob = {
  receive_job_id: string;
  status: string;
  assigned_operator_id: number | null;
  started_at: string | null;
};
import { useSuppliersPortal } from '../suppliers-portal/useSuppliersPortal';
import { useSupplierPerformance } from '../suppliers-portal/useSupplierPerformance';
import { VariantDetailModalHost } from './VariantDetailModalHost';
import { isAxiosError } from 'axios';
import { axiosInstance } from 'api/axiosConfig';
import { useAuth } from 'contexts/AuthContext';

/**
 * SUPPLIERS PORTAL GATE PAGE
 * ---------------------------
 * Thin wrapper — data fetching via useSuppliersPortal hook,
 * API callbacks wired here and injected into SuppliersPortalModuleFT2.
 *
 * All HTTP calls live here — module stays decoupled.
 */
export default function SuppliersPortalPage() {
  const { data, isLoading, isError, refetch, refetchPurchaseOrders } = useSuppliersPortal();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const currentUserId =
    user?.id ?? (user as { userId?: number } | null)?.userId ?? null;
  const currentUserRole =
    (user as { role?: string } | null)?.role ?? 'operator';

  const canManageReceiveAssignment =
    currentUserId != null &&
    (currentUserRole === 'owner' || currentUserRole === 'admin');

  const receiveTeam = useQuery<{ operators: ReceiveTeamMember[] }>({
    queryKey: ['operators', 'team'],
    queryFn: async () => {
      const { data } = await axiosInstance.get('/api/v1/operators/receive-assignees');
      return data;
    },
    enabled: canManageReceiveAssignment,
    staleTime: 5 * 60_000,
  });

  // WS-UX-01 S2 — an unloaded roster is never proof of who is eligible.
  const receiveAssigneesStatus: ReceiveAssigneesStatus = !canManageReceiveAssignment
    ? 'unavailable'
    : receiveTeam.isError
      ? 'error'
      : receiveTeam.isSuccess
        ? 'ready'
        : 'loading';

  // GH-1109: assignment choices are deliberately narrow:
  // authenticated dispatcher ("Me") + warehouse operators.
  // Other owners/admins are not presented as generic assignment targets.
  const teamAssignableOperators = (receiveTeam.data?.operators ?? [])
    .filter(
      (member) =>
        member.user_id === currentUserId ||
        member.role === 'operator'
    )
    .map((member) => ({
      id: member.user_id,
      name:
        [member.first_name, member.last_name]
          .filter(Boolean)
          .join(' ')
          .trim() || `Operator ${member.user_id}`,
      role: member.role,
    }));
  const spotlightPoSendFlow     = useSpotlight('po_send_flow');
  // GH-1109 residual: teaches dispatcher/owner/admin that assignment sends
  // work to Warehouse → Operations → Receiving without starting it.
  const spotlightReceiveDispatchAssignment = useSpotlight('receive_dispatch_assignment');
  // Read demand module handoff params — pre-open PO dialog with variant pre-filled
  const demandAction = searchParams.get('action');
  const demandVariantId = searchParams.get('variantId');
  const demandSku = searchParams.get('sku');
  const demandQty = searchParams.get('qty');
  const demandDescription = searchParams.get('description');

  // Clear params after reading — prevent re-trigger on refresh. INV-01: only
  // once the purchase order view is mounted (ClearCreatePoRequest below).
  // Clearing while plan access was still loading emptied the form.
  const clearCreatePoRequest = useCallback(() => {
    if (demandAction === 'create-po') {
      setSearchParams({}, { replace: true });
    }
  }, [demandAction, setSearchParams]);

  const handleFetchLineItems = useCallback(async (poId: string): Promise<PoLineItem[]> => {
    const { data } = await axiosInstance.get(`/api/v1/suppliers/purchase-orders/${poId}/line-items`);
    return data.line_items;
  }, []);

  const handleUpdatePoStatus = useCallback(async (
    poId: string,
    status: PurchaseOrderStatus,
    actualDeliveryDate?: string
  ) => {
    await axiosInstance.patch(`/api/v1/suppliers/purchase-orders/${poId}/status`, {
      status,
      actual_delivery_date: actualDeliveryDate,
    });
    refetch();
  }, [refetch]);

  const handleCreateSupplier = useCallback(async (input: CreateSupplierInput): Promise<Supplier> => {
    const { data } = await axiosInstance.post('/api/v1/suppliers', input);
    refetch();
    return data.supplier;
  }, [refetch]);

  const handleUpdateSupplier = useCallback(async (id: number, input: CreateSupplierInput): Promise<Supplier> => {
    const { data } = await axiosInstance.patch(`/api/v1/suppliers/${id}`, input);
    refetch();
    return data.supplier;
  }, [refetch]);

  const handleDeleteSupplier = useCallback(async (id: number): Promise<void> => {
    await axiosInstance.delete(`/api/v1/suppliers/${id}`);
    refetch();
  }, [refetch]);

  // GH-1262 S1 R10-C: the dialog owns the operation key; it travels only as
  // the required Idempotency-Key header. Fail closed rather than send a
  // create the server cannot deduplicate.
  const handleCreatePo = useCallback(async (
    input: CreatePoInput,
    options: { idempotencyKey: string },
  ): Promise<void> => {
    const idempotencyKey = options?.idempotencyKey?.trim();
    if (!idempotencyKey) throw new Error('Idempotency-Key is required to create a purchase order');
    await axiosInstance.post('/api/v1/suppliers/purchase-orders', input, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
    refetch();
  }, [refetch]);

  const handleSearchVariants = useCallback(async (q: string) => {
    const { data } = await axiosInstance.get(`/api/v1/suppliers/variants/search?q=${encodeURIComponent(q)}`);
    return data.variants ?? [];
  }, []);

  const handleFetchPreferences = useCallback(async (): Promise<PreferenceRow[]> => {
  const { data } = await axiosInstance.get('/api/v1/suppliers/preferences');
  return data.preferences ?? [];
}, []);

const handleDeletePreference = useCallback(async (id: string): Promise<void> => {
    await axiosInstance.delete(`/api/v1/suppliers/preferences/${id}`);
  }, []);

  // §8 MOQ Accumulation — sourcing-recommendation-playbook.md §8
  const handleFetchReorderRequests = useCallback(async (): Promise<SupplierAccumulation[]> => {
    const { data } = await axiosInstance.get('/api/v1/suppliers/reorder-requests');
    return data.by_supplier ?? [];
  }, []);

  const handleDeleteReorderRequest = useCallback(async (id: string): Promise<void> => {
    await axiosInstance.delete(`/api/v1/suppliers/reorder-requests/${id}`);
  }, []);

  const handleConvertReorderRequests = useCallback(async (supplierId: number, overrideMoq?: boolean): Promise<{ po_id: string }> => {
    // SRC-01b: a 422 carries an actionable gate reason in data.error — rethrow
    // it as a plain Error so the module can render it instead of swallowing it.
    try {
      const { data } = await axiosInstance.post('/api/v1/suppliers/reorder-requests/convert', {
        supplier_id: supplierId,
        ...(overrideMoq ? { override_moq: true } : {}),
      });
      refetch();
      return data;
    } catch (err: unknown) {
      // SRC-01b: the 422 gate reason lives in the response body. Narrow rather
      // than cast, so a non-HTTP failure still surfaces something meaningful.
      const gateReason = isAxiosError<{ error?: string }>(err)
        ? err.response?.data?.error
        : undefined;
      throw new Error(gateReason ?? 'Failed to create purchase order');
    }
  }, [refetch]);

  /**
   * RECEIVE DISPATCH
   * ----------------
   * Normal creation requires an assignee.
   *
   * A 409 with an existing job is not automatically success: legacy pending,
   * unstarted work may be recovered through the assignment endpoint, but work
   * that has already started must never be silently reassigned or opened under
   * a newly selected operator.
   */
  const handleCreateReceiveJob = useCallback(async (
    poId: string,
    input: { assigned_operator_id: number }
  ): Promise<{ receive_job_id: string }> => {
    try {
      const { data } = await axiosInstance.post(
        `/api/v1/suppliers/purchase-orders/${poId}/receive-jobs`,
        input
      );
      return data;
    } catch (err: unknown) {
      if (!isAxiosError<{ receive_job_id?: string; error?: string }>(err)) {
        throw err;
      }

      const existingJobId = err.response?.data?.receive_job_id;
      if (err.response?.status !== 409 || !existingJobId) {
        throw err;
      }

      const { data: existingData } = await axiosInstance.get<{
        job: ExistingReceiveJob;
      }>(
        `/api/v1/suppliers/receive-jobs/${existingJobId}`
      );

      const existing = existingData.job;

      if (
        existing.status !== 'pending' ||
        existing.started_at != null
      ) {
        // WS-UX-01 S2 — refusals carry the conflict status so the module
        // reconciles the PO instead of re-enabling stale controls.
        throw Object.assign(
          new Error('Receive work has already started and cannot be reassigned.'),
          { status: 409 }
        );
      }

      if (
        existing.assigned_operator_id ===
        input.assigned_operator_id
      ) {
        return { receive_job_id: existingJobId };
      }

      if (existing.assigned_operator_id != null) {
        throw Object.assign(
          new Error('Receive work is already assigned to another operator.'),
          { status: 409 }
        );
      }

      // Legacy recovery only. Unassigned pending work may be assigned here.
      // The backend repeats the pending/unstarted check atomically, so a
      // concurrent claim or reassignment still wins safely.
      await axiosInstance.patch(
        `/api/v1/suppliers/receive-jobs/${existingJobId}/assignment`,
        input
      );

      return { receive_job_id: existingJobId };
    }
  }, []);

  // GH-1143 RECEIVE-REASSIGN-UI-01 — explicit owner/admin reassignment of an
  // existing pending/unstarted Receive job. Distinct from
  // handleCreateReceiveJob's GH-1109 legacy-recovery branch above, which
  // exists only to recover an unassigned/self-assigned pending job and
  // deliberately throws rather than reassigning work already assigned to a
  // different operator. Uses the same canonical assignment PATCH; the
  // backend re-validates pending/unstarted state atomically.
  const handleReassignReceiveJob = useCallback(async (
    jobId: string,
    operatorId: number
  ): Promise<void> => {
    await axiosInstance.patch(`/api/v1/suppliers/receive-jobs/${jobId}/assignment`, {
      assigned_operator_id: operatorId,
    });
    refetch();
  }, [refetch]);

  // WS-UX-01 S3 — canonical Receive job read for the inline brief and for
  // reconciling an uncertain claim. Read-only.
  const handleFetchReceiveJob = useCallback(async (jobId: string) => {
    const { data: job } = await axiosInstance.get(`/api/v1/suppliers/receive-jobs/${jobId}`);
    return job;
  }, []);

  // WS-UX-01 S3 — claim is the single backend start transition. Exactly one
  // request per call; the module owns reconciliation and never retries.
  const handleClaimReceiveJob = useCallback(async (jobId: string): Promise<void> => {
    await axiosInstance.post(`/api/v1/suppliers/receive-jobs/${jobId}/claim`);
  }, []);

  const [openItemId, setOpenItemId] = useState<string | null>(null);
  const sharedProps = {
    onOpenItem: setOpenItemId,
    data,
    isLoading,
    isError,
    onRefresh: refetch,
    onReconcilePurchaseOrders: refetchPurchaseOrders,
    onFetchLineItems: handleFetchLineItems,
    onUpdatePoStatus: handleUpdatePoStatus,
    onCreateSupplier: handleCreateSupplier,
    onUpdateSupplier: handleUpdateSupplier,
    onDeleteSupplier: handleDeleteSupplier,
    onCreatePo: handleCreatePo,
    onCreateReceiveJob: handleCreateReceiveJob,
    onReassignReceiveJob: handleReassignReceiveJob,
    onFetchReceiveJob: handleFetchReceiveJob,
    onClaimReceiveJob: handleClaimReceiveJob,
    currentUserId,
    teamAssignableOperators,
    receiveAssigneesStatus,
    onRetryReceiveAssignees: () => { void receiveTeam.refetch(); },
    canManageReceiveAssignment,
    onSearchVariants: handleSearchVariants,
    spotlights: {
      poSendFlow:     { isDismissed: spotlightPoSendFlow.isDismissed,     dismiss: spotlightPoSendFlow.dismiss },
      receiveDispatchAssignment: {
        isDismissed: spotlightReceiveDispatchAssignment.isDismissed,
        dismiss: spotlightReceiveDispatchAssignment.dismiss,
      },
    },
    autoOpenCreatePo: demandAction === 'create-po',
    prefilledLineItem: demandAction === 'create-po' && (demandDescription ?? demandSku) ? {
      description: demandDescription ?? demandSku ?? '',
      quantity_ordered: demandQty ? parseInt(demandQty, 10) : 1,
      lasyncro_variant_id: demandVariantId ?? undefined,
    } : undefined,
  };

  // INV-04B: planned orders and preferences are purchasing.sourcing, for owners and
  // admins. Without it nothing is asked for and nothing is shown.
  const planning = {
    onFetchPreferences: handleFetchPreferences,
    onDeletePreference: handleDeletePreference,
    onFetchReorderRequests: handleFetchReorderRequests,
    onDeleteReorderRequest: handleDeleteReorderRequest,
    onConvertReorderRequests: handleConvertReorderRequests,
  };
  const purchasing = (view: 'pos' | 'suppliers', performance?: ReturnType<typeof useSupplierPerformance>) => {
    const basic = <SuppliersPortalModuleFT2 view={view} {...sharedProps} {...performance} />;
    return canManageReceiveAssignment ? (
      <CommercialGate capabilityId="purchasing.sourcing" fallback={basic}>
        <SuppliersPortalModuleFT2 view={view} {...sharedProps} {...performance} {...planning} />
      </CommercialGate>
    ) : basic;
  };

  return (
    // COMMERCIAL-ACCESS-ARCH-01 P0-A2B / P0-A3-5: the outer purchasing.core
    // (every plan) gate owns the Purchasing module — a direct URL into
    // /suppliers-portal/* must not bypass it. Purchase orders and Suppliers inherit it.
    <CommercialGate capabilityId="purchasing.core">
      {/* WS-UX-01 S4 — route root fills AppLayout's content box (same chain as
          OrderFlowPage), so Purchase orders can own its scrolling instead of guessing
          the shell height. Other views keep their natural height. */}
      <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <Routes>
        <Route path="/" element={<>{purchasing('pos')}<ClearCreatePoRequest onMounted={clearCreatePoRequest} /></>} />
        <Route path="/suppliers" element={<WithSupplierPerformance render={(performance) => purchasing('suppliers', performance)} />} />
      </Routes>
      </Box>
      <VariantDetailModalHost variantId={openItemId} onClose={() => setOpenItemId(null)} />
    </CommercialGate>
  );
}

/** Release D, D3 — return data is read on the Suppliers view only. */
function WithSupplierPerformance({ render }: { render: (performance: ReturnType<typeof useSupplierPerformance>) => ReactNode }) {
  return <>{render(useSupplierPerformance())}</>;
}

/** Runs after the purchase order view beside it has read the request. */
function ClearCreatePoRequest({ onMounted }: { onMounted: () => void }) {
  useEffect(() => { onMounted(); }, [onMounted]);
  return null;
}
