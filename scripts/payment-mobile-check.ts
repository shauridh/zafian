/** Real headless Chromium mobile geometry QA, synthetic D1 responses only.
 * Run with PAYMENT_CHROMIUM_EXECUTABLE=/path/to/chromium. No live Site/data.
 * Resized viewport approximates keyboard, not a physical Android IME test.
 */
import {chromium} from 'playwright'
import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
import {resolve} from 'node:path'
import {mkdirSync} from 'node:fs'
import {initialPosStore,type PosStore} from '../src/domain/pos'
import {planD1Commit} from '../src/lib/repo/d1-plan'
const chromiumPath=process.env.PAYMENT_CHROMIUM_EXECUTABLE
if(!chromiumPath)throw new Error('Set PAYMENT_CHROMIUM_EXECUTABLE')
const shots=resolve('.screenshots/payment-v8')
mkdirSync(shots,{recursive:true})
const port=await new Promise<number>((ok,no)=>{const listener=createServer();listener.once('error',no);listener.listen(0,'127.0.0.1',()=>{const addr=listener.address();if(typeof addr==='object'&&addr)listener.close(()=>ok(addr.port));else no(new Error('No port'))})})
const url='http://127.0.0.1:'+port
const dev=spawn('node',[resolve('node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',String(port),'--strictPort'],{env:{...process.env,VERCEL:'1',VITE_POS_BACKEND:'d1',VITE_SITES_AUTH:'1',BROWSER:'none'},stdio:'ignore'})
let browser:Awaited<ReturnType<typeof chromium.launch>>|null=null
let failures=0
const check=(name:string,pass:boolean,detail?:unknown)=>{console.log(`${pass?'PASS':'FAIL'} ${name}${detail?' '+JSON.stringify(detail):''}`);if(!pass)failures++}
const now=new Date().toISOString()
function fixture(master:boolean):PosStore{
 return {...initialPosStore,transactions:[],heldOrders:[],preOrders:[],stockMovements:master?initialPosStore.ingredients.map(i=>({id:'opening-'+i.id,createdAt:now,ingredientId:i.id,type:'adjustment',qty:100000,totalCost:0,note:'[SALDO AWAL] Sintetis'})):[],shifts:[{id:'synthetic-shift',status:'open',openingFloat:0,openedAt:now}],auditLog:[],expenses:[]}
}
try{
 for(let i=0;i<80;i++){try{if((await fetch(url)).ok)break}catch{}await new Promise(r=>setTimeout(r,250));if(i===79)throw new Error('Dev server not ready')}
 browser=await chromium.launch({executablePath:chromiumPath,args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage']})
 for(const master of [false,true])for(const viewport of [{width:320,height:480},{width:360,height:640}]){
  const name=`${master?'master':'demo'}-${viewport.width}x${viewport.height}`
  const ctx=await browser.newContext({viewport,isMobile:true,hasTouch:true,deviceScaleFactor:1,locale:'id-ID'})
  try{
   const outlet=master?'synthetic-master':'synthetic-demo'
   const rows=(await planD1Commit(outlet,fixture(master),null,now)).flatMap(op=>op.type==='upsert'?[{table:op.table,row:op.row}]:[])
   await ctx.route('**/api/d1/**',async route=>{
    const path=new URL(route.request().url()).pathname
    const data=path.endsWith('/repo')?{outletId:outlet,revision:1,rows}:path.endsWith('/commit')?{revision:2,replayed:false}:path.endsWith('/master-status')?{state:'ready',canImport:false,counts:{menu_categories:1,ingredient_categories:1,ingredients:1,menu_items:1},receivedChunks:[]}: {state:'already_seeded',canSeed:false,version:'synthetic'}
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)})
   })
   const page=await ctx.newPage()
   await page.goto(url+(master?'/?dataset=master':'/'),{waitUntil:'domcontentloaded'})
   await page.waitForSelector('.pos-screen .cashier-quick-item')
   await page.locator('.cashier-quick-item').first().click()
   await page.locator('.mobile-cart-cta').click()
   await page.getByRole('button',{name:/Proses pesanan/}).click()
   await page.waitForSelector('.checkout-viewport .cash-display-input')
   const display=page.locator('.cash-display-input')
   check(name+' cash readonly and no IME hint',await display.evaluate((el:HTMLInputElement)=>el.readOnly&&el.inputMode==='none'&&el.type==='text'))
   check(name+' cash checkout initial focus not editable',await page.evaluate(()=>!document.activeElement?.matches('input:not([readonly]),textarea')))
   await page.getByRole('button',{name:'Digit 1',exact:true}).click()
   check(name+' custom keypad enters value',await display.inputValue()==='1')
   await page.locator('.exact-cash').click()
   check(name+' exact amount zero change and explicit save enabled',await page.locator('.change b').innerText()==='Rp0'&&await page.locator('.checkout-action .checkout-btn').isEnabled())
   await page.screenshot({path:resolve(shots,name+'-cash.png')})
   await page.locator('.payment',{hasText:'QRIS'}).click()
   const geometry=async()=>page.evaluate(()=>{
    const vv=window.visualViewport;const top=vv?.offsetTop??0,bottom=top+(vv?.height??window.innerHeight)
    const check=document.querySelector('.checkout-action .qris-check')!.getBoundingClientRect()
    const pay=document.querySelector('.checkout-action .checkout-btn')!.getBoundingClientRect()
    const body=document.querySelector('.checkout-tender-scroll')!.getBoundingClientRect()
    const modal=document.querySelector('.checkout-viewport .modal')!.getBoundingClientRect()
    return {top,bottom,check:{top:check.top,bottom:check.bottom,height:check.height},pay:{top:pay.top,bottom:pay.bottom,height:pay.height},body:{top:body.top,bottom:body.bottom,height:body.height},fits:check.top>=top-1&&check.bottom<=pay.top+1&&pay.bottom<=bottom+1&&body.bottom<=check.top+1&&modal.top>=top-1&&modal.bottom<=bottom+1&&check.height>=44&&pay.height>=44}
   })
   let g=await geometry()
   check(name+' QRIS mandatory confirm+save fixed and unobscured',g.fits,g)
   check(name+' QRIS no payment before explicit confirmation',await page.locator('.checkout-action .checkout-btn').isDisabled())
   await page.screenshot({path:resolve(shots,name+'-qris-before.png')})
   // Optional input opens real editable field; emulate OS changing visible window size.
   await page.locator('.qris-reference summary').click()
   const reference=page.getByLabel('Referensi transaksi QRIS')
   await page.setViewportSize({width:viewport.width,height:viewport.width===320?250:320})
   await reference.focus()
   await reference.scrollIntoViewIfNeeded()
   await page.waitForTimeout(150)
   g=await geometry()
   check(name+' reduced keyboard viewport confirm+save visible',g.fits,g)
   await page.screenshot({path:resolve(shots,name+'-qris-reduced.png')})
   await page.setViewportSize(viewport)
   await page.locator('.checkout-action .qris-check input').check()
   check(name+' QRIS manual check unlocks explicit save only',await page.locator('.checkout-action .checkout-btn').isEnabled())
   await page.screenshot({path:resolve(shots,name+'-qris-after.png')})
  }catch(err){check(name+' page flow',false,err instanceof Error?err.message.split('\n')[0]:String(err))}
  finally{await ctx.close()}
 }
}finally{await browser?.close().catch(()=>{});dev.kill('SIGTERM')}
console.log('Screenshots',shots)
process.exit(failures?1:0)
