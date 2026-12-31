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
const {planMasterImport}=await import('../src/lib/repo/master-import-client.ts')
const {snapshotCartItems,inventoryRows,cogsForTransactions}=await import('../src/domain/inventory.ts')
const {cashSalesForShift,expectedCashForShift}=await import('../src/domain/pos.ts')

const {installNativePrinterShim,uninstallNativePrinterShim}=await import('../src/lib/native-printer-shim.ts')
const d=mkdtempSync(join(process.cwd(),'.operational-reliability-test-'))
const bundle=process.env.PROD_COMPILED_WORKER??join(d,'worker.mjs')
if(!process.env.PROD_COMPILED_WORKER)await build({entryPoints:['standalone/worker.mjs'],outfile:bundle,bundle:true,platform:'browser',format:'esm',target:'es2022'})
const receiptBundle=join(d,'receipt.mjs');await build({entryPoints:['src/lib/receipt.ts'],outfile:receiptBundle,bundle:true,platform:'browser',format:'esm',define:{'import.meta.env':JSON.stringify({VITE_PRODUCTION_POS:'1',VITE_STANDALONE_SESSION:'1'})}})
const {printReceiptPreferred,printOutcomeMessage,brandingFromSettings,buildReceiptText,buildTestReceiptText}=await import(receiptBundle)
const at='2026-12-28T01:00:00Z',raw='synthetic-source'
const ing=(id,name,unit,cost)=>({id,name,unit,category:'Bahan',cost_per_unit:cost,purchase_unit:'pack',purchase_price:cost*10,usage_per_purchase_unit:10,min_stock:0,outlet_id:raw})
const fixture={format:'sabana-master-export-v1',source_outlet_id:raw,source_outlet_name:'Synthetic receipt test',exported_at:at,menu_categories:[{id:'c',name:'Paket',outlet_id:raw}],ingredient_categories:[{id:'ic',name:'Bahan',outlet_id:raw}],ingredients:[ing('chicken','Ayam','potong',6000),ing('rice','Nasi','porsi',1000),ing('spice','Bumbu','g',25)],menu_items:[{id:'menu',name:'Paket ayam',category:'Paket',price:20000,emoji:'🍗',active:true,image_url:null,recipe:[{ingredientId:'chicken',qty:1},{ingredientId:'rice',qty:2},{ingredientId:'spice',qty:5}],outlet_id:raw},{id:'menu-empty',name:'ZZ HPP unknown',category:'Paket',price:20000,emoji:'🍗',active:true,image_url:null,recipe:[],outlet_id:raw}]}
const plan=await planMasterImport(new File([JSON.stringify(fixture)],'synthetic-master.json'))
const mf=new Miniflare(convertV4MiniflareOptions({name:'operational-reliability-ephemeral',modules:true,scriptPath:bundle,compatibilityDate:'2026-09-29',d1Databases:{DB:'operational-synthetic'},d1Persist:false,bindings:{EXPECTED_MASTER_SHA:plan.manifest.sourceFileSha256},ratelimits:{LOGIN_LIMIT:{namespace_id:'1001',simple:{limit:10,period:60}}}}))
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
 const post=(path,body,which=true)=>fetcher(which)(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
 const beforeImport=await post('/api/d1/commit',{requestId:'master-fixture',expectedRevision:0,operations:ops});assert.equal(beforeImport.status,409);assert.equal((await beforeImport.json()).error,'master_import_required')
 assert.equal((await post('/api/d1/master-import/start',plan.manifest)).status,404)
 await db.batch([db.prepare('INSERT INTO standalone_prepared_import VALUES(?,?,?,?,?)').bind(raw,owner,plan.manifestHash,JSON.stringify(plan.manifest),at),...plan.chunks.map((rows,index)=>db.prepare('INSERT INTO standalone_prepared_chunks VALUES(?,?,?)').bind(raw,index,JSON.stringify({manifestHash:plan.manifestHash,index,rows})))])
 assert.deepEqual((await (await fetcher(true)('/api/d1/repo')).json()).rows,[])
 assert.equal((await post('/api/d1/prepared-master/start',{manifestHash:plan.manifestHash},false)).status,409)
 assert.equal((await post('/api/d1/prepared-master/start',{manifestHash:plan.manifestHash})).status,200)
 for(let index=0;index<plan.chunks.length;index++)assert.equal((await post('/api/d1/prepared-master/chunk',{manifestHash:plan.manifestHash,index})).status,200)
 const finish=await post('/api/d1/prepared-master/finish',{manifestHash:plan.manifestHash});assert.equal((await finish.json()).state,'ready')
 assert.equal(await db.prepare('SELECT count(*) n FROM standalone_prepared_chunks').first('n'),0)
 console.log('PASS production boot gate denies sales/CRUD and direct import until explicit prepared owner activation, no staging histories')
 const demoBefore=await (await fetcher()('/api/d1/repo')).json()
 let {initial,driver}=await openD1Driver({standaloneSession:true,fetcher:fetcher(true),outbox})
 let current=initial;assert.equal(current.transactions.length,0)

 const shift={id:'shift-synthetic',openedAt:at,openingFloat:100000,status:'open'}
 current={...current,shifts:[shift],settings:{...current.settings,printer:{...current.settings.printer,autoPrint:true}},auditLog:[...current.auditLog,{id:'open-shift',createdAt:at,action:'shift_open',detail:'Synthetic open shift'}]};await driver.save(current)
 const makeSale=(id,n,method,qty,paid,note)=>({id,number:'POS-'+n,createdAt:at,orderType:'Takeaway',paymentMethod:method,items:snapshotCartItems([{...current.menus[0],qty}],current.menus,current.ingredients),subtotal:20000*qty,paidAmount:paid,change:method==='Cash'?paid-20000*qty:0,status:'completed',shiftId:shift.id,note})
 const withSale=(tx)=>({...current,transactions:[...current.transactions,tx],nextTransactionNumber:current.nextTransactionNumber+1,auditLog:[...current.auditLog,{id:'audit-'+tx.id,createdAt:at,action:'sale',detail:tx.number+(tx.paymentMethod==='QRIS'?' QRIS manual terkonfirmasi':' Cash')}]})
 const opening=(note)=>({...current,stockMovements:current.ingredients.map(i=>({id:'opening-'+i.id,ingredientId:i.id,createdAt:at,type:'adjustment',qty:100,totalCost:0,note})),auditLog:[...current.auditLog,...current.ingredients.map(i=>({id:'audit-opening-'+i.id,createdAt:at,action:'adjustment',detail:'Saldo awal fisik '+i.name}))]})
 await assert.rejects(()=>driver.save(opening('[SALDO AWAL] UJI STAGING — 100')),e=>e.code==='physical_opening_required')
 const physical=opening('[SALDO AWAL] FISIK');await driver.save(physical);current=physical
 const wrong={...makeSale('missing-snapshot',1,'Cash',1,20000)}
 wrong.items[0].recipeSnapshot=[]
 const beforeWrong=await read()
 await assert.rejects(()=>driver.save(withSale(wrong)),e=>e.code==='recipe_snapshot_mismatch')
 assert.deepEqual(await read(),beforeWrong)
 const fake=makeSale('fake',1,'Cash',1,20000,'DATA DUMMY');await assert.rejects(()=>driver.save(withSale(fake)),e=>e.code==='simulation_record_forbidden')
 console.log('PASS fake opening, incomplete snapshot for a defined BOM and simulation sale refused without mutation')
 // Two devices, same revision. First durable sale wins; stale concurrent sale cannot deduct again.
 const otherOutbox={read:async()=>null,write:async()=>{}}
 const stale=await openD1Driver({standaloneSession:true,fetcher:fetcher(true),outbox:otherOutbox})
 const observer=await openD1Driver({standaloneSession:true,fetcher:fetcher(true),outbox:otherOutbox})
 const initialRevision=(await read()).snapshot.revision
 const noChange=await (await fetcher(true)('/api/d1/repo?since='+initialRevision)).json()
 assert.deepEqual(noChange,{outletId:raw,revision:initialRevision,unchanged:true})
 assert.equal((await mf.dispatchFetch(origin+'/api/d1/repo?since='+initialRevision)).status,401)
 assert.equal(await observer.driver.refresh(()=>{throw Error('unchanged refresh must not adopt')}),'current')
 const cash=makeSale('cash-sale',1,'Cash',2,50000),cashNext=withSale(cash)
 dropNextAck=true;await assert.rejects(()=>driver.save(cashNext),/lost D1 ACK/);assert.equal(sends.length,0)
 const uncertain=await read();assert.equal(uncertain.store.transactions.length,1);assert.equal(uncertain.store.transactions[0].id,cash.id)
 assert.equal(await driver.refresh(()=>{throw Error('unconfirmed save must not adopt')}),'deferred')
 const sent=commits.at(-1);await driver.save(cashNext)
 assert.deepEqual(commits.at(-1),sent);assert.equal((await read()).snapshot.revision,uncertain.snapshot.revision)
 await assert.rejects(()=>stale.driver.save(withSale(makeSale('stale-sale',1,'Cash',2,50000))),e=>e.code==='revision_conflict')
 assert.equal((await read()).store.transactions.length,1)
 const observedWrites=commits.length
 assert.equal(await observer.driver.refresh(()=>false),'deferred')
 let observed;assert.equal(await observer.driver.refresh(store=>{observed=store;return true}),'updated')
 assert.equal(observed.transactions.length,1);assert.equal(observed.transactions[0].id,cash.id)
 assert.equal(observed.nextTransactionNumber,(await read()).store.nextTransactionNumber)
 assert.equal(commits.length,observedWrites,'polling must never write')
 assert.equal(await observer.driver.refresh(()=>{throw Error('unchanged refresh must not adopt')}),'current')
 console.log('PASS authenticated revision poll, read-only refresh, rejected adoption leaves revision untouched, pending ACK protected')
 current=cashNext
 // Partial printer write after the one durable cash sale: no fallback or retry.
 globalThis.window={open(){dialogAttempts++;return null},SabanaNative:host};assert.equal(installNativePrinterShim(),true)
 const beforePrint=await read(),cashResult=await printReceiptPreferred(cash,brandingFromSettings(current.settings,'master'))
 assert.equal(cashResult.mode,'failed');assert.match(printOutcomeMessage(cashResult),/belum terkonfirmasi/);assert.equal(sends.length,1);assert.equal(dialogAttempts,0);assert.match(sends[0].text,/POS-1/);assert.doesNotMatch(sends[0].text,/SIMULASI|STAGING|DATA DUMMY|BUKAN BUKTI BAYAR/);assert.match(buildTestReceiptText(brandingFromSettings(current.settings,'master')),/UJI PRINTER - BUKAN TRANSAKSI/)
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
 assert.equal(reprint.mode,'native');assert.match(printOutcomeMessage(reprint),/Periksa hasil cetak fisik/);assert.equal(sends.length,4);assert.match(sends[3].text,/POS-2/);assert.match(sends[3].text,/SALINAN - CETAK ULANG/);assert.match(sends[3].text,/QRIS terkonfirmasi manual/)
 assert.deepEqual(await read(),beforeLost)
 // Rapid duplicate taps cannot interleave two print streams.
 mockOutcome='lost';const pending=printReceiptPreferred(qris,{...brandingFromSettings(current.settings,'master'),reprint:true})
 const busy=await printReceiptPreferred(qris,{...brandingFromSettings(current.settings,'master'),reprint:true});assert.equal(busy.mode,'busy');assert.equal(sends.length,5)
 window.__sabanaNativeResolve(lateId,JSON.stringify({ok:true}));assert.equal((await pending).mode,'native')
 assert.deepEqual(await read(),beforeLost);assert.deepEqual(await (await fetcher()('/api/d1/repo')).json(),demoBefore)
 const pre={id:'pre-short',createdAt:at,customerName:'Synthetic',pickupAt:at,items:[{id:'menu',name:'Paket ayam',category:'Paket',price:20000,qty:18}],orderType:'Takeaway',total:360000,dp:0,paymentMethod:'Cash',status:'draft'}
 const draft={...current,preOrders:[pre],auditLog:[...current.auditLog,{id:'pre-audit',createdAt:at,action:'preorder',detail:'Synthetic draft'}]}
 await driver.save(draft);current=draft
 const preSale={...makeSale('pre-sale',3,'Cash',18,360000),paidAmount:0,change:0,note:'Pre-order Synthetic'}
 const processing={...withSale(preSale),preOrders:[{...pre,status:'processing',transactionId:preSale.id}]}
 const draftBefore=await read()
 await driver.save(processing);current=processing
 const processed=await read()
 assert.equal(processed.store.transactions.length,draftBefore.store.transactions.length+1)
 assert.equal(processed.store.preOrders[0].status,'processing')
 assert.equal(inventoryRows(processed.store.ingredients,processed.store.menus,processed.store.transactions,processed.store.stockMovements).find(r=>r.ingredientId==='spice').stock,-5)
 console.log('PASS preorder processing allowed with negative stock; exact historical usage retained')
 const hugeIngredient={id:'large-ing',name:'Large synthetic',category:'Bahan',unit:'g',costPerUnit:0,purchaseUnit:'pack',purchasePrice:0,usagePerPurchaseUnit:1,minStock:0}
 const hugeMenu={id:'large-menu',name:'Large synthetic menu',category:'Paket',price:1000,emoji:'🍗',active:true,recipe:[{ingredientId:hugeIngredient.id,qty:500000000.005}]}
 const catalog={...current,ingredients:[...current.ingredients,hugeIngredient],menus:[...current.menus,hugeMenu]}
 await driver.save(catalog);current=catalog
 const largeOpening={...current,stockMovements:[...current.stockMovements,{id:'opening-large',ingredientId:hugeIngredient.id,createdAt:at,type:'adjustment',qty:1000000000,totalCost:0,note:'[SALDO AWAL] FISIK'}],auditLog:[...current.auditLog,{id:'large-opening-audit',createdAt:at,action:'adjustment',detail:'Saldo awal fisik synthetic'}]}
 await driver.save(largeOpening);current=largeOpening
 const largeSale={...makeSale('large-sale',4,'Cash',2,2000),items:snapshotCartItems([{...hugeMenu,qty:2}],current.menus,current.ingredients),subtotal:2000,paidAmount:2000,change:0}
 const largeBefore=await read()
 await driver.save(withSale(largeSale));current=(await read()).store
 assert.equal(current.transactions.length,largeBefore.store.transactions.length+1)
 assert.ok(Math.abs(inventoryRows(current.ingredients,current.menus,current.transactions,current.stockMovements).find(r=>r.ingredientId==='large-ing').stock+0.01)<1e-6)
 // A recipe-free sale changes revenue, not recorded stock; later BOM edits can't change its history.
 const empty={...makeSale('empty-bom',5,'Cash',1,20000),items:snapshotCartItems([{...current.menus.find(x=>x.id==='menu-empty'),qty:1}],current.menus,current.ingredients)}
 const beforeEmpty=await read()
 await driver.save(withSale(empty));current=(await read()).store
 const rows=state=>inventoryRows(state.ingredients,state.menus,state.transactions,state.stockMovements).map(r=>[r.ingredientId,r.stock])
 assert.deepEqual(rows(current),rows(beforeEmpty.store))
 assert.deepEqual(current.transactions.find(t=>t.id===empty.id).items[0].recipeSnapshot,[])
 assert.equal(current.transactions.find(t=>t.id===empty.id).paidAmount,20000)
 console.log('PASS empty BOM cash sale persists; no invented stock or historical BOM')
 const lateIngredient={...hugeIngredient,id:'late-ing',name:'Late counted',costPerUnit:1000}
 const lateMenu={...hugeMenu,id:'late-menu',name:'Late menu',recipe:[{ingredientId:lateIngredient.id,qty:2}]}
 await driver.save({...current,ingredients:[...current.ingredients,lateIngredient],menus:[...current.menus,lateMenu]})
 current=(await read()).store
 const lateSale={...makeSale('late-sale',6,'QRIS',1,1000,'QRIS dikonfirmasi manual'),items:snapshotCartItems([{...lateMenu,qty:1}],current.menus,current.ingredients),subtotal:1000,paidAmount:1000,change:0}
 await driver.save(withSale(lateSale));current=(await read()).store
 assert.equal(rows(current).find(r=>r[0]==='late-ing')[1],-2)
 const lateOpen=(qty,note)=>({...current,stockMovements:[...current.stockMovements,{id:'late-opening',ingredientId:'late-ing',createdAt:at,type:'adjustment',qty,totalCost:0,note}],auditLog:[...current.auditLog,{id:'late-audit',createdAt:at,action:'adjustment',detail:'Hitung fisik'}]})
 const beforeLate=await read()
 await assert.rejects(()=>driver.save(lateOpen(3,'[SALDO AWAL] FISIK')),e=>e.code==='opening_count_reconciliation_required')
 assert.deepEqual(await read(),beforeLate)
 await driver.save(lateOpen(5,'[SALDO AWAL] FISIK — hitung=3; pemakaian=2'));current=(await read()).store
 assert.equal(rows(current).find(r=>r[0]==='late-ing')[1],3)
 assert.equal(current.stockMovements.find(m=>m.id==='late-opening').totalCost,0)
 console.log('PASS QRIS with uncounted stock, first physical count reconciles prior use; no double deduction')



 console.log('PASS synthetic physical opening + cash2×20k + QRIS1×20k, lost D1 ACK replay exactly one sale, QRIS unconfirmed denied, paid total60000/HPP24375/gross35625/cash40000/shift140000, stock97/94/85')
 console.log('PASS partial printer failure/lost native ACK/malformed reply never create another sale or stock effect; explicit POS-2 SALINAN reprint and rapid-tap single-flight, no fallback/no automatic retry, exact D1 snapshot unchanged, demo untouched')
}finally{uninstallNativePrinterShim();delete globalThis.window;await mf.dispose();rmSync(d,{recursive:true,force:true})}
