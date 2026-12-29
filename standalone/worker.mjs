import {createDeviceAuth} from './device-auth.mjs'
import {createWorker,read} from '../cloudflare-d1/worker.mjs'
import {standaloneMasterStatus,beginStandaloneImport,standaloneImportChunk,activateStandaloneImport,preparedMasterStatus,beginPreparedMaster,copyPreparedMasterChunk,finishPreparedMaster} from './master-import.mjs'
const NAME='__Host-sabana_session', TTL=28800
const tokenPattern=/^[A-Za-z0-9_-]{43}$/
const hash=async(s)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('')
const randomToken=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
const cookie=(value,age)=>`${NAME}=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Strict`
const fail=(status,code)=>{throw Object.assign(new Error(code),{status,code})}
const send=(data,status=200,extra={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',...extra}})
const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first()
function sessionToken(req){
 const parts=(req.headers.get('Cookie')??'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(NAME+'='))
 const value=parts.length===1?parts[0].slice(NAME.length+1):''
 return tokenPattern.test(value)?value:null
}
const device=createDeviceAuth({hash,randomToken,first,fail,send,sessionToken,cookie})
async function authenticate(req,db){
 const token=sessionToken(req)
 if(!token)fail(401,'unauthorized')
 const row=(await first(db,`SELECT c.id,c.outlet_id FROM owner_sessions s JOIN owner_credentials c ON c.id=s.owner_id
 WHERE s.session_hash=? AND s.expires_at>? AND c.active=1 AND c.token_hash=s.credential_hash`,await hash(token),Math.floor(Date.now()/1000)))??await device.currentDevice(req,db)
 if(!row)fail(401,'unauthorized')
 return {id:row.id,outlet_id:row.outlet_id,dataset:'master',production:true}
}
const core=createWorker(authenticate)
async function checkWrite(req,url){
 if(req.headers.get('Origin')!==url.origin||req.headers.get('X-Sabana-Client')!=='standalone-v1'||req.headers.get('Sec-Fetch-Site')==='cross-site')fail(403,'origin_required')
 if(req.headers.get('Content-Type')?.split(';')[0]!=='application/json')fail(415,'json_required')
}
async function login(req,env){
 // Fail closed if binding missing: no unthrottled Internet login.
 const ip=req.headers.get('CF-Connecting-IP')??'unknown'
 if(!(await env.LOGIN_LIMIT.limit({key:ip})).success)fail(429,'too_many_auth_attempts')
 const reader=req.body?.getReader(), decoder=new TextDecoder();let bytes=0,raw=''
 if(!reader)fail(400,'invalid_request')
 for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>1024){await reader.cancel();fail(413,'too_large')}raw+=decoder.decode(value,{stream:true})}
 raw+=decoder.decode();let data
 try{data=JSON.parse(raw)}catch{fail(400,'invalid_json')}
 const code=data?.code
 if(typeof code!=='string'||!tokenPattern.test(code))fail(401,'unauthorized')
 const credential=await first(env.DB,'SELECT id,token_hash FROM owner_credentials WHERE token_hash=? AND active=1',await hash(code))
 if(!credential)fail(401,'unauthorized')
 const token=randomToken(), now=Math.floor(Date.now()/1000), incoming=sessionToken(req)
 const batch=[env.DB.prepare('DELETE FROM owner_sessions WHERE owner_id=? AND expires_at<=?').bind(credential.id,now)]
 if(incoming){const sh=await hash(incoming);batch.push(env.DB.prepare('DELETE FROM owner_sessions WHERE session_hash=?').bind(sh),env.DB.prepare('DELETE FROM owner_device_sessions WHERE session_hash=?').bind(sh))}
 batch.push(env.DB.prepare('INSERT INTO owner_sessions(session_hash,owner_id,credential_hash,expires_at) VALUES(?,?,?,?)').bind(await hash(token),credential.id,credential.token_hash,now+TTL))
 await env.DB.batch(batch)
 return send({ok:true},200,{'Set-Cookie':cookie(token,TTL)})
}
export default {async fetch(req,env){
 try{
 const url=new URL(req.url)
 if(url.protocol!=='https:')return send({error:'https_required'},400)
 if(url.pathname==='/api/health'&&req.method==='GET')return send({ok:true,mode:'production'})
 if(!url.pathname.startsWith('/api/'))return env.ASSETS?env.ASSETS.fetch(req):new Response('Not found',{status:404})
 if(req.method==='POST')await checkWrite(req,url)
 else if(req.method!=='GET')return send({error:'method_not_allowed'},405)
 if(url.pathname==='/api/auth/device/invite'&&req.method==='POST')return await device.issue(req,env)
 if(url.pathname==='/api/auth/device/redeem'&&req.method==='POST')return await device.redeem(req,env)
 if(url.pathname==='/api/auth/device/resume'&&req.method==='POST')return await device.resume(req,env)
 if(url.pathname==='/api/auth/device/list'&&req.method==='GET')return await device.list(req,env)
 if(url.pathname==='/api/auth/device/revoke'&&req.method==='POST')return await device.revoke(req,env)
 if(url.pathname==='/api/auth/login'&&req.method==='POST')return login(req,env).catch(e=>send({error:e.code??'temporarily_unavailable'},e.status??503))
 if(url.pathname==='/api/auth/logout'&&req.method==='POST'){
 const token=sessionToken(req)
 if(token){const sh=await hash(token);await env.DB.batch([env.DB.prepare('DELETE FROM owner_sessions WHERE session_hash=?').bind(sh),env.DB.prepare('DELETE FROM owner_device_sessions WHERE session_hash=?').bind(sh)])}
 return send({ok:true},200,{'Set-Cookie':cookie('',0)})
 }
 if(url.pathname==='/api/auth/session'&&req.method==='GET'){await authenticate(req,env.DB);return send({ok:true})}
 if(url.pathname==='/api/d1/prepared-master/status'&&req.method==='GET'){const o=await authenticate(req,env.DB);return send(await preparedMasterStatus(env.DB,o,env.EXPECTED_MASTER_SHA))}
 if(url.pathname.startsWith('/api/d1/prepared-master/')&&req.method==='POST'){
 const o=await authenticate(req,env.DB),body=await read(req),path=url.pathname.slice('/api/d1/prepared-master/'.length)
 if(path==='start')return send(await beginPreparedMaster(env.DB,o,body,env.EXPECTED_MASTER_SHA))
 if(path==='chunk')return send(await copyPreparedMasterChunk(env.DB,o,body,env.EXPECTED_MASTER_SHA))
 if(path==='finish')return send(await finishPreparedMaster(env.DB,o,body,env.EXPECTED_MASTER_SHA))
 return send({error:'not_found'},404)
 }
 if(url.pathname==='/api/d1/master-status'&&req.method==='GET'){const o=await authenticate(req,env.DB);return send(await standaloneMasterStatus(env.DB,o))}
 if(url.pathname==='/api/d1/commit'&&req.method==='POST'){
 const o=await authenticate(req,env.DB),state=await first(env.DB,'SELECT state FROM standalone_master_imports WHERE outlet_id=? AND owner_id=?',o.outlet_id,o.id)
 if(state?.state!=='ready')return send({error:'master_import_required'},409)
 }
 if(url.pathname==='/api/d1/repo'||url.pathname==='/api/d1/commit'||url.pathname==='/api/health')return core.fetch(req,env)
 return send({error:'not_found'},404)
 }catch(e){return send({error:e.code??'temporarily_unavailable'},e.status??503)}
}}
