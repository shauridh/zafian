// ONLY private ChatGPT Sites dispatch supplies this trusted stable ID. Never
// deploy this identity adapter directly as a standalone Cloudflare Worker.
import {createWorker,read} from './worker.mjs'
import {masterStatus,masterOwner,startMasterImport,importMasterChunk,finishMasterImport} from './master-import.mjs'
import {seedEmptyDemo,demoStatus} from './sites-demo-seed.mjs'
const hash=async x=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x)))].map(x=>x.toString(16).padStart(2,'0')).join('')
const reject=()=>Object.assign(new Error('unauthorized'),{status:401,code:'unauthorized'})
export async function siteOwner(request,db){
 const visitor=request.headers.get('oai-authenticated-user-id')
 if(!visitor||visitor.length>256)throw reject()
 const h=await hash('sabana-sites-v1:'+visitor),outlet='outlet-'+h,owner='owner-'+h
 const q=await db.prepare('SELECT id,outlet_id,active FROM owner_credentials WHERE id=?').bind(owner).first()
 if(q){if(q.active!==1||q.outlet_id!==outlet)throw reject();return q}
 // Race-safe, one empty outlet per trusted identity, never a default/demo seed.
 await db.batch([db.prepare('INSERT OR IGNORE INTO outlets(id) VALUES(?)').bind(outlet),db.prepare('INSERT OR IGNORE INTO owner_credentials(id,outlet_id,token_hash) VALUES(?,?,?)').bind(owner,outlet,await hash('sites-identity-only:'+h))])
 const r=await db.prepare('SELECT id,outlet_id,active FROM owner_credentials WHERE id=?').bind(owner).first()
 if(!r||r.active!==1||r.outlet_id!==outlet)throw reject()
 return r
}
const core=createWorker(async(req,db)=>{const base=await siteOwner(req,db);return req.headers.get('X-Sabana-Dataset')==='master'?masterOwner(db,base):base})
export function siteWorker(assets){return {async fetch(request,env){
 if(!request.headers.get('oai-authenticated-user-id'))return Response.json({error:'unauthorized'},{status:401,headers:{'Cache-Control':'no-store'}})
 // Only a signed-in, read-only outlet-open call can seed; authenticated writes
 // using the normal API never trigger demo mutation.
 const path=new URL(request.url).pathname
 const requestedDataset=request.headers.get('X-Sabana-Dataset')
 if(requestedDataset!==null&&!['demo','master'].includes(requestedDataset))return Response.json({error:'invalid_dataset'},{status:400,headers:{'Cache-Control':'no-store'}})
 const master=requestedDataset==='master'
 if(path==='/api/d1/master-status'||path.startsWith('/api/d1/master-import/')){
  try{const base=await siteOwner(request,env.DB);const result=path==='/api/d1/master-status'&&request.method==='GET'?await masterStatus(env.DB,base):request.method==='POST'&&path.endsWith('/start')?await startMasterImport(env.DB,base,await read(request)):request.method==='POST'&&path.endsWith('/chunk')?await importMasterChunk(env.DB,base,await read(request)):request.method==='POST'&&path.endsWith('/finish')?await finishMasterImport(env.DB,base,await read(request)):null;return Response.json(result??{error:'not_found'},{status:result?200:404,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})}catch(e){return Response.json({error:e.code??'master_import_unavailable'},{status:e.status??503,headers:{'Cache-Control':'no-store'}})}
 }
 if(master&&(path==='/api/d1/demo-status'||path==='/api/d1/demo-seed'))return Response.json({error:'master_no_demo_seed'},{status:409,headers:{'Cache-Control':'no-store'}})
 if((request.method==='GET'&&path==='/api/d1/demo-status')||(request.method==='POST'&&path==='/api/d1/demo-seed')){
   try{
    const owner=await siteOwner(request,env.DB)
    const result=path.endsWith('/demo-seed')?await seedEmptyDemo(env.DB,owner,{allowSetup:true}):await demoStatus(env.DB,owner)
    return Response.json(result,{headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
   }catch(e){return Response.json({error:e.code??'demo_seed_unavailable',version:'demo-seed-v2'},{status:e.status??503,headers:{'Cache-Control':'no-store'}})}
 }
 if(!master&&request.method==='GET'&&path==='/api/d1/repo'){
   try {const owner=await siteOwner(request,env.DB);await seedEmptyDemo(env.DB,owner)}
   catch(e){return Response.json({error:e.code??'demo_seed_unavailable'},{status:e.status??503,headers:{'Cache-Control':'no-store'}})}
 }
 return core.fetch(request,{DB:env.DB,ASSETS:{fetch:req=>assets(req)}})
}}}
