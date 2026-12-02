export type PhysicalPresenceOperation =
  | { action: 'register'; operation_id: string; unit: string; bin: string; previous: string | null }
  | { action: 'collect'; operation_id: string; unit: string; registration: string };

export function physicalPresenceStorageKey(scope: string) {
  return `sf:problem-bin:physical-presence:${scope}`;
}

export function readPendingPhysicalPresence(key: string) {
  const value = localStorage.getItem(key);
  if (value === null) return null;
  const operation = JSON.parse(value);
  if (!operation || typeof operation.operation_id !== 'string' || typeof operation.unit !== 'string' ||
      !(operation.action === 'register' && typeof operation.bin === 'string' &&
        (operation.previous === null || typeof operation.previous === 'string')) &&
      !(operation.action === 'collect' && typeof operation.registration === 'string')) {
    throw new Error('Pending scan could not be read.');
  }
  return operation as PhysicalPresenceOperation;
}
