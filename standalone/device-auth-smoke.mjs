import {migrateLocal} from './test-migrations.mjs'
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {build} from 'esbuild'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const tmp=mkdtempSync(join(process.cwd(),'.device-auth-test-')),bundle=join(tmp,'worker.mjs')
await build({entryPoints:['standalone/worker.mjs'],outfile:bundle,bundle:true,platform:'browser',format:'esm',target:'es2022'})
const mf=new Miniflare(convertV4MiniflareOptions({name:'private-device-test',modules:true,scriptPath:bundle,compatibilityDate:'2026-09-29',d1Databases:{DB:'private-device-test'},ratelimits:{LOGIN_LIMIT:{namespace_id:'1901',simple:{limit:10,period:60}}},d1Persist:false,bindings:{EXPECTED_MASTER_SHA:'synthetic'}}))
const origin='https://local.test', hash=x=>createHash('sha256').update(x).digest('hex'), A='A'.repeat(43), B='B'.repeat(43)
const sec=()=>Math.floor(Date.now()/1000)
let checks=0
const ok=(x,label)=>{assert.ok(x,label);checks++;console.log('PASS',label)}
try{
 const db=await mf.getD1Database('DB');await migrateLocal(db)
 for(const [outlet,owner,code] of [['outlet-a','owner-a',A],['outlet-b','owner-b',B]])await db.batch([db.prepare('INSERT INTO outlets(id) VALUES(?)').bind(outlet),db.prepare('INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').bind(owner,outlet,hash(code))])
 const api=(path,{body,cookie,headers={}}={})=>mf.dispatchFetch(origin+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json','Origin':origin,'X-Sabana-Client':'standalone-v1'}),...(cookie?{Cookie:cookie}:{}),'CF-Connecting-IP':'192.0.2.1',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})})
 const post=(action,body,cookie,headers)=>api('/api/auth/device/'+action,{body,cookie,headers})
 const c=async code=>{const r=await api('/api/auth/login',{body:{code}});assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0]}
 const owner=await c(A),other=await c(B)
 ok((await api('/api/d1/repo')).status===401,'anonymous repo denied')
 ok((await post('invite',{})).status===401,'anonymous invitation issue denied')
 ok((await post('invite',{},owner,{'Origin':'https://other.test'})).status===403,'cross origin invite denied')
 ok((await post('invite',{},owner,{'X-Sabana-Client':''})).status===403,'missing CSRF header denied')
 const issue=await post('invite',{},owner);ok(issue.status===200&&issue.headers.get('cache-control')==='no-store','owner issue no store')
 const grant=await issue.json(),invite=grant.invite
 ok(/^[A-Za-z0-9_-]{43}$/.test(invite)&&grant.maxEnrollments===5&&Math.abs(grant.expiresAt-sec()-2592000)<5,'30-day and five-enrollment cap')
 const entry=await db.prepare('SELECT * FROM owner_device_invites WHERE owner_id=?').bind('owner-a').first()
 ok(entry.invite_hash===hash(invite)&&entry.credential_hash===hash(A)&&!JSON.stringify(entry).includes(invite),'hash-only invitation')
 ok((await post('redeem',{invite:'x'.repeat(43)})).status===401,'wrong invitation denied')
 ok((await post('redeem',{invite},null,{'Origin':'https://other.test'})).status===403,'cross origin redeem denied')
 const results=await Promise.all(Array.from({length:7},(_,i)=>post('redeem',{invite},null,{'CF-Connecting-IP':`192.0.2.${i+10}`})))
 const success=results.filter(r=>r.status===200)
 ok(success.length===5&&results.filter(r=>r.status===401).length===2,'atomic five out of seven concurrent enrollments')
 const cookies=success.map(r=>r.headers.get('set-cookie').split(';')[0])
 ok(new Set(cookies).size===5&&success.every(r=>r.headers.get('set-cookie').includes('Max-Age=2592000; Secure; HttpOnly; SameSite=Strict')),'unique persistent secure cookies')
 ok(await db.prepare('SELECT COUNT(*) n FROM owner_device_sessions WHERE owner_id=?').bind('owner-a').first('n')===5,'five device sessions')
 ok(await db.prepare('SELECT remaining FROM owner_device_invites WHERE invite_hash=?').bind(hash(invite)).first('remaining')===0,'invite decremented exactly')
 const repo=await api('/api/d1/repo',{cookie:cookies[0]});ok(repo.status===200&&(await repo.json()).outletId==='outlet-a','device is authenticated own outlet only')
 ok((await post('invite',{},cookies[0])).status===401,'device cannot issue APK')
 ok((await post('revoke',{all:true},cookies[0])).status===401,'device cannot revoke owner access')
 ok((await api('/api/auth/device/list',{cookie:cookies[0]})).status===401,'device cannot list devices')
 const list=await (await api('/api/auth/device/list',{cookie:owner})).json()
 ok(list.devices.length===5&&!JSON.stringify(list).includes('session_hash'),'owner sees only metadata')
 ok((await (await api('/api/auth/device/list',{cookie:other})).json()).devices.length===0,'other owner devices isolated')
 const resume=await post('resume',{},cookies[0]);ok(resume.status===200&&!resume.headers.get('set-cookie'),'recent device resumes without rotation')
 const oldHash=hash(cookies[0].split('=')[1]);await db.prepare('UPDATE owner_device_sessions SET expires_at=? WHERE session_hash=?').bind(sec()+60,oldHash).run()
 const refresh=await post('resume',{},cookies[0]);const refreshed=refresh.headers.get('set-cookie')?.split(';')[0]
 ok(refresh.status===200&&refreshed&&refreshed!==cookies[0],'near expiry rotates device session')
 ok((await api('/api/d1/repo',{cookie:cookies[0]})).status===401,'old cookie denied after rotation')
 ok((await api('/api/d1/repo',{cookie:refreshed})).status===200,'new cookie accepted')
 const newHash=hash(refreshed.split('=')[1]);await db.prepare('UPDATE owner_device_sessions SET expires_at=?,absolute_expires_at=? WHERE session_hash=?').bind(sec()+60,sec()+120,newHash).run()
 const absolute=await post('resume',{},refreshed),finalcookie=absolute.headers.get('set-cookie')?.split(';')[0]
 const maxage=Number(absolute.headers.get('set-cookie')?.match(/Max-Age=(\d+)/)?.[1])
 ok(absolute.status===200&&maxage<=120&&maxage>0,'absolute lifetime cap enforced')
 const deviceId=(await db.prepare('SELECT device_id FROM owner_device_sessions WHERE session_hash=?').bind(hash(finalcookie.split('=')[1])).first()).device_id
 const second=await (await post('invite',{},owner)).json()
 const enrolled=await post('redeem',{invite:second.invite});ok(enrolled.status===200,'new APK invite works')
 const secondCookie=enrolled.headers.get('set-cookie').split(';')[0]
 const secondId=await db.prepare('SELECT device_id FROM owner_device_sessions WHERE session_hash=?').bind(hash(secondCookie.split('=')[1])).first('device_id')
 ok((await post('revoke',{deviceId},other)).status===200&&(await api('/api/d1/repo',{cookie:finalcookie})).status===200,'other owner cannot revoke device')
 ok((await post('revoke',{deviceId:secondId},owner)).status===200&&(await api('/api/d1/repo',{cookie:secondCookie})).status===401,'owner revokes selected device')
 ok((await post('redeem',{invite:second.invite})).status===401,'revocation invalidates originating APK invite')
 ok((await api('/api/d1/repo',{cookie:finalcookie})).status===200,'other enrolled devices preserved')
 const third=await (await post('invite',{},owner)).json()
 await db.prepare('UPDATE owner_device_invites SET expires_at=0 WHERE invite_hash=?').bind(hash(third.invite)).run()
 ok((await post('redeem',{invite:third.invite})).status===401,'expired APK enrollment denied')
 const logout=await api('/api/auth/logout',{body:{},cookie:cookies[1]})
 ok(logout.status===200&&logout.headers.get('set-cookie').includes('Max-Age=0')&&(await api('/api/d1/repo',{cookie:cookies[1]})).status===401,'logout revokes device token')
 const pending=await (await post('invite',{},owner)).json()
 ok((await post('revoke',{all:true},owner)).status===200&&(await api('/api/d1/repo',{cookie:finalcookie})).status===401&&(await post('redeem',{invite:pending.invite})).status===401,'revoke all ends sessions and invitations')
 ok((await api('/api/d1/repo',{cookie:owner})).status===200,'ordinary owner still authorized')
 console.log(checks+' private APK auth checks passed')
}finally{await mf.dispose();rmSync(tmp,{recursive:true,force:true})}
