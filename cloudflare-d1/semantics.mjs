import {check,near,validateRow} from './validate.mjs'
const stmt=(db,sql,...a)=>db.prepare(sql).bind(...a)
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x!==null&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x)
const eq=(a,b)=>canonical(a)===canonical(b)
const stable=(a,b,excluded)=>eq(Object.fromEntries(Object.entries(a).filter(([k])=>!excluded.includes(k))),Object.fromEntries(Object.entries(b).filter(([k])=>!excluded.includes(k))))
export async function validateMutation(db,outlet,operations,key,{master=false,production=false}={}){
 const map=new Map(), cache=new Map(), demand=new Map()
 const opening=async ingredient=>!!await stmt(db,"SELECT 1 FROM repo_rows WHERE outlet_id=? AND table_name='stock_movements' AND json_extract(data,'$.ingredient_id')=? AND json_extract(data,'$.type')='adjustment' AND substr(json_extract(data,'$.note'),1,13)='[SALDO AWAL] ' LIMIT 1",outlet,ingredient).first()
 for(const op of operations){
  const rowId=op.type==='upsert'?key(op.table,op.row):op.id
  const k=op.table+':'+rowId;check(!map.has(k));map.set(k,op)
  if(op.type==='upsert')validateRow(op.table,op.row)
 }
 async function prior(table,id){
  const k=table+':'+id
  if(!cache.has(k)){const r=await stmt(db,'SELECT data FROM repo_rows WHERE outlet_id=? AND table_name=? AND row_id=?',outlet,table,id).first();cache.set(k,r?JSON.parse(r.data):null)}
  return cache.get(k)
 }
 async function next(table,id){
  const op=map.get(table+':'+id)
  return op?(op.type==='upsert'?op.row:null):prior(table,id)
 }
 async function doc(k,after=true){return (await (after?next('pos_documents',k):prior('pos_documents',k)))?.data??[]}
 // The audit, cash and expense ledgers cannot be edited, re-ordered or truncated.
 for(const k of ['audit_log','cash_movements','expenses']){
  const op=map.get('pos_documents:'+k);if(!op)continue
  const old=await doc(k,false),now=op.row.data
  check(now.length>=old.length&&old.every((r,i)=>eq(r,now[i])),409,'append_only_document')
 }
 const oldAudit=await doc('audit_log',false),newAudit=(await doc('audit_log')).slice(oldAudit.length)
 const audit=(action,matcher=()=>true)=>check(newAudit.some(a=>a.action===action&&matcher(a)),409,'audit_required')
 const auditManual=a=>a.detail.includes('QRIS manual terkonfirmasi')
 const oldPre=await doc('pre_orders',false),newPre=await doc('pre_orders')
 if(map.has('pos_documents:pre_orders')){
  const indexed=new Map(newPre.map(p=>[p.id,p]))
  for(const p of oldPre){
   const n=indexed.get(p.id)
   check(n&&stable(p,n,['status','transactionId']),409,'preorder_history_immutable')
   if(n.status===p.status)check(n.transactionId===p.transactionId,409,'preorder_reference_immutable')
   else {
    check((['draft','dp_received'].includes(p.status)&&n.status==='processing')||(p.status==='processing'&&n.status==='completed'&&n.transactionId===p.transactionId),409,'invalid_preorder_transition')
    if(n.status==='processing'){const sale=map.get('transactions:'+n.transactionId);check(sale?.type==='upsert'&&!await prior('transactions',n.transactionId),409,'preorder_sale_required')}
    if(n.status==='completed'){
     // A balance may only settle a previously recorded, still-active sale.
     // Check both snapshots to reject even a simultaneous void in this commit.
     check(n.transactionId&& (await prior('transactions',n.transactionId))?.status==='completed'&& (await next('transactions',n.transactionId))?.status==='completed',409,'preorder_sale_inactive')
     audit('preorder');if(n.paymentMethod==='QRIS'&&n.total>n.dp)audit('preorder',auditManual)
    }
   }
  }
  for(const p of newPre.filter(p=>!oldPre.some(o=>o.id===p.id))){
   check(p.status===(p.dp>0?'dp_received':'draft')&&p.transactionId==null,409,'new_preorder_state')
   audit('preorder')
   if(p.paymentMethod==='QRIS'&&p.dp>0)audit('preorder',auditManual)
  }
 }
 for(const op of operations){
  if(op.type!=='upsert')continue
  const {table,row}=op
  if(table==='menu_items'){
   for(const line of row.recipe)check(await next('ingredients',line.ingredientId),409,'recipe_ingredient_missing')
  }
  if(table==='ingredients'){
   const old=await prior(table,row.id)
   // Unit changes may reinterpret every historic quantity, therefore require
   // a new ingredient ID rather than editing the unit in the cloud ledger.
   if(old)check(old.unit===row.unit,409,'ingredient_unit_immutable')
  }
  if(table==='shifts'){
   const old=await prior(table,row.id)
   if(!old){check(row.status==='open',409,'new_shift_must_open');audit('shift_open')}
   else {
    check(old.status==='open'&&row.status==='closed'&&stable(old,row,['status','closed_at','actual_cash','updated_at']),409,'shift_history_immutable')
    audit('shift_close')
    const last=await stmt(db,"SELECT max(json_extract(data,'$.created_at')) as t FROM repo_rows WHERE outlet_id=? AND table_name='transactions' AND json_extract(data,'$.shift_id')=?",outlet,row.id).first()
    check(!last?.t||Date.parse(row.closed_at)>=Date.parse(last.t),409,'shift_close_before_sale')
   }
  }
  if(table==='stock_movements'){
   const old=await prior(table,row.id)
   if(old){check(stable(old,row,['updated_at']),409,'immutable_stock_conflict');continue}
   const ingredient=await next('ingredients',row.ingredient_id);check(ingredient,409,'stock_ingredient_missing')
   audit(row.type)
   const initial=row.note.startsWith('[SALDO AWAL] ')
   if(initial){
    if(production)check((row.note==='[SALDO AWAL] FISIK'||row.note.startsWith('[SALDO AWAL] FISIK — '))&&!/UJI STAGING|DATA DUMMY|bukan stok fisik/i.test(row.note),409,'physical_opening_required')
    check(master&&row.type==='adjustment'&&row.qty>=0&&row.note.trim().length>12,409,'invalid_opening_stock')
    const any=await stmt(db,"SELECT 1 FROM repo_rows WHERE outlet_id=? AND table_name='stock_movements' AND json_extract(data,'$.ingredient_id')=? LIMIT 1",outlet,row.ingredient_id).first()
    check(!any&&operations.filter(o=>o.table==='stock_movements'&&o.type==='upsert'&&o.row.ingredient_id===row.ingredient_id).length===1&&!operations.some(o=>o.table==='transactions'),409,'opening_stock_once')
   }else if(master)check(await opening(row.ingredient_id),409,'opening_stock_required')
   if(row.type==='opname'){
    check(near(row.unit_cost,ingredient.cost_per_unit),409,'opname_cost_stale')
    // Every opname is a current physical count, not an overwrite of a past count.
    check(operations.filter(o=>o.table==='stock_movements'&&o.type==='upsert'&&o.row.ingredient_id===row.ingredient_id).length===1&&!operations.some(o=>o.table==='transactions'),409,'opname_requires_separate_commit')
    const s=await stmt(db,"SELECT coalesce(sum(json_extract(data,'$.qty')),0) n FROM repo_rows WHERE outlet_id=? AND table_name='stock_movements' AND json_extract(data,'$.ingredient_id')=?",outlet,row.ingredient_id).first()
    const u=await stmt(db,`SELECT coalesce(sum(json_extract(i.value,'$.qty')*json_extract(r.value,'$.qty')),0) n
      FROM repo_rows t,json_each(t.data,'$.items') i,json_each(i.value,'$.recipeSnapshot') r
      WHERE t.outlet_id=? AND t.table_name='transactions' AND json_extract(t.data,'$.status')='completed' AND json_extract(r.value,'$.ingredientId')=?`,outlet,row.ingredient_id).first()
    check(near(row.system_qty,s.n-u.n),409,'opname_book_stale')
   }
  }
  if(table==='transactions'){
   const old=await prior(table,row.id)
   if(old){
    check(stable(old,row,['status','status_reason','status_changed_at','updated_at']),409,'immutable_sale_conflict')
    if(row.status===old.status){check(stable(old,row,['updated_at']),409,'immutable_sale_status');continue}
    check(old.status==='completed'&&['cancelled','refunded'].includes(row.status)&&row.status_reason.includes('[stok kembali]'),409,'explicit_stock_return_required')
    if(row.payment_method==='QRIS')check(row.status_reason.includes('[refund QRIS manual]'),409,'manual_refund_confirmation_required')
    audit(row.status==='refunded'?'refund':'void',a=>a.detail.includes(row.number))
    continue
   }
   check(row.status==='completed',409,'new_sale_status')
   if(production)check(!/DATA DUMMY|UJI STAGING|BUKAN TRANSAKSI/i.test(row.note??''),409,'simulation_record_forbidden')
   const sh=await next('shifts',row.shift_id)
   check(sh?.status==='open'&&Date.parse(row.created_at)>=Date.parse(sh.opened_at),409,'sale_shift_not_open')
   const pre=newPre.find(p=>p.transactionId===row.id)
   if(pre){
    const original=oldPre.find(p=>p.id===pre.id)
    check(original&&['draft','dp_received'].includes(original.status)&&pre.status==='processing'&&row.subtotal===pre.total&&row.paid_amount===pre.dp&&row.change_due===0&&row.payment_method===pre.paymentMethod&&row.order_type===pre.orderType,409,'preorder_sale_mismatch')
    // Original agreed selling prices, but BOM and costs are from processing time.
    check(pre.items.length===row.items.length&&row.items.every(i=>pre.items.some(p=>p.id===i.id&&p.qty===i.qty&&p.price===i.price)),409,'preorder_items_mismatch')
   }else{
    audit('sale',a=>a.detail.includes(row.number))
    if(row.payment_method==='Unpaid')check(['GoFood','GrabFood','ShopeeFood'].includes(row.order_type)&&row.paid_amount===0&&row.change_due===0,409,'unpaid_channel_only')
    else if(row.payment_method==='Cash')check(row.paid_amount>=row.subtotal&&row.change_due===row.paid_amount-row.subtotal,409,'cash_tender_mismatch')
    else check(row.paid_amount===row.subtotal&&row.change_due===0&&row.note?.startsWith('QRIS dikonfirmasi manual'),409,'merchant_confirmation_required')
   }
   for(const item of row.items){
    const m=await next('menu_items',item.id)
    check(m&&(!pre?m.active===true&&m.price===item.price:true),409,'menu_price_or_status_stale')
    check(item.recipeSnapshot.length===m.recipe.length,409,'recipe_snapshot_mismatch')
    if(master){check(m.recipe.length>0,409,'master_bom_required');for(const line of m.recipe)check(await opening(line.ingredientId),409,'opening_stock_required')}
    for(const line of m.recipe){
     const snap=item.recipeSnapshot.find(l=>l.ingredientId===line.ingredientId),ing=await next('ingredients',line.ingredientId)
     check(snap&&ing&&near(snap.qty,line.qty)&&near(snap.unitCost,ing.cost_per_unit),409,'recipe_snapshot_mismatch')
     if(production)demand.set(line.ingredientId,(demand.get(line.ingredientId)??0)+item.qty*snap.qty)
    }
   }
  }
 }
 if(production&&demand.size){
  // Consume only previously committed physical stocks; no same-commit adjustment
  // can conceal a shortage. Revision trigger protects concurrent snapshots.
  check(!operations.some(o=>o.table==='stock_movements'),409,'stock_movement_separate_from_sale')
  const requested=JSON.stringify([...demand.entries()].map(([ingredient_id,qty])=>({ingredient_id,qty})))
  const rows=await stmt(db,`WITH wanted AS (SELECT json_extract(value,'$.ingredient_id') ingredient_id,json_extract(value,'$.qty') qty FROM json_each(?)),
   stock AS (SELECT json_extract(data,'$.ingredient_id') ingredient_id,SUM(json_extract(data,'$.qty')) qty FROM repo_rows WHERE outlet_id=? AND table_name='stock_movements' GROUP BY 1),
   used AS (SELECT json_extract(r.value,'$.ingredientId') ingredient_id,SUM(json_extract(i.value,'$.qty')*json_extract(r.value,'$.qty')) qty FROM repo_rows t,json_each(t.data,'$.items') i,json_each(i.value,'$.recipeSnapshot') r WHERE t.outlet_id=? AND t.table_name='transactions' AND json_extract(t.data,'$.status')='completed' GROUP BY 1)
   SELECT wanted.ingredient_id,wanted.qty,coalesce(stock.qty,0)-coalesce(used.qty,0) available FROM wanted LEFT JOIN stock USING(ingredient_id) LEFT JOIN used USING(ingredient_id)`,requested,outlet,outlet).all()
  check(rows.results.length===demand.size&&rows.results.every(x=>Number.isFinite(x.available)&&Number.isFinite(x.qty)&&x.qty-x.available<=1e-6),409,'insufficient_stock')
 }
 const oldCash=await doc('cash_movements',false)
 for(const movement of (await doc('cash_movements')).slice(oldCash.length)){
  const shift=await next('shifts',movement.shiftId)
  check(shift?.status==='open'&&Date.parse(movement.createdAt)>=Date.parse(shift.opened_at),409,'cash_shift_not_open')
  if(!movement.note.startsWith('Pelunasan'))audit(movement.type==='in'?'cash_in':'cash_out')
 }
 const oldExpense=await doc('expenses',false)
 if((await doc('expenses')).length>oldExpense.length)audit('expense')
}
