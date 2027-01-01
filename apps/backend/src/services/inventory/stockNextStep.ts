/**
 * INV-01: the one next-step rule for an item that is short (INV-EXCEPTION-01
 * contract, section 3). Pure: the same facts always give the same answer.
 * Counting ("is the number right?") and getting stock are separate questions,
 * so a count never blocks an order; it only becomes the first thing to do.
 */

export type StockRecordStep =
  | { type: 'open_count' | 'review_count'; countTaskId: string; warning: boolean }
  | { type: 'count'; warning: boolean }
  /** INV-02: no recorded stock; the merchant says in which bin the item was found. */
  | { type: 'count_in_bin'; warning: false }
  /** Release D, D6: the opening count has not reached this item, so its stock is unknown, not zero. */
  | { type: 'opening_count'; warning: false };

export type StockMainStep =
  | { type: 'receive' | 'open_draft' | 'on_the_way'; poId: string | null }
  | { type: 'check_problem_bin'; taskId: string | null }
  | { type: 'open_plan' }
  /** null: the item is low, but neither an order nor the forecast says how many are needed. */
  | { type: 'order'; quantity: number | null }
  | StockRecordStep;

/**
 * `waiting_for_stock` is only for an item that is short. With enough for every
 * waiting order it is `ready_to_release` when all of them can be released, and
 * `stock_covers_orders` when something other than stock still holds one back.
 */
export type StockWaiting = 'older_orders_first' | 'waiting_for_stock' | 'stock_covers_orders' | 'ready_to_release';

export type StockNextStep = {
  main: StockMainStep | null;
  /** Ordering stays possible while something else should be checked first. null quantity: the merchant decides how many. */
  order: { quantity: number | null } | null;
  /** Units still short after the main step; null when that cannot be known. */
  stillShort: number | null;
  waiting: StockWaiting | null;
};

export type StockNextStepFacts = {
  short: number;
  arrived: number;
  arrivedPoId: string | null;
  onTheWay: number;
  onTheWayPoId: string | null;
  draft: number;
  draftPoId: string | null;
  planned: number;
  toOrder: number;
  /** Release D, D6: the opening count has not reached this item, so every figure that starts from its stock is a guess. */
  uncounted?: boolean;
  problemBin: { quantity: number; unverified: boolean; taskId: string | null } | null;
  stockRecord: StockRecordStep | null;
  /** Owner or admin: may order, open a draft or plan, and start a count. */
  canPurchase: boolean;
  olderOrdersFirst: boolean;
  /** Every order waiting for this item could be released now, stock aside. */
  ordersReady: boolean;
  /** No order waits for this item: is what is left low, or enough? Absent when an order waits. */
  idle?: 'low' | 'enough';
  /** INV-04B: the forecast says to buy this many now. Absent without Reorder soon. */
  suggested?: number;
  /** Units already bought that `suggested` does not count: arrived, or still to come on a part-received order. */
  notInSuggestion?: number;
};

export function resolveStockNextStep(f: StockNextStepFacts): StockNextStep {
  const waiting: StockWaiting | null = f.olderOrdersFirst
    ? 'older_orders_first'
    : f.short > 0 ? null
    : f.ordersReady ? 'ready_to_release' : 'stock_covers_orders';
  if (f.short === 0 && f.uncounted && f.canPurchase) {
    const first = f.arrived > 0 || inProblemBin(f) ? lowStockStep(f) : f.stockRecord;
    return { main: first, order: { quantity: null }, stillShort: null, waiting: null };
  }
  if (f.short === 0) {
    const low = f.idle === 'low' ? lowStockStep(f) : null;
    return { ...withSuggestion(f, low), stillShort: 0, waiting: f.idle ? null : waiting };
  }

  // A quantity worked out from unknown stock is never suggested.
  const quantity = f.uncounted ? null : f.toOrder;
  const left = (units: number) => f.uncounted ? null : Math.max(0, units);
  const order = f.canPurchase && f.toOrder > 0 ? { quantity } : null;
  const inBin = f.problemBin;

  if (f.arrived > 0) {
    return {
      main: { type: 'receive', poId: f.canPurchase ? f.arrivedPoId : null },
      order, stillShort: left(f.short - f.arrived), waiting,
    };
  }
  if (inBin && (inBin.quantity > 0 || inBin.unverified)) {
    return {
      main: { type: 'check_problem_bin', taskId: inBin.taskId },
      order,
      stillShort: inBin.unverified ? null : left(f.short - inBin.quantity),
      waiting,
    };
  }
  if (f.onTheWay >= f.short) {
    return { main: { type: 'on_the_way', poId: f.canPurchase ? f.onTheWayPoId : null }, order: null, stillShort: 0, waiting };
  }
  const uncovered = left(f.short - f.onTheWay);
  if (!f.canPurchase) return { main: null, order: null, stillShort: uncovered, waiting: waiting ?? 'waiting_for_stock' };
  if (!order) {
    return {
      main: f.draft > 0 ? { type: 'open_draft', poId: f.draftPoId } : { type: 'open_plan' },
      order: null, stillShort: 0, waiting,
    };
  }
  // An open count, a below-zero record or stock not counted yet may change the figures: check it first.
  if (f.stockRecord && f.stockRecord.type !== 'count_in_bin' && (f.stockRecord.type !== 'count' || f.stockRecord.warning)) {
    return { main: f.stockRecord, order, stillShort: uncovered, waiting };
  }
  return { main: { type: 'order', quantity }, order: null, stillShort: 0, waiting };
}

/**
 * INV-04B: a suggested purchase follows the same order of steps as a shortage.
 * What the forecast left out is taken off first, for the button only, so a unit
 * that is already bought is never suggested again. A purchase that was started
 * is finished before another is offered.
 */
function withSuggestion(f: StockNextStepFacts, low: StockMainStep | null): Pick<StockNextStep, 'main' | 'order'> {
  if (!f.suggested || !f.canPurchase) return { main: low, order: null };
  const quantity = Math.max(0, f.suggested - (f.notInSuggestion ?? 0));
  const started = f.draft > 0 || f.planned > 0;
  if (f.arrived > 0 || f.problemBin && (f.problemBin.quantity > 0 || f.problemBin.unverified)) {
    return { main: lowStockStep(f), order: quantity > 0 && !started ? { quantity } : null };
  }
  if (quantity === 0) return { main: { type: 'on_the_way', poId: f.onTheWayPoId }, order: null };
  if (started) return { main: f.draft > 0 ? { type: 'open_draft', poId: f.draftPoId } : { type: 'open_plan' }, order: null };
  return { main: { type: 'order', quantity }, order: null };
}

const inProblemBin = ({ problemBin }: StockNextStepFacts) => problemBin !== null && (problemBin.quantity > 0 || problemBin.unverified);

/** Low with no order waiting: use what is already coming first, then offer Order without a quantity. */
function lowStockStep(f: StockNextStepFacts): StockMainStep | null {
  if (f.arrived > 0) return { type: 'receive', poId: f.canPurchase ? f.arrivedPoId : null };
  if (f.problemBin && (f.problemBin.quantity > 0 || f.problemBin.unverified)) return { type: 'check_problem_bin', taskId: f.problemBin.taskId };
  if (f.onTheWay > 0) return { type: 'on_the_way', poId: f.canPurchase ? f.onTheWayPoId : null };
  if (!f.canPurchase) return null;
  if (f.draft > 0) return { type: 'open_draft', poId: f.draftPoId };
  return f.planned > 0 ? { type: 'open_plan' } : { type: 'order', quantity: null };
}
