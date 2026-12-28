/** GH-1392 — the release gate for phone work, and the only one. */
import { PhoneCountPage } from './PhoneCountPage';
import { PhonePickPage } from './PhonePickPage';
import type { PhoneWorkflows } from './PhoneTaskPage';

/**
 * The task screens that exist on the phone. The phone can start only these, and the computer offers the phone only for
 * these (R30). It decides what is shown, never who may do it: the server checks every request.
 */
export const PHONE_WORKFLOWS: PhoneWorkflows = { pick: PhonePickPage, count: PhoneCountPage };
