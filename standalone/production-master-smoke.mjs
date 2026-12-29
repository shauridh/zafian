import {migrateLocal} from './test-migrations.mjs'
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith('.')&&context.parentURL?.startsWith('file:')){const u=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(u)+'.ts'))return nextResolve(u.href+'.ts',context)}return nextResolve(specifier,context)}})
const {planMasterImport}=await import('../src/lib/repo/master-import-client.ts')
const {planD1Commit}=await import('../src/lib/repo/d1-plan.ts')
const {initialOnlineStore}=await import('../src/lib/repo/snapshot.ts')
const src='synthetic',at='2026-12-28T01:00:00Z',fixture={format:'sabana-master-export-v1',source_outlet_id:src,source_outlet_name:'Synthetic',exported_at:at,menu_categories:[{id:'c',name:'Paket',outlet_id:src}],ingredient_categories:[{id:'ic',name:'Bahan',outlet_id:src}],ingredients:[{id:'i',name:'Ayam',category:'Bahan',unit:'potong',cost_per_unit:6000,purchase_unit:'pack',purchase_price:60000,usage_per_purchase_unit:10,min_stock:0,outlet_id:src}],menu_items:[{id:'m',name:'Paket ayam',category:'Paket',price:20000,emoji:'🍗',active:true,image_url:null,recipe:[{ingredientId:'i',qty:1}],outlet_id:src}]}
const hash=x=>createHash('sha256').update(x).digest('hex')
const bytes=process.env.ACTUAL_MASTER_EXPORT?readFileSync(process.env.ACTUAL_MASTER_EXPORT):Buffer.from(JSON.stringify(fixture))
if(process.env.ACTUAL_MASTER_EXPORT)assert.equal(hash(bytes),process.env.ACTUAL_MASTER_SHA256)
const plan=await planMasterImport(new File([bytes],'master.json'))
const wrong=await planMasterImport(new File([JSON.stringify({...fixture,source_outlet_name:'Wrong source'})],'other.json'))
const tmp=mkdtempSync(join(process.cwd(),'.prod-master-')),bundle=process.env.PROD_COMPILED_WORKER??join(tmp,'worker.mjs')
if(!process.env.PROD_COMPILED_WORKER)await build({entryPoints:['standalone/worker.mjs'],outfile:bundle,bundle:true,platform:'browser',format:'esm'})
const mf=new Miniflare(convertV4MiniflareOptions({name:'production-master-test',modules:true,scriptPath:bundle,compatibilityDate:'2026-09-29',d1Databases:{DB:'production-master-test'},d1Persist:false,bindings:{EXPECTED_MASTER_SHA:plan.manifest.sourceFileSha256},ratelimits:{LOGIN_LIMIT:{namespace_id:'9911',simple:{limit:10,period:60}}}}))
const origin='https://local.test',cookies={}
try{
const db=await mf.getD1Database('DB');await migrateLocal(db)
for(const [idx,o] of ['fresh','wrong','shift','setup'].entries()){
 const code=String.fromCharCode(65+idx).repeat(43)
 await db.batch([db.prepare('INSERT INTO outlets(id) VALUES(?)').bind(o),db.prepare('INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').bind('owner-'+o,o,hash(code))])
 const res=await mf.dispatchFetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','Origin':origin,'X-Sabana-Client':'standalone-v1'},body:JSON.stringify({code})});assert.equal(res.status,200);cookies[o]=res.headers.get('Set-Cookie').split(';')[0]
}
const call=(o,path,body)=>mf.dispatchFetch(origin+'/api/d1/'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','Origin':origin,'X-Sabana-Client':'standalone-v1',...(o?{Cookie:cookies[o]}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})})
const post=async(o,path,body)=>{const r=await call(o,'prepared-master/'+path,body);return {status:r.status,...await r.json()}}
const stage=async(o,p)=>db.batch([db.prepare('INSERT INTO standalone_prepared_import VALUES(?,?,?,?,?)').bind(o,'owner-'+o,p.manifestHash,JSON.stringify(p.manifest),at),...p.chunks.map((rows,index)=>db.prepare('INSERT INTO standalone_prepared_chunks VALUES(?,?,?)').bind(o,index,JSON.stringify({manifestHash:p.manifestHash,index,rows})))])
const read=async o=>(await call(o,'repo')).json()
await stage('fresh',plan);await stage('wrong',wrong);await stage('shift',plan);await stage('setup',plan)
assert.equal((await call('wrong','prepared-master/status')).status,409);assert.equal((await post('wrong','start',{manifestHash:wrong.manifestHash})).status,409)
console.log('PASS wrong source SHA rejected before activation')
const base=initialOnlineStore(null)
for(const o of ['shift','setup']){
 const ops=await planD1Commit(o,base,null,at)
 // Operator fixture simulates legacy startup state; production API won't allow these before import.
 await db.batch([db.prepare('INSERT INTO commits VALUES(?,?,?,?,?,?)').bind(o,1,'startup','owner-'+o,'test',at),...ops.map(x=>db.prepare('INSERT INTO repo_rows VALUES(?,?,?,?)').bind(o,x.table,x.table==='app_settings'?o:x.row.key,JSON.stringify(x.row)))])
}
const shift={id:'shift-id',openedAt:at,openingFloat:100,status:'open'}
const next={...base,shifts:[shift],auditLog:[{id:'audit',createdAt:at,action:'shift_open',detail:'Synthetic old shift'}]}
const ops=await planD1Commit('shift',next,base,at)
await db.batch([db.prepare('INSERT INTO commits VALUES(?,?,?,?,?,?)').bind('shift',2,'shift','owner-shift','test',at),...ops.map(x=>db.prepare('INSERT INTO repo_rows VALUES(?,?,?,?) ON CONFLICT(outlet_id,table_name,row_id) DO UPDATE SET data=excluded.data').bind('shift',x.table,x.table==='shifts'?x.row.id:x.row.key,JSON.stringify(x.row)))])
assert.equal((await post('shift','start',{manifestHash:plan.manifestHash})).status,409)
console.log('PASS any preexisting shift denied in clean production')
const before=await read('fresh');assert.equal(before.revision,0);assert.deepEqual(before.rows,[])
const status=await (await call('fresh','prepared-master/status')).json();assert.ok(status.prepared)
assert.equal((await post('fresh','start',{manifestHash:plan.manifestHash})).state,'staging')
assert.equal((await post('fresh','finish',{manifestHash:plan.manifestHash})).status,409)
for(let i=0;i<plan.chunks.length;i++)assert.equal((await post('fresh','chunk',{manifestHash:plan.manifestHash,index:i})).state,'staging')
assert.deepEqual(await read('fresh'),before)
assert.equal((await post('fresh','finish',{manifestHash:plan.manifestHash})).state,'ready')
const snapshot=await read('fresh');assert.equal(snapshot.revision,1);assert.equal(snapshot.rows.length,plan.chunks.flat().length)
const byId=new Map(snapshot.rows.map(x=>[x.table+':'+x.row.id,x.row]))
for(const row of plan.chunks.flat())assert.deepEqual(byId.get(row.table+':'+row.row.id),{...row.row,outlet_id:'fresh'})
assert.ok(snapshot.rows.every(x=>['menu_categories','ingredient_categories','ingredients','menu_items'].includes(x.table)))
assert.equal(await db.prepare("SELECT count(*) n FROM standalone_prepared_chunks WHERE outlet_id='fresh'").first('n'),0)
assert.equal(await db.prepare("SELECT count(*) n FROM standalone_master_rows WHERE outlet_id='fresh'").first('n'),0)
console.log('PASS exact master atomic from empty outlet, no shift/stock/transactions or hidden payload residue',plan.summary.counts,plan.summary.imageCount,'images',plan.chunks.length,'chunks')
const setupBefore=await read('setup')
assert.equal((await post('setup','start',{manifestHash:plan.manifestHash})).state,'staging')
for(let i=0;i<plan.chunks.length;i++)assert.equal((await post('setup','chunk',{manifestHash:plan.manifestHash,index:i})).state,'staging')
assert.equal((await post('setup','finish',{manifestHash:plan.manifestHash})).state,'ready')
const setupAfter=await read('setup');assert.equal(setupAfter.revision,2);assert.deepEqual(setupAfter.rows.filter(x=>['app_settings','pos_documents'].includes(x.table)),setupBefore.rows)
console.log('PASS exact default startup rows retained; no nondefault/operational state accepted')
}finally{await mf.dispose();rmSync(tmp,{recursive:true,force:true})}
