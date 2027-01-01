// INV-01 T7 — every row and tie of the next-step rule.
import { firstUseStockDestination } from '../../../apps/backend/src/services/alerts/lowStockAlertAction';
import { resolveStockNextStep, type StockNextStepFacts } from 'api-src/services/inventory/stockNextStep';

// Loading the real alert destination also loads stock supply's persistence dependencies.
jest.mock('@lasyncro/backend-core/db.js', () => {
  const unexpectedDatabaseAccess = () => {
    throw new Error('UNEXPECTED_DATABASE_ACCESS_IN_STOCK_NEXT_STEP_UNIT_TEST');
  };
  return {
    __esModule: true,
    default: jest.fn(unexpectedDatabaseAccess),
    systemQuery: jest.fn(unexpectedDatabaseAccess),
    withTenant: jest.fn(unexpectedDatabaseAccess),
  };
});

const facts = (over: Partial<StockNextStepFacts>): StockNextStepFacts => ({
  short: 10, arrived: 0, arrivedPoId: null, onTheWay: 0, onTheWayPoId: null, draft: 0, draftPoId: null, planned: 0, toOrder: 10,
  problemBin: { quantity: 0, unverified: false, taskId: null }, stockRecord: { type: 'count', warning: false },
  canPurchase: true, olderOrdersFirst: false, ordersReady: false, ...over,
});
const bin = { quantity: 3, unverified: false, taskId: 'case' };

describe('INV-01 T7 — next step', () => {
  it.each<[string, Partial<StockNextStepFacts>, object]>([
    ['1 nothing short, an order is still held back', { short: 0, toOrder: 0 }, { main: null, order: null, waiting: 'stock_covers_orders' }],
    ['1 nothing short, every order can be released', { short: 0, toOrder: 0, ordersReady: true }, { main: null, order: null, waiting: 'ready_to_release' }],
    ['short is never called ready', { ordersReady: true }, { main: { type: 'order' }, waiting: null }],
    ['1 nothing short, older orders first', { short: 0, toOrder: 0, olderOrdersFirst: true }, { main: null, waiting: 'older_orders_first' }],
    ['2 arrived', { arrived: 4, arrivedPoId: 'po', toOrder: 6 }, { main: { type: 'receive', poId: 'po' }, order: { quantity: 6 }, stillShort: 6 }],
    ['2 before 3', { arrived: 4, arrivedPoId: 'po', toOrder: 6, problemBin: bin }, { main: { type: 'receive', poId: 'po' }, order: { quantity: 6 } }],
    ['2 arrived covers everything', { arrived: 10, arrivedPoId: 'po', toOrder: 0 }, { main: { type: 'receive', poId: 'po' }, order: null, stillShort: 0 }],
    ['3 Problem Bin', { problemBin: bin }, { main: { type: 'check_problem_bin', taskId: 'case' }, order: { quantity: 10 }, stillShort: 7 }],
    ['3 presence not proven', { problemBin: { quantity: 0, unverified: true, taskId: 'case' } }, { main: { type: 'check_problem_bin', taskId: 'case' }, order: { quantity: 10 }, stillShort: null }],
    ['3 before 4', { problemBin: bin, onTheWay: 10, toOrder: 0 }, { main: { type: 'check_problem_bin', taskId: 'case' }, order: null }],
    ['4 on the way covers it', { onTheWay: 10, onTheWayPoId: 'po', toOrder: 0 }, { main: { type: 'on_the_way', poId: 'po' }, order: null, stillShort: 0 }],
    ['4 before 5', { onTheWay: 10, onTheWayPoId: 'po', draft: 4, draftPoId: 'd', toOrder: 0 }, { main: { type: 'on_the_way', poId: 'po' } }],
    ['5 draft covers the rest', { onTheWay: 4, draft: 6, draftPoId: 'd', toOrder: 0 }, { main: { type: 'open_draft', poId: 'd' }, order: null }],
    ['5 plan covers the rest', { onTheWay: 4, planned: 6, toOrder: 0 }, { main: { type: 'open_plan' }, order: null }],
    ['5 draft and plan together', { draft: 4, draftPoId: 'd', planned: 6, toOrder: 0 }, { main: { type: 'open_draft', poId: 'd' } }],
    ['6 order', {}, { main: { type: 'order', quantity: 10 }, order: null, stillShort: 0 }],
    ['6 only the part nothing covers', { onTheWay: 3, draft: 2, toOrder: 5 }, { main: { type: 'order', quantity: 5 } }],
    ['I1 below zero', { stockRecord: { type: 'count', warning: true } }, { main: { type: 'count', warning: true }, order: { quantity: 10 } }],
    ['I1 count open', { stockRecord: { type: 'open_count', countTaskId: 'c', warning: false } }, { main: { type: 'open_count', countTaskId: 'c' }, order: { quantity: 10 } }],
    ['I1 count in review', { stockRecord: { type: 'review_count', countTaskId: 'c', warning: false } }, { main: { type: 'review_count' }, order: { quantity: 10 } }],
    ['operator: no order, draft or PO link', { canPurchase: false, draft: 4, draftPoId: 'd', stockRecord: null }, { main: null, order: null, waiting: 'waiting_for_stock' }],
    ['operator: arrived without PO link', { canPurchase: false, arrived: 4, arrivedPoId: 'po' }, { main: { type: 'receive', poId: null }, order: null }],
    ['no Problem Center access', { problemBin: null }, { main: { type: 'order', quantity: 10 } }],
  ])('%s', (_name, over, expected) => {
    expect(resolveStockNextStep(facts(over))).toMatchObject(expected);
  });
});

