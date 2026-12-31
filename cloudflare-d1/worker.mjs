import {validateEnvelope} from './validate.mjs'
import {validateMutation} from './semantics.mjs'
const tables=new Set(['app_settings','menu_categories','ingredient_categories','menu_items','ingredients','stock_movements','shifts','transactions','pos_documents'])
const docs=new Set(['held_orders','pre_orders','cash_movements','expenses','audit_log'])
const isObject=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const ident=x=>typeof x==='string'&&x.length>0&&x.length<=180&&/^[a-zA-Z0-9_.:-]+$/.test(x)
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':isObject(x)?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x)
async function sha256(x){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x)))].map(x=>x.toString(16).padStart(2,'0')).join('')}
const fail=(status,code)=>{throw Object.assign(new Error(code),{status,code})}
const check=(ok,status=422,code='invalid_request')=>{if(!ok)fail(status,code)}
const stmt=(db,q,...a)=>db.prepare(q).bind(...a)
const first=(db,q,...a)=>stmt(db,q,...a).first()
const send=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
// Opportunistic isolate-local rejection throttle. Never writes attacker IDs/IP
// to D1 or logs. Edge WAF rate limit still required for global enforcement.
const rejected=new Map()
function authThrottle(req,success){
 const ip=req.headers.get('CF-Connecting-IP')??'local'
 const now=Date.now(), window=60000
 let entry=rejected.get(ip)
 if(entry&&now-entry.at>=window){rejected.delete(ip);entry=null}
 if(success){rejected.delete(ip);return}
 if(entry?.count>=30)fail(429,'too_many_auth_attempts')
 if(!entry){if(rejected.size>=512)rejected.delete(rejected.keys().next().value);entry={at:now,count:0};rejected.set(ip,entry)}
 entry.count++
}
async function owner(req,db){
 const blocked=rejected.get(req.headers.get('CF-Connecting-IP')??'local')
 if(blocked?.count>=30&&Date.now()-blocked.at<60000)fail(429,'too_many_auth_attempts')
 const token=req.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
 if(!token){authThrottle(req,false);fail(401,'unauthorized')}
 const credential=await first(db,'SELECT id,outlet_id FROM owner_credentials WHERE token_hash=? AND active=1',await sha256(token))
 if(!credential){authThrottle(req,false);fail(401,'unauthorized')}authThrottle(req,true);return credential
}
export async function read(req){
 check(req.headers.get('Content-Type')?.split(';')[0]==='application/json',415,'json_required')
 check(req.body,400);let bytes=0, body='';const decoder=new TextDecoder(),reader=req.body.getReader()
 for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>524288){await reader.cancel();fail(413,'too_large')}body+=decoder.decode(value,{stream:true})}
 body+=decoder.decode();try{return JSON.parse(body)}catch{fail(400,'invalid_json')}
}
function key(table,row){
 if(table==='app_settings')return row.outlet_id
 if(table==='pos_documents'){check(docs.has(row.key));return row.key}
 check(ident(row.id));return row.id
}
function allowedUpdate(table,old,newRow){
 // For staging only: never silently delete or rewrite history. Existing master
 // editing is allowed; financial row corrections require explicit status/reason.
 if(table==='transactions'&&old){
   const keys=Object.keys({...old,...newRow}).filter(k=>!['status','status_reason','status_changed_at','updated_at'].includes(k))
   check(keys.every(k=>canonical(old[k])===canonical(newRow[k])),409,'immutable_sale_conflict')
   check(newRow.status===old.status||old.status==='completed'&&['cancelled','refunded'].includes(newRow.status)&&typeof newRow.status_reason==='string'&&newRow.status_reason.trim()&&Number.isFinite(Date.parse(newRow.status_changed_at)),409,'audit_reason_required')
 }
 if(table==='stock_movements'&&old){
   const {updated_at:_,...a}=old,{updated_at:__,...b}=newRow
   check(canonical(a)===canonical(b),409,'immutable_stock_conflict')
 }
}
async function commit(db,o,c){
 validateEnvelope(c)
 const digest=await sha256(canonical(c)), replay=async()=>{
  const r=await first(db,'SELECT revision,digest,owner_id FROM commits WHERE outlet_id=? AND request_id=?',o.outlet_id,c.requestId)
  if(!r)return null;check(r.digest===digest&&r.owner_id===o.id,409,'request_conflict');return {revision:r.revision,replayed:true}
 }
 const prior=await replay();if(prior)return prior
 const rev=(await first(db,'SELECT revision FROM outlets WHERE id=?',o.outlet_id))?.revision
 check(rev===c.expectedRevision,409,'revision_conflict')
 for(const op of c.operations){
  check(isObject(op)&&tables.has(op.table)&&['upsert','remove'].includes(op.type))
  if(op.type==='upsert'){check(isObject(op.row)&&op.row.outlet_id===o.outlet_id,403,'outlet_scope');key(op.table,op.row)}
  else check(ident(op.id))
 }
 await validateMutation(db,o.outlet_id,c.operations,key,{master:o.dataset==='master',production:o.production===true})
 const batch=[stmt(db,'INSERT INTO commits VALUES(?,?,?,?,?,?)',o.outlet_id,rev+1,c.requestId,o.id,digest,new Date().toISOString())],seen=new Set()
 for(const op of c.operations){
  check(isObject(op)&&tables.has(op.table)&&['upsert','remove'].includes(op.type))
  const table=op.table
  let rowId
  if(op.type==='upsert'){
   check(isObject(op.row)&&op.row.outlet_id===o.outlet_id,403,'outlet_scope')
   rowId=key(table,op.row)
  }else{rowId=op.id;check(ident(rowId));check(!['transactions','stock_movements','shifts','pos_documents','app_settings'].includes(table),409,'historical_delete_blocked')}
  check(!seen.has(table+':'+rowId));seen.add(table+':'+rowId)
  if(op.type==='remove'){
   if(table==='ingredients'){
    const r=await stmt(db,"SELECT table_name,data FROM repo_rows WHERE outlet_id=? AND table_name IN ('stock_movements','transactions','menu_items') LIMIT 8001",o.outlet_id).all()
    check(r.results.length<=8000,413,'snapshot_too_large')
    const records=r.results.map(x=>({table:x.table_name,row:JSON.parse(x.data)}))
    const usedMenus=new Set(records.filter(x=>x.table==='menu_items'&&x.row.recipe?.some(l=>l.ingredientId===rowId)).map(x=>x.row.id))
    const historical=records.some(x=>x.table==='stock_movements'&&x.row.ingredient_id===rowId||x.table==='transactions'&&x.row.items?.some(i=>Array.isArray(i.recipeSnapshot)?i.recipeSnapshot.some(l=>l.ingredientId===rowId):usedMenus.has(i.id)))
    check(!historical,409,'ingredient_history_locked')
    for(const menuId of usedMenus){
      const detached=c.operations.find(x=>x.table==='menu_items'&&(x.type==='remove'&&x.id===menuId||x.type==='upsert'&&x.row?.id===menuId&&!x.row.recipe?.some(l=>l.ingredientId===rowId)))
      check(detached,409,'ingredient_in_recipe')
    }
   }
   batch.push(stmt(db,'DELETE FROM repo_rows WHERE outlet_id=? AND table_name=? AND row_id=?',o.outlet_id,table,rowId))
  }
  else {
   if(table==='transactions'||table==='stock_movements'){
    const old=await first(db,'SELECT data FROM repo_rows WHERE outlet_id=? AND table_name=? AND row_id=?',o.outlet_id,table,rowId)
    allowedUpdate(table,old?JSON.parse(old.data):null,op.row)
   }
   const data=JSON.stringify(op.row);check(new TextEncoder().encode(data).length<=400000,413,'row_too_large')
   batch.push(stmt(db,'INSERT INTO repo_rows VALUES(?,?,?,?) ON CONFLICT(outlet_id,table_name,row_id) DO UPDATE SET data=excluded.data',o.outlet_id,table,rowId,data))
  }
 }
 try{await db.batch(batch);return {revision:rev+1,replayed:false}}
 catch(e){const r=await replay();if(r)return r; if(/constraint|revision_conflict|owner_revoked/i.test(String(e)))fail(409,'write_conflict');throw e}
}
export function createWorker(authenticate=owner){return {async fetch(req,env){
 try{
  const url=new URL(req.url),db=env.DB
  if(url.pathname==='/api/health'&&req.method==='GET')return send({ok:true,mode:'staging'})
  if(!url.pathname.startsWith('/api/')&&env.ASSETS)return env.ASSETS.fetch(req)
  const o=await authenticate(req,db)
  if(url.pathname==='/api/d1/repo'&&req.method==='GET'){
   // Lightweight authenticated poll: unchanged revisions never load the catalog/history.
   // On a change the existing atomic batch still ties revision to the exact rows.
   const since=url.searchParams.get('since')
   if(since!==null){
    check(/^\d{1,16}$/.test(since)&&Number.isSafeInteger(Number(since)),400,'invalid_revision')
    const v=await first(db,'SELECT revision FROM outlets WHERE id=?',o.outlet_id)
    check(v,404,'outlet_not_found')
    if(v.revision===Number(since))return send({outletId:o.outlet_id,revision:v.revision,unchanged:true})
   }
   // single D1 batch ensures revision and records share a transaction snapshot.
   const [v,r]=await db.batch([stmt(db,'SELECT revision FROM outlets WHERE id=?',o.outlet_id),stmt(db,'SELECT table_name,data FROM repo_rows WHERE outlet_id=? ORDER BY table_name,row_id LIMIT 8001',o.outlet_id)])
   check(r.results.length<=8000,413,'snapshot_too_large')
   return send({outletId:o.outlet_id,revision:v.results[0].revision,rows:r.results.map(r=>({table:r.table_name,row:JSON.parse(r.data)}))})
  }
  if(url.pathname==='/api/d1/commit'&&req.method==='POST')return send(await commit(db,o,await read(req)))
  return send({error:'not_found'},404)
 }catch(e){return send({error:e.code??'temporarily_unavailable'},e.status??503)}
}}}
export default createWorker()
