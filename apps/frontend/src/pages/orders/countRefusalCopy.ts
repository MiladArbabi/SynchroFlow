// INV-02: why a count could not start, in plain words, with the screen that
// settles it. Matched on the server's stable code, never on its message.
export type CountRefusal = { message: string; link?: { label: string; to: string } };

const WAREHOUSE = { label: 'Open Warehouse', to: '/warehouse/operations' };
const PROBLEM_CENTER = { label: 'Open Problem Center', to: '/warehouse/problem-center' };

const REFUSALS: Record<string, CountRefusal> = {
  RECOUNT_LOCATION_PROTECTED: { message: 'This bin holds set-aside stock. It is handled in Problem Center.', link: PROBLEM_CENTER },
  RECOUNT_LOCATION_INELIGIBLE: { message: 'This bin is no longer in use. Choose another bin.' },
  RECOUNT_DISCOVERED_VARIANT_UNKNOWN: { message: 'This item is no longer in your shop.' },
  RECOUNT_DISCOVERED_VARIANT_NOT_ZERO: { message: 'This bin now has recorded stock of this item. Check the updated figures.' },
  RECOUNT_DISCOVERED_VARIANT_CUSTODY: { message: 'This item is reserved for orders in this bin. Finish picking first.', link: WAREHOUSE },
  RECOUNT_DISCOVERED_VARIANT_LABELLED: { message: 'Labelled units of this item are already recorded in this bin. Check each unit instead.', link: PROBLEM_CENTER },
  RECOUNT_CUSTODY_ACTIVE_STOW: { message: 'This item is still being put away. Finish that first.', link: WAREHOUSE },
  RECOUNT_CUSTODY_ACTIVE_PICK: { message: 'This item is being picked for orders. Finish picking first.', link: WAREHOUSE },
  RECOUNT_CUSTODY_ACTIVE_PROBLEM: { message: 'Problem Center is already handling this item.', link: PROBLEM_CENTER },
};
const UNKNOWN: CountRefusal = {
  message: 'The count could not be started. Check that this item still has recorded stock, then try again.',
};

export function countRefusal(error: unknown, problemCenterAccess: boolean): CountRefusal {
  const code = (error as { response?: { data?: { code?: string } } })?.response?.data?.code;
  const refusal = (code && REFUSALS[code]) || UNKNOWN;
  return refusal.link === PROBLEM_CENTER && !problemCenterAccess ? { message: refusal.message } : refusal;
}
