import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
const html = fs.readFileSync('mobile.html', 'utf8')
const products = [
  {id:206,sku:'SOCO-PROTEIN-COKOLADA-45',name:'Protein chocolate',base_unit:'ks'},
  {id:205,sku:'SOCO-PROTEIN-VANILKA-45',name:'Protein vanilla',base_unit:'ks'},
  {id:282,sku:'SIMPLY-CESTOVATEL-BBQ',name:'Cestovatel bez kompromisů 240g',base_unit:'ks'}
]
const slot = {id:2212,machine_id:123,product_sku:products[0].sku,capacity_units:10,current_units:10,target_units:10,substitution_policy:'approved_list',allowed_substitutes:'SKU SOCO-PROTEIN-VANILKA-45'}
const ctx = vm.createContext({state:{products},normalizeText:x=>String(x).toLowerCase(),getVehicleStockGroup:()=>({key:'bagettes'}),getFoodPlanogramChange:()=>null,getFoodProductFamily:()=>'',isFoodReadyProduct:()=>false,isFoodExpiryExpired:()=>false,getFoodDemandTargetQuantity:s=>s.target_units,getFoodDailySales:()=>1,getFoodTransferReservedByBatch:()=>new Map(),getFoodSlotDraft:(stopId,slot)=>({fillItems:[],preparedQuantity:0,pickedQuantity:0,manualProductChoice:false,...(ctx.currentDetail?.draft?.slots?.[String(slot.id)]||{})}),getFoodRequiredFillQuantity:(slot,detail)=>{const draft=detail?.draft?.slots?.[String(slot.id)];if(draft?.accepted)return 0;return Math.max(0,Number(slot.capacity_units||0)-Number(draft?.actualBefore??slot.current_units??0))},getFoodRouteAllocatedQuantity:(detail,stopId,slot,product,desired)=>desired,getFoodAvailableVehicleQuantity:(d,stop,slot,id)=>d.vehicleStock[id]||0,escapeHtml:x=>String(x)})
for(const [a,b] of [['getFoodSlotProductOptions','getFoodSlotComposition'],['getFoodPickSuggestion','prefillFoodRecommendedPicks'],['renderFoodAvailableReplacement','refreshFoodMachineTotals']]){
 const start=html.indexOf('    function '+a+'(')
 const end=html.indexOf('    '+(b==='getRouteStopUrgency'?'async ':'')+'function '+b+'(',start)
 assert.ok(start>=0&&end>start)
 vm.runInContext(html.slice(start,end),ctx)
}
const detail={draft:{slots:{}},vehicleStock:{205:37,206:0},routePlanningContext:{loaded:true,routeSlots:[slot],stopOrderByMachine:new Map([['123',0]])}}
ctx.currentDetail=detail
assert.equal(ctx.getFoodPickSuggestion(detail,1,slot).quantity,0)
detail.draft.slots[2212]={actualBefore:0}
let result=ctx.getFoodPickSuggestion(detail,1,slot)
assert.equal(result.product.id,205)
assert.equal(result.quantity,10,'Physical zero must reopen a formerly full slot and allocate its replacement')
assert.equal(slot.current_units,10,'Keep original evidence for inventory correction')
assert.match(ctx.renderFoodAvailableReplacement(detail,1,slot),/machine-use-suggestion/)
detail.vehicleStock[205]=3
assert.equal(ctx.getFoodPickSuggestion(detail,1,slot).quantity,3)
detail.vehicleStock[205]=0
assert.equal(ctx.renderFoodAvailableReplacement(detail,1,slot),'')
detail.vehicleStock[205]=37
assert.equal(ctx.getFoodPickSuggestion(detail,1,{...slot,substitution_policy:'exact'}).quantity,0)
detail.vehicleStock[282]=5
const manualOptions = ctx.getFoodManualAlternativeOptions(detail, slot)
assert.ok(manualOptions.some((product) => product.id === 282), 'A physical product in the vehicle must be offered as a manual alternative even when it is not in allowed_substitutes')
detail.draft.slots[2212]={actualBefore:0,manualProductChoice:true,selectedProductId:282,fillItems:[{productId:282,quantity:5}],pickedQuantity:5}
result=ctx.getFoodPickSuggestion(detail,1,slot)
assert.equal(result.product.id,282,'Explicit operator choice must remain selected')
assert.equal(result.quantity,5,'Explicit manual alternative must be limited by its real vehicle stock')
detail.draft.slots[2212]={actualBefore:10}
assert.equal(ctx.getFoodPickSuggestion(detail,1,slot).quantity,0)
detail.draft.slots[2212]={actualBefore:0,accepted:true}
assert.equal(ctx.getFoodRequiredFillQuantity(slot,detail),0,'Accepted draft must not reopen a completed fill')
console.log('PASS: actual stock drives replacement demand/allocation, manual vehicle alternative, stock limits, exact policy, visible action, original evidence preserved')
