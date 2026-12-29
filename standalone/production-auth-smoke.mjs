import {migrateLocal} from './test-migrations.mjs'
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith('.')&&context.parentURL?.startsWith('file:')){const u=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(u)+'.ts'))return nextResolve(u.href+'.ts',context)}return nextResolve(specifier,context)}})
const {planMasterImport}=await import('../src/lib/repo/master-import-client.ts')
const source='synthetic',at='2026-12-28T00:00:00Z',fixture={format:'sabana-master-export-v1',source_outlet_id:source,source_outlet_name:'Synthetic',exported_at:at,menu_categories:[{id:'c',name:'Paket',outlet_id:source}],ingredient_categories:[],ingredients:[],menu_items:[]};const plan=await planMasterImport(new File([JSON.stringify(fixture)],'synthetic.json'))
const tmp=mkdtempSync(join(process.cwd(),'.standalone-test-'))
const bundle=process.env.PROD_COMPILED_WORKER??join(tmp,'worker.mjs')
if(!process.env.PROD_COMPILED_WORKER)await build({entryPoints:['standalone/worker.mjs'],outfile:bundle,bundle:true,platform:'browser',format:'esm',target:'es2022'})
const mf=new Miniflare(convertV4MiniflareOptions({name:'standalone-auth-test',modules:true,scriptPath:bundle,compatibilityDate:'2026-09-29',d1Databases:{DB:'standalone-test'},ratelimits:{LOGIN_LIMIT:{namespace_id:'1001',simple:{limit:10,period:60}}},d1Persist:false,bindings:{EXPECTED_MASTER_SHA:plan.manifest.sourceFileSha256}}))
const origin='https://local.test', hash=x=>createHash('sha256').update(x).digest('hex')
const A='A'.repeat(43),B='B'.repeat(43),C='C'.repeat(43)
let passes=0
const ok=(x,label)=>{assert.ok(x,label);passes++;console.log('PASS',label)}
try{
 const db=await mf.getD1Database('DB')
 await migrateLocal(db)
 for(const [outlet,owner,code] of [['outlet-a','owner-a',A],['outlet-b','owner-b',B]])await db.batch([db.prepare('INSERT INTO outlets(id) VALUES(?)').bind(outlet),db.prepare('INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').bind(owner,outlet,hash(code))])
 const call=(path,{body,cookie,headers={},base=origin}={})=>mf.dispatchFetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json','Origin':origin,'X-Sabana-Client':'standalone-v1'}),...(cookie?{Cookie:cookie}:{}),'CF-Connecting-IP':'192.0.2.1',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})})
 const login=async(code,headers={})=>{const res=await call('/api/auth/login',{body:{code},headers});assert.equal(res.status,200);const h=res.headers.get('set-cookie');assert.match(h,/^__Host-sabana_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=28800; Secure; HttpOnly; SameSite=Strict$/);assert.deepEqual(await res.json(),{ok:true});return h.split(';')[0]}
 ok((await call('/api/d1/repo')).status===401,'anonymous denied')
 ok((await call('/api/d1/repo',{headers:{Authorization:'Bearer '+A,'oai-authenticated-user-id':'owner-a'}})).status===401,'bearer and spoofed Sites identity rejected')
 ok((await call('/api/auth/login',{body:{code:A},headers:{Origin:'https://evil.test'}})).status===403,'cross origin login blocked')
 ok((await call('/api/auth/login',{body:{code:A},headers:{'X-Sabana-Client':''}})).status===403,'custom CSRF header required')
 ok((await call('/api/auth/login',{body:{code:C}})).status===401,'invalid code rejected')
 const ca=await login(A),cb=await login(B);ok(ca!==cb,'distinct secure session cookies')
 const record=await db.prepare('SELECT session_hash,credential_hash FROM owner_sessions WHERE owner_id=?').bind('owner-a').first()
 ok(record.session_hash===hash(ca.split('=')[1])&&record.credential_hash===hash(A),'hash-only credential/session storage')
 const ra=await call('/api/d1/repo',{cookie:ca});ok(ra.status===200&&ra.headers.get('Cache-Control')==='no-store'&&JSON.stringify(await ra.json())===JSON.stringify({outletId:'outlet-a',revision:0,rows:[]}),'authenticated blank no-store outlet')
 ok((await call('/api/d1/repo',{cookie:cb}).then(r=>r.json())).outletId==='outlet-b','owner-b gets only own outlet')
 const row={outlet_id:'outlet-a',id:'cat-a',name:'Paket'},commit={requestId:'one',expectedRevision:0,operations:[{type:'upsert',table:'menu_categories',row}]}
 ok((await call('/api/d1/commit',{body:commit,cookie:ca})).status===409,'production blank write denied')
 ok((await call('/api/d1/commit',{body:commit,cookie:ca,headers:{Origin:'https://other.test'}})).status===403,'cross origin commit denied')
 // Owner-scoped prepared approval; exact source pin.
 await db.batch([db.prepare('INSERT INTO standalone_prepared_import VALUES(?,?,?,?,?)').bind('outlet-a','owner-a',plan.manifestHash,JSON.stringify(plan.manifest),at),...plan.chunks.map((rows,index)=>db.prepare('INSERT INTO standalone_prepared_chunks VALUES(?,?,?)').bind('outlet-a',index,JSON.stringify({manifestHash:plan.manifestHash,index,rows})))])
 ok((await call('/api/d1/prepared-master/status')).status===401,'anonymous prepared status denied')
 ok((await call('/api/d1/prepared-master/start',{body:{manifestHash:plan.manifestHash},cookie:cb})).status===409,'cross-owner prepared import denied')
 ok((await call('/api/d1/prepared-master/start',{body:{manifestHash:plan.manifestHash},cookie:ca,headers:{Origin:'https://evil.test'}})).status===403,'cross-origin prepared import denied')
 ok((await call('/api/d1/prepared-master/start',{body:{manifestHash:plan.manifestHash},cookie:ca})).status===200,'approved owner starts prepared import')
 for(let i=0;i<plan.chunks.length;i++)assert.equal((await call('/api/d1/prepared-master/chunk',{body:{manifestHash:plan.manifestHash,index:i},cookie:ca})).status,200)
 ok((await call('/api/d1/prepared-master/finish',{body:{manifestHash:plan.manifestHash},cookie:ca}).then(r=>r.json())).state==='ready','prepared import finished')
 const readyCommit={...commit,expectedRevision:1}
 ok((await call('/api/d1/commit',{body:{...readyCommit,operations:[{type:'upsert',table:'menu_categories',row:{...row,outlet_id:'outlet-b'}}]},cookie:ca})).status===403,'cross-owner write denied')
 ok((await call('/api/d1/commit',{body:readyCommit,cookie:ca})).status===200,'atomic owner commit')
 ok((await call('/api/d1/commit',{body:readyCommit,cookie:ca}).then(r=>r.json())).replayed===true,'same ID exact replay')
 ok((await call('/api/d1/repo',{cookie:cb}).then(r=>r.json())).rows.length===0,'other owner data unchanged')
 const ca2=await login(A);ok(ca!==ca2,'login issues fresh token')
 await db.prepare('UPDATE owner_sessions SET expires_at=0 WHERE session_hash=?').bind(hash(ca.split('=')[1])).run()
 ok((await call('/api/d1/repo',{cookie:ca})).status===401,'server expiration denies replay')
 const signout=await call('/api/auth/logout',{body:{},cookie:ca2});ok(signout.status===200&&signout.headers.get('set-cookie').includes('Max-Age=0'),'logout clears secure cookie')
 ok((await call('/api/d1/repo',{cookie:ca2})).status===401,'logout revocation server-side')
 await db.prepare('UPDATE owner_credentials SET token_hash=? WHERE id=?').bind(hash(C),'owner-b').run()
 ok((await call('/api/d1/repo',{cookie:cb})).status===401,'credential rotation revokes old sessions')
 ok((await call('/api/auth/login',{body:{code:B}})).status===401,'rotated old code denied')
 const cc=await login(C);await db.prepare('UPDATE owner_credentials SET active=0 WHERE id=?').bind('owner-b').run()
 ok((await call('/api/d1/repo',{cookie:cc})).status===401,'disabled owner immediately denied')
 ok((await call('/api/d1/repo',{cookie:cc,base:'http://local.test'})).status===400,'HTTP refused')
 let throttled=false
 for(let i=0;i<15;i++){if((await call('/api/auth/login',{body:{code:'x'.repeat(43)}})).status===429){throttled=true;break}}
 ok(throttled,'actual local rate-limit binding rejects burst')
 console.log(passes+' checks passed')
}finally{await mf.dispose();rmSync(tmp,{recursive:true,force:true})}
