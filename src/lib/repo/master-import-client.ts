import {validateRow} from '../../../cloudflare-d1/validate.mjs'
const tables=['menu_categories','ingredient_categories','ingredients','menu_items'] as const
type Table=typeof tables[number]
type Row=Record<string,unknown>
type Entry={table:Table;row:Row}
export type MasterImportStatus={state:'empty'|'staging'|'ready';canImport:boolean;counts:Record<Table,number>;receivedChunks:number[];totalChunks?:number;manifestHash?:string}
type Manifest={format:'sabana-master-import-v1';sourceFileSha256:string;sourceOutletId:string;sourceOutletName:string;counts:Record<Table,number>;chunks:{digest:string;count:number}[]}
export type MasterImportPlan={manifest:Manifest;manifestHash:string;chunks:Entry[][];summary:{counts:Record<Table,number>;sourceOutletName:string;imageCount:number;emptyBomCount:number;fileBytes:number;chunkCount:number}}
const record=(v:unknown):v is Row=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const jsonCanonical=(v:unknown):string=>Array.isArray(v)?'['+v.map(jsonCanonical).join(',')+']':record(v)?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+jsonCanonical(v[k])).join(',')+'}':JSON.stringify(v)
async function sha(buf:Uint8Array<ArrayBuffer>){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',buf))].map(x=>x.toString(16).padStart(2,'0')).join('')}
const digest=(v:unknown)=>sha(new TextEncoder().encode(jsonCanonical(v)))
const bytes=(v:unknown)=>new TextEncoder().encode(JSON.stringify(v)).byteLength
function check(v:unknown,msg:string):asserts v {if(!v)throw new Error(msg)}
function exactDecimal(x:unknown):number {
 if(typeof x==='number'){check(Number.isFinite(x),'Nilai angka tidak valid.');return x}
 check(typeof x==='string'&&/^(0|[1-9]\d*)(\.\d{1,4})?$/.test(x),'Format angka desimal ekspor tidak valid.')
 const n=Number(x),scale=x.includes('.')?x.split('.')[1].length:0
 check(Number.isFinite(n)&&n.toFixed(scale)===x,'Angka desimal tidak dapat dikonversi persis.')
 return n
}
export async function planMasterImport(file:File):Promise<MasterImportPlan>{
 check(file.size>0&&file.size<=10*1024*1024,'File master harus di bawah 10 MB.')
 const raw=new Uint8Array(await file.arrayBuffer());let parsed:unknown
 try{parsed=JSON.parse(new TextDecoder().decode(raw))}catch{throw new Error('JSON master tidak valid.')}
 check(record(parsed),'Format master tidak valid.')
 const allowed=['format','source_outlet_id','source_outlet_name','exported_at',...tables]
 check(Object.keys(parsed).every(k=>allowed.includes(k))&&parsed.format==='sabana-master-export-v1','File bukan ekspor master; transaksi dan stok historis ditolak.')
 const sourceOutletId=parsed.source_outlet_id,sourceOutletName=parsed.source_outlet_name
 check(typeof sourceOutletId==='string'&&/^[a-zA-Z0-9_.:-]{1,180}$/.test(sourceOutletId)&&typeof sourceOutletName==='string'&&sourceOutletName.trim()&&sourceOutletName.length<=180,'Identitas outlet sumber tidak valid.')
 const counts={} as Record<Table,number>;const grouped={} as Record<Table,Row[]>;let imageCount=0,emptyBomCount=0
 const entries:Entry[]=[]
 for(const table of tables){
  const rows=parsed[table];check(Array.isArray(rows)&&rows.length<=500,'Jumlah baris master tidak valid.')
  const seen=new Set<string>();grouped[table]=[];counts[table]=rows.length
  for(const sourceRow of rows){
   check(record(sourceRow),'Baris master tidak valid.')
   const r={...sourceRow}
   if(table==='ingredients')for(const k of ['min_stock','cost_per_unit','purchase_price','usage_per_purchase_unit'])r[k]=exactDecimal(r[k])
   if(table==='menu_items')r.price=exactDecimal(r.price)
   check(record(r)&&r.outlet_id===sourceOutletId&&typeof r.id==='string'&&/^[a-zA-Z0-9_.:-]{1,180}$/.test(r.id)&&!seen.has(r.id),'ID master ganda atau outlet sumber berbeda.')
   seen.add(r.id)
   try{validateRow(table,r)}catch{throw new Error('Nilai master tidak valid di '+table+'.')}
   if(table==='menu_items'){
    if(Array.isArray(r.recipe)&&!r.recipe.length)emptyBomCount++
    if(r.image_url!=null){
     check(typeof r.image_url==='string'&&/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(r.image_url)&&r.image_url.length<=250000,'Foto harus inline JPEG/PNG/WebP, tanpa URL eksternal.')
     const [head,b64]=r.image_url.split(',');let b=''
     try{b=atob(b64)}catch{throw new Error('Foto base64 tidak valid.')}
     check(b64.length%4===0&&(head.includes('/jpeg')?b.charCodeAt(0)===255&&b.charCodeAt(1)===216&&b.charCodeAt(2)===255:head.includes('/png')?b.startsWith('\x89PNG\r\n\x1a\n'):b.startsWith('RIFF')&&b.slice(8,12)==='WEBP'),'Header foto tidak valid.')
     imageCount++
    }
   }
   grouped[table].push(r);entries.push({table,row:r})
  }
 }
 check(entries.length>0&&entries.length<=500,'Jumlah total master tidak valid.')
 const menuCat=new Set(grouped.menu_categories.map(x=>x.name)),ingCat=new Set(grouped.ingredient_categories.map(x=>x.name)),ingredientIds=new Set(grouped.ingredients.map(x=>x.id))
 check(menuCat.size===counts.menu_categories&&ingCat.size===counts.ingredient_categories&&grouped.ingredients.every(x=>ingCat.has(x.category))&&grouped.menu_items.every(x=>menuCat.has(x.category)&&Array.isArray(x.recipe)&&x.recipe.every(r=>record(r)&&ingredientIds.has(r.ingredientId))),'Referensi kategori/BOM master tidak valid.')
 const chunks:Entry[][]=[];let current:Entry[]=[]
 for(const entry of entries){
  check(bytes(entry)<=240000,'Satu baris/foto terlalu besar untuk impor.')
  const next=[...current,entry]
  if(current.length&&(next.length>20||bytes(next)>240000)){chunks.push(current);current=[entry]}else current=next
 }
 if(current.length)chunks.push(current)
 check(chunks.length<=100,'Terlalu banyak bagian impor.')
 const manifest:Manifest={format:'sabana-master-import-v1',sourceFileSha256:await sha(raw),sourceOutletId,sourceOutletName,counts,chunks:await Promise.all(chunks.map(async c=>({digest:await digest(c),count:c.length})))}
 return {manifest,manifestHash:await digest(manifest),chunks,summary:{counts,sourceOutletName,imageCount,emptyBomCount,fileBytes:file.size,chunkCount:chunks.length}}
}
export async function applyMasterImport(plan:MasterImportPlan,onProgress:(completed:number,total:number)=>void=()=>{},fetcher:typeof fetch=fetch):Promise<MasterImportStatus>{
 async function post(path:string,body:unknown):Promise<MasterImportStatus>{
  const r=await fetcher('/api/d1/master-import/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'})
  const s=await r.json() as MasterImportStatus&{error?:string};if(!r.ok)throw new Error(s.error??'Impor belum selesai; pilih file yang sama untuk melanjutkan.')
  if(s.manifestHash!==plan.manifestHash)throw new Error('Identitas impor tidak cocok.')
  return s
 }
 let status=await post('start',plan.manifest);onProgress(status.receivedChunks.length,plan.chunks.length)
 if(status.state==='ready')return status
 for(let i=0;i<plan.chunks.length;i++){if(status.receivedChunks.includes(i))continue;status=await post('chunk',{manifestHash:plan.manifestHash,index:i,rows:plan.chunks[i]});onProgress(status.receivedChunks.length,plan.chunks.length)}
 status=await post('finish',{manifestHash:plan.manifestHash});if(status.state!=='ready')throw new Error('Impor belum aktif.')
 return status
}
