/**
 * D4-B — the one rule for "this shortage was handed to a count", used by alert
 * retirement and by History.
 *
 * The count is the one whose id the server wrote at the head of the handoff
 * note (never an id quoted in the operator's own note), in the same tenant. It
 * must hold a line for the task's product in the bin the shortage was reserved
 * from, and the order must be cancelled: a count verifies stock, it never
 * closes a customer order.
 *
 * `task` is the SQL alias of the outer problem_center_tasks row.
 */
export const coveringCountSql = (task: string, select: string) => `SELECT ${select}
    FROM inventory_recount_tasks c
    JOIN inventory_recount_lines l ON l.recount_task_id = c.recount_task_id AND l.shop_id = c.shop_id
    JOIN pick_exceptions he ON he.shop_id = c.shop_id
      AND he.pick_exception_id = COALESCE(${task}.source_pick_exception_id, ${task}.source_exception_id)
    JOIN pick_reservation_allocations hr ON hr.allocation_id = he.reservation_allocation_id AND hr.shop_id = he.shop_id
    JOIN order_line_items hl ON hl.lasyncro_line_item_id = he.lasyncro_line_item_id
    JOIN order_warehouse_status hw ON hw.lasyncro_order_id = hl.lasyncro_order_id
    JOIN order_fulfillment_status hf ON hf.lasyncro_order_id = hl.lasyncro_order_id
   WHERE c.shop_id = ${task}.shop_id AND c.status <> 'cancelled'
     AND c.recount_task_id::text = substring(${task}.resolution_notes from '^Transferred to recount [^(]*\\(([0-9a-f-]{36})\\)')
     AND l.lasyncro_variant_id = ${task}.lasyncro_variant_id AND l.location_code = hr.location_code
     AND hw.status::text = 'cancelled' AND hf.status::text = 'cancelled'`;
