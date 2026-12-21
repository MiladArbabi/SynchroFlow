// apps/frontend/src/pages/account-settings/PermissionsSettings.tsx
//
// PERMISSIONS SETTINGS (WM-19 v2)
// ---------------------------------
// Owner-only panel for configuring which roles can perform which actions.
// Renders a grouped permission matrix (domain → actions × roles).
// Locked actions are shown but not editable.
// Owner permissions are always granted and cannot be revoked.

import React, { useEffect, useState, useCallback } from 'react';
import {
  Box,
  Typography,
  Switch,
  Alert,
  CircularProgress,
  Chip,
  Tooltip,
  Divider,
  Button,
  Snackbar,
  Collapse,
} from '@mui/material';
import { ChevronDown, ChevronRight, Lock } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import {
  getPermissions,
  updatePermissions,
  type ActionPermission,
  type PermissionMatrix,
  type PermissionUpdate,
  type Role,
} from '../../api/permissions';

const ROLES: Role[] = ['owner', 'admin', 'operator'];

const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  operator: 'Operator',
};

const ROLE_COLORS: Record<Role, 'error' | 'warning' | 'info'> = {
  owner: 'error',
  admin: 'warning',
  operator: 'info',
};

// ─────────────────────────────────────────────
// DOMAIN GROUP
// ─────────────────────────────────────────────

