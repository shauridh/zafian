import {migrateLocal} from './test-migrations.mjs'
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith('.')&&context.parentURL?.startsWith('file:')){const u=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(u)+'.ts'))return nextResolve(u.href+'.ts',context)}return nextResolve(specifier,context)}})
const {planMasterImport}=await import('../src/lib/repo/master-import-client.ts')
const {planD1Commit}=await import('../src/lib/repo/d1-plan.ts')
const {initialOnlineStore}=await import('../src/lib/repo/snapshot.ts')
const tmp=mkdtempSync(join(process.cwd(),'.standalone-browser-'))
const bundle=join(tmp,'worker.mjs'),origin='https://local.test',code='v'.repeat(43)
await build({entryPoints:['standalone/worker.mjs'],outfile:bundle,bundle:true,platform:'browser',format:'esm'})
const at='2026-12-28T00:00:00Z'
 const raw='source',fixture={format:'sabana-master-export-v1',source_outlet_id:raw,source_outlet_name:'Synthetic menu',exported_at:at,menu_categories:[{id:'cat',outlet_id:raw,name:'Paket'}],ingredient_categories:[{id:'ic',outlet_id:raw,name:'Bahan'}],ingredients:[{id:'ing',outlet_id:raw,name:'Ayam',category:'Bahan',unit:'potong',cost_per_unit:6000,purchase_unit:'pack',purchase_price:60000,usage_per_purchase_unit:10,min_stock:0}],menu_items:[{id:'menu',outlet_id:raw,name:'Paket ayam',category:'Paket',price:20000,emoji:'🍗',image_url:null,active:true,recipe:[{ingredientId:'ing',qty:1}]}]}
 const plan=await planMasterImport(new File([JSON.stringify(fixture)],'synthetic.json'))
const mf=new Miniflare(convertV4MiniflareOptions({name:'standalone-browser-test',modules:true,scriptPath:bundle,compatibilityDate:'2026-09-29',d1Databases:{DB:'standalone-browser-test'},ratelimits:{LOGIN_LIMIT:{namespace_id:'1001',simple:{limit:10,period:60}}},d1Persist:false,bindings:{EXPECTED_MASTER_SHA:plan.manifest.sourceFileSha256}}))
let browser
try{
 const db=await mf.getD1Database('DB')
 await migrateLocal(db)
 await db.batch([db.prepare('INSERT INTO outlets(id) VALUES(?)').bind('blank'),db.prepare('INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').bind('owner','blank',createHash('sha256').update(code).digest('hex'))])
 await db.batch([db.prepare('INSERT INTO standalone_prepared_import VALUES(?,?,?,?,?)').bind('blank','owner',plan.manifestHash,JSON.stringify(plan.manifest),at),...plan.chunks.map((rows,index)=>db.prepare('INSERT INTO standalone_prepared_chunks VALUES(?,?,?)').bind('blank',index,JSON.stringify({manifestHash:plan.manifestHash,index,rows})))])

 const api=async(path,body,cookie)=>mf.dispatchFetch(origin+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json','Origin':origin,'X-Sabana-Client':'standalone-v1'}),...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})})
 const ownerLogin=await api('/api/auth/login',{code});assert.equal(ownerLogin.status,200)
 const ownerCookie=ownerLogin.headers.get('set-cookie').split(';')[0]
 assert.equal((await api('/api/d1/prepared-master/start',{manifestHash:plan.manifestHash},ownerCookie)).status,200)
 for(let i=0;i<plan.chunks.length;i++)assert.equal((await api('/api/d1/prepared-master/chunk',{manifestHash:plan.manifestHash,index:i},ownerCookie)).status,200)
 assert.equal((await api('/api/d1/prepared-master/finish',{manifestHash:plan.manifestHash},ownerCookie)).status,200)
 const invitation=(await (await api('/api/auth/device/invite',{},ownerCookie)).json()).invite
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH??'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']})
 const context=await browser.newContext({viewport:{width:360,height:640},serviceWorkers:'block',userAgent:'Mozilla/5.0 (Linux; Android 14) ZafianPOSAndroid/1.1.0'}),requests=[]
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url())
  if(url.origin!==origin){await route.abort();return}
  if(url.pathname.startsWith('/api/')){
   const headers=await req.allHeaders();requests.push(url.pathname)
   const res=await mf.dispatchFetch(req.url(),{method:req.method(),headers,...(req.postData()?{body:req.postData()}:{})})
   await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});return
  }
  const rel=url.pathname==='/'?'index.html':url.pathname.slice(1),file=join('dist/client',rel)
  if(!existsSync(file)){await route.fulfill({status:404,body:'not found'});return}
  await route.fulfill({path:file,headers:{'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"}})
 })
 const page=await context.newPage()
 const chromeSource=readFileSync('android-release/src/com/zafian/pos/CompactCashierChrome.java','utf8')
 const chromeScript=JSON.parse(chromeSource.match(/SCRIPT\s*=\s*("(?:[^"\\]|\\.)*")/s)[1])
 await page.addInitScript({content:chromeScript})
 let ack=false,gets=0,acks=0
 await page.exposeFunction('testNativeActivation',({id,op})=>{if(op==='get'){gets++;return{id,invite:ack?null:invitation}}if(op==='ack'){ack=true;acks++;return{id,ok:true}}return{id}})
 await page.addInitScript(()=>{window.SabanaDeviceActivation={onmessage:null,postMessage(s){window.testNativeActivation(JSON.parse(s)).then(x=>this.onmessage?.({data:JSON.stringify(x)}))}}})
 await page.goto(origin);await page.getByText('Paket ayam',{exact:true}).first().waitFor({timeout:30000})
 assert.equal(await page.getByLabel('Kode akses owner').count(),0)
 assert.equal(await page.locator('aside.sites-stage-banner').isVisible(),false)
 assert.ok(await page.evaluate(()=>{const el=document.createElement('aside');el.className='sites-stage-banner';el.appendChild(document.createElement('button'));document.body.appendChild(el);const visible=getComputedStyle(el).display!=='none';el.remove();return visible}))
 console.log('PASS duplicate informational banner hidden; any necessary setup button remains visible')
 assert.equal(ack,true);assert.equal(gets,1);assert.equal(requests.filter(x=>x==='/api/auth/device/redeem').length,1)
 assert.ok((await context.cookies()).find(x=>x.name==='__Host-sabana_session')?.httpOnly)
 assert.ok(!page.url().includes(invitation))
 const jsStorage=await page.evaluate(()=>JSON.stringify(localStorage)+JSON.stringify(sessionStorage))
 assert.ok(!jsStorage.includes(invitation))
 console.log('PASS APK first open auto-enrolls; no owner field, invitation in URL or JS storage')
 await page.reload();await page.getByText('Paket ayam',{exact:true}).first().waitFor()
 assert.equal(gets,1);assert.equal(requests.filter(x=>x==='/api/auth/device/redeem').length,1)
 assert.ok(acks>=2)
 console.log('PASS reload uses persistent session, does not consume invitation')
 await api('/api/auth/device/revoke',{all:true},ownerCookie)
 await page.reload();await page.getByRole('alert').filter({hasText:'Akses HP belum aktif atau sudah dicabut'}).waitFor()
 assert.equal(await page.getByLabel('Kode akses owner').count(),0)
 assert.equal(requests.filter(x=>x==='/api/auth/device/redeem').length,1)
 assert.equal(await page.getByText('Paket ayam',{exact:true}).count(),0)
 console.log('PASS revocation blocks app without silent re-enrollment or visible owner code')
}finally{await browser?.close();await mf.dispose();rmSync(tmp,{recursive:true,force:true})}
