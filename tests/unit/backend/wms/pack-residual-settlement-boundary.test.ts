import { inspectPackResidualReservation, requirePackResidualSettled } from 'api-src/services/wms/packReservationSettlement.service';
import { assertPackOrdersAnchored } from 'api-src/services/wms/packOrderAnchor.service';
jest.mock('api-src/services/wms/packOrderAnchor.service',()=>({assertPackOrdersAnchored:jest.fn()}));
const scope={shopId:1,batchId:'batch',orderId:'order',lineId:'line',sourceExceptionId:'exception'};
function harness(deltas: number[], allocation: any = {allocation_id:'allocation',quantity:5,location_code:'BIN',lasyncro_variant_id:'variant'}) {
  const writes=jest.fn();
  const trx: any=jest.fn((table: string)=>{
    const q: any={ where:jest.fn(()=>q),forUpdate:jest.fn(()=>q),
      first:jest.fn(async()=>table==='order_line_item_warehouse_status'?{status:'picking'}:table==='pick_exceptions'?
        {reservation_allocation_id:'allocation',lasyncro_variant_id:'variant'}:allocation),
      pluck:jest.fn(async()=>['exception']),
      select:jest.fn(async()=>deltas.map((quantity_delta,i)=>({quantity_delta,lasyncro_inventory_movement_id:`movement-${i}`}))),
      update:writes,insert:writes,delete:writes,
    };return q;
  });return {trx,writes};
}
afterEach(()=>jest.clearAllMocks());
it('proves zero residual from committed attributed releases without any economic write',async()=>{
  const {trx,writes}=harness([-2,-3]);
  await expect(requirePackResidualSettled(trx,scope)).resolves.toMatchObject({residual_quantity:0,released_quantity:5,settlement_required:false,settlement_refs:['movement-0','movement-1']});
  expect(writes).not.toHaveBeenCalled();expect(assertPackOrdersAnchored).toHaveBeenCalledWith(trx,1,['order']);
});
it('keeps partial residual blocked instead of releasing the missing quantity',async()=>{
  const {trx,writes}=harness([-2]);
  await expect(inspectPackResidualReservation(trx,scope)).resolves.toMatchObject({residual_quantity:3,settlement_required:true});
  await expect(requirePackResidualSettled(trx,scope)).rejects.toMatchObject({code:'reservation_settlement_required'});
  expect(writes).not.toHaveBeenCalled();
});
it.each([[],[-6],[1],[-1.5]].map(deltas=>[deltas]))('refuses absent or inconsistent settlement for releases %j',async deltas=>{
  const {trx,writes}=harness(deltas);await expect(requirePackResidualSettled(trx,scope)).rejects.toMatchObject({code:'reservation_settlement_required'});expect(writes).not.toHaveBeenCalled();
});
it('does not interpret a deleted allocation as zero residual',async()=>{
  const {trx}=harness([],null);await expect(requirePackResidualSettled(trx,scope)).rejects.toMatchObject({code:'reservation_settlement_required'});
});
