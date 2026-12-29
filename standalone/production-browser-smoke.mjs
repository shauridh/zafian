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
 const before=await db.prepare("SELECT data FROM repo_rows WHERE outlet_id='blank' ORDER BY table_name,row_id").all()
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH??'/tmp/chromium',args:['--no-sandbox','--disable-dev-shm-usage']})
 const context=await browser.newContext({viewport:{width:360,height:640},serviceWorkers:'block'}), requests=[]
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url())
  if(url.origin!==origin){await route.abort();return}
  if(url.pathname.startsWith('/api/')){
   const headers=await req.allHeaders();requests.push({path:url.pathname,headers:{...headers,cookie:headers.cookie?'present':''},body:req.postData()})
   const res=await mf.dispatchFetch(req.url(),{method:req.method(),headers,...(req.postData()?{body:req.postData()}:{})})
   await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});return
  }
  const rel=url.pathname==='/'?'index.html':url.pathname.slice(1),file=join('dist/client',rel)
  if(!existsSync(file)){await route.fulfill({status:404,body:'not found'});return}
  await route.fulfill({path:file,headers:{'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"}})
 })
 const page=await context.newPage();await page.goto(origin);await page.getByRole('heading',{name:'Masuk sebagai pemilik'}).waitFor()
 await page.getByLabel('Kode akses owner').fill(' '+code+' ');await page.getByRole('button',{name:'Masuk',exact:true}).click()
 await page.getByRole('heading',{name:'Siapkan outlet produksi'}).waitFor()
 assert.equal((await db.prepare("SELECT revision FROM outlets WHERE id='blank'").first('revision')),0)
 const button=page.getByRole('button',{name:'Impor master produksi',exact:true})
 await button.waitFor();await button.click()
 await page.getByRole('heading',{name:'Impor master Zafian'}).waitFor()
 await page.getByText('1 menu · 1 bahan · 2 kategori',{exact:true}).waitFor()
 assert.ok(!requests.some(x=>x.path.startsWith('/api/d1/prepared-master/')&&x.body))
 const confirm=page.getByRole('button',{name:'Konfirmasi impor master produksi'})
 const rect=await confirm.boundingBox();assert.ok(rect&&rect.height>=44&&rect.y+rect.height<=640)
 console.log('PASS mobile owner preview only, explicit accessible confirmation, no import POST before tap')
 await confirm.click()
 await page.getByText('Paket ayam',{exact:true}).first().waitFor({timeout:30000})
 const after=await db.prepare("SELECT data FROM repo_rows WHERE outlet_id='blank' AND table_name IN('app_settings','pos_documents','shifts') ORDER BY table_name,row_id").all()
 assert.deepEqual(after.results,before.results)
 const rev=await db.prepare("SELECT revision FROM outlets WHERE id='blank'").first('revision');assert.equal(rev,1)
 assert.equal(requests.filter(x=>x.path==='/api/d1/prepared-master/start').length,1)
 assert.equal(requests.filter(x=>x.path==='/api/d1/prepared-master/finish').length,1)
 assert.ok(requests.filter(x=>x.path.startsWith('/api/d1/prepared-master/')&&x.body).every(x=>!x.body.includes('Paket ayam')))
 console.log('PASS one-confirm server-side import/reload, no private chunk in browser, fresh no shift/settings/stock, revision1')
 await page.getByRole('button',{name:'Buka mode pemilik'}).click()
 await page.getByRole('button',{name:'Bahan & stok',exact:true}).click()
 await page.getByText('0/1 bahan punya saldo awal tercatat',{exact:true}).waitFor()
 assert.equal(await page.getByText('Isi semua 100',{exact:false}).count(),0)
 await page.getByRole('button',{name:'Catat saldo awal',exact:true}).click()
 await page.getByLabel('Jumlah saldo awal fisik').fill('0')
 const save=page.getByRole('button',{name:'Simpan saldo awal',exact:true});assert.ok(await save.isDisabled())
 await page.getByText('Saya sudah menghitung jumlah fisik bahan ini; bukan angka simulasi.',{exact:true}).click()
 assert.ok(await save.isEnabled());await save.click()
 await page.getByText('1/1 bahan punya saldo awal tercatat',{exact:true}).waitFor()
 const opening=await db.prepare("SELECT json_extract(data,'$.note') note,json_extract(data,'$.qty') qty FROM repo_rows WHERE outlet_id='blank' AND table_name='stock_movements'").first()
 assert.deepEqual(opening,{note:'[SALDO AWAL] FISIK',qty:0})
 console.log('PASS mobile production physical zero opening requires explicit count, no test-fill100 UI')
}finally{await browser?.close();await mf.dispose();rmSync(tmp,{recursive:true,force:true})}
