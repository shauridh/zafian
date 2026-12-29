/** Direct React/JSDOM dashboard states. No D1/production or persisted records. */
import { JSDOM } from 'jsdom'
import { initialPosStore, type PosStore, type Transaction } from '../src/domain/pos'
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url:'http://localhost:3000', pretendToBeVisual:true })
const w=dom.window
for(const [key,value] of Object.entries({window:w,document:w.document,navigator:w.navigator,HTMLElement:w.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,key,{value,configurable:true})
const {act,createElement}=await import('react')
const {createRoot}=await import('react-dom/client')
const {OverviewTab}=await import('../src/screens/owner/OverviewTab')
const root=createRoot(w.document.getElementById('root')!)
let failures=0
const check=(name:string,pass:boolean)=>{console.log(`${pass?'PASS':'FAIL'} ${name}`);if(!pass)failures++}
const render=async(store:PosStore)=>await act(async()=>root.render(createElement(OverviewTab,{store,setStore:()=>{},notify:()=>{},goTab:()=>{}})))
const text=()=>w.document.body.textContent??''
const metric=(label:string)=>[...w.document.querySelectorAll('.dashboard-metric')].find(el=>el.querySelector('span')?.textContent===label)?.querySelector('strong')?.textContent
const operation=(label:string)=>[...w.document.querySelectorAll('.dashboard-operation')].find(el=>el.querySelector('h2')?.textContent===label)?.querySelector('.dashboard-operation-value')?.textContent
const empty:PosStore={...initialPosStore,transactions:[],shifts:[],expenses:[],stockMovements:[],menus:[],ingredients:[]}
try {
 await render(empty)
 check('outlet kosong: omzet nol dan tidak mengarang penjualan',w.document.querySelector('.dashboard-hero-main strong')?.textContent==='Rp0'&&text().includes('Belum ada transaksi lunas'))
 check('outlet kosong: biaya pokok dan laba belum tersedia',metric('HPP terverifikasi')==='—'&&metric('Laba kotor')==='—'&&metric('Laba bersih operasional')==='—')
 check('outlet kosong: tanpa grafik fiktif dan tanpa selisih kas',!w.document.querySelector('.owner-trend')&&!w.document.querySelector('.owner-donut')&&operation('Selisih kas')==='—')
 check('outlet kosong: tidak menyatakan stok aman tanpa bahan',text().includes('Belum ada bahan baku terdaftar.'))
 const now=new Date().toISOString()
 const item={id:'ui-menu',name:'Paket Uji',category:'Paket',price:12000,qty:1,recipeSnapshot:[{ingredientId:'ayam-dada',qty:2,unitCost:2000}]}
 const base:Transaction={id:'paid',number:'POS-1',createdAt:now,orderType:'Takeaway',paymentMethod:'Cash',items:[item],subtotal:12000,paidAmount:20000,change:8000,status:'completed',shiftId:'closed'}
 const fixture:PosStore={...initialPosStore,transactions:[base,{...base,id:'unpaid',number:'POS-2',paymentMethod:'Unpaid',paidAmount:0,change:0},{...base,id:'qris-unknown',number:'POS-3',paymentMethod:'QRIS',paidAmount:12000,change:0,note:undefined}],shifts:[{id:'closed',status:'closed',openedAt:now,closedAt:now,openingFloat:10000,actualCash:21500}],expenses:[{id:'expense',createdAt:now,category:'Lain-lain',amount:500,note:'Biaya uji'}],stockMovements:[]}
 await render(fixture)
 check('hanya satu penjualan lunas: omzet 12000, HPP 4000, laba kotor 8000',w.document.querySelector('.dashboard-hero-main strong')?.textContent==='Rp12.000'&&metric('HPP terverifikasi')==='Rp4.000'&&metric('Laba kotor')==='Rp8.000')
 check('biaya 500 dan laba operasional 7500',metric('Biaya tercatat')==='Rp500'&&metric('Laba bersih operasional')==='Rp7.500')
 check('piutang 12000 dan QRIS belum konfirmasi dipisahkan',operation('Belum lunas')==='Rp12.000'&&text().includes('1 QRIS (Rp12.000) belum memiliki catatan konfirmasi manual'))
 check('selisih kas aktual dihitung -500 dari shift tutup',operation('Selisih kas')==='−Rp500')
 check('grafik hanya berisi total lunas',w.document.querySelector('.owner-trend')?.getAttribute('aria-label')?.includes('Rp12.000')===true)
 await render({...fixture,transactions:[{...base,items:[{...item,recipeSnapshot:undefined}]}]})
 check('snapshot hilang: HPP dan kedua laba tidak ditaksir',metric('HPP terverifikasi')==='—'&&metric('Laba kotor')==='—'&&metric('Laba bersih operasional')==='—'&&text().includes('HPP belum lengkap'))
 await render({...fixture,transactions:[{...base,items:[{...item,recipeSnapshot:[]}]}]})
 check('BOM kosong: HPP dan laba tidak dianggap biaya nol',metric('HPP terverifikasi')==='—'&&metric('Laba bersih operasional')==='—')
} finally {
 await act(async()=>root.unmount())
 dom.window.close()
}
process.exit(failures?1:0)
