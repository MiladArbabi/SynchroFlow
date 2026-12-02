import { planMissingResidualSettlement, type MissingResidualBalances } from 'api-src/services/wms/pickResidualSettlement.service';
const balance=(over:Partial<MissingResidualBalances>={}):MissingResidualBalances=>({onHand:10,reserved:3,available:7,residual:3,counted:7,alreadyAccounted:false,liveStockUnitIds:[],...over});
it('removes confirmed missing stock and its reservation without making the missing quantity sellable',()=>{
  expect(planMissingResidualSettlement(balance())).toEqual({onHand:7,reserved:0,available:7,lossDebit:3,reservationRelease:3});
});
it('keeps healthy spare stock and other allocations intact',()=>{
  expect(planMissingResidualSettlement(balance({reserved:5,available:5}))).toEqual({onHand:7,reserved:2,available:5,lossDebit:3,reservationRelease:3});
});
it('does not debit an already accounted loss a second time',()=>{
  expect(planMissingResidualSettlement(balance({onHand:7,available:4,alreadyAccounted:true}))).toEqual({onHand:7,reserved:0,available:7,lossDebit:0,reservationRelease:3});
});
it.each([
  {residual:0},{residual:1.5},{residual:-1},{reserved:2},{counted:6},{available:8},
  {onHand:2,reserved:3,available:0,counted:0},{liveStockUnitIds:['LSU-UNKNOWN-MISSING']},
  {alreadyAccounted:true},{onHand:Number.MAX_SAFE_INTEGER+1},
] as Partial<MissingResidualBalances>[])('fails closed for invalid balances, attribution or unknown LSU identities: %j',over=>{
  expect(()=>planMissingResidualSettlement(balance(over))).toThrow('PICK_RESIDUAL_EVIDENCE_INVALID');
});
