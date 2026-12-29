// Staging-only atomic fixture seed. Only trusted Site owner can call routes.
import {demoOperations} from './demo-data.ts'
import {validateRow} from './validate.mjs'
const marker='sites-demo-v1',version='demo-seed-v2'
const stmt=(db,q,...a)=>db.prepare(q).bind(...a)
const ordinaryBlock=`(table_name NOT IN ('app_settings','pos_documents')
 OR (table_name='pos_documents' AND
  (coalesce(json_type(data,'$.data'),'')<>'array' OR coalesce(json_array_length(data,'$.data'),-1)<>0)))`
const setupBlock=`(table_name NOT IN ('app_settings','pos_documents','shifts')
 OR (table_name='pos_documents' AND
  (coalesce(json_type(data,'$.data'),'')<>'array' OR
   (row_id<>'audit_log' AND coalesce(json_array_length(data,'$.data'),-1)<>0) OR
   (row_id='audit_log' AND EXISTS(SELECT 1 FROM json_each(repo_rows.data,'$.data') j
     WHERE coalesce(json_extract(j.value,'$.action'),'') NOT IN ('shift_open','shift_close','settings_update'))))))`
const blocked=async(db,outlet,setup)=>!!await stmt(db,`SELECT 1 FROM repo_rows WHERE outlet_id=? AND ${setup?setupBlock:ordinaryBlock} LIMIT 1`,outlet).first()
const seeded=async(db,outlet)=>!!await stmt(db,'SELECT 1 FROM commits WHERE outlet_id=? AND request_id=?',outlet,marker).first()
const hash=async data=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data)))].map(x=>x.toString(16).padStart(2,'0')).join('')
export async function demoStatus(db,owner){
 const outlet=owner.outlet_id
 const result=await stmt(db,"SELECT table_name,count(*) n FROM repo_rows WHERE outlet_id=? GROUP BY table_name",outlet).all()
 const counts=Object.fromEntries(result.results.map(r=>[r.table_name,r.n]))
 const revision=(await stmt(db,'SELECT revision FROM outlets WHERE id=?',outlet).first())?.revision
 const state=await seeded(db,outlet)?'already_seeded':await blocked(db,outlet,true)?'has_data':await blocked(db,outlet,false)?'setup_only':'empty'
 return {version,state,canSeed:state==='empty'||state==='setup_only',revision,counts:{menus:counts.menu_items??0,ingredients:counts.ingredients??0,sales:counts.transactions??0,shifts:counts.shifts??0,stock:counts.stock_movements??0}}
}
export async function seedEmptyDemo(db,owner,{allowSetup=false}={}){
 const outlet=owner.outlet_id
 for(let attempt=0;attempt<2;attempt++){
  if(await seeded(db,outlet)||await blocked(db,outlet,allowSetup))return demoStatus(db,owner)
  const revision=(await stmt(db,'SELECT revision FROM outlets WHERE id=?',outlet).first())?.revision
  if(!Number.isSafeInteger(revision))throw new Error('Missing authenticated outlet')
  const now=new Date()
  const firstShift=await stmt(db,"SELECT min(json_extract(data,'$.opened_at')) earliest FROM repo_rows WHERE outlet_id=? AND table_name='shifts'",outlet).first()
  const existingShifts=!!firstShift?.earliest
  // A user-opened blank shift is never touched; fixture shifts all close at
  // sample yesterday, never creating a second active shift or using their ID.
  const anchor=existingShifts?new Date(Date.parse(new Date(Math.min(now.getTime(),Date.parse(firstShift.earliest))+7*3600000).toISOString().slice(0,10)+'T00:00:00+07:00')-4*3600000):now
  const ops=await demoOperations(outlet,anchor,existingShifts)
  if(ops.length>500||ops.some(op=>op.type!=='upsert'))throw new Error('Invalid fixture operation plan')
  const settings=await stmt(db,"SELECT 1 FROM repo_rows WHERE outlet_id=? AND table_name='app_settings' LIMIT 1",outlet).first()
  const oldAuditRow=allowSetup?await stmt(db,"SELECT data FROM repo_rows WHERE outlet_id=? AND table_name='pos_documents' AND row_id='audit_log'",outlet).first():null
  const selected=ops.filter(op=>op.table!=='app_settings'||!settings)
  if(oldAuditRow){
   const old=JSON.parse(oldAuditRow.data)
   const audit=selected.find(op=>op.table==='pos_documents'&&op.row.key==='audit_log')
   if(!Array.isArray(old.data)||!audit)throw new Error('Invalid prior audit')
   audit.row={...audit.row,data:[...old.data,...audit.row.data]} // preserve old audit entries verbatim
  }
  const digest=await hash(JSON.stringify(selected))
  const guard=allowSetup?setupBlock:ordinaryBlock
  const batch=[stmt(db,`INSERT INTO commits(outlet_id,revision,request_id,owner_id,digest,at)
    VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM repo_rows WHERE outlet_id=? AND ${guard}) THEN -1 ELSE ? END,?,?,?,?)`,
   outlet,outlet,revision+1,marker,owner.id,digest,now.toISOString())]
  for(const op of selected){
   const r=op.row;validateRow(op.table,r)
   if(r.outlet_id!==outlet)throw new Error('Fixture scope mismatch')
   const id=op.table==='app_settings'?outlet:op.table==='pos_documents'?r.key:r.id
   const body=JSON.stringify(r)
   if(new TextEncoder().encode(body).length>400000)throw new Error('Fixture row too large')
   // Only update existing empty docs or append old setup audit; ordinary
   // business rows are INSERT-only and therefore never overwritten.
   if(op.table==='pos_documents'&&id==='audit_log'&&oldAuditRow){
    batch.push(stmt(db,"UPDATE repo_rows SET data=? WHERE outlet_id=? AND table_name='pos_documents' AND row_id='audit_log' AND data=?",body,outlet,oldAuditRow.data))
   }else{
    const sql=op.table==='pos_documents'?`INSERT INTO repo_rows VALUES(?,?,?,?)
       ON CONFLICT(outlet_id,table_name,row_id) DO UPDATE SET data=excluded.data
       WHERE json_type(repo_rows.data,'$.data')='array' AND json_array_length(repo_rows.data,'$.data')=0`:
       'INSERT INTO repo_rows VALUES(?,?,?,?)'
    batch.push(stmt(db,sql,outlet,op.table,id,body))
   }
  }
  try{await db.batch(batch);return demoStatus(db,owner)}
  catch(e){
   if(await seeded(db,outlet)||await blocked(db,outlet,allowSetup))return demoStatus(db,owner)
   const current=(await stmt(db,'SELECT revision FROM outlets WHERE id=?',outlet).first())?.revision
   if(current!==revision&&attempt===0)continue
   throw e
  }
 }
 return demoStatus(db,owner)
}
