// Pure domain-shape validation. Original Sabana mapper row names are unchanged.
// New empty D1 outlet rejects legacy rows missing sale-time snapshots.
export const fail=(status,code)=>{throw Object.assign(new Error(code),{status,code})}
export const check=(ok,status=422,code='invalid_request')=>{if(!ok)fail(status,code)}
export const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)
export const id=x=>typeof x==='string'&&/^[a-zA-Z0-9_.:-]{1,180}$/.test(x)
const text=(x,max=180,allowEmpty=false)=>typeof x==='string'&&x.length<=max&&(allowEmpty||x.trim().length>0)
const optional=(x,f)=>x===null||x===undefined||f(x)
const MAX=100000000000
export const money=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=MAX
const rupiah=x=>money(x)&&Number.isSafeInteger(x)
export const quantity=x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=1000000000
const positive=x=>quantity(x)&&x>0
const nonneg=x=>quantity(x)&&x>=0
export const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=Math.max(0.0001,Math.abs(b)*1e-12)
export const date=x=>typeof x==='string'&&x.length<=32&&/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(x)&&Number.isFinite(Date.parse(x))
const mode=x=>['Takeaway','Dine in','GoFood','GrabFood','ShopeeFood'].includes(x)
const tender=x=>['Cash','QRIS','Unpaid'].includes(x)
const actions=new Set(['sale','void','refund','shift_open','shift_close','cash_in','cash_out','purchase','adjustment','opname','expense','menu_update','menu_create','menu_delete','ingredient_update','ingredient_create','ingredient_delete','category_update','settings_update','preorder','restore'])
const expenses=new Set(['Bahan','Gaji','Sewa','Listrik & air','Internet','Transportasi','Perawatan','Platform','Lain-lain'])
const image=x=>text(x,250000)&&(/^(\/[^/\\]|https:\/\/|data:image\/(png|jpeg|webp);base64,)/i.test(x))
function fields(value,allowed){
 check(object(value)&&Object.keys(value).every(k=>allowed.includes(k)),422,'invalid_fields')
}
function array(x,max=4000){check(Array.isArray(x)&&x.length<=max);return x}
function unique(x){check(new Set(x).size===x.length)}
function recipe(lines,snapshot=false){
 array(lines,64);unique(lines.map(l=>l?.ingredientId))
 for(const l of lines){
  fields(l,['ingredientId','qty',...(snapshot?['unitCost']:[])])
  check(id(l.ingredientId)&&positive(l.qty)&&(!snapshot||money(l.unitCost)),422,'invalid_recipe')
  if(snapshot)check(money(l.qty*l.unitCost),422,'hpp_out_of_bounds')
 }
}
function cart(items,requireSnapshot){
 array(items,100);check(items.length>0);unique(items.map(i=>i?.id))
 let total=0,hpp=0
 for(const i of items){
  fields(i,['id','name','category','price','qty','emoji','imageUrl','recipeSnapshot'])
  check(id(i.id)&&text(i.name)&&text(i.category)&&rupiah(i.price)&&Number.isSafeInteger(i.qty)&&i.qty>=1&&i.qty<=999&&optional(i.emoji,x=>text(x,30))&&optional(i.imageUrl,image),422,'invalid_sale_item')
  if(requireSnapshot||i.recipeSnapshot!==undefined){recipe(i.recipeSnapshot,true);hpp+=i.qty*i.recipeSnapshot.reduce((sum,l)=>sum+l.qty*l.unitCost,0)}
  total+=i.price*i.qty
 }
 check(rupiah(total)&&money(hpp),422,'sale_amount_out_of_bounds')
 return total
}
function settings(s){
 fields(s,['businessName','outletName','outletPhone','receiptFooter','receiptPromo','ingredientUsage','theme','printer'])
 check(text(s.businessName)&&text(s.outletName)&&text(s.outletPhone,40,true)&&text(s.receiptFooter,2000,true)&&text(s.receiptPromo,2000,true)&&['light','dark'].includes(s.theme))
 if(s.ingredientUsage!==undefined){check(object(s.ingredientUsage)&&Object.keys(s.ingredientUsage).length<=400);for(const [k,v] of Object.entries(s.ingredientUsage))check(id(k)&&positive(v))}
 const p=s.printer
 fields(p,['deviceName','paperWidth','autoPrint','headerAlign','footerAlign','fontSize','showOrderType','showPaymentDetail','copies'])
 check(text(p.deviceName,180,true)&&[58,80].includes(p.paperWidth)&&['left','center'].includes(p.headerAlign)&&['left','center'].includes(p.footerAlign)&&['compact','normal','large'].includes(p.fontSize)&&[1,2,3].includes(p.copies)&&['autoPrint','showOrderType','showPaymentDetail'].every(k=>typeof p[k]==='boolean'))
}
function document(key,rows){
 array(rows);unique(rows.map(x=>x?.id))
 for(const r of rows){
  check(object(r)&&id(r.id)&&date(r.createdAt))
  if(key==='held_orders'){fields(r,['id','createdAt','items','orderType']);check(mode(r.orderType));cart(r.items,false)}
  else if(key==='pre_orders'){
   fields(r,['id','createdAt','customerName','pickupAt','items','orderType','total','dp','paymentMethod','status','note','transactionId'])
   check(text(r.customerName)&&date(r.pickupAt)&&mode(r.orderType)&&tender(r.paymentMethod)&&['draft','dp_received','processing','completed','cancelled'].includes(r.status)&&rupiah(r.dp)&&r.dp<=r.total&&r.total===cart(r.items,false)&&optional(r.note,x=>text(x,500,true)))
   check(['processing','completed'].includes(r.status)?id(r.transactionId):optional(r.transactionId,id))
  }else if(key==='cash_movements'){
   fields(r,['id','createdAt','type','amount','note','shiftId']);check(['in','out'].includes(r.type)&&rupiah(r.amount)&&r.amount>0&&text(r.note,500)&&id(r.shiftId))
  }else if(key==='expenses'){
   fields(r,['id','createdAt','category','amount','note']);check(expenses.has(r.category)&&money(r.amount)&&r.amount>0&&text(r.note,500))
  }else if(key==='audit_log'){
   fields(r,['id','createdAt','action','detail']);check(actions.has(r.action)&&text(r.detail,1000))
  }else fail(422,'invalid_document')
 }
}
export function validateRow(table,r){
 const base=['outlet_id','updated_at'];check(optional(r.updated_at,date))
 const columns=(cols,hasId=true)=>fields(r,[...base,...(hasId?['id']:[]),...cols])
 if(table==='app_settings'){columns(['data'],false);settings(r.data)}
 else if(table==='pos_documents'){columns(['key','data'],false);document(r.key,r.data)}
 else if(['menu_categories','ingredient_categories'].includes(table)){columns(['name']);check(text(r.name,80))}
 else if(table==='ingredients'){
  columns(['name','category','unit','cost_per_unit','purchase_unit','purchase_price','usage_per_purchase_unit','min_stock'])
  check(text(r.name)&&text(r.category,80)&&text(r.unit,40)&&money(r.cost_per_unit)&&text(r.purchase_unit,80)&&money(r.purchase_price)&&positive(r.usage_per_purchase_unit)&&nonneg(r.min_stock))
 }else if(table==='menu_items'){
  columns(['name','category','price','emoji','image_url','active','recipe'])
  check(text(r.name)&&text(r.category,80)&&rupiah(r.price)&&text(r.emoji,30)&&optional(r.image_url,image)&&typeof r.active==='boolean')
  recipe(r.recipe)
 }else if(table==='stock_movements'){
  columns(['ingredient_id','type','qty','total_cost','note','unit_cost','counted_qty','system_qty','created_at'])
  check(id(r.ingredient_id)&&['purchase','adjustment','opname'].includes(r.type)&&quantity(r.qty)&&money(r.total_cost)&&text(r.note,500)&&date(r.created_at))
  if(r.type==='purchase')check(r.qty>0&&optional(r.unit_cost,money)&&r.counted_qty==null&&r.system_qty==null)
  if(r.type==='adjustment')check((r.qty!==0||r.note.startsWith('[SALDO AWAL] '))&&r.total_cost===0&&r.unit_cost==null&&r.counted_qty==null&&r.system_qty==null)
  if(r.type==='opname')check(money(r.unit_cost)&&nonneg(r.counted_qty)&&quantity(r.system_qty)&&near(r.qty,r.counted_qty-r.system_qty)&&r.total_cost===0,422,'invalid_opname')
 }else if(table==='shifts'){
  columns(['opened_at','closed_at','opening_float','actual_cash','status'])
  check(date(r.opened_at)&&rupiah(r.opening_float)&&['open','closed'].includes(r.status))
  check(r.status==='open'?r.closed_at==null&&r.actual_cash==null:date(r.closed_at)&&Date.parse(r.closed_at)>=Date.parse(r.opened_at)&&rupiah(r.actual_cash))
 }else if(table==='transactions'){
  columns(['shift_id','number','created_at','order_type','payment_method','items','subtotal','paid_amount','change_due','status','note','status_reason','status_changed_at'])
  check(id(r.shift_id)&&typeof r.number==='string'&&/^POS-\d{1,12}$/.test(r.number)&&date(r.created_at)&&mode(r.order_type)&&tender(r.payment_method)&&r.subtotal===cart(r.items,true)&&rupiah(r.paid_amount)&&rupiah(r.change_due)&&['completed','cancelled','refunded'].includes(r.status)&&optional(r.note,x=>text(x,500,true)))
  check(r.status==='completed'?r.status_reason==null&&r.status_changed_at==null:text(r.status_reason,500)&&date(r.status_changed_at)&&Date.parse(r.status_changed_at)>=Date.parse(r.created_at))
 }else fail(422,'invalid_table')
}
/** Reject nonfinite numbers, control depth/size, prototype property names. */
export function validateEnvelope(c){
 let nodes=0
 function walk(x,depth){
  check(depth<=16&&++nodes<=100000)
  if(typeof x==='number')check(Number.isFinite(x))
  else if(Array.isArray(x))for(const v of x)walk(v,depth+1)
  else if(object(x))for(const [k,v] of Object.entries(x)){check(!['__proto__','prototype','constructor'].includes(k)&&k.length<=200);walk(v,depth+1)}
  else check(x===null||['string','boolean'].includes(typeof x))
 }
 walk(c,0);fields(c,['requestId','expectedRevision','operations'])
 check(id(c.requestId)&&Number.isSafeInteger(c.expectedRevision)&&c.expectedRevision>=0&&Array.isArray(c.operations)&&c.operations.length>0&&c.operations.length<=500)
 for(const op of c.operations){check(object(op));fields(op,op.type==='upsert'?['type','table','row']:['type','table','id'])}
}
