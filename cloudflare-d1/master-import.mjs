import {check,fail,id,object,validateEnvelope,validateRow} from './validate.mjs'
const tables=['menu_categories','ingredient_categories','ingredients','menu_items']
const stmt=(db,q,...a)=>db.prepare(q).bind(...a), first=(db,q,...a)=>stmt(db,q,...a).first()
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const keys=(v,k)=>object(v)&&Object.keys(v).length===k.length&&Object.keys(v).every(x=>k.includes(x))
export const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':object(x)?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x)
export const digest=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(value))))].map(x=>x.toString(16).padStart(2,'0')).join('')
const rowLimit=300000,bytes=x=>new TextEncoder().encode(JSON.stringify(x)).length
const statusRow=(db,owner)=>first(db,'SELECT outlet_id,manifest_hash,manifest,state FROM master_imports WHERE base_owner_id=?',owner.id)
export async function masterStatus(db,owner){
 const r=await statusRow(db,owner)
 if(!r)return {state:'empty',canImport:true,counts:{menu_categories:0,ingredient_categories:0,ingredients:0,menu_items:0},receivedChunks:[]}
 const m=JSON.parse(r.manifest),c=await stmt(db,'SELECT chunk_index FROM master_import_chunks WHERE outlet_id=? ORDER BY chunk_index',r.outlet_id).all()
 return {state:r.state,canImport:r.state==='staging',manifestHash:r.manifest_hash,counts:m.counts,receivedChunks:c.results.map(x=>x.chunk_index),totalChunks:m.chunks.length}
}
export async function masterOwner(db,base){
 const r=await statusRow(db,base);check(r?.state==='ready',409,'master_not_ready')
 const o=await first(db,'SELECT id,outlet_id,active FROM owner_credentials WHERE id=? AND outlet_id=?',base.id+'-master',r.outlet_id)
 check(o?.active===1,401,'unauthorized');return {...o,dataset:'master'}
}
export function validateManifest(m){
 check(keys(m,['format','sourceFileSha256','sourceOutletId','sourceOutletName','counts','chunks'])&&m.format==='sabana-master-import-v1'&&hex(m.sourceFileSha256)&&id(m.sourceOutletId)&&typeof m.sourceOutletName==='string'&&m.sourceOutletName.trim()&&m.sourceOutletName.length<=180&&keys(m.counts,tables)&&tables.every(t=>Number.isInteger(m.counts[t])&&m.counts[t]>=0&&m.counts[t]<=500))
 const total=tables.reduce((s,t)=>s+m.counts[t],0)
 check(total>0&&total<=500&&Array.isArray(m.chunks)&&m.chunks.length>0&&m.chunks.length<=100&&m.chunks.every(c=>keys(c,['digest','count'])&&hex(c.digest)&&Number.isInteger(c.count)&&c.count>=1&&c.count<=20)&&m.chunks.reduce((s,c)=>s+c.count,0)===total)
}
export function validateImage(v){
 if(v==null)return
 // Import never loads external URL or SVG/script. Actual image bytes remain owner scoped in D1.
 check(typeof v==='string'&&/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v)&&v.length<=250000,422,'invalid_import_image')
 const [head,b64]=v.split(',');check(b64.length%4===0)
 let b;try{b=atob(b64)}catch{fail(422,'invalid_import_image')}
 check(head.includes('/jpeg')?b.charCodeAt(0)===255&&b.charCodeAt(1)===216&&b.charCodeAt(2)===255:head.includes('/png')?b.startsWith('\x89PNG\r\n\x1a\n'):b.startsWith('RIFF')&&b.slice(8,12)==='WEBP',422,'invalid_import_image')
}
export async function startMasterImport(db,base,m){
 validateManifest(m);const hash=await digest(m)
 const prior=await statusRow(db,base);if(prior){check(prior.manifest_hash===hash,409,'master_import_already_exists');return masterStatus(db,base)}
 const outlet=base.outlet_id+'-master',owner=base.id+'-master',now=new Date().toISOString()
 // INSERT only, no overwrite or delete. Even interrupted partial data remain inaccessible.
 try{await db.batch([stmt(db,'INSERT INTO outlets(id) VALUES(?)',outlet),stmt(db,'INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)',owner,outlet,await digest(['private-sites-master-only',base.id])),stmt(db,'INSERT INTO master_imports VALUES(?,?,?,?,?,?,NULL)',base.id,outlet,hash,JSON.stringify(m),'staging',now)])}
 catch(e){const r=await statusRow(db,base);if(!r)throw e;check(r.manifest_hash===hash,409,'master_import_already_exists')}
 return masterStatus(db,base)
}
export async function importMasterChunk(db,base,body){
 check(keys(body,['manifestHash','index','rows'])&&hex(body.manifestHash)&&Number.isInteger(body.index)&&Array.isArray(body.rows)&&body.rows.length>0&&body.rows.length<=20)
 const state=await statusRow(db,base);check(state&&state.manifest_hash===body.manifestHash,409,'master_manifest_mismatch')
 const m=JSON.parse(state.manifest),expected=m.chunks[body.index];check(expected&&expected.count===body.rows.length,422,'master_chunk_invalid')
 const h=await digest(body.rows);check(h===expected.digest,422,'master_chunk_hash_mismatch')
 const replay=()=>first(db,'SELECT digest,row_count FROM master_import_chunks WHERE outlet_id=? AND chunk_index=?',state.outlet_id,body.index)
 const previous=await replay();if(previous){check(previous.digest===h&&previous.row_count===body.rows.length,409,'master_chunk_conflict');return masterStatus(db,base)}
 check(state.state==='staging'&&bytes(body)<=rowLimit,409,'master_not_staging_or_chunk_too_large')
 validateEnvelope({requestId:'master-chunk',expectedRevision:0,operations:body.rows.map(x=>({type:'upsert',table:x.table,row:x.row}))})
 const seen=new Set(),batch=[stmt(db,'INSERT INTO master_import_chunks VALUES(?,?,?,?)',state.outlet_id,body.index,h,body.rows.length)]
 for(const x of body.rows){
  check(keys(x,['table','row'])&&tables.includes(x.table)&&object(x.row)&&x.row.outlet_id===m.sourceOutletId&&id(x.row.id),422,'master_only')
  validateRow(x.table,x.row);if(x.table==='menu_items')validateImage(x.row.image_url)
  const k=x.table+':'+x.row.id;check(!seen.has(k),422,'master_duplicate');seen.add(k)
  const row={...x.row,outlet_id:state.outlet_id};check(bytes(row)<=250000,413,'row_too_large')
  batch.push(stmt(db,'INSERT INTO repo_rows VALUES(?,?,?,?)',state.outlet_id,x.table,row.id,JSON.stringify(row)))
 }
 try{await db.batch(batch)}catch(e){const r=await replay();if(!r)throw e;check(r.digest===h&&r.row_count===body.rows.length,409,'master_chunk_conflict')}
 return masterStatus(db,base)
}
export async function finishMasterImport(db,base,body){
 check(keys(body,['manifestHash'])&&hex(body.manifestHash))
 const state=await statusRow(db,base);check(state&&state.manifest_hash===body.manifestHash,409,'master_manifest_mismatch')
 if(state.state==='ready')return masterStatus(db,base)
 const m=JSON.parse(state.manifest),chunks=(await stmt(db,'SELECT chunk_index,digest,row_count FROM master_import_chunks WHERE outlet_id=? ORDER BY chunk_index',state.outlet_id).all()).results
 check(chunks.length===m.chunks.length&&chunks.every((c,i)=>c.chunk_index===i&&c.digest===m.chunks[i].digest&&c.row_count===m.chunks[i].count),409,'master_chunks_incomplete')
 const rows=(await stmt(db,"SELECT table_name,data FROM repo_rows WHERE outlet_id=? ORDER BY table_name,row_id",state.outlet_id).all()).results
 check(rows.length===tables.reduce((s,t)=>s+m.counts[t],0)&&rows.every(r=>tables.includes(r.table_name)),409,'master_row_count_mismatch')
 const set=Object.fromEntries(tables.map(t=>[t,rows.filter(x=>x.table_name===t).map(x=>JSON.parse(x.data))]))
 check(tables.every(t=>set[t].length===m.counts[t]),409,'master_row_count_mismatch')
 const cat=new Set(set.menu_categories.map(x=>x.name)),icat=new Set(set.ingredient_categories.map(x=>x.name)),ings=new Set(set.ingredients.map(x=>x.id))
 check(cat.size===set.menu_categories.length&&icat.size===set.ingredient_categories.length&&set.ingredients.every(x=>icat.has(x.category))&&set.menu_items.every(x=>cat.has(x.category)&&x.recipe.every(r=>ings.has(r.ingredientId))),422,'master_reference_invalid')
 // Finish publishes a complete dataset atomically; no stock, sale, shift or history copied.
 const now=new Date().toISOString(),outlet=state.outlet_id,owner=base.id+'-master'
 const settings={businessName:'SABANA FRIED CHICKEN',outletName:m.sourceOutletName,outletPhone:'',receiptFooter:'STAGING · MASTER IMPOR · BUKAN TRANSAKSI NYATA',receiptPromo:'',theme:'light',printer:{deviceName:'',paperWidth:58,autoPrint:false,headerAlign:'center',footerAlign:'center',fontSize:'normal',showOrderType:true,showPaymentDetail:true,copies:1}}
 validateRow('app_settings',{outlet_id:outlet,data:settings})
 try{await db.batch([
  stmt(db,'INSERT INTO commits VALUES(?,?,?,?,?,?)',outlet,1,'master-import-v1',owner,state.manifest_hash,now),
  stmt(db,'INSERT INTO repo_rows VALUES(?,?,?,?)',outlet,'app_settings',outlet,JSON.stringify({outlet_id:outlet,data:settings})),
  stmt(db,"UPDATE master_imports SET state='ready',activated_at=? WHERE base_owner_id=? AND state='staging' AND manifest_hash=?",now,base.id,state.manifest_hash)
 ])}catch(e){const r=await statusRow(db,base);if(r?.state!=='ready')throw e}
 return masterStatus(db,base)
}
