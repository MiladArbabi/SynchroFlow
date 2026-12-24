/** GH-1392 — whether this phone may say that everything is saved. A Pick or Count save stays stored until its outcome is known. */
const PENDING = ['sf:recount-pending:', 'sf:pick-pending:v1:'];

export function saveUnconfirmed(): boolean {
  try { return Object.keys(localStorage).some(key => PENDING.some(prefix => key.startsWith(prefix))); } catch { return false; }
}
/** For a screen the worker cannot check the save from. */
export const whatIsSaved = (): string => saveUnconfirmed()
  ? 'Your last save isn’t confirmed. Open the task again to check it.' : 'Everything you confirmed is saved.';
