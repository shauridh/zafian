/** Synthetic React/JSDOM UI only. No production data, auth or network. */
import { JSDOM } from 'jsdom'
import { initialPosStore, type PosStore } from '../src/domain/pos'
import { setOnlineDriver } from '../src/lib/online'
import { hasOpeningStock, OPENING_STOCK_PREFIX, missingOpeningIngredients } from '../src/lib/master-stock-ui'
import { buildReceiptText, brandingFromSettings } from '../src/lib/receipt'
import { planMasterImport, type MasterImportStatus } from '../src/lib/repo/master-import-client'

const dom=new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',{url:'https://synthetic.example/',pretendToBeVisual:true})
const w=dom.window
for(const [key,value] of Object.entries({window:w,document:w.document,navigator:w.navigator,localStorage:w.localStorage,HTMLElement:w.HTMLElement,HTMLInputElement:w.HTMLInputElement,Event:w.Event,MouseEvent:w.MouseEvent,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,key,{value,configurable:true})
const {act,createElement}=await import('react')
const {createRoot}=await import('react-dom/client')
const {StockTab}=await import('../src/screens/owner/StockTab')
const {ForecastTab}=await import('../src/screens/owner/ForecastTab')
const {OverviewTab}=await import('../src/screens/owner/OverviewTab')
const root=createRoot(w.document.getElementById('root')!)
let failures=0
const check=(label:string,pass:boolean)=>{console.log(`${pass?'PASS':'FAIL'} ${label}`);if(!pass)failures++}
const text=()=>w.document.body.textContent??''
const click=async(el:Element|null|undefined)=>{if(!el)throw new Error('Missing test control');await act(async()=>{(el as HTMLElement).click();await new Promise(r=>setTimeout(r,10))})}
const button=(textValue:string)=>[...w.document.querySelectorAll('button')].find(el=>el.textContent?.trim()===textValue)
const flush=async()=>await act(async()=>{await new Promise(r=>setTimeout(r,25))})
const setInput=async(el:HTMLInputElement|null,value:string)=>{if(!el)throw new Error('Missing input');await act(async()=>{Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!.set!.call(el,value);el.dispatchEvent(new w.Event('input',{bubbles:true}))})}
const store:PosStore={...initialPosStore,transactions:[],shifts:[],stockMovements:[],expenses:[],auditLog:[],heldOrders:[],preOrders:[]}
const props={store,isMasterDataset:true,setStore:(_next:unknown)=>{},notify:(_message:string)=>{},goTab:()=>{}}
try{
 await act(async()=>root.render(createElement(OverviewTab,props)))
 const stock=[...w.document.querySelectorAll('.dashboard-operation')].find(el=>el.querySelector('h2')?.textContent==='Stok di bawah minimum')
 check('master baru tidak mengarang kekurangan stok',stock?.querySelector('.dashboard-operation-value')?.textContent==='—'&&text().includes('Saldo awal belum dihitung.'))
 await act(async()=>root.render(createElement(ForecastTab,{store,isMasterDataset:true})))
 check('master baru: forecast dan saran beli belum tersedia',text().includes('Data forecast belum cukup')&&text().includes('belum punya saldo awal fisik')&&!w.document.querySelector('.forecast-alert-list')&&!w.document.querySelector('.forecast-table .owner-pill.danger'))
 check('bahan belum dihitung bukan 0 di tabel forecast',Array.from(w.document.querySelectorAll('.forecast-table tbody tr')).every(row=>row.textContent?.includes('Belum dihitung')))
 let saved:PosStore|null=null
 let changed:PosStore|null=null
 setOnlineDriver({save:async next=>{saved=next},flush:async()=>{}})
 await act(async()=>root.render(createElement(StockTab,{...props,setStore:(next:unknown)=>{changed=next as PosStore}})))
 check('saldo awal panel 0/N dan operasi biasa terkunci',Boolean(w.document.querySelector('.master-opening-panel'))&&button('Tambah baris')?.disabled===true&&button('Opname baru')?.disabled===true)
 check('stok master tidak dianggap nol atau kritis',Array.from(w.document.querySelectorAll('.owner-data tbody tr')).filter(row=>row.querySelector('.owner-table-actions')).every(row=>row.textContent?.includes('Belum dihitung')&&!row.querySelector('td:nth-child(2) .owner-pill.danger')))
 await click(button('Catat saldo awal'))
 const amountInput=w.document.querySelector<HTMLInputElement>('[aria-label="Jumlah saldo awal fisik"]')
 await click(button('Simpan saldo awal'))
 check('saldo awal kosong ditolak, tidak menyimpan',saved===null&&text().includes('Masukkan jumlah fisik aktual'))
 await setInput(amountInput,'0')
 await click(button('Simpan saldo awal'))
 await flush()
 const marker=(saved as PosStore|null)?.stockMovements.find(movement=>movement.note.startsWith(OPENING_STOCK_PREFIX))
 check('saldo awal nol eksplisit tersimpan melalui driver, bukan opname/laba',marker?.qty===0&&marker?.type==='adjustment'&&marker?.totalCost===0&&(changed as PosStore|null)?.stockMovements.some(m=>m.id===marker?.id)===true)
 if(changed)await act(async()=>root.render(createElement(StockTab,{...props,store:changed!,setStore:()=>{}})))
 check('nol terhitung berbeda dari stok belum dihitung',Boolean(changed&&marker&&hasOpeningStock(changed,marker.ingredientId))&&text().includes('1/'+store.ingredients.length+' bahan punya saldo awal tercatat'))
 check('keranjang dengan BOM belum bersaldo terdeteksi',missingOpeningIngredients(store,[{id:store.menus[0].id}]).length>0)
 const tx={id:'test',number:'POS-UJI',createdAt:new Date().toISOString(),orderType:'Takeaway' as const,paymentMethod:'Cash' as const,items:[],subtotal:0,paidAmount:0,change:0,status:'completed' as const,shiftId:'test'}
 const printed=buildReceiptText(tx,brandingFromSettings(store.settings,'master'))
 check('struk master tercetak watermark simulasi bukan bukti bayar',printed.includes('MASTER IMPOR - STAGING')&&printed.includes('SIMULASI - BUKAN BUKTI BAYAR'))
 setOnlineDriver(null)
 await act(async()=>root.unmount())

 // Mount the actual D1App with a synthetic scoped fetcher (no real calls).
 const d1root=createRoot(w.document.getElementById('root')!)
 const raw='synthetic-source',at='2026-12-28T01:00:00Z'
 const fixture={format:'sabana-master-export-v1',source_outlet_id:raw,source_outlet_name:'Outlet Uji',exported_at:at,menu_categories:[{id:'cat',name:'Paket',outlet_id:raw}],ingredient_categories:[{id:'ic',name:'Protein',outlet_id:raw}],ingredients:[{id:'raw',name:'Ayam',category:'Protein',unit:'g',cost_per_unit:12.3456,purchase_unit:'pack',purchase_price:12345,usage_per_purchase_unit:1000,min_stock:1,outlet_id:raw}],menu_items:[{id:'menu',name:'Paket ayam',category:'Paket',price:20000,emoji:'🍗',active:true,image_url:null,recipe:[{ingredientId:'raw',qty:10}],outlet_id:raw}]}
 const file=new File([JSON.stringify(fixture)],'master-sintetis.json',{type:'application/json'})
 const planned=await planMasterImport(file)
 let status:MasterImportStatus={state:'empty',canImport:true,counts:{menu_categories:0,ingredient_categories:0,ingredients:0,menu_items:0},receivedChunks:[]}
 let importPosts=0
 const previousFetch=globalThis.fetch
 globalThis.fetch=(async(input,options)=>{
  const path=String(input).split('?')[0]
  const reply=(value:unknown)=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}})
  if(path==='/api/d1/repo')return reply({outletId:'synthetic-demo',revision:0,rows:[]})
  if(path==='/api/d1/demo-status')return reply({state:'empty',canSeed:true,version:'test'})
  if(path==='/api/d1/commit')return reply({revision:1,replayed:false})
  if(path==='/api/d1/master-status')return reply(status)
  if(path.startsWith('/api/d1/master-import/')){
   importPosts++
   const body=JSON.parse(String(options?.body))
   if(path.endsWith('/start'))status={...status,state:'staging',counts:planned.summary.counts,manifestHash:planned.manifestHash,totalChunks:planned.chunks.length}
   if(path.endsWith('/chunk'))status={...status,receivedChunks:[...new Set([...status.receivedChunks,body.index])]}
   if(path.endsWith('/finish'))status={...status,state:'ready',canImport:false}
   return reply(status)
  }
  throw new Error('Unexpected synthetic fetch '+path)
 }) as typeof fetch
 try{
  const {D1App}=await import('../src/D1App')
  await act(async()=>d1root.render(createElement(D1App,{})))
  for(let i=0;i<40&&!w.document.querySelector('.dataset-menu-button');i++)await flush()
  check('dataset menu owner-only Sites simulation mounted',Boolean(w.document.querySelector('.dataset-menu-button'))&&text().includes('DATA CONTOH · STAGING'))
  await click(w.document.querySelector('.dataset-menu-button'))
  await flush()
  const masterCard=()=>[...w.document.querySelectorAll('.master-dataset-card')].find(el=>el.textContent?.includes('Master impor'))
  check('master tidak bisa dipilih sebelum aktivasi',masterCard()?.querySelector('button')?.disabled===true&&text().includes('Belum ada master impor'))
  const fileInput=w.document.querySelector<HTMLInputElement>('[aria-label="Pilih berkas JSON master"]')
  if(!fileInput)throw new Error('Missing import file input')
  Object.defineProperty(fileInput,'files',{value:[file],configurable:true})
  await act(async()=>{fileInput.dispatchEvent(new w.Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,20))})
  for(let i=0;i<40&&!w.document.querySelector('.master-import-preview');i++)await flush()
  check('pratinjau file memvalidasi jumlah tanpa mengirim data',importPosts===0&&text().includes('1 menu · 1 bahan · 2 kategori')&&text().includes('1 baris BOM'))
  await click(button('Konfirmasi impor master terisolasi'))
  for(let i=0;i<40&&status.state!=='ready';i++)await flush()
  check('impor hanya setelah konfirmasi dan siap setelah finish',importPosts===planned.chunks.length+2&&status.state==='ready'&&masterCard()?.querySelector('button')?.disabled===false)
  check('data contoh masih aktif setelah impor, tidak otomatis berpindah',text().includes('DATA CONTOH · STAGING')&&text().includes('Master sudah diaktifkan secara atomik'))
 }finally{globalThis.fetch=previousFetch;setOnlineDriver(null);await act(async()=>d1root.unmount())}
}finally{setOnlineDriver(null);dom.window.close()}
process.exit(failures?1:0)