describe('INV-02 — item panel rule', () => {
  const idle = { short: 0, toOrder: 0 };
  it.each<[string, Partial<StockNextStepFacts>, object]>([
    ['low, no order waiting', { ...idle, idle: 'low' }, { main: { type: 'order', quantity: null }, order: null, stillShort: 0, waiting: null }],
    ['enough, no order waiting', { ...idle, idle: 'enough' }, { main: null, order: null, waiting: null }],
    ['low, arrived first', { ...idle, idle: 'low', arrived: 4, arrivedPoId: 'po' }, { main: { type: 'receive', poId: 'po' }, waiting: null }],
    ['low, then Problem Bin', { ...idle, idle: 'low', problemBin: bin, onTheWay: 4 }, { main: { type: 'check_problem_bin', taskId: 'case' } }],
    ['low, then on the way', { ...idle, idle: 'low', onTheWay: 1, onTheWayPoId: 'po', draft: 2 }, { main: { type: 'on_the_way', poId: 'po' } }],
    ['low, then draft', { ...idle, idle: 'low', draft: 2, draftPoId: 'd', planned: 1 }, { main: { type: 'open_draft', poId: 'd' } }],
    ['low, then plan', { ...idle, idle: 'low', planned: 1 }, { main: { type: 'open_plan' } }],
    ['low, operator', { ...idle, idle: 'low', canPurchase: false, draft: 2, draftPoId: 'd' }, { main: null, order: null, waiting: null }],
    ['no recorded stock never puts Count first', { stockRecord: { type: 'count_in_bin', warning: false } }, { main: { type: 'order', quantity: 10 }, order: null }],
  ])('%s', (_name, over, expected) => {
    expect(resolveStockNextStep(facts(over))).toMatchObject(expected);
  });
});