function DomainGroup({
  domain,
  actions,
  pendingChanges,
  onToggle,
  isOwner,
}: {
  domain: string;
  actions: ActionPermission[];
  pendingChanges: Map<string, boolean>;
  onToggle: (action: string, role: Role, granted: boolean) => void;
  isOwner: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <Box sx={{ mb: 1 }}>
      <Button
        aria-expanded={expanded}
        aria-label={`${domain} permissions`}
        onClick={() => setExpanded(!expanded)}
        size="small"
        startIcon={expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        sx={{
          width: '100%',
          justifyContent: 'flex-start',
          px: 1,
          py: 0.75,
          color: 'text.secondary',
          textTransform: 'none',
          borderBottom: '1px solid',
          borderColor: 'divider',
          borderRadius: 0,
        }}
      >
        <Typography variant="caption" fontWeight={700} sx={{ letterSpacing: '0.07em' }}>
          {domain}
        </Typography>
      </Button>
      <Collapse in={expanded} timeout={160} unmountOnExit>

      {actions.map((item, idx) => (
        <Box
          key={item.action}
          sx={{
            display: 'flex',
            alignItems: 'center',
            px: 1,
            py: 0.5,
            borderRadius: 1,
            bgcolor: idx % 2 === 0 ? 'background.default' : 'transparent',
          }}
        >
          {/* Action label */}
          <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Typography variant="body2" fontSize={12}>
              {item.label}
            </Typography>
            {item.permissions.owner.locked ? (
              <Tooltip title="Protected permission: granted or denied by backend authority and cannot be changed here">
                <Chip icon={<Lock size={10} />} label="Protected" size="small" variant="outlined"
                  sx={{ height: 18, fontSize: 9, '& .MuiChip-icon': { ml: 0.5 } }} />
              </Tooltip>
            ) : (
              <Chip label="Configurable" size="small" variant="outlined"
                sx={{ height: 18, fontSize: 9, color: 'text.secondary' }} />
            )}
          </Box>

          {/* Toggle per role */}
          {ROLES.map((role) => {
            const perm = item.permissions[role];
            const pendingKey = `${item.action}:${role}`;
            const currentValue = pendingChanges.has(pendingKey)
              ? pendingChanges.get(pendingKey)!
              : perm.granted;

            const isLocked = perm.locked || role === 'owner';
            const canEdit = isOwner && !isLocked;

            return (
              <Box key={role} sx={{ width: 80, display: 'flex', justifyContent: 'center' }}>
                {!canEdit ? (
                  <Typography variant="caption" aria-label={`${item.label}: ${ROLE_LABELS[role]} ${currentValue ? 'Granted' : 'Denied'}`}>
                    {currentValue ? 'Granted' : 'Denied'}
                  </Typography>
                ) : (
                  <Switch size="small" checked={currentValue}
                    inputProps={{ role: 'switch', 'aria-label': `${item.label}: ${ROLE_LABELS[role]}` }}
                    onChange={(e) => onToggle(item.action, role, e.target.checked)} />
                )}
              </Box>
            );
          })}
        </Box>
      ))}
      </Collapse>
    </Box>
  );
}

// ─────────────────────────────────────────────
// MAIN COMPONENT
// ─────────────────────────────────────────────

const PermissionsSettings: React.FC = () => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';

  const [matrix, setMatrix] = useState<PermissionMatrix | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingChanges, setPendingChanges] = useState<Map<string, boolean>>(new Map());
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    getPermissions()
      .then(setMatrix)
      .catch(() => setError('Failed to load permissions.'))
      .finally(() => setLoading(false));
  }, []);

  const handleToggle = useCallback((action: string, role: Role, granted: boolean) => {
    setPendingChanges((prev) => {
      const next = new Map(prev);
      next.set(`${action}:${role}`, granted);
      return next;
    });
  }, []);

  const handleSave = async () => {
    if (!isOwner || saving || pendingChanges.size === 0) return;
    setSaving(true);
    setSaveError(null);

    const updates: PermissionUpdate[] = Array.from(pendingChanges.entries()).map(([key, granted]) => {
      const separator = key.lastIndexOf(':');
      const action = key.slice(0, separator);
      const role = key.slice(separator + 1) as Role;
      return { action, role, granted };
    });

    let result: Awaited<ReturnType<typeof updatePermissions>> | null = null;
    setSaveSuccess(false);

    try {
      result = await updatePermissions(updates);
    } catch {
      setSaveError('Unable to confirm permission changes.');
    }

    try {
      const fresh = await getPermissions();
      setMatrix(fresh);
      setPendingChanges(new Map());

      if (result?.rejected.length) {
        setSaveError(`${result.rejected.length} change(s) rejected. Current permissions are shown.`);
      } else if (result && result.applied === updates.length) {
        setSaveSuccess(true);
      }
    } catch {
      setMatrix(null);
      setPendingChanges(new Map());
      setError('Unable to confirm current permissions. Reopen Role permissions to refresh.');
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = () => {
    setPendingChanges(new Map());
    setSaveError(null);
  };

  // Group actions by domain
  const grouped: Record<string, ActionPermission[]> = matrix
    ? matrix.actions.reduce<Record<string, ActionPermission[]>>((acc: Record<string, ActionPermission[]>, item: ActionPermission) => {
        if (!acc[item.domain]) acc[item.domain] = [];
        acc[item.domain].push(item);
        return acc;
      }, {})
    : {};

  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', pt: 4 }}>
        <CircularProgress size={24} />
      </Box>
    );
  }

  if (error) {
    return <Alert severity="error">{error}</Alert>;
  }

  return (
    <Box>
      {!isOwner && (
        <Typography variant="body2" color="warning.main" fontWeight={500} sx={{ mb: 1 }}>
          View only — only owners can change permissions.
        </Typography>
      )}
      <Box
        data-testid="permission-role-headings"
        sx={{
          position: 'sticky',
          top: 8,
          zIndex: 2,
          display: 'flex',
          alignItems: 'center',
          minHeight: 36,
          mb: 0.5,
          px: 1,
          bgcolor: 'var(--surface)',
          borderBottom: '1px solid',
          borderColor: 'divider',
        }}
      >
        <Box sx={{ flex: 1 }} />
        {ROLES.map((role) => (
          <Box key={role} sx={{ width: 80, textAlign: 'center' }}>
            <Chip
              label={ROLE_LABELS[role]}
              size="small"
              color={ROLE_COLORS[role]}
              variant="outlined"
              sx={{ fontSize: 10, height: 20 }}
            />
          </Box>
        ))}
      </Box>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', mb: 1 }}>
        {isOwner && pendingChanges.size > 0 && (
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Button size="small" onClick={handleDiscard} disabled={saving}>
              Discard
            </Button>
            <Button
              size="small"
              variant="contained"
              onClick={() => void handleSave()}
              disabled={saving}
            >
              {saving ? 'Saving...' : `Save ${pendingChanges.size} change${pendingChanges.size > 1 ? 's' : ''}`}
            </Button>
          </Box>
        )}
      </Box>

      {saveError && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setSaveError(null)}>
          {saveError}
        </Alert>
      )}

      {Object.entries(grouped).map(([domain, actions], idx) => (
        <React.Fragment key={domain}>
          {idx > 0 && <Divider sx={{ my: 2 }} />}
          <DomainGroup
            domain={domain}
            actions={actions}
            pendingChanges={pendingChanges}
            onToggle={handleToggle}
            isOwner={isOwner}
          />
        </React.Fragment>
      ))}

      <Snackbar
        open={saveSuccess}
        autoHideDuration={3000}
        onClose={() => setSaveSuccess(false)}
        message="Permissions saved successfully"
      />
    </Box>
  );
};

export default PermissionsSettings;