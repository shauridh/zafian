import {check,id,object,validateRow,validateEnvelope,date} from '../cloudflare-d1/validate.mjs'
import {canonical,digest,validateManifest,validateImage} from '../cloudflare-d1/master-import.mjs'
import {defaultSettings} from '../src/domain/settings.ts'
const tables=['menu_categories','ingredient_categories','ingredients','menu_items']
const stmt=(db,q,...a)=>db.prepare(q).bind(...a),first=(db,q,...a)=>stmt(db,q,...a).first()
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const keys=(v,k)=>object(v)&&Object.keys(v).length===k.length&&Object.keys(v).every(x=>k.includes(x))
const bytes=x=>new TextEncoder().encode(JSON.stringify(x)).length
const stateRow=(db,o)=>first(db,'SELECT * FROM standalone_master_imports WHERE outlet_id=? AND owner_id=?',o.outlet_id,o.id)
const startupDocuments=['held_orders','pre_orders','cash_movements','expenses','audit_log']
async function setupState(db,o){
 const [v,r,commits]=await db.batch([
  stmt(db,'SELECT revision FROM outlets WHERE id=?',o.outlet_id),
  stmt(db,'SELECT table_name,row_id,data FROM repo_rows WHERE outlet_id=? ORDER BY table_name,row_id LIMIT 8',o.outlet_id),
  stmt(db,'SELECT revision,owner_id FROM commits WHERE outlet_id=? ORDER BY revision LIMIT 3',o.outlet_id)
 ])
 const revision=v.results[0]?.revision,rows=r.results
 if(revision===0&&rows.length===0&&commits.results.length===0)return {revision,digest:await digest(rows)}
 if(revision!==1||rows.length!==6||commits.results.length!==revision||commits.results.some((c,i)=>c.revision!==i+1||c.owner_id!==o.id))return null
 const docs=new Set();let settings=false
 for(const rec of rows){
  const row=JSON.parse(rec.data)
  if(row.outlet_id!==o.outlet_id||!date(row.updated_at))return null
  if(rec.table_name==='app_settings'){
   if(settings||rec.row_id!==o.outlet_id||!keys(row,['outlet_id','data','updated_at'])||canonical(row.data)!==canonical({...defaultSettings,ingredientUsage:{}}))return null
   settings=true
  }else if(rec.table_name==='pos_documents'){
   if(!startupDocuments.includes(row.key)||row.key!==rec.row_id||docs.has(row.key)||!keys(row,['outlet_id','key','data','updated_at'])||!Array.isArray(row.data))return null
   if(row.data.length!==0)return null
   docs.add(row.key)
  }else return null
 }
 return settings&&docs.size===5?{revision,digest:await digest(rows)}:null
}
export async function standaloneMasterStatus(db,o){
 const r=await stateRow(db,o)
 if(!r)return {state:'empty',canImport:(await setupState(db,o))!==null,counts:Object.fromEntries(tables.map(t=>[t,0])),receivedChunks:[]}
 const m=JSON.parse(r.manifest),c=await stmt(db,'SELECT chunk_index FROM standalone_master_chunks WHERE outlet_id=? ORDER BY chunk_index',o.outlet_id).all()
 return {state:r.state,canImport:r.state==='staging',manifestHash:r.manifest_hash,counts:m.counts,receivedChunks:c.results.map(x=>x.chunk_index),totalChunks:m.chunks.length}
}
export async function beginStandaloneImport(db,o,m){
 validateManifest(m);const h=await digest(m),prior=await stateRow(db,o)
 if(prior){check(prior.manifest_hash===h,409,'master_import_already_exists');return standaloneMasterStatus(db,o)}
 const base=await setupState(db,o);check(base!==null,409,'master_import_requires_blank')
 try{await stmt(db,'INSERT INTO standalone_master_imports VALUES(?,?,?,?,?,?,?,?,NULL)',o.outlet_id,o.id,base.revision,base.digest,h,JSON.stringify(m),'staging',new Date().toISOString()).run()}
 catch(e){const r=await stateRow(db,o);if(!r){check(canonical(await setupState(db,o))===canonical(base),409,'master_import_requires_blank');throw e}check(r.manifest_hash===h,409,'master_import_already_exists')}
 return standaloneMasterStatus(db,o)
}
export async function standaloneImportChunk(db,o,b){
 check(keys(b,['manifestHash','index','rows'])&&hex(b.manifestHash)&&Number.isInteger(b.index)&&Array.isArray(b.rows)&&b.rows.length>0&&b.rows.length<=20)
 const s=await stateRow(db,o);check(s&&s.manifest_hash===b.manifestHash,409,'master_manifest_mismatch')
 const m=JSON.parse(s.manifest),expected=m.chunks[b.index];check(expected&&expected.count===b.rows.length,422,'master_chunk_invalid')
 const h=await digest(b.rows);check(h===expected.digest,422,'master_chunk_hash_mismatch')
 const replay=()=>first(db,'SELECT digest,row_count FROM standalone_master_chunks WHERE outlet_id=? AND chunk_index=?',o.outlet_id,b.index)
 const prior=await replay();if(prior){check(prior.digest===h&&prior.row_count===b.rows.length,409,'master_chunk_conflict');return standaloneMasterStatus(db,o)}
 check(s.state==='staging'&&bytes(b)<=300000,409,'master_not_staging_or_chunk_too_large')
 validateEnvelope({requestId:'master-chunk',expectedRevision:0,operations:b.rows.map(x=>({type:'upsert',table:x.table,row:x.row}))})
 const seen=new Set(),batch=[stmt(db,'INSERT INTO standalone_master_chunks VALUES(?,?,?,?)',o.outlet_id,b.index,h,b.rows.length)]
 for(const [ordinal,x] of b.rows.entries()){
  check(keys(x,['table','row'])&&tables.includes(x.table)&&object(x.row)&&x.row.outlet_id===m.sourceOutletId&&id(x.row.id),422,'master_only')
  validateRow(x.table,x.row);if(x.table==='menu_items')validateImage(x.row.image_url)
  const k=x.table+':'+x.row.id;check(!seen.has(k),422,'master_duplicate');seen.add(k)
  const row={...x.row,outlet_id:o.outlet_id};check(bytes(row)<=250000,413,'row_too_large')
  batch.push(stmt(db,'INSERT INTO standalone_master_rows VALUES(?,?,?,?,?,?)',o.outlet_id,x.table,row.id,b.index,ordinal,JSON.stringify(row)))
 }
 try{await db.batch(batch)}catch(e){const r=await replay();if(!r)throw e;check(r.digest===h&&r.row_count===b.rows.length,409,'master_chunk_conflict')}
 return standaloneMasterStatus(db,o)
}
export async function activateStandaloneImport(db,o,b){
 check(keys(b,['manifestHash'])&&hex(b.manifestHash))
 const s=await stateRow(db,o);check(s&&s.manifest_hash===b.manifestHash,409,'master_manifest_mismatch')
 if(s.state==='ready')return standaloneMasterStatus(db,o)
 const base=await setupState(db,o);check(base?.revision===s.base_revision&&base.digest===s.base_digest,409,'master_import_requires_blank')
 const m=JSON.parse(s.manifest);validateManifest(m);check(await digest(m)===s.manifest_hash,409,'master_manifest_mismatch');const chunks=(await stmt(db,'SELECT chunk_index,digest,row_count FROM standalone_master_chunks WHERE outlet_id=? ORDER BY chunk_index',o.outlet_id).all()).results
 check(chunks.length===m.chunks.length&&chunks.every((c,i)=>c.chunk_index===i&&c.digest===m.chunks[i].digest&&c.row_count===m.chunks[i].count),409,'master_chunks_incomplete')
 const rows=(await stmt(db,'SELECT table_name,data,chunk_index,ordinal FROM standalone_master_rows WHERE outlet_id=? ORDER BY chunk_index,ordinal',o.outlet_id).all()).results
 check(rows.length===tables.reduce((sum,t)=>sum+m.counts[t],0)&&rows.every(r=>tables.includes(r.table_name)),409,'master_row_count_mismatch')
 // Recompute each original chunk from the actual staged row bytes before publishing.
 for(const [index,expected] of m.chunks.entries()){
  const part=rows.filter(x=>x.chunk_index===index)
  check(part.length===expected.count&&part.every((r,i)=>r.ordinal===i),409,'master_chunk_count_mismatch')
  const original=part.map(r=>{const row=JSON.parse(r.data);check(row.outlet_id===o.outlet_id,403,'outlet_scope');validateRow(r.table_name,row);if(r.table_name==='menu_items')validateImage(row.image_url);return {table:r.table_name,row:{...row,outlet_id:m.sourceOutletId}}})
  check(await digest(original)===expected.digest,409,'master_chunk_hash_mismatch')
 }
 const set=Object.fromEntries(tables.map(t=>[t,rows.filter(x=>x.table_name===t).map(x=>JSON.parse(x.data))]))
 check(tables.every(t=>set[t].length===m.counts[t]),409,'master_row_count_mismatch')
 const cat=new Set(set.menu_categories.map(x=>x.name)),icat=new Set(set.ingredient_categories.map(x=>x.name)),ings=new Set(set.ingredients.map(x=>x.id))
 check(cat.size===set.menu_categories.length&&icat.size===set.ingredient_categories.length&&set.ingredients.every(x=>icat.has(x.category))&&set.menu_items.every(x=>cat.has(x.category)&&x.recipe.every(r=>ings.has(r.ingredientId))),422,'master_reference_invalid')
 const now=new Date().toISOString()
 try{await db.batch([
  stmt(db,'INSERT INTO commits VALUES(?,?,?,?,?,?)',o.outlet_id,s.base_revision+1,'standalone-master-import-v1',o.id,s.manifest_hash,now),
  stmt(db,'INSERT INTO repo_rows(outlet_id,table_name,row_id,data) SELECT outlet_id,table_name,row_id,data FROM standalone_master_rows WHERE outlet_id=?',o.outlet_id),
  stmt(db,"UPDATE standalone_master_imports SET state='ready',activated_at=? WHERE outlet_id=? AND owner_id=? AND state='staging' AND manifest_hash=?",now,o.outlet_id,o.id,s.manifest_hash),
  stmt(db,'DELETE FROM standalone_master_rows WHERE outlet_id=?',o.outlet_id)
 ])}catch(e){const r=await stateRow(db,o);if(r?.state!=='ready')throw e}
 return standaloneMasterStatus(db,o)
}

