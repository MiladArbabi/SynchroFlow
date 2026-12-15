// apps/frontend/src/pages/problem-center/ProblemCenterAccessBoundary.tsx
import React from 'react';
import { Navigate } from 'react-router-dom';
import { Box } from '@mui/material';
import { useProblemCenterAccess } from './useProblemCenterAccess';
import { WAREHOUSE_BROWSER } from '../../runtime/warehouseBrowserRoutes';

/**
 * Problem Center page-access boundary (SF-UX-MAP-CONSOLIDATION-001 2M.8).
 *
 * Lives inside the persistent authenticated shell, around the destination
 * content only, so resolving the grant never unmounts AppLayout or the
 * tenant-scoped providers. Fail-closed: protected content mounts only after
 * current backend access evidence says can_access; denial or revocation
 * (polling / focus refresh in useProblemCenterAccess) redirects to Warehouse.
 * Role never implies access. Backend requireAction remains authoritative.
 */
export function ProblemCenterAccessBoundary({ children }: { children: React.ReactNode }) {
  const access = useProblemCenterAccess();
  if (!access.resolved) return <Box role="status">Checking Problem Center access…</Box>;
  if (!access.canAccess) return <Navigate to={WAREHOUSE_BROWSER.root} replace />;
  return <>{children}</>;
}
