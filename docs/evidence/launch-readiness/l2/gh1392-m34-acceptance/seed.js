const [bag, sweater, beanie] = ['CWB-002', 'MCS-001', 'WBE-003'].map(s => setup.all.find(v => v.sku === s));
ctx.v = { bag, sweater, beanie };
await stock(bag.lasyncro_variant_id, 'A-01', 25); await stock(sweater.lasyncro_variant_id, 'B-07', 40); await stock(beanie.lasyncro_variant_id, 'A-01', 60);
await T(async trx => { await trx('variants').where({ lasyncro_variant_id: bag.lasyncro_variant_id }).update({ barcode: 'BAG-4001', image_url: 'http://127.0.0.1:5491/m34-photo.svg' });
  await trx('variants').where({ lasyncro_variant_id: sweater.lasyncro_variant_id }).update({ barcode: 'SWE-4002', image_url: 'http://127.0.0.1:5491/m34-photo.svg' });
  await trx('variants').where({ lasyncro_variant_id: beanie.lasyncro_variant_id }).update({ barcode: 'BEA-4003' }); });
ctx.units = async (variant, bin, names) => T(async trx => {
  const [s] = await trx('suppliers').insert({ ...shop, name: 'M34' + crypto.randomBytes(3).toString('hex'), active: true }).returning('id');
  const [po] = await trx('purchase_orders').insert({ ...shop, supplier_id: s.id, status: 'shipped' }).returning('id');
  const [job] = await trx('receive_jobs').insert({ ...shop, po_id: po.id, status: 'closed', total_variants: 1, total_units: names.length }).returning('receive_job_id');
  const [line] = await trx('receive_job_lines').insert({ ...shop, receive_job_id: job.receive_job_id, lasyncro_variant_id: variant, quantity_expected: names.length }).returning('receive_job_line_id');
  await trx('inventory_units').insert(names.map((n, i) => ({ ...shop, lasyncro_unit_id: n, lasyncro_variant_id: variant, receive_job_line_id: line.receive_job_line_id, receive_sequence: i + 1, status: 'stowed', current_location_code: bin, label_printed_at: new Date() })));
});
await ctx.units(sweater.lasyncro_variant_id, 'B-07', ['LSU-SWEATER001', 'LSU-SWEATER002', 'LSU-SWEATER003']);
/** Releases a real Pick for these [variant, quantity] pairs through the owner's route. */
ctx.newPick = async (items, assignee) => { const ids = []; for (const [k, q] of items) ids.push(await seedOrder(shop.shop_id, ctx.v[k], q));
  const r = await request(app).post('/api/v1/wms/batch/release').set('Authorization', `Bearer ${fx.shop.ownerToken}`).send({ priority_order_ids: ids, exclusive: true, ...(assignee ? { assigned_operator_id: people[assignee].userId } : {}) });
  return { status: r.status, id: r.body.pick_batch_id, err: r.status === 201 ? undefined : r.body, orders: ids }; };
ctx.newCount = async (codes, assignee) => { const r = await request(app).post('/api/v1/wms/recount-tasks').set('Authorization', `Bearer ${fx.shop.ownerToken}`).send({ scope: 'locations', location_codes: codes, assigned_to: people[assignee ?? 'Sam'].userId });
  return { status: r.status, body: r.body }; };
ctx.state = async id => { const e = await evidence(shop.shop_id, id); return { scans: e.scans.map(s => [s.lasyncro_variant_id, s.quantity_confirmed ?? s.quantity]), exceptions: e.exceptions.map(x => [x.exception_type, x.quantity_required, x.quantity_found]), picked: e.unitsPicked,
  removed: e.movements.filter(m => m.movement_type === 'pick_removal').map(m => [m.lasyncro_variant_id, m.location_code, Number(m.quantity_delta)]), stock: Object.fromEntries(e.truth.filter(t => t.location_code !== root).map(t => [`${Object.keys(ctx.v).find(k => ctx.v[k].lasyncro_variant_id === t.lasyncro_variant_id)}@${t.location_code}`, [Number(t.on_hand_quantity), Number(t.reserved_quantity)]])),
  unitStatus: Object.fromEntries(e.units.map(u => [u.lasyncro_unit_id, [u.status, u.current_location_code]])), batch: await T(trx => trx('pick_batches').where({ pick_batch_id: id }).first('status', 'picked_by', 'units_picked', 'total_units')) }; };
const a = await ctx.newPick([['bag', 2], ['sweater', 2], ['beanie', 1]], 'Sam');
const c = await ctx.newCount(['A-01', 'B-07'], 'Sam');
return { a, c, state: a.id && await ctx.state(a.id) };