// Prepared chunks are written only through the authorized D1 management plane,
// never exposed as assets. Owner session initiates validation; no public import.
const preparedRow=(db,o)=>first(db,'SELECT * FROM standalone_prepared_import WHERE outlet_id=? AND owner_id=?',o.outlet_id,o.id)
export async function preparedMasterStatus(db,o,expectedSource){
 const current=await standaloneMasterStatus(db,o),prepared=await preparedRow(db,o)
 if(current.state==='ready')return {...current,prepared:false}
 if(!prepared)return {...current,prepared:false}
 const m=JSON.parse(prepared.manifest);validateManifest(m);check(hex(expectedSource)&&m.sourceFileSha256===expectedSource&&await digest(m)===prepared.manifest_hash,409,'master_manifest_mismatch')
 const chunks=await stmt(db,'SELECT chunk_index FROM standalone_prepared_chunks WHERE outlet_id=? ORDER BY chunk_index',o.outlet_id).all()
 const ready=chunks.results.length===m.chunks.length&&chunks.results.every((c,i)=>c.chunk_index===i)
 const eligible=current.state==='staging'?current.manifestHash===prepared.manifest_hash:current.canImport
 return {...current,prepared:ready&&eligible,preparedHash:prepared.manifest_hash,preparedCounts:m.counts,preparedChunks:m.chunks.length}
}
export async function beginPreparedMaster(db,o,b,expectedSource){
 check(keys(b,['manifestHash'])&&hex(b.manifestHash))
 const status=await preparedMasterStatus(db,o,expectedSource)
 if(status.state==='ready'){check(status.manifestHash===b.manifestHash,409,'master_manifest_mismatch');return status}
 check(status.prepared&&status.preparedHash===b.manifestHash,409,'prepared_master_unavailable')
 const p=await preparedRow(db,o);return beginStandaloneImport(db,o,JSON.parse(p.manifest))
}
export async function copyPreparedMasterChunk(db,o,b,expectedSource){
 check(keys(b,['manifestHash','index'])&&hex(b.manifestHash)&&Number.isInteger(b.index))
 const p=await preparedRow(db,o);check(p&&p.manifest_hash===b.manifestHash&&hex(expectedSource)&&JSON.parse(p.manifest).sourceFileSha256===expectedSource,409,'prepared_master_unavailable')
 const row=await first(db,'SELECT payload FROM standalone_prepared_chunks WHERE outlet_id=? AND chunk_index=?',o.outlet_id,b.index)
 check(row,409,'prepared_master_unavailable');const payload=JSON.parse(row.payload)
 check(payload.manifestHash===b.manifestHash&&payload.index===b.index,409,'master_manifest_mismatch')
 return standaloneImportChunk(db,o,payload)
}
export async function finishPreparedMaster(db,o,b,expectedSource){
 const s=await stateRow(db,o);check(s&&hex(expectedSource)&&JSON.parse(s.manifest).sourceFileSha256===expectedSource,409,'master_manifest_mismatch')
 const result=await activateStandaloneImport(db,o,b)
 // Cleanup operator inbox after verified ready; retries are harmless.
 if(result.state==='ready')await db.batch([
  stmt(db,'DELETE FROM standalone_prepared_chunks WHERE outlet_id=?',o.outlet_id),
  stmt(db,'DELETE FROM standalone_prepared_import WHERE outlet_id=? AND owner_id=?',o.outlet_id,o.id)
 ])
 return result
}
