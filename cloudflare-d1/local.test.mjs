import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import worker from './worker.mjs'
const at='2026-12-28T01:00:00Z'
const ingredient=id=>({id,name:id,category:'Protein',unit:'potong',cost_per_unit:6000,purchase_unit:'potong',purchase_price:6000,usage_per_purchase_unit:1,min_stock:0})
const menu=id=>({id,name:'Ayam',category:'Paket',price:22000,emoji:'🍗',active:true,image_url:null,recipe:[{ingredientId:'raw',qty:1}]})
const shift=id=>({id,opened_at:at,closed_at:null,opening_float:100000,actual_cash:null,status:'open'})
const tx=(id='sale1')=>({id,shift_id:'shift1',number:'POS-1',created_at:at,order_type:'Takeaway',payment_method:'Cash',items:[{id:'menu',name:'Ayam',category:'Paket',price:22000,qty:1,recipeSnapshot:[{ingredientId:'raw',qty:1,unitCost:6000}]}],subtotal:22000,paid_amount:25000,change_due:3000,status:'completed',note:null,status_reason:null,status_changed_at:null})
const a=(id,action,detail)=>({id,createdAt:at,action,detail})
let ip=0
function fixture(){
 const sql=new DatabaseSync(':memory:');sql.exec(readFileSync(new URL('./migrations/0001_staged_repo.sql',import.meta.url),'utf8'))
 const A='a'.repeat(43),B='b'.repeat(43),addr='192.0.2.'+(++ip)
 for(const [outlet,token] of [['outlet-a',A],['outlet-b',B]]){
  sql.prepare('INSERT INTO outlets(id) VALUES(?)').run(outlet)
  sql.prepare('INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').run(outlet+'-owner',outlet,createHash('sha256').update(token).digest('hex'))
 }
 const DB={prepare(q){const p=sql.prepare(q);let a=[];return {bind(...v){a=v;return this},async first(){return p.get(...a)??null},async all(){return {results:p.all(...a)}},run(){return /^SELECT/i.test(q)?{results:p.all(...a)}:{meta:p.run(...a)}}}},async batch(list){sql.exec('BEGIN');try{const r=list.map(x=>x.run());sql.exec('COMMIT');return r}catch(e){sql.exec('ROLLBACK');throw e}}}
 const request=async(path,body,token=A,raw=false)=>{const r=await worker.fetch(new Request('https://local.invalid/api/d1/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','CF-Connecting-IP':addr,...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:raw?body:JSON.stringify(body)}:{})}),{DB});return {status:r.status,...await r.json()}}
 const upsert=(table,row)=>({type:'upsert',table,row:{outlet_id:'outlet-a',...row}})
 const audit=data=>upsert('pos_documents',{key:'audit_log',data})
 let rev=0
 const commit=async(operations,expected=200,requestId='req-'+(rev+1))=>{const c={requestId,expectedRevision:rev,operations};const r=await request('commit',c);assert.equal(r.status,expected,JSON.stringify(r));if(expected===200)rev++;return {r,c}}
 return {request,upsert,audit,commit,A,B,sql,DB}
}
async function seed(f){
 const opened=a('open','shift_open','Buka shift'),purchase=a('buy','purchase','Ayam 10 potong')
 await f.commit([f.upsert('ingredients',ingredient('raw')),f.upsert('ingredients',ingredient('unused')),f.upsert('menu_items',menu('menu')),f.upsert('shifts',shift('shift1')),f.audit([opened])])
 const movement={id:'purchase',ingredient_id:'raw',type:'purchase',qty:10,total_cost:60000,note:'Beli ayam',unit_cost:null,counted_qty:null,system_qty:null,created_at:at}
 await f.commit([f.upsert('stock_movements',movement),f.audit([opened,purchase])])
 return [opened,purchase]
}
test('fresh outlet empty; no unauthenticated access and cross-outlet rows cannot be written',async()=>{
 const f=fixture();assert.deepEqual(await f.request('repo'),{status:200,outletId:'outlet-a',revision:0,rows:[]})
 assert.equal((await f.request('repo',null,null)).status,401)
 assert.equal((await f.request('commit',{requestId:'bad',expectedRevision:0,operations:[f.upsert('menu_items',{...menu('m'),outlet_id:'outlet-b'})]})).status,403)
 assert.equal((await f.request('repo',null,f.B)).revision,0)
})
test('Cash checkout HPP and audit atomic, canonical replay, mismatch rejected and immutable sale',async()=>{
 const f=fixture(),hist=await seed(f),sale=a('a1','sale','POS-1 • Cash'),audit=[...hist,sale]
 const {c}=await f.commit([f.upsert('transactions',tx()),f.audit(audit)])
 assert.deepEqual(await f.request('commit',c),{status:200,revision:3,replayed:true})
 assert.equal((await f.request('commit',{...c,operations:c.operations.slice(0,1)})).status,409)
 await f.commit([f.upsert('transactions',{...tx(),subtotal:1})],422)
 await f.commit([f.upsert('transactions',{...tx(),paid_amount:26000,change_due:4000}),f.audit(audit)],409)
 await f.commit([f.upsert('transactions',{...tx(),status:'cancelled',status_reason:'test correction',status_changed_at:at}),f.audit([...audit,a('void','void','POS-1')])],409)
 await f.commit([f.upsert('transactions',{...tx(),status:'cancelled',status_reason:'[stok kembali] test correction',status_changed_at:at}),f.audit([...audit,a('void','void','POS-1')])])
 await f.commit([{type:'remove',table:'transactions',id:'sale1'}],409)
 assert.equal((await f.request('repo',null,f.B)).rows.length,0)
})
test('QRIS exact amount and manual merchant confirmation; confirm no fake provider; audit cannot truncate',async()=>{
 const f=fixture(),hist=await seed(f),sale=a('a1','sale','POS-1 • QRIS manual terkonfirmasi'),q={...tx(),payment_method:'QRIS',paid_amount:22000,change_due:0}
 await f.commit([f.upsert('transactions',q),f.audit([...hist,sale])],409)
 await f.commit([f.upsert('transactions',{...q,note:'QRIS dikonfirmasi manual',paid_amount:21000}),f.audit([...hist,sale])],409)
 await f.commit([f.upsert('transactions',{...q,note:'QRIS dikonfirmasi manual'}),f.audit([...hist,sale])])
 await f.commit([f.audit(hist)],409)
 await f.commit([f.upsert('transactions',{...q,note:'QRIS dikonfirmasi manual',status:'cancelled',status_reason:'[stok kembali] reason',status_changed_at:at}),f.audit([...hist,sale,a('void','void','POS-1')])],409)
})
test('Stock opname book and current cost validated, append-only correction, no hidden delete',async()=>{
 const f=fixture(),hist=await seed(f),sale=a('a1','sale','POS-1'),history=[...hist,sale]
 await f.commit([f.upsert('transactions',tx()),f.audit(history)])
 const o={id:'op1',ingredient_id:'raw',type:'opname',qty:-1,total_cost:0,note:'Hitung aktual',unit_cost:6000,counted_qty:8,system_qty:9,created_at:at}
 await f.commit([f.upsert('stock_movements',{...o,system_qty:10,qty:-2}),f.audit([...history,a('op','opname','count')])],409)
 await f.commit([f.upsert('stock_movements',{...o,unit_cost:1}),f.audit([...history,a('op','opname','count')])],409)
 const h=[...history,a('op','opname','count')];await f.commit([f.upsert('stock_movements',o),f.audit(h)])
 await f.commit([f.upsert('stock_movements',{...o,note:'changed'}),f.audit(h)],409)
 await f.commit([{type:'remove',table:'stock_movements',id:'op1'}],409)
 await f.commit([f.upsert('stock_movements',{...o,id:'op2',note:'Koreksi opname op1: hitung kembali',system_qty:8,counted_qty:9,qty:1}),f.audit([...h,a('op2','opname','correction')])])
 await f.commit([{type:'remove',table:'ingredients',id:'raw'}],409)
 await f.commit([{type:'remove',table:'ingredients',id:'unused'}])
})
test('Reject invalid master/cost, nonfinite values, malformed rows, bad BOM, stale revision and duplicate receipt/shift',async()=>{
 const f=fixture(),hist=await seed(f)
 const rev=2
 await f.commit([f.upsert('ingredients',{...ingredient('bad'),cost_per_unit:-1})],422)
 await f.commit([f.upsert('menu_items',{...menu('bad'),recipe:[{ingredientId:'missing',qty:1}]})],409)
 await f.commit([f.upsert('transactions',{...tx(),items:[{...tx().items[0],recipeSnapshot:[{ingredientId:'raw',qty:1,unitCost:1}]}]}),f.audit([...hist,a('s','sale','POS-1')])],409)
 const raw=JSON.stringify({requestId:'badinf',expectedRevision:rev,operations:[f.upsert('ingredients',{...ingredient('bad'),cost_per_unit:12345})]}).replace('12345','1e309')
 assert.equal((await f.request('commit',raw,f.A,true)).status,422)
 const {c}=await f.commit([f.upsert('transactions',tx()),f.audit([...hist,a('s','sale','POS-1')])])
 assert.equal((await f.request('commit',{...c,requestId:'stale'})).status,409)
 await f.commit([f.upsert('transactions',tx('sale2')),f.audit([...hist,a('s','sale','POS-1'),a('s2','sale','POS-1')])],409)
 await f.commit([f.upsert('shifts',shift('shift2')),f.audit([...hist,a('s','sale','POS-1'),a('open2','shift_open','new')])],409)
})
test('Actual SQLite failure rolls back commit and all projections',async()=>{
 const f=fixture();f.sql.exec("CREATE TRIGGER fail_demo BEFORE INSERT ON repo_rows WHEN NEW.row_id='forced_fail' BEGIN SELECT RAISE(ABORT,'constraint forced'); END")
 await f.commit([f.upsert('ingredients',ingredient('first')),f.upsert('ingredients',ingredient('forced_fail'))],409)
 assert.deepEqual(await f.request('repo'),{status:200,outletId:'outlet-a',revision:0,rows:[]})
 assert.equal(f.sql.prepare('SELECT count(*) n FROM commits').get().n,0)
})
test('Revoked owner and local auth rejection throttle',async()=>{
 const f=fixture();f.sql.exec("UPDATE owner_credentials SET active=0 WHERE outlet_id='outlet-a'")
 assert.equal((await f.request('repo')).status,401)
 assert.throws(()=>f.sql.prepare('INSERT INTO commits VALUES(?,?,?,?,?,?)').run('outlet-a',1,'a','outlet-a-owner','hash','now'),/owner_revoked/)
 for(let i=0;i<29;i++)assert.equal((await f.request('repo',null,null)).status,401)
 assert.equal((await f.request('repo',null,null)).status,429)
})
