import type { StockDelivery } from './useOrderDetail';

/**
 * INV-01: one line about stock that is on the way. The date is the PO's
 * calendar date and is never shifted by time zone. Same overdue rule as the
 * purchase order list: before today's local date, and due today is not overdue.
 */
export function calendarDate(value: string | null): Date | null {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value) : null;
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
}

function isPast(value: string | null, today: Date): boolean {
  const date = calendarDate(value);
  return date !== null && date < new Date(today.getFullYear(), today.getMonth(), today.getDate());
}

/** The PO needs a look: its date has passed, or it never had one. */
export function needsDeliveryCheck(delivery: StockDelivery | undefined, today = new Date()): boolean {
  return !delivery || delivery.expectedDate === null || isPast(delivery.expectedDate, today);
}

export function onTheWayLine(deliveries: StockDelivery[], today = new Date()): string | null {
  const coming = deliveries.filter((d) => d.stage === 'on_the_way');
  if (coming.length === 0) return null;
  // The server sends the earliest date first and undated purchase orders last.
  const [first, ...rest] = coming;
  const more = rest.length > 0 ? `, +${rest.length} more` : '';
  const date = calendarDate(first.expectedDate);
  if (!date) return `${coming.reduce((sum, d) => sum + d.quantity, 0)} on the way, no date`;
  const past = isPast(first.expectedDate, today);
  if (past && first.partReceived) return `${first.quantity} still to come, date not updated${more}`;
  const day = date.toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' as const } : {}),
  });
  return `${first.quantity} expected ${day}${past ? ', overdue' : ''}${more}`;
}
