import {migrateLocal} from './test-migrations.mjs'
// Synthetic 3-ingredient master, local ephemeral Workerd only. No real printer/QRIS.
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {registerHooks} from 'node:module'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith('.')&&context.parentURL?.startsWith('file:')){const u=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(u)+'.ts'))return nextResolve(u.href+'.ts',context)}return nextResolve(specifier,context)}})

const {decodeD1Snapshot}=await import('../src/lib/repo/d1-plan.ts')
const {openD1Driver}=await import('../src/lib/repo/d1-driver.ts')
const {planBulkTestOpening}=await import('../src/lib/master-bulk-opening.ts')
const {snapshotCartItems,inventoryRows,cogsForTransactions}=await import('../src/domain/inventory.ts')
const {cashSalesForShift,expectedCashForShift}=await import('../src/domain/pos.ts')
const {printReceiptPreferred,printOutcomeMessage,brandingFromSettings}=await import('../src/lib/receipt.ts')
const {installNativePrinterShim,uninstallNativePrinterShim}=await import('../src/lib/native-printer-shim.ts')
const d=mkdtempSync(join(process.cwd(),'.operational-reliability-test-'))
const bundle=join(d,'worker.mjs')
await build({entryPoints:['standalone/worker.mjs'],outfile:bundle,bundle:true,platform:'browser',format:'esm',target:'es2022'})
const mf=new Miniflare(convertV4MiniflareOptions({name:'operational-reliability-ephemeral',modules:true,scriptPath:bundle,compatibilityDate:'2026-09-29',d1Databases:{DB:'operational-synthetic'},d1Persist:false,ratelimits:{LOGIN_LIMIT:{namespace_id:'1001',simple:{limit:10,period:60}}}}))
const at='2026-12-28T01:00:00Z',raw='synthetic-source'
const ing=(id,name,unit,cost)=>({id,name,unit,category:'Bahan',cost_per_unit:cost,purchase_unit:'pack',purchase_price:cost*10,usage_per_purchase_unit:10,min_stock:0,outlet_id:raw})
const fixture={format:'sabana-master-export-v1',source_outlet_id:raw,source_outlet_name:'Synthetic receipt test',exported_at:at,menu_categories:[{id:'c',name:'Paket',outlet_id:raw}],ingredient_categories:[{id:'ic',name:'Bahan',outlet_id:raw}],ingredients:[ing('chicken','Ayam','potong',6000),ing('rice','Nasi','porsi',1000),ing('spice','Bumbu','g',25)],menu_items:[{id:'menu',name:'Paket ayam',category:'Paket',price:20000,emoji:'🍗',active:true,image_url:null,recipe:[{ingredientId:'chicken',qty:1},{ingredientId:'rice',qty:2},{ingredientId:'spice',qty:5}],outlet_id:raw}]}
const owner='local-operational-owner',commits=[], origin='https://local.test';let cookie='',otherCookie=''
let dropNextAck=false
const fetcher=(master=false)=>async(path,opts={})=>{
 const r=await mf.dispatchFetch(origin+path,{...opts,headers:{...opts.headers,'X-Sabana-Client':'standalone-v1',Origin:origin,Cookie:master?cookie:otherCookie}})
 if(path==='/api/d1/commit'){
  commits.push(JSON.parse(String(opts.body)))
  if(dropNextAck){dropNextAck=false;assert.equal(r.status,200);throw new Error('Synthetic lost D1 ACK after durable commit')}
 }
 return r
}
const read=async()=>{const r=await fetcher(true)('/api/d1/repo');assert.equal(r.status,200);const snapshot=await r.json();return {snapshot,store:await decodeD1Snapshot(snapshot)}}
const persisted=new Map()
const outbox={read:async key=>persisted.get(key),write:async(key,value)=>persisted.set(key,value)}
let sends=[],mockOutcome='partial',lateId='',dialogAttempts=0
const host={
 getStatus:()=>JSON.stringify({connected:true,deviceName:'Synthetic test printer',transport:'classic'}),
 requestPair(){throw Error('pair not allowed in test')},requestReconnect(){throw Error('reconnect not allowed in test')},requestDisconnect(){},
 requestSendReceipt(requestId,input){
  const payload=JSON.parse(input);sends.push({requestId,payload,text:Buffer.from(payload.payloads[0],'base64').toString('latin1')})
  if(mockOutcome==='partial')queueMicrotask(()=>window.__sabanaNativeResolve(requestId,JSON.stringify({ok:false,error:'Synthetic partial write after bytes'})))
  if(mockOutcome==='missing-ok')queueMicrotask(()=>window.__sabanaNativeResolve(requestId,'{}'))
  if(mockOutcome==='lost')lateId=requestId
  if(mockOutcome==='ok')queueMicrotask(()=>window.__sabanaNativeResolve(requestId,JSON.stringify({ok:true})))
 }
}
try{
 const db=await mf.getD1Database('DB')
 await migrateLocal(db)
 for(const [id,o,code] of [[raw,owner,'a'.repeat(43)],['other','other-owner','b'.repeat(43)]]){
  await db.batch([db.prepare('INSERT INTO outlets(id) VALUES(?)').bind(id),db.prepare('INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').bind(o,id,createHash('sha256').update(code).digest('hex'))])
  const login=await mf.dispatchFetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-Sabana-Client':'standalone-v1',Origin:origin},body:JSON.stringify({code})});assert.equal(login.status,200)
  if(id===raw)cookie=login.headers.get('Set-Cookie').split(';')[0];else otherCookie=login.headers.get('Set-Cookie').split(';')[0]
 }
 const initialBlank=await (await fetcher(true)('/api/d1/repo')).json();assert.deepEqual(initialBlank.rows,[])
 const ops=['menu_categories','ingredient_categories','ingredients','menu_items'].flatMap(table=>fixture[table].map(row=>({type:'upsert',table,row})))
 const create=await fetcher(true)('/api/d1/commit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:'master-fixture',expectedRevision:0,operations:ops})});assert.equal(create.status,200)
 const demoBefore=await (await fetcher()('/api/d1/repo')).json()
 let {initial,driver}=await openD1Driver({standaloneSession:true,fetcher:fetcher(true),outbox})
 let current=initial;assert.equal(current.transactions.length,0)
 const opening=planBulkTestOpening(current,{chicken:'100',rice:'100',spice:'100'});current=opening.next;await driver.save(current)
 const shift={id:'shift-synthetic',openedAt:at,openingFloat:100000,status:'open'}
 current={...current,shifts:[shift],settings:{...current.settings,printer:{...current.settings.printer,autoPrint:true}},auditLog:[...current.auditLog,{id:'open-shift',createdAt:at,action:'shift_open',detail:'Synthetic open shift'}]};await driver.save(current)
 const makeSale=(id,n,method,qty,paid,note)=>({id,number:'POS-'+n,createdAt:at,orderType:'Takeaway',paymentMethod:method,items:snapshotCartItems([{...current.menus[0],qty}],current.menus,current.ingredients),subtotal:20000*qty,paidAmount:paid,change:method==='Cash'?paid-20000*qty:0,status:'completed',shiftId:shift.id,note})
 const withSale=(tx)=>({...current,transactions:[...current.transactions,tx],nextTransactionNumber:current.nextTransactionNumber+1,auditLog:[...current.auditLog,{id:'audit-'+tx.id,createdAt:at,action:'sale',detail:tx.number+(tx.paymentMethod==='QRIS'?' QRIS manual terkonfirmasi':' Cash')}]})
 const cash=makeSale('cash-sale',1,'Cash',2,50000),cashNext=withSale(cash)
 dropNextAck=true;await assert.rejects(()=>driver.save(cashNext),/lost D1 ACK/);assert.equal(sends.length,0)
 const uncertain=await read();assert.equal(uncertain.store.transactions.length,1);assert.equal(uncertain.store.transactions[0].id,cash.id)
 const sent=commits.at(-1);await driver.save(cashNext)
 assert.deepEqual(commits.at(-1),sent);assert.equal((await read()).snapshot.revision,uncertain.snapshot.revision)
 current=cashNext
 // Partial printer write after the one durable cash sale: no fallback or retry.
 globalThis.window={open(){dialogAttempts++;return null},SabanaNative:host};assert.equal(installNativePrinterShim(),true)
 const beforePrint=await read(),cashResult=await printReceiptPreferred(cash,brandingFromSettings(current.settings,'master'))
 assert.equal(cashResult.mode,'failed');assert.match(printOutcomeMessage(cashResult),/belum terkonfirmasi/);assert.equal(sends.length,1);assert.equal(dialogAttempts,0);assert.match(sends[0].text,/POS-1/);assert.match(sends[0].text,/SIMULASI/)
 assert.deepEqual(await read(),beforePrint)
 // Server rejects unconfirmed QRIS (not a bank/payment integration).
 const unconfirmed=makeSale('qris-sale',2,'QRIS',1,20000,'Customer screenshot only')
 await assert.rejects(()=>driver.save(withSale(unconfirmed)),e=>e.code==='merchant_confirmation_required')
 assert.equal((await read()).store.transactions.length,1)
 const qris=makeSale('qris-sale',2,'QRIS',1,20000,'QRIS dikonfirmasi manual; Ref: SYNTHETIC'),qrisNext=withSale(qris);await driver.save(qrisNext);current=qrisNext
 const beforeLost=await read()
 assert.equal(beforeLost.store.transactions.length,2);assert.equal(beforeLost.store.transactions.reduce((s,t)=>s+t.subtotal,0),60000)
 assert.equal(cogsForTransactions(beforeLost.store.transactions,beforeLost.store.menus,beforeLost.store.ingredients),24375)
 assert.equal(cashSalesForShift(beforeLost.store,shift.id),40000);assert.equal(expectedCashForShift(beforeLost.store,shift),140000)
 const stock=Object.fromEntries(inventoryRows(beforeLost.store.ingredients,beforeLost.store.menus,beforeLost.store.transactions,beforeLost.store.stockMovements).map(r=>[r.ingredientId,r.stock]))
 assert.deepEqual(stock,{chicken:97,rice:94,spice:85});assert.equal(beforeLost.store.stockMovements.length,3)
 // Lost native ACK: simulate deadline (production remains 30s); no second send.
 mockOutcome='lost';const realSetTimeout=globalThis.setTimeout
 globalThis.setTimeout=(fn,ms,...args)=>realSetTimeout(fn,ms===30000?8:ms,...args)
 let lost
 try{lost=await printReceiptPreferred(qris,brandingFromSettings(current.settings,'master'))}finally{globalThis.setTimeout=realSetTimeout}
 assert.equal(lost.mode,'failed');assert.match(printOutcomeMessage(lost),/belum terkonfirmasi/);assert.equal(sends.length,2);assert.equal(dialogAttempts,0)
 window.__sabanaNativeResolve(lateId,JSON.stringify({ok:true}));assert.equal(sends.length,2)
 assert.deepEqual(await read(),beforeLost)
 // Malformed native reply must not be treated as success.
 mockOutcome='missing-ok';const malformed=await printReceiptPreferred(qris,{...brandingFromSettings(current.settings,'master'),reprint:true});assert.equal(malformed.mode,'failed');assert.equal(sends.length,3)
 // Explicit historical reprint only: same POS number + SALINAN, no new database commit.
 mockOutcome='ok';const reprint=await printReceiptPreferred(beforeLost.store.transactions.find(t=>t.id===qris.id),{...brandingFromSettings(current.settings,'master'),reprint:true})
 assert.equal(reprint.mode,'native');assert.match(printOutcomeMessage(reprint),/Periksa hasil cetak fisik/);assert.equal(sends.length,4);assert.match(sends[3].text,/POS-2/);assert.match(sends[3].text,/SALINAN - CETAK ULANG/)
 assert.deepEqual(await read(),beforeLost)
 // Rapid duplicate taps cannot interleave two print streams.
 mockOutcome='lost';const pending=printReceiptPreferred(qris,{...brandingFromSettings(current.settings,'master'),reprint:true})
 const busy=await printReceiptPreferred(qris,{...brandingFromSettings(current.settings,'master'),reprint:true});assert.equal(busy.mode,'busy');assert.equal(sends.length,5)
 window.__sabanaNativeResolve(lateId,JSON.stringify({ok:true}));assert.equal((await pending).mode,'native')
 assert.deepEqual(await read(),beforeLost);assert.deepEqual(await (await fetcher()('/api/d1/repo')).json(),demoBefore)
 console.log('PASS synthetic master opening100 + cash2×20k + QRIS1×20k, lost D1 ACK replay exactly one sale, QRIS unconfirmed denied, paid total60000/HPP24375/gross35625/cash40000/shift140000, stock97/94/85')
 console.log('PASS partial printer failure/lost native ACK/malformed reply never create another sale or stock effect; explicit POS-2 SALINAN reprint and rapid-tap single-flight, no fallback/no automatic retry, exact D1 snapshot unchanged, demo untouched')
}finally{uninstallNativePrinterShim();delete globalThis.window;await mf.dispose();rmSync(d,{recursive:true,force:true})}
