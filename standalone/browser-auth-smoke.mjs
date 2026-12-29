import {migrateLocal} from './test-migrations.mjs'
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const tmp=mkdtempSync(join(process.cwd(),'.standalone-browser-'))
const bundle=join(tmp,'worker.mjs'),origin='https://local.test',code='v'.repeat(43)
await build({entryPoints:['standalone/worker.mjs'],outfile:bundle,bundle:true,platform:'browser',format:'esm'})
const mf=new Miniflare(convertV4MiniflareOptions({name:'standalone-browser-test',modules:true,scriptPath:bundle,compatibilityDate:'2026-09-29',d1Databases:{DB:'standalone-browser-test'},ratelimits:{LOGIN_LIMIT:{namespace_id:'1001',simple:{limit:10,period:60}}},d1Persist:false}))
let browser
try{
 const db=await mf.getD1Database('DB')
 await migrateLocal(db)
 await db.batch([db.prepare('INSERT INTO outlets(id) VALUES(?)').bind('blank'),db.prepare('INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').bind('owner','blank',createHash('sha256').update(code).digest('hex'))])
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
 await page.getByLabel('Kode akses owner').fill(code);await page.getByRole('button',{name:'Masuk',exact:true}).click()
 await page.getByText('STAGING · OUTLET UJI',{exact:true}).waitFor()
 const cookies=await context.cookies(origin),session=cookies.find(x=>x.name==='__Host-sabana_session')
 assert.ok(session&&session.httpOnly&&session.secure&&session.sameSite==='Strict')
 assert.ok(!(await page.evaluate(()=>document.cookie)).includes('__Host-sabana_session'))
 assert.ok(!JSON.stringify(await page.evaluate(()=>({local:{...localStorage},session:{...sessionStorage},url:location.href}))).includes(code))
 assert.ok(!requests.some(x=>x.headers.authorization));assert.ok(requests.filter(x=>x.body?.includes(code)).every(x=>x.path==='/api/auth/login'))
 await page.reload();await page.getByText('STAGING · OUTLET UJI',{exact:true}).waitFor()
 assert.equal(requests.filter(x=>x.path==='/api/auth/login').length,1)
 console.log('PASS actual compiled mobile Chromium owner code login, secure HttpOnly cookie, no auth token in JS storage/URL, reload resumes without code or OAuth redirect')
 // Force synthetic logout through exact same-origin endpoint then reload (UI settings handler covered in source).
 assert.equal(await page.evaluate(async()=> (await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json','X-Sabana-Client':'standalone-v1'},body:'{}'})).status),200)
 await page.reload();await page.getByRole('heading',{name:'Masuk sebagai pemilik'}).waitFor()
 assert.ok(!(await context.cookies(origin)).some(x=>x.name==='__Host-sabana_session'));console.log('PASS exact cookie logout and revoked session reload')
}finally{await browser?.close();await mf.dispose();rmSync(tmp,{recursive:true,force:true})}
