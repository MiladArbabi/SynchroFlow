import { getPermissionMatrix } from 'api-src/services/permissions/permissionSettings.service';
import { ACTION_ROLE_MAP, LOCKED_ACTIONS } from 'api-src/services/permissions/permissionPolicy';

jest.mock('@lasyncro/backend-core/db.js', () => ({ __esModule: true, default: () => ({
  where: () => ({ select: async () => [] }),
}) }));

it('GH-1381 represents all 70 permissions with readable workflow labels and preserves protected effective states', async () => {
  const matrix = await getPermissionMatrix(7);
  expect(matrix.actions).toHaveLength(70);
  expect(matrix.actions.map(item => item.action).sort()).toEqual(Object.keys(ACTION_ROLE_MAP).sort());
  for (const item of matrix.actions) {
    expect(item.label).not.toEqual(item.action);
    expect(item.label).not.toMatch(/:/);
    expect(item.domain).not.toEqual('Other');
    if (LOCKED_ACTIONS.has(item.action)) {
      for (const role of ['owner', 'admin', 'operator'] as const) {
        expect(item.permissions[role]).toEqual({ locked: true, granted: ACTION_ROLE_MAP[item.action].includes(role) });
      }
    }
  }
});
