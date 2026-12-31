import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {planMasterImport,applyMasterImport} from '../src/lib/repo/master-import-client.ts'
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith('.')&&context.parentURL?.startsWith('file:')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return nextResolve(url.href+'.ts',context)}return nextResolve(specifier,context)}})
const {decodeD1Snapshot}=await import('../src/lib/repo/d1-plan.ts')
const {menuHpp}=await import('../src/domain/catalog.ts')
const d=mkdtempSync(join(process.cwd(),'.sabana-master-test-'))
const useCompiled=process.env.SABANA_COMPILED==='1'
const bundle=useCompiled?new URL('../dist/server/index.js',import.meta.url).pathname:join(d,'worker.mjs')
if(!useCompiled)await build({stdin:{contents:"import {siteWorker} from './cloudflare-d1/sites-auth.mjs';export default siteWorker(()=>new Response('test'))",resolveDir:process.cwd()},outfile:bundle,bundle:true,platform:'browser',format:'esm',target:'es2022'})
const mf=new Miniflare(convertV4MiniflareOptions({name:'master-import-ephemeral',modules:true,scriptPath:bundle,compatibilityDate:'2026-09-29',d1Databases:{DB:'test-master-isolated'},d1Persist:false}))
const at='2026-12-28T01:00:00Z',raw='source-a'
const fixture={format:'sabana-master-export-v1',source_outlet_id:raw,source_outlet_name:'Test master',exported_at:at,menu_categories:[{id:'c',name:'Paket',outlet_id:raw}],ingredient_categories:[{id:'ic',name:'Protein',outlet_id:raw}],ingredients:[{id:'raw',name:'Ayam',category:'Protein',unit:'g',cost_per_unit:12.3456,purchase_unit:'pack',purchase_price:12345,usage_per_purchase_unit:1000,min_stock:1,outlet_id:raw}],menu_items:[{id:'menu',name:'Paket ayam',category:'Paket',price:20000,emoji:'🍗',active:true,image_url:null,recipe:[{ingredientId:'raw',qty:10}],outlet_id:raw}]}
try{
 const db=await mf.getD1Database('DB')
 for(const name of ['0000_sabana.sql','0001_master_import.sql'])for(const s of readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8').split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean))await db.prepare(s).run()
 const fetcher=(owner,master=false)=>async(path,opts={})=>mf.dispatchFetch('http://local'+path,{...opts,headers:{...opts.headers,...(owner?{'oai-authenticated-user-id':owner}:{}),...(master?{'X-Sabana-Dataset':'master'}:{})}})
 const call=async(path,owner='A',body,master=false)=>{const r=await fetcher(owner,master)(path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,...await r.json()}}
 const plan=await planMasterImport(new File([JSON.stringify(fixture)],'synthetic.json'))
 assert.equal(plan.summary.counts.menu_items,1)
 assert.equal((await call('/api/d1/master-status',null)).status,401)
 assert.equal((await call('/api/d1/repo','A',undefined,true)).status,409)
 const demo=await call('/api/d1/repo','A');assert.equal(demo.status,200)
 assert.equal((await call('/api/d1/master-import/start','A',plan.manifest)).state,'staging')
 assert.equal((await call('/api/d1/repo','A',undefined,true)).status,409)
 assert.equal((await call('/api/d1/master-import/finish','A',{manifestHash:plan.manifestHash})).status,409)
 assert.equal((await call('/api/d1/master-import/chunk','B',{manifestHash:plan.manifestHash,index:0,rows:plan.chunks[0]})).status,409)
 const forged=structuredClone(plan.chunks[0]);forged[0].row.name='changed'
 assert.equal((await call('/api/d1/master-import/chunk','A',{manifestHash:plan.manifestHash,index:0,rows:forged})).status,422)
 const good={manifestHash:plan.manifestHash,index:0,rows:plan.chunks[0]}
 assert.equal((await call('/api/d1/master-import/chunk','A',good)).status,200)
 assert.equal((await call('/api/d1/master-import/chunk','A',good)).status,200)
 assert.equal((await call('/api/d1/repo','A',undefined,true)).status,409)
 const finished=await applyMasterImport(plan,()=>{},fetcher('A'));assert.equal(finished.state,'ready')
 const master=await call('/api/d1/repo','A',undefined,true);assert.equal(master.status,200);assert.notEqual(master.outletId,demo.outletId);assert.equal(master.revision,1)
 assert.equal(master.rows.filter(r=>r.table==='menu_items').length,1)
 assert.equal(master.rows.filter(r=>['transactions','stock_movements','shifts'].includes(r.table)).length,0)
 assert.equal(master.rows.find(r=>r.table==='ingredients').row.cost_per_unit,12.3456)
 assert.deepEqual(await call('/api/d1/repo','A'),demo)
 assert.equal((await call('/api/d1/repo','B',undefined,true)).status,409)
 assert.equal((await call('/api/d1/demo-seed','A',{},true)).status,409)
 const other=await planMasterImport(new File([JSON.stringify({...fixture,source_outlet_name:'Other'})],'other.json'));assert.equal((await call('/api/d1/master-import/start','A',other.manifest)).status,409)
 assert.equal((await applyMasterImport(plan,()=>{},fetcher('A'))).state,'ready')
 const opening=(id,qty,note='[SALDO AWAL] Hitung fisik')=>({type:'upsert',table:'stock_movements',row:{outlet_id:master.outletId,id,ingredient_id:'raw',type:'adjustment',qty,total_cost:0,note,unit_cost:null,counted_qty:null,system_qty:null,created_at:at}})
 const audit=(rows)=>({type:'upsert',table:'pos_documents',row:{outlet_id:master.outletId,key:'audit_log',data:rows}})
 const a1={id:'a1',createdAt:at,action:'adjustment',detail:'Saldo awal'}
 const commit=(requestId,expectedRevision,operations)=>call('/api/d1/commit','A',{requestId,expectedRevision,operations},true)
 assert.equal((await commit('normal-before',1,[opening('normal',10,'Penyesuaian biasa'),audit([a1])])).status,409)
 const shift={type:'upsert',table:'shifts',row:{outlet_id:master.outletId,id:'shift',opened_at:at,closed_at:null,opening_float:0,actual_cash:null,status:'open'}}
 const sale={type:'upsert',table:'transactions',row:{outlet_id:master.outletId,id:'sale',shift_id:'shift',number:'POS-1',created_at:at,order_type:'Takeaway',payment_method:'Cash',items:[{id:'menu',name:'Paket ayam',category:'Paket',price:20000,qty:1,recipeSnapshot:[{ingredientId:'raw',qty:10,unitCost:12.3456}]}],subtotal:20000,paid_amount:20000,change_due:0,status:'completed',note:null,status_reason:null,status_changed_at:null}}
 const sAudit=[{id:'open',createdAt:at,action:'shift_open',detail:'Buka shift'}, {id:'sale-a',createdAt:at,action:'sale',detail:'POS-1'}]
 assert.equal((await commit('sale-before-stock',1,[shift,sale,audit(sAudit)])).status,200)
 assert.equal((await commit('first-zero',2,[opening('first',10,'[SALDO AWAL] FISIK — hitung=0; pemakaian=10'),audit([...sAudit,a1])])).status,200)
 assert.equal((await commit('second-zero',3,[opening('second',0),audit([...sAudit,a1,{...a1,id:'a2'}])])).status,409)
 assert.equal((await call('/api/d1/repo','A',undefined,true)).rows.filter(r=>r.table==='stock_movements').length,1)
 const decoded=await decodeD1Snapshot(await call('/api/d1/repo','A',undefined,true));assert.equal(decoded.stockMovements.length,1);assert.equal(decoded.stockMovements[0].qty,10);assert.match(decoded.stockMovements[0].note,/^\[SALDO AWAL\] /)
 assert.equal((await commit('sale-after-opening',3,[{...sale,row:{...sale.row,id:'sale-2',number:'POS-2'}},audit([...sAudit,a1,{...sAudit[1],id:'sale-b',detail:'POS-2'}])])).status,200)
 assert.equal((await call('/api/d1/repo','A',undefined,true)).rows.filter(r=>r.table==='transactions').length,2)
 assert.deepEqual(await call('/api/d1/repo','A'),demo)
 console.log('PASS local workerd: isolated owner master, hidden chunks, atomic finish, tamper/replay, no dummy or transaction mutation, fractional cost, explicit zero opening/reset guard')
 if(process.argv[2]){
  const p=await planMasterImport(new File([readFileSync(process.argv[2])],'private-master.json'))
  const status=await applyMasterImport(p,()=>{},fetcher('actual-export-local-simulator'))
  assert.equal(status.state,'ready');assert.deepEqual(status.counts,{menu_categories:8,ingredient_categories:1,ingredients:32,menu_items:31})
  const s=await call('/api/d1/repo','actual-export-local-simulator',undefined,true);assert.equal(s.status,200);assert.equal(s.rows.filter(r=>['transactions','stock_movements','shifts'].includes(r.table)).length,0)
  assert.equal(s.rows.filter(r=>r.table==='menu_items'&&r.row.image_url).length,29)
  const planRows=p.chunks.flat();for(const entry of planRows){const row=s.rows.find(r=>r.table===entry.table&&r.row.id===entry.row.id).row;assert.deepEqual(row,{...entry.row,outlet_id:s.outletId})}
  const ds=await decodeD1Snapshot(s);assert.equal(ds.menus.length,31);assert.equal(ds.ingredients.length,32);assert.equal(ds.stockMovements.length,0);assert.equal(ds.transactions.length,0)
  const numeric=new Map(planRows.filter(x=>x.table==='ingredients').map(x=>[x.row.id,x.row.cost_per_unit]));for(const i of ds.ingredients)assert.equal(i.costPerUnit,numeric.get(i.id));for(const m of ds.menus.filter(x=>x.recipe.length)){const exact=m.recipe.reduce((sum,r)=>sum+r.qty*numeric.get(r.ingredientId),0);assert.ok(Math.abs(menuHpp(m,ds.ingredients)-exact)<.0001)}
  console.log('PASS real export only in LOCAL ephemeral workerd: all 72 master rows, 29 images, exact numeric/BOM/image values,',p.summary.chunkCount,'bounded chunks; zero histories; no live writes')
 }
}finally{await mf.dispose();rmSync(d,{recursive:true,force:true})}
