import {registerHooks} from 'node:module'
import {existsSync,readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
// Node 24 native type stripping; resolve repository TS extensionless imports.
registerHooks({resolve(specifier,context,nextResolve){
 if(specifier.startsWith('.')&&context.parentURL?.startsWith('file:')){
  const url=new URL(specifier,context.parentURL)
  if(existsSync(fileURLToPath(url)+'.ts'))return nextResolve(url.href+'.ts',context)
 }
 return nextResolve(specifier,context)
}})
const {openD1Driver}=await import('../src/lib/repo/d1-driver.ts')
const {initialOnlineStore}=await import('../src/lib/repo/snapshot.ts')
const {snapshotCartItems,cogsForTransactions}=await import('../src/domain/inventory.ts')
const mf=new Miniflare(convertV4MiniflareOptions({name:'sabana-staging-e2e',modules:['worker.mjs','validate.mjs','semantics.mjs'].map(file=>({type:'ESModule',path:new URL('./'+file,import.meta.url).pathname,contents:readFileSync(new URL('./'+file,import.meta.url),'utf8')})),modulesRoot:new URL('./',import.meta.url).pathname,compatibilityDate:'2026-09-29',d1Databases:{DB:'sabana-e2e'},d1Persist:false}))
try{
 const db=await mf.getD1Database('DB')
 const mig=readFileSync(new URL('./migrations/0001_staged_repo.sql',import.meta.url),'utf8');let pending=''
 for(const line of mig.split('\n')){if(!line.trim())continue;pending+=line+'\n';if(line.trim().endsWith(';')&&(!pending.startsWith('CREATE TRIGGER')||line.trim()==='END;'||line.startsWith('CREATE TRIGGER')&&line.trim().endsWith('END;'))){await db.prepare(pending).run();pending=''}}
 assert.equal(pending,'')
 const token='d'.repeat(43)
 await db.batch([db.prepare('INSERT INTO outlets(id) VALUES(?)').bind('fresh'),db.prepare('INSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').bind('owner','fresh',createHash('sha256').update(token).digest('hex'))])
 const durable=new Map();const outbox={read:async k=>durable.get(k),write:async(k,v)=>durable.set(k,structuredClone(v))}
 let loseResponse=false
 const fetcher=async(path,init)=>{const r=await mf.dispatchFetch('http://localhost'+path,init);if(loseResponse&&path.endsWith('/commit')){loseResponse=false;throw new Error('simulated lost acknowledgement')}return r}
 const opts={token,fetcher,outbox}
 const first=await openD1Driver(opts);assert.equal(first.initial,null)
 let s=initialOnlineStore(first.initial);assert.equal(s.menus.length,0);assert.equal(s.ingredients.length,0)
 const ayam={id:'ayam',name:'Ayam',category:'Protein',unit:'potong',costPerUnit:6500,purchaseUnit:'potong',purchasePrice:6500,usagePerPurchaseUnit:1,minStock:0}
 const menu={id:'menu1',name:'Ayam',category:'Paket',price:15000,emoji:'🍗',active:true,recipe:[{ingredientId:'ayam',qty:1}]}
 const shift={id:'shift1',openedAt:'2026-12-28T00:00:00Z',openingFloat:100000,status:'open'}
 s={...s,menus:[menu],ingredients:[ayam],categories:[{id:'paket',name:'Paket'}],ingredientCategories:[{id:'protein',name:'Protein'}],shifts:[shift],auditLog:[{id:'open1',createdAt:shift.openedAt,action:'shift_open',detail:'Buka shift'}]}
 await first.driver.save(s)
 const sale={id:'sale1',number:'POS-1',createdAt:'2026-12-28T01:00:00Z',orderType:'Takeaway',paymentMethod:'Cash',items:snapshotCartItems([{id:menu.id,name:menu.name,category:menu.category,price:menu.price,qty:1}],[menu],[ayam]),subtotal:15000,paidAmount:20000,change:5000,status:'completed',shiftId:shift.id}
 s={...s,transactions:[sale],auditLog:[...s.auditLog,{id:'audit1',createdAt:sale.createdAt,action:'sale',detail:'POS-1'}],nextTransactionNumber:2}
 // The worker commits, but the device loses HTTP response. A new driver
 // simulates process restart, replaying the same durable pending commit ID.
 loseResponse=true;await assert.rejects(first.driver.save(s),/lost acknowledgement/)
 assert.ok(durable.get('cloudflare-d1-outbox:fresh'))
 const reopened=await openD1Driver(opts)
 assert.equal(reopened.initial.transactions.length,1)
 assert.equal(reopened.initial.transactions[0].id,'sale1')
 assert.equal(cogsForTransactions(reopened.initial.transactions,[],[]),6500)
 assert.equal(reopened.initial.auditLog.length,2)
 assert.equal(durable.get('cloudflare-d1-outbox:fresh'),null)
 const rows=await db.prepare("SELECT count(*) n FROM commits").first();assert.equal(rows.n,2)
 console.log('PASS D1 application adapter end-to-end: empty outlet, master/shift save, cash snapshot+audit atomic, lost acknowledgement and process restart replay once, HPP persisted')
}finally{await mf.dispose()}
