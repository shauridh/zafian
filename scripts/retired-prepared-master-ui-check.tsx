/** Synthetic only: old one-time link is retired, no actual owner key/data. */
import {JSDOM} from 'jsdom'
import type { MasterImportStatus } from '../src/lib/repo/master-import-client'
import {setOnlineDriver} from '../src/lib/online'
const syntheticFragment='retired-synthetic-test-fragment-not-a-secret'
const dom=new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',{url:'https://synthetic.example/#masterImport='+syntheticFragment,pretendToBeVisual:true})
const w=dom.window
for(const [name,value] of Object.entries({window:w,document:w.document,navigator:w.navigator,localStorage:w.localStorage,HTMLElement:w.HTMLElement,HTMLInputElement:w.HTMLInputElement,Event:w.Event,MouseEvent:w.MouseEvent,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,name,{value,configurable:true})
const {act,createElement}=await import('react')
const {createRoot}=await import('react-dom/client')
const {D1App}=await import('../src/D1App')
let status:MasterImportStatus={state:'ready',canImport:false,counts:{menu_categories:1,ingredient_categories:1,ingredients:1,menu_items:1},receivedChunks:[0],totalChunks:1}
let assetGets=0,importPosts=0,wireHasFragment=false
const oldFetch=globalThis.fetch
globalThis.fetch=(async(path,options)=>{
 wireHasFragment ||= JSON.stringify([path,options]).includes(syntheticFragment)
 const p=String(path),reply=(v:unknown)=>new Response(JSON.stringify(v),{headers:{'Content-Type':'application/json'}})
 if(p==='/api/d1/repo')return reply({outletId:'synthetic-demo',revision:0,rows:[]})
 if(p==='/api/d1/demo-status')return reply({state:'empty',canSeed:true,version:'test'})
 if(p==='/api/d1/commit')return reply({revision:1,replayed:false})
 if(p==='/api/d1/master-status')return reply(status)
 if(p==='/prepared-master-v8.json'){assetGets++;return new Response('Gone',{status:410})}
 if(p.startsWith('/api/d1/master-import/')){importPosts++;throw new Error('Unexpected import write')}
 throw new Error('Unexpected synthetic route '+p)
}) as typeof fetch
let failures=0
const check=(name:string,ok:boolean)=>{console.log((ok?'PASS ':'FAIL ')+name);if(!ok)failures++}
const text=()=>w.document.body.textContent??''
const wait=async()=>await act(async()=>{await new Promise(r=>setTimeout(r,20))})
let root=createRoot(w.document.getElementById('root')!)
try{
 await act(async()=>root.render(createElement(D1App,{})))
 for(let i=0;i<60&&!text().includes('Tautan impor satu kali sudah dinonaktifkan');i++)await wait()
 check('retired ready link opens master-ready status, clears fragment',w.location.hash===''&&text().includes('Master sudah aktif')&&text().includes('Tautan impor satu kali sudah dinonaktifkan'))
 check('ready master has Buka action, no upload, key, decrypt or preview',Array.from(w.document.querySelectorAll('button')).some(b=>b.textContent?.trim()==='Buka'&&!b.disabled)&&!w.document.querySelector('[aria-label="Pilih berkas JSON master"]')&&!w.document.querySelector('[aria-label="Kunci impor privat"]')&&!w.document.querySelector('.master-import-preview'))
 check('no encrypted asset GET or import POST, no fragment on wire',assetGets===0&&importPosts===0&&!wireHasFragment)
 check('no fragment in URL, DOM or local storage',!w.location.href.includes(syntheticFragment)&&!text().includes(syntheticFragment)&&![...Array(w.localStorage.length)].some((_,i)=>JSON.stringify(w.localStorage.getItem(w.localStorage.key(i)!)).includes(syntheticFragment)))
 await act(async()=>root.unmount());setOnlineDriver(null)
 status={state:'empty',canImport:true,counts:{menu_categories:0,ingredient_categories:0,ingredients:0,menu_items:0},receivedChunks:[]}
 w.history.replaceState(null,'','/#masterImport='+syntheticFragment)
 root=createRoot(w.document.getElementById('root')!)
 await act(async()=>root.render(createElement(D1App,{})))
 for(let i=0;i<60&&!text().includes('Gunakan berkas JSON master');i++)await wait()
 check('retired link before readiness still offers ordinary file import only',w.location.hash===''&&text().includes('Gunakan berkas JSON master')&&Boolean(w.document.querySelector('[aria-label="Pilih berkas JSON master"]'))&&!w.document.querySelector('[aria-label="Kunci impor privat"]'))
 check('no ciphertext GET or auto import when empty',assetGets===0&&importPosts===0&&!wireHasFragment)
}finally{globalThis.fetch=oldFetch;setOnlineDriver(null);await act(async()=>root.unmount());dom.window.close()}
process.exit(failures?1:0)
