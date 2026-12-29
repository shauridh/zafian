import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {registerHooks} from 'node:module'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {migrateLocal} from './test-migrations.mjs'
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith('.')&&context.parentURL?.startsWith('file:')){const u=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(u)+'.ts'))return nextResolve(u.href+'.ts',context)}return nextResolve(specifier,context)}})
const {planMasterImport,applyMasterImport}=await import('../src/lib/repo/master-import-client.ts')
const {planD1Commit}=await import('../src/lib/repo/d1-plan.ts')
const {initialOnlineStore}=await import('../src/lib/repo/snapshot.ts')
const temp=mkdtempSync(join(process.cwd(),'.local-master-import-')),bundle=join(temp,'worker.mjs'),origin='https://local.test'
await build({entryPoints:['standalone/worker.mjs'],outfile:bundle,bundle:true,platform:'browser',format:'esm'})
const mf=new Miniflare(convertV4MiniflareOptions({name:'standalone-import-test',modules:true,scriptPath:bundle,compatibilityDate:'2026-09-29',d1Databases:{DB:'standalone-import-test'},ratelimits:{LOGIN_LIMIT:{namespace_id:'7771',simple:{limit:10,period:60}}},d1Persist:false}))
const hash=x=>createHash('sha256').update(x).digest('hex')
let passed=0
const ok=(x,label)=>{assert.ok(x,label);console.log('PASS',label);passed++}
const raw='synthetic-source',at='2026-12-28T01:00:00Z'
const fixture={format:'sabana-master-export-v1',source_outlet_id:raw,source_outlet_name:'Synthetic menu test',exported_at:at,menu_categories:[{id:'c',outlet_id:raw,name:'Paket'}],ingredient_categories:[{id:'ic',outlet_id:raw,name:'Bahan'}],ingredients:[{id:'i',outlet_id:raw,name:'Ayam',category:'Bahan',unit:'potong',cost_per_unit:6000,purchase_unit:'pack',purchase_price:60000,usage_per_purchase_unit:10,min_stock:0}],menu_items:[{id:'m',outlet_id:raw,name:'Paket ayam',category:'Paket',price:20000,emoji:'🍗',image_url:null,active:true,recipe:[{ingredientId:'i',qty:1}]}]}
try{
 const db=await mf.getD1Database('DB');await migrateLocal(db)
 const cookies={}
 for(const [index,outlet] of ['blank','setup','nondefault','business','other','actual','shift','dirtyshift'].entries()){
  const code=String.fromCharCode(65+index).repeat(43)
  await db.batch([db.prepare('INSERT INTO outlets(id) VALUES(?)').bind(outlet),db.prepare('INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').bind('owner-'+outlet,outlet,hash(code))])
  const r=await mf.dispatchFetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','Origin':origin,'X-Sabana-Client':'standalone-v1','CF-Connecting-IP':'192.0.2.'+(index+1)},body:JSON.stringify({code})});assert.equal(r.status,200);cookies[outlet]=r.headers.get('Set-Cookie').split(';')[0]
 }
 const call=(outlet,path,body,overrides={})=>mf.dispatchFetch(origin+'/api/d1/'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','Origin':origin,'X-Sabana-Client':'standalone-v1',...(outlet?{Cookie:cookies[outlet]}:{}),...overrides},...(body===undefined?{}:{body:JSON.stringify(body)})})
 const post=async(outlet,path,body)=>{const r=await call(outlet,path,body);return {status:r.status,...await r.json()}}
 const read=async o=>await (await call(o,'repo')).json()
 const plan=await planMasterImport(new File([JSON.stringify(fixture)],'synthetic-master.json'))
 const start=o=>post(o,'master-import/start',plan.manifest)
 const chunk=(o,i=0)=>post(o,'master-import/chunk',{manifestHash:plan.manifestHash,index:i,rows:plan.chunks[i]})
 const finish=o=>post(o,'master-import/finish',{manifestHash:plan.manifestHash})
 ok((await call(null,'master-status')).status===401,'anonymous status denied')
 ok((await call(null,'master-import/start',plan.manifest)).status===401,'anonymous import denied')
 ok((await call('blank','master-import/start',plan.manifest,{Origin:'https://evil.test'})).status===403,'cross-origin import denied')
 ok((await start('blank')).state==='staging','blank start accepted')
 ok((await read('blank')).rows.length===0,'hidden staging rows before chunks')
 ok((await finish('blank')).status===409,'premature finish denied')
 ok((await chunk('other')).status===409,'cross-owner chunk denied')
 const tampered=structuredClone(plan.chunks[0]);tampered[0].row.name='tampered'
 ok((await post('blank','master-import/chunk',{manifestHash:plan.manifestHash,index:0,rows:tampered})).status===422,'tamper rejected')
 ok((await chunk('blank')).state==='staging'&&(await chunk('blank')).state==='staging','exact chunk replay accepted')
 ok((await read('blank')).rows.length===0,'all staged masters hidden before activation')
 ok((await post('blank','commit',{requestId:'other-write',expectedRevision:0,operations:[{type:'upsert',table:'menu_categories',row:{outlet_id:'blank',id:'other',name:'Other'}}]})).status===409,'normal writes blocked during import')
 const [f1,f2]=await Promise.all([finish('blank'),finish('blank')])
 ok(f1.state==='ready'&&f2.state==='ready','concurrent finish idempotent')
 const result=await read('blank');ok(result.revision===1&&result.rows.length===4&&result.rows.every(x=>x.row.outlet_id==='blank'),'atomic one-revision activation')
 ok((await start('blank')).state==='ready'&&(await chunk('blank')).state==='ready'&&(await finish('blank')).state==='ready','finished import exact replay no duplicate')
 ok(await db.prepare('SELECT count(*) n FROM standalone_master_rows WHERE outlet_id=?').bind('blank').first('n')===0,'hidden stage row copies removed after activation')
 // Real initial app autosave plan generated by existing UI code, no guessed settings shape.
 for(const outlet of ['setup','nondefault','shift','dirtyshift']){
  const initial=initialOnlineStore(null)
  if(outlet==='nondefault')initial.settings.businessName='Owner changed name'
  const operations=await planD1Commit(outlet,initial,null,at)
  assert.equal(operations.length,6)
  ok((await post(outlet,'commit',{requestId:'startup',expectedRevision:0,operations})).status===200,outlet+' initial save')
 }
 for(const outlet of ['shift','dirtyshift']){
  const initial=initialOnlineStore(null),shift={id:'test-shift',openedAt:at,openingFloat:350000,status:'open'}
  const after={...initial,shifts:[shift],auditLog:[{id:'audit-shift',createdAt:at,action:'shift_open',detail:'Synthetic opening'}]}
  const ops=await planD1Commit(outlet,after,initial,at)
  ok((await post(outlet,'commit',{requestId:'open-shift',expectedRevision:1,operations:ops})).status===200,'valid test open shift')
  if(outlet==='dirtyshift'){
   const movement={id:'cash-in',createdAt:at,type:'in',amount:1000,note:'Synthetic cash',shiftId:shift.id}
   const next={...after,cashMovements:[movement],auditLog:[...after.auditLog,{id:'cash-audit',createdAt:at,action:'cash_in',detail:'Synthetic cash'}]}
   const changes=await planD1Commit(outlet,next,after,at)
   ok((await post(outlet,'commit',{requestId:'cash',expectedRevision:2,operations:changes})).status===200,'contaminated shift fixture')
  }
 }
 ok((await start('dirtyshift')).status===409,'shift with cash movement denied')
 const beforeShift=await read('shift')
 // Authorized operator inbox is hidden and does not activate catalog. The owner
 // must click confirm, then the API validates every original payload.
 await db.batch([
  db.prepare('INSERT INTO standalone_prepared_import VALUES(?,?,?,?,?)').bind('shift','owner-shift',plan.manifestHash,JSON.stringify(plan.manifest),at),
  ...plan.chunks.map((rows,index)=>db.prepare('INSERT INTO standalone_prepared_chunks VALUES(?,?,?)').bind('shift',index,JSON.stringify({manifestHash:plan.manifestHash,index,rows})))
 ])
 ok((await post('other','prepared-master/start',{manifestHash:plan.manifestHash})).status===409,'prepared inbox owner-only')
 ok((await call(null,'prepared-master/status')).status===401,'anonymous prepared status denied')
 ok((await call('shift','prepared-master/start',{manifestHash:plan.manifestHash},{Origin:'https://evil.test'})).status===403,'prepared cross-site confirmation denied')
 ok((await read('shift')).rows.length===7,'prepared inbox does not activate or expose master rows')
 const prep=await (await call('shift','prepared-master/status')).json();ok(prep.prepared&&prep.preparedHash===plan.manifestHash,'owner prepared preview counts ready')
 ok((await post('shift','prepared-master/start',{manifestHash:plan.manifestHash})).state==='staging','explicit owner confirmation starts')
 for(let index=0;index<plan.chunks.length;index++)ok((await post('shift','prepared-master/chunk',{manifestHash:plan.manifestHash,index})).state==='staging','owner server-side chunk validation')
 ok((await post('shift','prepared-master/finish',{manifestHash:plan.manifestHash})).state==='ready','prepared atomic activation')
 const afterShift=await read('shift')
 ok(afterShift.revision===3&&JSON.stringify(afterShift.rows.filter(x=>['app_settings','pos_documents','shifts'].includes(x.table)))===JSON.stringify(beforeShift.rows),'exact shift, float and setup audit/docs preserved byte-for-byte')
 ok(await db.prepare('SELECT count(*) n FROM standalone_prepared_chunks').first('n')===0,'prepared inbox cleaned after activation')
 const setupBefore=await read('setup')
 ok((await start('nondefault')).status===409,'nondefault settings blocked')
 ok((await post('business','commit',{requestId:'existing',expectedRevision:0,operations:[{type:'upsert',table:'menu_categories',row:{outlet_id:'business',id:'master',name:'Already entered'}}]})).status===200,'preexisting business fixture')
 ok((await start('business')).status===409,'existing business data blocked')
 ok((await start('setup')).state==='staging'&&(await chunk('setup')).state==='staging'&&(await finish('setup')).state==='ready','exact startup-only revision1 import')
 const setupAfter=await read('setup')
 ok(setupAfter.revision===2&&JSON.stringify(setupAfter.rows.filter(x=>['app_settings','pos_documents'].includes(x.table)))===JSON.stringify(setupBefore.rows),'startup settings/documents preserved byte-for-byte')
 ok((await read('other')).rows.length===0,'unrelated owner untouched')
 if(process.env.ACTUAL_MASTER_EXPORT){
  const bytes=readFileSync(process.env.ACTUAL_MASTER_EXPORT)
  assert.equal(hash(bytes),process.env.ACTUAL_MASTER_SHA256)
  const actual=await planMasterImport(new File([bytes],'authorized-master.json'))
  assert.deepEqual(actual.summary.counts,{menu_categories:8,ingredient_categories:1,ingredients:32,menu_items:31})
  assert.equal(actual.summary.imageCount,29);assert.equal(actual.summary.emptyBomCount,2)
  const fetcher=async(path,options={})=>mf.dispatchFetch(origin+path,{...options,headers:{...options.headers,'Origin':origin,'X-Sabana-Client':'standalone-v1',Cookie:cookies.actual}})
  await db.batch([db.prepare('INSERT INTO standalone_prepared_import VALUES(?,?,?,?,?)').bind('actual','owner-actual',actual.manifestHash,JSON.stringify(actual.manifest),at),...actual.chunks.map((rows,index)=>db.prepare('INSERT INTO standalone_prepared_chunks VALUES(?,?,?)').bind('actual',index,JSON.stringify({manifestHash:actual.manifestHash,index,rows})))])
  assert.equal((await read('actual')).rows.length,0)
  assert.equal((await post('actual','prepared-master/start',{manifestHash:actual.manifestHash})).state,'staging')
  for(let index=0;index<actual.chunks.length;index++)assert.equal((await post('actual','prepared-master/chunk',{manifestHash:actual.manifestHash,index})).state,'staging')
  const status=await post('actual','prepared-master/finish',{manifestHash:actual.manifestHash});assert.equal(status.state,'ready')
  const snapshot=await read('actual');assert.equal(snapshot.rows.length,72);assert.equal(snapshot.revision,1)
  const keysById=new Map(snapshot.rows.map(x=>[x.table+':'+x.row.id,x.row]))
  for(const c of actual.chunks)for(const entry of c)assert.deepEqual(keysById.get(entry.table+':'+entry.row.id),{...entry.row,outlet_id:'actual'})
  assert.equal(snapshot.rows.filter(x=>x.table==='menu_items').reduce((n,x)=>n+x.row.recipe.length,0),142)
  ok(actual.chunks.length===9&&snapshot.rows.every(x=>['menu_categories','ingredient_categories','ingredients','menu_items'].includes(x.table)),'authorized master local exact 72 rows/29 images/142 BOM/9 chunks, no business history')
 }
 console.log(passed+' checks passed')
}finally{await mf.dispose();rmSync(temp,{recursive:true,force:true})}
