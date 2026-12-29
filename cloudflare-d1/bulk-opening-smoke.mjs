// Synthetic 32-ingredient master, local ephemeral Workerd only.
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {registerHooks} from 'node:module'
import assert from 'node:assert/strict'
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith('.')&&context.parentURL?.startsWith('file:')){const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return nextResolve(url.href+'.ts',context)}return nextResolve(specifier,context)}})
const {planMasterImport,applyMasterImport}=await import('../src/lib/repo/master-import-client.ts')
const {decodeD1Snapshot,planD1Commit}=await import('../src/lib/repo/d1-plan.ts')
const {bulkTestOpeningSummary,planBulkTestOpening}=await import('../src/lib/master-bulk-opening.ts')
const {buildJournals}=await import('../src/domain/accounting.ts')
const d=mkdtempSync(join(process.cwd(),'.bulk-opening-test-'))
const bundle=process.env.SABANA_COMPILED==='1'?new URL('../dist/server/index.js',import.meta.url).pathname:join(d,'worker.mjs')
if(process.env.SABANA_COMPILED!=='1')await build({stdin:{contents:"import {siteWorker} from './cloudflare-d1/sites-auth.mjs';export default siteWorker(()=>new Response('test'))",resolveDir:process.cwd()},outfile:bundle,bundle:true,platform:'browser',format:'esm',target:'es2022'})
const mf=new Miniflare(convertV4MiniflareOptions({name:'bulk-opening-ephemeral',modules:true,scriptPath:bundle,compatibilityDate:'2026-09-29',d1Databases:{DB:'bulk-opening-synthetic'},d1Persist:false}))
const at='2026-12-28T01:00:00Z',raw='synthetic-source'
const ingredients=Array.from({length:32},(_,i)=>({id:'raw-'+(i+1),name:'Bahan '+(i+1),category:'Bahan',unit:['g','ml','pcs','potong'][i%4],cost_per_unit:12.3456,purchase_unit:'pack',purchase_price:12345,usage_per_purchase_unit:1000,min_stock:1,outlet_id:raw}))
const fixture={format:'sabana-master-export-v1',source_outlet_id:raw,source_outlet_name:'Synthetic bulk',exported_at:at,menu_categories:[{id:'c',name:'Paket',outlet_id:raw}],ingredient_categories:[{id:'ic',name:'Bahan',outlet_id:raw}],ingredients,menu_items:[{id:'menu',name:'Paket',category:'Paket',price:20000,emoji:'🍗',active:true,image_url:null,recipe:[{ingredientId:'raw-1',qty:10}],outlet_id:raw}]}
try{
 const db=await mf.getD1Database('DB')
 for(const name of ['0000_sabana.sql','0001_master_import.sql'])for(const s of readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8').split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean))await db.prepare(s).run()
 const fetcher=(owner,master=false)=>async(path,opts={})=>mf.dispatchFetch('http://local'+path,{...opts,headers:{...opts.headers,'oai-authenticated-user-id':owner,...(master?{'X-Sabana-Dataset':'master'}:{})}})
 const call=async(owner,path,body,master=false)=>{const r=await fetcher(owner,master)(path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,...await r.json()}}
 const plan=await planMasterImport(new File([JSON.stringify(fixture)],'synthetic-bulk.json'))
 const importFor=async owner=>assert.equal((await applyMasterImport(plan,()=>{},fetcher(owner))).state,'ready')
 const snapshot=owner=>call(owner,'/api/d1/repo',undefined,true)
 const read=async owner=>{const snapshotData=await snapshot(owner);assert.equal(snapshotData.status,200);return {snapshot:snapshotData,store:await decodeD1Snapshot(snapshotData)}}
 const payload=async(owner,requestId,prev,next)=>({requestId,expectedRevision:prev.snapshot.revision,operations:await planD1Commit(prev.snapshot.outletId,next,prev.store,at)})
 const commit=(owner,p)=>call(owner,'/api/d1/commit',p,true)
 const all=Object.fromEntries(ingredients.map(i=>[i.id,'100']))
 await importFor('A')
 const demo=await call('A','/api/d1/repo')
 const before=await read('A');assert.deepEqual(bulkTestOpeningSummary(before.store),{eligible:32,skipped:0})
 const result=planBulkTestOpening(before.store,all);assert.equal(result.added,32);assert.equal(result.skipped,0);assert.equal(before.store.stockMovements.length,0);assert.equal(before.store.auditLog.length,0)
 const first=await payload('A','bulk-first',before,result.next)
 assert.equal(first.operations.filter(o=>o.table==='stock_movements').length,32);assert.equal(first.operations.filter(o=>o.table==='pos_documents').length,1);assert.equal(first.operations.length,33)
 const applied=await commit('A',first);assert.equal(applied.status,200)
 const replay=await commit('A',first);assert.equal(replay.status,200);assert.equal(replay.replayed,true);assert.equal(replay.revision,applied.revision)
 const after=await read('A');assert.equal(after.store.stockMovements.length,32);assert.equal(after.store.auditLog.length,32)
 assert.ok(after.store.stockMovements.every(x=>x.qty===100&&x.type==='adjustment'&&x.totalCost===0&&x.note.includes('UJI STAGING')&&x.note.includes('bukan stok fisik')))
 assert.ok(after.store.auditLog.every(a=>a.action==='adjustment'&&a.detail.includes('UJI STAGING')))
 assert.equal(after.store.transactions.length,0);assert.equal(after.store.expenses.length,0);assert.equal(after.store.shifts.length,0)
 assert.equal(buildJournals(after.store).length,0)
 const repeated=planBulkTestOpening(after.store,all);assert.equal(repeated.added,0);assert.equal(repeated.skippedExisting,32);assert.equal(repeated.next,after.store)
 assert.deepEqual(await call('A','/api/d1/repo'),demo)
 console.log('PASS 32 exact 100 usage-unit UJI openings in one atomic 33-operation commit, replay/no duplicate, zero transactions/expenses/journals, demo unchanged')
 await importFor('B')
 const b0=await read('B')
 const physical={...b0.store,stockMovements:[
  {id:'physical-zero',createdAt:at,ingredientId:'raw-1',type:'adjustment',qty:0,totalCost:0,note:'[SALDO AWAL] Hitung fisik'},
  {id:'physical-seven',createdAt:at,ingredientId:'raw-2',type:'adjustment',qty:7,totalCost:0,note:'[SALDO AWAL] Hitung fisik'}],
  auditLog:[{id:'physical-audit',createdAt:at,action:'adjustment',detail:'Hitung saldo fisik aktual'}]}
 assert.equal((await commit('B',await payload('B','physical',b0,physical))).status,200)
 const b1=await read('B');assert.equal(b1.store.stockMovements.find(x=>x.ingredientId==='raw-1').qty,0)
 const edited={...all,'raw-3':'','raw-4':'0','raw-5':'12.5'}
 assert.throws(()=>planBulkTestOpening(b1.store,{...edited,'raw-6':'invalid'}))
 assert.throws(()=>planBulkTestOpening(b1.store,{...edited,'raw-6':-1}))
 assert.throws(()=>planBulkTestOpening(b1.store,{...edited,'raw-6':Infinity}))
 const candidate=planBulkTestOpening(b1.store,edited);assert.equal(candidate.added,29);assert.equal(candidate.skippedExisting,2);assert.equal(candidate.skippedBlank,1)
 const stale=await payload('B','bulk-stale',b1,candidate.next)
 // A separate concurrent device commits one more actual count before this bulk request.
 const newer={...b1.store,stockMovements:[...b1.store.stockMovements,{id:'physical-concurrent',createdAt:at,ingredientId:'raw-6',type:'adjustment',qty:42,totalCost:0,note:'[SALDO AWAL] Hitung fisik'}],auditLog:[...b1.store.auditLog,{id:'physical-concurrent-audit',createdAt:at,action:'adjustment',detail:'Hitung fisik 42'}]}
 assert.equal((await commit('B',await payload('B','concurrent',b1,newer))).status,200)
 assert.equal((await commit('B',stale)).status,409)
 const b2=await read('B');assert.equal(b2.store.stockMovements.length,3)
 const fresh=planBulkTestOpening(b2.store,edited);assert.equal(fresh.added,28);assert.equal(fresh.skippedExisting,3);assert.equal(fresh.skippedBlank,1)
 assert.equal((await commit('B',await payload('B','bulk-fresh',b2,fresh.next))).status,200)
 const b3=await read('B'),find=id=>b3.store.stockMovements.find(x=>x.ingredientId===id)
 assert.equal(find('raw-1').qty,0);assert.equal(find('raw-2').qty,7);assert.equal(find('raw-6').qty,42);assert.equal(find('raw-3'),undefined);assert.equal(find('raw-4').qty,0);assert.match(find('raw-4').note,/UJI STAGING/);assert.equal(find('raw-5').qty,12.5)
 assert.equal(b3.store.stockMovements.length,31);assert.equal(b3.store.transactions.length,0);assert.equal(b3.store.expenses.length,0)
 console.log('PASS editable bulk preserves physical zero/7/42, blank skip, explicit UJI zero and fractional value, invalid input rejects, stale atomic revision rejected with no partial effects')
}finally{await mf.dispose();rmSync(d,{recursive:true,force:true})}
