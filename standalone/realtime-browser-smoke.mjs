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
const {planD1Commit,decodeD1Snapshot}=await import('../src/lib/repo/d1-plan.ts')
const {snapshotCartItems}=await import('../src/domain/inventory.ts')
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
 const requests=[]
 const routeAll=async route=>{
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
 }
 const createContext=async()=>{const context=await browser.newContext({viewport:{width:360,height:640},serviceWorkers:'block'});await context.route('**/*',routeAll);return context}
 const context=await createContext()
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
 const contextB=await createContext(), pageB=await contextB.newPage()
 await pageB.goto(origin);await pageB.getByLabel('Kode akses owner').fill(code);await pageB.getByRole('button',{name:'Masuk',exact:true}).click()
 await pageB.getByText('Paket ayam',{exact:true}).first().waitFor()
 await pageB.getByRole('button',{name:'Buka mode pemilik'}).click()
 await pageB.getByRole('button',{name:'Bahan & stok',exact:true}).click()
 await pageB.getByText('0/1 bahan punya saldo awal tercatat',{exact:true}).waitFor()
 await page.getByRole('button',{name:'Buka mode pemilik'}).click()
 await page.getByRole('button',{name:'Bahan & stok',exact:true}).click()
 await page.getByText('0/1 bahan punya saldo awal tercatat',{exact:true}).waitFor()
 assert.equal(await page.getByText('Isi semua 100',{exact:false}).count(),0)
 await page.getByRole('button',{name:'Catat saldo awal',exact:true}).click()
 await page.getByLabel('Jumlah saldo awal fisik').fill('10')
 const save=page.getByRole('button',{name:'Simpan saldo awal',exact:true});assert.ok(await save.isDisabled())
 await page.getByText('Saya sudah menghitung jumlah fisik bahan ini; bukan angka simulasi.',{exact:true}).click()
 assert.ok(await save.isEnabled());await save.click()
 await page.getByText('1/1 bahan punya saldo awal tercatat',{exact:true}).waitFor()
 const opening=await db.prepare("SELECT json_extract(data,'$.note') note,json_extract(data,'$.qty') qty FROM repo_rows WHERE outlet_id='blank' AND table_name='stock_movements'").first()
 assert.deepEqual(opening,{note:'[SALDO AWAL] FISIK',qty:10})
 const timer=Date.now()
 await pageB.getByText('1/1 bahan punya saldo awal tercatat',{exact:true}).waitFor({timeout:15000})
 console.log('PASS two isolated browser sessions, stock physically counted in A appears in B without reload in '+(Date.now()-timer)+'ms')
 // Commit another synthetic device snapshot via the authenticated Worker, not real business data.
 const getStore=async()=>{const raw=await page.evaluate(async()=>await (await fetch('/api/d1/repo')).json());return {revision:raw.revision,store:await decodeD1Snapshot(raw)}}
 const commit=async(next,prev,revision)=>{const body={requestId:crypto.randomUUID(),expectedRevision:revision,operations:await planD1Commit('blank',next,prev,new Date().toISOString())};const result=await page.evaluate(async body=>{const r=await fetch('/api/d1/commit',{method:'POST',headers:{'Content-Type':'application/json','X-Sabana-Client':'standalone-v1'},body:JSON.stringify(body)});return {status:r.status,body:await r.json()}},body);assert.equal(result.status,200,JSON.stringify(result))}
 let current=await getStore();const shift={id:'sync-shift',openedAt:new Date().toISOString(),openingFloat:100000,status:'open'};await commit({...current.store,shifts:[shift],auditLog:[...current.store.auditLog,{id:'sync-open',createdAt:shift.openedAt,action:'shift_open',detail:'Open shift synthetic'}]},current.store,current.revision)
 await pageB.getByRole('button',{name:'Kasir',exact:true}).click()
 await pageB.getByText('Shift aktif',{exact:true}).first().waitFor({timeout:15000})
 await pageB.getByRole('button',{name:'Riwayat transaksi',exact:true}).click()
 await pageB.getByText('0 transaksi tersimpan • ketuk untuk detail',{exact:true}).waitFor()
 current=await getStore();const menu=current.store.menus[0],tx={id:'sync-sale',number:'POS-'+current.store.nextTransactionNumber,createdAt:new Date().toISOString(),orderType:'Takeaway',paymentMethod:'Cash',items:snapshotCartItems([{...menu,qty:1}],current.store.menus,current.store.ingredients),subtotal:20000,paidAmount:20000,change:0,status:'completed',shiftId:shift.id}
 await commit({...current.store,transactions:[tx],nextTransactionNumber:current.store.nextTransactionNumber+1,auditLog:[...current.store.auditLog,{id:'sync-sale-audit',createdAt:tx.createdAt,action:'sale',detail:tx.number+' Cash'}]},current.store,current.revision)
 const saleTime=Date.now();await pageB.getByText('1 transaksi tersimpan • ketuk untuk detail',{exact:true}).waitFor({timeout:15000})
 console.log('PASS shift and sale history appear without manual reload; sale '+(Date.now()-saleTime)+'ms')
 current=await getStore();assert.equal(current.store.transactions.length,1);assert.equal(current.store.transactions[0].id,tx.id)
 assert.ok(requests.filter(x=>x.path==='/api/d1/repo'&&!x.body).length>=4)
 // Once B is refreshed, its own next mutation must use the new revision.
 await pageB.getByRole('button',{name:'Tutup',exact:true}).last().click()
 await pageB.getByRole('button',{name:'Buka mode pemilik'}).click()
 await pageB.getByRole('button',{name:'Laporan',exact:true}).click()
 await pageB.getByLabel('Nominal biaya').fill('1000')
 await pageB.getByRole('button',{name:'Simpan biaya'}).click()
 for(let i=0;i<20;i++){current=await getStore();if(current.store.expenses.length===1)break;await new Promise(r=>setTimeout(r,250))}
 assert.equal(current.store.expenses.length,1);assert.equal(current.store.transactions.length,1)
 console.log('PASS B writes on refreshed revision, existing sale preserved')
 // Reconnect must refresh catalog without navigation or reloading.
 await pageB.getByRole('button',{name:'Kasir',exact:true}).click()
 await contextB.setOffline(true)
 current=await getStore();await commit({...current.store,menus:current.store.menus.map(m=>({...m,name:'Paket ayam sync'}))},current.store,current.revision)
 await new Promise(r=>setTimeout(r,5500));assert.equal(await pageB.getByText('Paket ayam sync',{exact:true}).count(),0)
 await contextB.setOffline(false)
 const reconnect=Date.now();await pageB.getByText('Paket ayam sync',{exact:true}).first().waitFor({timeout:15000})
 console.log('PASS catalog update on reconnect '+(Date.now()-reconnect)+'ms without reload')
 // History filters: 8 real synthetic transactions, mixed methods, latest first.
 for(let i=0;i<7;i++){
  current=await getStore();const method=i%2?'QRIS':'Cash',createdAt=new Date().toISOString(),t={...tx,id:'filter-sale-'+i,number:'POS-'+current.store.nextTransactionNumber,createdAt,paymentMethod:method,items:snapshotCartItems([{...current.store.menus[0],qty:1}],current.store.menus,current.store.ingredients),note:method==='QRIS'?'QRIS dikonfirmasi manual':undefined}
  await commit({...current.store,transactions:[...current.store.transactions,t],nextTransactionNumber:current.store.nextTransactionNumber+1,auditLog:[...current.store.auditLog,{id:'filter-audit-'+i,createdAt,action:'sale',detail:t.number+' '+method}]},current.store,current.revision)
 }
 await pageB.getByRole('button',{name:'Riwayat transaksi',exact:true}).click()
 await pageB.getByText('8 transaksi tersimpan • ketuk untuk detail',{exact:true}).waitFor({timeout:15000})
 await pageB.getByRole('button',{name:'Berikutnya ›'}).click();await pageB.getByText('Halaman 2 / 2').waitFor()
 const beforeFilters=await getStore()
 await pageB.getByRole('button',{name:'Filter',exact:true}).click()
 await pageB.getByLabel('Filter pembayaran').selectOption('QRIS');await pageB.getByText('3 dari 8 transaksi',{exact:true}).waitFor()
 assert.equal(await pageB.locator('.history-row').count(),3)
 await pageB.getByLabel('Filter status').selectOption('cancelled');await pageB.getByText('Tidak ada transaksi yang cocok.',{exact:true}).waitFor()
 await pageB.getByLabel('Filter status').selectOption('completed');await pageB.getByText('3 dari 8 transaksi',{exact:true}).waitFor()
 await pageB.getByLabel('Periode transaksi').selectOption('custom')
 await pageB.getByLabel('Tanggal awal').fill('2027-01-02');await pageB.getByLabel('Tanggal akhir').fill('2026-12-31');await pageB.getByText('Tanggal awal tidak boleh melebihi tanggal akhir.').waitFor()
 await pageB.getByLabel('Periode transaksi').selectOption('today');await pageB.getByText('3 dari 8 transaksi',{exact:true}).waitFor()
 const qr=beforeFilters.store.transactions.find(t=>t.paymentMethod==='QRIS')
 await pageB.getByLabel('Cari nomor struk').fill(qr.number);await pageB.getByText('1 dari 8 transaksi',{exact:true}).waitFor()
 await pageB.locator('.history-row').first().click();await pageB.getByRole('button',{name:'Kembali ke riwayat'}).click();await pageB.getByText('1 dari 8 transaksi',{exact:true}).waitFor()
 await pageB.getByRole('button',{name:'Reset',exact:true}).click();await pageB.getByText('8 transaksi tersimpan • ketuk untuk detail',{exact:true}).waitFor();await pageB.getByText('Halaman 1 / 2').waitFor()
 assert.equal((await getStore()).revision,beforeFilters.revision)
 const footerRect=await pageB.getByRole('button',{name:'Tutup',exact:true}).last().boundingBox();assert.ok(footerRect&&footerRect.y+footerRect.height<=640&&footerRect.height>=44,JSON.stringify(footerRect))
 if(process.env.FILTER_QA_SCREEN)await pageB.screenshot({path:process.env.FILTER_QA_SCREEN})
 console.log('PASS history filter/payment/status/custom date/search/detail return/reset/page and no database writes')
 await pageB.getByRole('button',{name:'Tutup',exact:true}).last().click()
 // Mock native transport, actual POS receipt controls. No physical printer.
 await pageB.evaluate(()=>{window.prints=[];window.printFail=false;window.SabanaPrinter={getStatus:()=>({connected:true,deviceName:'Synthetic RPP02N',transport:'classic'}),pair:async()=>({deviceName:'Synthetic RPP02N'}),sendReceipt:async payload=>{window.prints.push(payload);if(window.printFail)throw new Error('Synthetic partial printer fault')}}})
 await pageB.getByRole('button',{name:'Tambah Paket ayam sync Rp20.000',exact:true}).click()
 await pageB.locator('.mobile-cart-cta').click()
 await pageB.getByRole('button',{name:'Pre-order + DP',exact:true}).click()
 await pageB.getByText('Nama pelanggan',{exact:true}).locator('..').locator('input').fill('Pelanggan Uji')
 await pageB.getByText('Jam pengambilan (WIB)',{exact:true}).locator('..').locator('input').fill('2027-01-01T10:00')
 await pageB.getByRole('button',{name:'DP 50 persen'}).click()
 await pageB.getByText('Cetak bukti pre-order setelah tersimpan').click()
 await pageB.getByRole('button',{name:'Simpan & cetak pre-order',exact:true}).click()
 await pageB.waitForFunction(()=>window.prints.length===1,{timeout:15000})
 current=await getStore();assert.equal(current.store.preOrders.length,1);assert.equal(current.store.preOrders[0].dp,10000);assert.equal(current.store.transactions.length,8)
 const printed=await pageB.evaluate(()=>window.prints.map(p=>atob(p.payloads[0])))
 assert.match(printed[0],/BUKTI PRE-ORDER/);assert.match(printed[0],/DP TERCATAT\s+Rp10\.000/);assert.match(printed[0],/SISA\s+Rp10\.000/)
 await pageB.locator('.mobile-cart-cta').click();await pageB.getByRole('button',{name:'Daftar pre-order',exact:true}).click()
 if(process.env.PREORDER_QA_SCREEN){await pageB.waitForTimeout(3200);await pageB.screenshot({path:process.env.PREORDER_QA_SCREEN})}
 const revBeforeReprint=current.revision
 await pageB.evaluate(()=>{window.printFail=true});await pageB.getByRole('button',{name:/Cetak bukti PO-/}).click();await pageB.waitForFunction(()=>window.prints.length===2)
 await pageB.getByText(/Status cetak belum terkonfirmasi/).last().waitFor()
 assert.equal((await getStore()).revision,revBeforeReprint)
 await pageB.evaluate(()=>{window.printFail=false});await pageB.getByRole('button',{name:/Cetak bukti PO-/}).click();await pageB.waitForFunction(()=>window.prints.length===3)
 assert.match(await pageB.evaluate(()=>atob(window.prints[2].payloads[0])),/SALINAN - CETAK ULANG/)
 assert.equal((await getStore()).revision,revBeforeReprint)
 await pageB.getByRole('button',{name:'Mulai proses',exact:true}).click();await pageB.getByRole('button',{name:'Pelunasan',exact:true}).waitFor()
 await pageB.getByRole('button',{name:'Pelunasan',exact:true}).click();await pageB.getByText(/Selesai/).last().waitFor()
 current=await getStore();assert.equal(current.store.preOrders[0].status,'completed');assert.equal(current.store.transactions.length,9);const beforeSettledPrint=current.revision
 await pageB.getByRole('button',{name:/Cetak bukti PO-/}).click();await pageB.waitForFunction(()=>window.prints.length===4)
 const settledReceipt=await pageB.evaluate(()=>atob(window.prints[3].payloads[0]));assert.match(settledReceipt,/BUKTI PELUNASAN PRE-ORDER/);assert.match(settledReceipt,/SISA\s+Rp0/);assert.match(settledReceipt,/LUNAS TERCATAT/)
 assert.equal((await getStore()).revision,beforeSettledPrint)
 console.log('PASS actual preorder booking with DP prints only after saved; failed print does not retry; reprint read-only; settlement receipt correct')
 // Void/refund between processing and settlement: use the real Worker from A,
 // leave B's pre-order list open, and attempt direct settlement at latest revision.
 const mutate=async(next,prev,revision)=>{
  const body={requestId:crypto.randomUUID(),expectedRevision:revision,operations:await planD1Commit('blank',next,prev,new Date().toISOString())}
  return await page.evaluate(async body=>{const r=await fetch('/api/d1/commit',{method:'POST',headers:{'Content-Type':'application/json','X-Sabana-Client':'standalone-v1'},body:JSON.stringify(body)});return {status:r.status,body:await r.json()}},body)
 }
 for(const [method,invalidStatus] of [['Cash','cancelled'],['QRIS','refunded']]){
  current=await getStore();const m=current.store.menus[0],stamp=new Date().toISOString()
  const order={id:'guard-'+method,customerName:'Guard '+method,createdAt:stamp,pickupAt:'2027-01-01T10:00',items:[{id:m.id,name:m.name,category:m.category,price:m.price,qty:1}],orderType:'Takeaway',total:20000,dp:10000,paymentMethod:method,status:'dp_received'}
  await commit({...current.store,preOrders:[...current.store.preOrders,order],auditLog:[...current.store.auditLog,{id:'guard-create-'+method,createdAt:stamp,action:'preorder',detail:'DP synthetic'+(method==='QRIS'?' • QRIS manual terkonfirmasi':'')}]},current.store,current.revision)
  const row=pageB.locator('.preorder-receipt-row').filter({hasText:order.customerName})
  await row.getByRole('button',{name:'Mulai proses',exact:true}).click({timeout:15000})
  await row.getByRole('button',{name:'Pelunasan',exact:true}).waitFor()
  current=await getStore();const stored=current.store.preOrders.find(p=>p.id===order.id),linked=current.store.transactions.find(t=>t.id===stored.transactionId)
  assert.equal(linked.status,'completed')
  const reason='[stok kembali] '+(method==='QRIS'?'[refund QRIS manual] ':'')+'Synthetic void-before-settlement'
  const voidSale={...linked,status:invalidStatus,statusReason:reason,statusChangedAt:new Date().toISOString()}
  await commit({...current.store,transactions:current.store.transactions.map(t=>t.id===linked.id?voidSale:t),auditLog:[...current.store.auditLog,{id:'guard-void-'+method,createdAt:new Date().toISOString(),action:invalidStatus==='refunded'?'refund':'void',detail:linked.number+' '+reason}]},current.store,current.revision)
  const guarded=await getStore()
  const rejected=await mutate({...guarded.store,preOrders:guarded.store.preOrders.map(p=>p.id===order.id?{...p,status:'completed'}:p),cashMovements:method==='Cash'?[...guarded.store.cashMovements,{id:'guard-cash',createdAt:new Date().toISOString(),type:'in',amount:10000,note:'Pelunasan '+order.customerName,shiftId:shift.id}]:guarded.store.cashMovements,auditLog:[...guarded.store.auditLog,{id:'guard-settle-'+method,createdAt:new Date().toISOString(),action:'preorder',detail:'Pelunasan '+order.customerName+(method==='QRIS'?' • QRIS manual terkonfirmasi':'')}]},guarded.store,guarded.revision)
  assert.equal(rejected.status,409,JSON.stringify(rejected));assert.equal(rejected.body.error,'preorder_sale_inactive')
  assert.deepEqual(await getStore(),guarded)
  await row.getByText(invalidStatus==='refunded'?'Transaksi refund':'Transaksi void',{exact:false}).waitFor({timeout:15000})
  assert.equal(await row.getByRole('button',{name:'Pelunasan',exact:true}).count(),0)
  assert.equal(await row.getByText('Dana QRIS telah dicek di kanal merchant.').count(),0)
  const count=await pageB.evaluate(()=>window.prints.length)
  await row.getByRole('button',{name:/Cetak bukti PO-/}).click()
  await pageB.waitForFunction(n=>window.prints.length===n+1,count)
  const invalidReceipt=await pageB.evaluate(()=>atob(window.prints.at(-1).payloads[0]))
  assert.match(invalidReceipt,invalidStatus==='refunded'?/REFUND/:/VOID/);assert.doesNotMatch(invalidReceipt,/LUNAS TERCATAT/)
  assert.deepEqual(await getStore(),guarded)
  console.log('PASS '+method+' '+invalidStatus+' after processing: server rejects settlement at latest revision, no cash/order writes; UI removes pay action, reprint correctly not paid')
 }
 // Reproduce cash checkout while another HP commits a sale. B's checkout
 // intentionally pauses polling; that stale revision must not trap the cashier.
 await pageB.getByRole('button',{name:'Tutup',exact:true}).last().click()
 await pageB.getByRole('button',{name:'Kembali ke menu'}).click()
 await pageB.getByRole('button',{name:'Tambah Paket ayam sync Rp20.000',exact:true}).click()
 await pageB.locator('.mobile-cart-cta').click()
 await pageB.getByRole('button',{name:'Proses pesanan',exact:false}).click()
 await pageB.getByRole('button',{name:'Cash',exact:true}).waitFor()
 // Cash tender 24,000 against 20,000; no actual money or printer.
 // Custom keypad, no keyboard / input auto-focus.
 for(const digit of ['2','4','00','0'])await pageB.getByRole('button',{name:'Digit '+digit,exact:true}).click()
 await pageB.getByText('Rp4.000',{exact:true}).waitFor()
 current=await getStore()
 const concurrent={...tx,id:'concurrent-cash-A',number:'POS-'+current.store.nextTransactionNumber,createdAt:new Date().toISOString(),items:snapshotCartItems([{...current.store.menus[0],qty:1}],current.store.menus,current.store.ingredients)}
 await commit({...current.store,transactions:[...current.store.transactions,concurrent],nextTransactionNumber:current.store.nextTransactionNumber+1,auditLog:[...current.store.auditLog,{id:'concurrent-audit-A',createdAt:concurrent.createdAt,action:'sale',detail:concurrent.number+' Cash'}]},current.store,current.revision)
 const afterA=await getStore(),requestStart=requests.length
 const checkout=pageB.getByRole('button',{name:/Simpan pembayaran|Bayar & cetak struk/})
 await checkout.click()
 await pageB.getByText('Transaksi tersimpan • struk tersedia di riwayat',{exact:false}).first().waitFor({timeout:15000})
 const afterB=await getStore()
 assert.equal(afterB.store.transactions.length,afterA.store.transactions.length+1)
 const saleB=afterB.store.transactions.find(t=>!afterA.store.transactions.some(a=>a.id===t.id))
 assert.equal(saleB.paidAmount,24000);assert.equal(saleB.change,4000);assert.notEqual(saleB.number,concurrent.number)
 const attempts=requests.slice(requestStart).filter(r=>r.path==='/api/d1/commit'&&r.body).map(r=>JSON.parse(r.body))
 const relevant=attempts.filter(a=>a.operations.some(op=>op.table==='transactions'&&op.row?.id===saleB.id))
 assert.equal(relevant.length,2);assert.notEqual(relevant[0].expectedRevision,relevant[1].expectedRevision)
 assert.equal(relevant[0].operations.find(o=>o.table==='transactions').row.paid_amount,24000)
 assert.equal(relevant[1].operations.find(o=>o.table==='transactions').row.paid_amount,24000)
 const quantity=afterB.store.stockMovements.filter(m=>m.ingredientId==='ing').reduce((n,m)=>n+m.qty,0)
 const used=afterB.store.transactions.filter(t=>t.status==='completed').reduce((n,t)=>n+t.items.reduce((n,i)=>n+i.qty*i.recipeSnapshot.filter(r=>r.ingredientId==='ing').reduce((n,r)=>n+r.qty,0),0),0)
 assert.equal(quantity-used,-1)
 console.log('PASS concurrent checkout reaches stock -1 without losing either sale')
 console.log('PASS two-device cash checkout after stale revision: same sale ID, Rp24k tender/Rp4k change, unique receipt, both sales preserved, one successful commit')
 // Two live owner settings screens. Clean forms follow the cloud; dirty forms
 // keep their draft. A concurrent save may merge unrelated fields but not overwrite.
 await page.getByRole('button',{name:'Pengaturan',exact:true}).click()
 await pageB.getByRole('button',{name:'Buka mode pemilik'}).click()
 await pageB.getByRole('button',{name:'Pengaturan',exact:true}).click()
 const nameA=page.getByRole('textbox',{name:'Nama outlet',exact:true})
 const nameB=pageB.getByRole('textbox',{name:'Nama outlet',exact:true})
 const footerA=page.getByRole('textbox',{name:'Catatan kaki struk',exact:false})
 const footerB=pageB.getByRole('textbox',{name:'Catatan kaki struk',exact:false})
 const saveSettingsA=page.getByRole('button',{name:'Simpan pengaturan',exact:true})
 const saveSettingsB=pageB.getByRole('button',{name:'Simpan pengaturan',exact:true})
 await nameA.fill('Outlet Sinkron Uji');await footerA.fill('Footer Uji Cloud')
 await page.getByRole('button',{name:'Header struk tengah'}).click()
 await page.getByRole('button',{name:'Cetak 2 salinan'}).click()
 await saveSettingsA.click()
 await page.getByText('Semua pengaturan outlet tersimpan di cloud.',{exact:true}).waitFor()
 await pageB.waitForFunction(()=>document.querySelector('input[placeholder="Outlet utama"]')?.value==='Outlet Sinkron Uji',undefined,{timeout:15000})
 assert.equal(await footerB.inputValue(),'Footer Uji Cloud')
 assert.ok((await pageB.getByRole('button',{name:'Header struk tengah'}).getAttribute('class')).includes('active'))
 assert.ok((await pageB.getByRole('button',{name:'Cetak 2 salinan'}).getAttribute('class')).includes('active'))
 let settingsSnapshot=await getStore()
 assert.equal(settingsSnapshot.store.settings.outletName,'Outlet Sinkron Uji');assert.equal(settingsSnapshot.store.settings.printer.copies,2)
 // B's unsaved footer draft must survive A's newer outlet name + promo commit.
 await footerB.fill('Footer B belum simpan')
 await nameA.fill('Outlet A terbaru');await saveSettingsA.click()
 await page.getByText('Semua pengaturan outlet tersimpan di cloud.',{exact:true}).waitFor()
 assert.equal(await footerB.inputValue(),'Footer B belum simpan')
 await saveSettingsB.click()
 await pageB.getByText('Semua pengaturan outlet tersimpan di cloud.',{exact:true}).waitFor({timeout:15000})
 settingsSnapshot=await getStore()
 assert.equal(settingsSnapshot.store.settings.outletName,'Outlet A terbaru')
 assert.equal(settingsSnapshot.store.settings.receiptFooter,'Footer B belum simpan')
 assert.equal(settingsSnapshot.store.settings.printer.copies,2)
 await pageB.reload()
 await pageB.getByRole('button',{name:'Buka mode pemilik'}).click()
 await pageB.getByRole('button',{name:'Pengaturan',exact:true}).click()
 assert.equal(await nameB.inputValue(),'Outlet A terbaru')
 assert.equal(await footerB.inputValue(),'Footer B belum simpan')
 console.log('PASS all shared settings persist in D1, open clean form auto-updates, draft protected, unrelated concurrent updates merged and reload retains values')
 await contextB.close()
}finally{await browser?.close();await mf.dispose();rmSync(tmp,{recursive:true,force:true})}