// B1 of the independent review: the forecast suggests 30 and leaves out what has arrived
// or is still to come on a part-received order (`notInSuggestion`).
describe('INV-04B B1 — a suggested quantity and purchases that already exist', () => {
  const soon = { short: 0, toOrder: 0, idle: 'enough' as const, suggested: 30 };
  it.each<[string, Partial<StockNextStepFacts>, object]>([
    ['nothing bought yet', soon, { main: { type: 'order', quantity: 30 }, order: null }],
    ['more than 3 left, arrived covers it', { ...soon, arrived: 100, arrivedPoId: 'po', notInSuggestion: 100 }, { main: { type: 'receive', poId: 'po' }, order: null }],
    ['stock covers waiting orders, arrived covers it', { ...soon, idle: undefined, arrived: 100, arrivedPoId: 'po', notInSuggestion: 100 }, { main: { type: 'receive', poId: 'po' }, order: null, waiting: 'stock_covers_orders' }],
    ['low, arrived covers it', { ...soon, idle: 'low', arrived: 100, arrivedPoId: 'po', notInSuggestion: 100 }, { main: { type: 'receive', poId: 'po' }, order: null }],
    ['arrived covers a part', { ...soon, arrived: 10, arrivedPoId: 'po', notInSuggestion: 10 }, { main: { type: 'receive', poId: 'po' }, order: { quantity: 20 } }],
    ['low, a part-received order covers it', { ...soon, idle: 'low', onTheWay: 40, onTheWayPoId: 'po', notInSuggestion: 40 }, { main: { type: 'on_the_way', poId: 'po' }, order: null }],
    ['more than 3 left, a part-received order covers it', { ...soon, onTheWay: 30, onTheWayPoId: 'po', notInSuggestion: 30 }, { main: { type: 'on_the_way', poId: 'po' }, order: null }],
    ['a part-received order covers a part', { ...soon, onTheWay: 12, onTheWayPoId: 'po', notInSuggestion: 12 }, { main: { type: 'order', quantity: 18 }, order: null }],
    ['an ordered purchase is not deducted twice', { ...soon, onTheWay: 12, onTheWayPoId: 'po' }, { main: { type: 'order', quantity: 30 }, order: null }],
    ['more than 3 left, in draft', { ...soon, draft: 30, draftPoId: 'd' }, { main: { type: 'open_draft', poId: 'd' }, order: null }],
    ['low, in draft, with too little on the way', { ...soon, idle: 'low', draft: 30, draftPoId: 'd', onTheWay: 5, onTheWayPoId: 'po' }, { main: { type: 'open_draft', poId: 'd' }, order: null }],
    ['more than 3 left, planned', { ...soon, planned: 30 }, { main: { type: 'open_plan' }, order: null }],
    ['arrived before draft', { ...soon, draft: 30, draftPoId: 'd', arrived: 10, arrivedPoId: 'po', notInSuggestion: 10 }, { main: { type: 'receive', poId: 'po' }, order: null }],
    ['a draft that is no longer needed', { ...soon, draft: 30, draftPoId: 'd', onTheWay: 30, onTheWayPoId: 'po', notInSuggestion: 30 }, { main: { type: 'on_the_way', poId: 'po' }, order: null }],
    ['Problem Bin first', { ...soon, problemBin: bin }, { main: { type: 'check_problem_bin', taskId: 'case' }, order: { quantity: 30 } }],
    ['no right to buy', { ...soon, canPurchase: false, draft: 30, draftPoId: 'd' }, { main: null, order: null }],
  ])('%s', (_name, over, expected) => {
    expect(resolveStockNextStep(facts(over))).toMatchObject(expected);
  });
});

describe('INV-01 — first-use stock destination', () => {
  it.each([
    [[0, 3], '/inventory/items?filter=low-stock'],
    [[0, 12], '/inventory/items'], // a fast seller the low-stock list would hide
  ])('%j opens %s', (available, route) => expect(firstUseStockDestination(available)).toBe(route));
});

describe('Release D, D6 — not counted yet', () => {
  const uncounted = { uncounted: true, stockRecord: { type: 'opening_count' as const, warning: false as const } };
  const freely = { order: { quantity: null }, stillShort: null };
  it.each<[string, Partial<StockNextStepFacts>, object]>([
    ['Count first, Order second without a quantity, and the gap is not known', {}, { main: uncounted.stockRecord, ...freely }],
    ['arrived stock still comes first', { arrived: 4, arrivedPoId: 'po', toOrder: 6 }, { main: { type: 'receive' }, ...freely }],
    ['Problem Bin still comes first', { problemBin: bin }, { main: { type: 'check_problem_bin' }, ...freely }],
    ['an open count comes first', { stockRecord: { type: 'open_count', countTaskId: 'c', warning: false } }, { main: { type: 'open_count' }, ...freely }],
    ['an operator gets no owner action and no guess', { canPurchase: false, stockRecord: null }, { main: null, order: null, stillShort: null }],
    ['on the way still covers it', { onTheWay: 10, toOrder: 0 }, { main: { type: 'on_the_way' }, order: null }],
    ['a started purchase is finished', { draft: 10, draftPoId: 'd', toOrder: 0 }, { main: { type: 'open_draft', poId: 'd' } }],
    ['no order waits: Count first, and buying stays possible', { short: 0, toOrder: 0, idle: 'enough' }, { main: uncounted.stockRecord, order: { quantity: null } }],
    ['a forecast never puts a number on it', { short: 0, toOrder: 0, idle: 'enough', suggested: 7 }, { main: uncounted.stockRecord, order: { quantity: null } }],
  ])('%s', (_name, over, expected) => {
    expect(resolveStockNextStep(facts({ ...uncounted, ...over }))).toMatchObject(expected);
  });
});
