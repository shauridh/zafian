/** Synthetic React JSDOM test; no live data or network. */
import { JSDOM } from 'jsdom'
import { initialPosStore,type PosStore } from '../src/domain/pos'
import { setOnlineDriver } from '../src/lib/online'
const dom=new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',{url:'https://synthetic.example/',pretendToBeVisual:true})
const w=dom.window
for(const [key,value] of Object.entries({window:w,document:w.document,navigator:w.navigator,localStorage:w.localStorage,HTMLElement:w.HTMLElement,HTMLInputElement:w.HTMLInputElement,Event:w.Event,MouseEvent:w.MouseEvent,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,key,{value,configurable:true})
const {act,createElement}=await import('react')
const {createRoot}=await import('react-dom/client')
const {StockTab}=await import('../src/screens/owner/StockTab')
const root=createRoot(w.document.getElementById('root')!)
const check=(name:string,pass:boolean)=>{console.log(`${pass?'PASS':'FAIL'} ${name}`);if(!pass)process.exitCode=1}
const text=()=>w.document.body.textContent??''
const button=(label:string)=>[...w.document.querySelectorAll('button')].find(el=>el.textContent?.trim()===label)
const click=async(el:HTMLElement|undefined)=>{if(!el)throw Error('Missing control');await act(async()=>{el.click();await new Promise(r=>setTimeout(r,10))})}
const input=async(el:HTMLInputElement,value:string)=>await act(async()=>{Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!.set!.call(el,value);el.dispatchEvent(new w.Event('input',{bubbles:true}))})
const base={...initialPosStore,transactions:[],shifts:[],stockMovements:[],expenses:[],auditLog:[],heldOrders:[],preOrders:[],ingredients:initialPosStore.ingredients.slice(0,4)} satisfies PosStore
const existing={id:'previous-zero',ingredientId:base.ingredients[0].id,createdAt:'2026-12-28T00:00:00Z',type:'adjustment' as const,note:'[SALDO AWAL] previous explicit zero',qty:0,totalCost:0}
const store={...base,stockMovements:[existing]}
let saveAttempts:PosStore[]=[]
let changed:PosStore|null=null
let rejectFirst=true
setOnlineDriver({save:async next=>{saveAttempts.push(next);if(rejectFirst){rejectFirst=false;throw Error('Synthetic timeout')}},flush:async()=>{}})
const props={store,setStore:(v:unknown)=>{changed=v as PosStore},notify:()=>{},goTab:()=>{}}
try{
 await act(async()=>root.render(createElement(StockTab,{...props,isMasterDataset:false})))
 check('demo does not expose bulk staging control',!button('Isi semua 100 (uji staging)'))
 await act(async()=>root.render(createElement(StockTab,{...props,isMasterDataset:true})))
 await click(button('Isi semua 100 (uji staging)'))
 const fields=[...w.document.querySelectorAll<HTMLInputElement>('.bulk-opening-list input')]
 check('all eligible prefilled 100, counted zero locked',fields.length===3&&fields.every(el=>el.value==='100')&&text().includes('Sudah ada riwayat'))
 check('preview does not write',saveAttempts.length===0&&changed===null)
 check('initial focus safe button, not editable input',w.document.activeElement===button('Isi semua 100'))
 await input(fields[0],'')
 await input(fields[1],'0')
 await input(fields[2],'-1')
 check('invalid negative prevents commit',button('Konfirmasi 2 bahan uji')?.disabled===true)
 await input(fields[2],'100')
 check('blank skip, zero valid, exact confirmation count',button('Konfirmasi 2 bahan uji')?.disabled===false)
 await click(button('Konfirmasi 2 bahan uji'))
 check('timeout does not optimistically apply',saveAttempts.length===1&&changed===null&&text().includes('Penyimpanan belum terkonfirmasi'))
 check('uncertain retry freezes editor',fields.every(el=>el.disabled)&&button('Batal')?.disabled===true)
 await click(button('Coba simpan lagi'))
 const result=changed as PosStore|null
 check('retry uses identical stable IDs',saveAttempts.length===2&&JSON.stringify(saveAttempts[0])===JSON.stringify(saveAttempts[1]))
 check('two exact adjustments, prior explicit zero unchanged',result?.stockMovements.length===3&&result.stockMovements[0].id===existing.id&&result.stockMovements.slice(1).map(m=>m.qty).join(',')==='0,100')
 check('test opening no sales expense opname',result?.transactions.length===0&&result.expenses.length===0&&result.stockMovements.slice(1).every(m=>m.type==='adjustment'&&m.note.startsWith('[SALDO AWAL] UJI')&&m.totalCost===0))
 if(result)await act(async()=>root.render(createElement(StockTab,{...props,store:result,isMasterDataset:true})))
 await click(button('Isi semua 100 (uji staging)'))
 check('repeat fill skips all previously counted',w.document.querySelectorAll('.bulk-opening-list input').length===1&&button('Konfirmasi 1 bahan uji')?.disabled===false)
 await click(button('Batal'))
 check('cancel never writes',saveAttempts.length===2)
}finally{setOnlineDriver(null);await act(async()=>root.unmount());dom.window.close()}
