import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const mf=new Miniflare(convertV4MiniflareOptions({name:'sabana-staging-test',modules:['worker.mjs','validate.mjs','semantics.mjs'].map(file=>({type:'ESModule',path:new URL('./'+file,import.meta.url).pathname,contents:readFileSync(new URL('./'+file,import.meta.url),'utf8')})),modulesRoot:new URL('./',import.meta.url).pathname,compatibilityDate:'2026-09-29',d1Databases:{DB:'sabana-testing'},d1Persist:false}))
try{
 const db=await mf.getD1Database('DB')
 const migration=readFileSync(new URL('./migrations/0001_staged_repo.sql',import.meta.url),'utf8')
 const pieces=[];let pending=''
 for(const line of migration.split('\n')){if(!line.trim())continue;pending+=line+'\n';if(line.trim().endsWith(';')&&(!pending.startsWith('CREATE TRIGGER')||(line.trim()==='END;'||line.startsWith('CREATE TRIGGER')&&line.trim().endsWith('END;')))){pieces.push(pending);pending=''}}
 assert.equal(pending,'')
 for(const s of pieces)await db.prepare(s).run()
 const token='c'.repeat(43), hash=createHash('sha256').update(token).digest('hex')
 await db.batch([db.prepare('INSERT INTO outlets(id) VALUES(?)').bind('fresh'),db.prepare('INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').bind('owner','fresh',hash)])
 const call=async(path,body,authenticated=true)=>{const r=await mf.dispatchFetch('http://localhost/api/d1/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(authenticated?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,...await r.json()}}
 assert.deepEqual(await call('repo'),{status:200,outletId:'fresh',revision:0,rows:[]})
 assert.equal((await call('repo',undefined,false)).status,401)
 const c={requestId:'fixture',expectedRevision:0,operations:[{type:'upsert',table:'menu_categories',row:{outlet_id:'fresh',id:'paket',name:'Paket'}},{type:'upsert',table:'menu_items',row:{outlet_id:'fresh',id:'menu1',name:'Menu',category:'Paket',price:1000,emoji:'🍗',active:true,image_url:null,recipe:[]}}]}
 assert.deepEqual(await call('commit',c),{status:200,revision:1,replayed:false})
 assert.deepEqual(await call('commit',c),{status:200,revision:1,replayed:true})
 assert.equal((await call('commit',{...c,requestId:'stale'})).status,409)
 assert.equal((await call('repo')).rows.length,2)
 console.log('PASS actual local Miniflare/workerd D1: migration/auth/empty/atomic commit/replay/conflict')
}finally{await mf.dispose()}
