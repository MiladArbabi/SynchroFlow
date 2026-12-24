/** GH-1392 — the release gate for phone work, and the only one. */
import type { PhoneWorkflows } from './PhoneTaskPage';

/**
 * The task screens that exist on the phone. The phone can start only these, and the computer offers the phone only for
 * these. Empty until Slice 3 adds one, so merchants see no way in (R30).
 */
export const PHONE_WORKFLOWS: PhoneWorkflows = {};
