import type { PosStore } from '../../domain/pos'
import type { OnlineDriver } from '../online'
import { readJson, writeJson } from '../storage'
import { initialOnlineStore } from './snapshot'
import { decodeD1Snapshot, planD1Commit, type D1Operation, type D1Snapshot } from './d1-plan'

type D1Commit = {requestId:string; expectedRevision:number; operations:D1Operation[]}
type Outbox = { read(key:string):Promise<Pending|null|undefined>; write(key:string,value:Pending|null):Promise<void> }
type D1Options = {token?:string; sitesIdentity?:boolean; standaloneSession?:boolean; dataset?:'demo'|'master'; fetcher?:typeof fetch; baseUrl?:string; outbox?:Outbox }
type Pending = { signature:string; commit:D1Commit; store:PosStore }
const definitivelyRejected=(error:unknown)=>typeof error==='object'&&error!==null&&[400,403,409,413,415,422].includes(Number((error as {status?:number}).status))

/**
 * Preview adapter for future opt-in onboarding. No auto switch from Supabase.
 * Keeps owner token in closure only. Retries exact uncertain commit, blocks a
 * different write until resolved; refresh never rebases an unconfirmed write.
 */
export async function openD1Driver(options:D1Options):Promise<{initial:PosStore|null;outletId:string;driver:OnlineDriver}> {
  if (!options.sitesIdentity && !options.standaloneSession && !/^[A-Za-z0-9_-]{43}$/.test(options.token??'')) throw new Error('Kredensial pemilik tidak valid.')
  const fetcher=options.fetcher??fetch
  const base=options.baseUrl??''
  async function request<T>(path:string,body?:unknown):Promise<T> {
    const res=await fetcher(base+path,{method:body===undefined?'GET':'POST',headers:{...(options.sitesIdentity?(options.dataset==='master'?{'X-Sabana-Dataset':'master'}:{}):options.standaloneSession?{'X-Sabana-Client':'standalone-v1'}:{Authorization:'Bearer '+options.token}),'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store',credentials:'same-origin'})
    const data=await res.json() as {error?:string}
    if(!res.ok)throw Object.assign(new Error(res.status===409?'Konflik data outlet ('+(data.error??'versi')+'). Jangan terima pembayaran lagi; muat ulang dan periksa riwayat.':(data.error??'Penyimpanan cloud gagal.')),{status:res.status,code:data.error})
    return data as T
  }
  let snapshot=await request<D1Snapshot>('/api/d1/repo')
  const key='cloudflare-d1-outbox:'+snapshot.outletId
  const outbox=options.outbox??{read:(k:string)=>readJson<Pending|null>(k),write:(k:string,v:Pending|null)=>writeJson(k,v)}
  const saved=await outbox.read(key)
  if(saved){
    if(!saved.commit || typeof saved.commit.requestId!=='string' || !Array.isArray(saved.commit.operations))throw new Error('Antrean tersimpan rusak. Jangan hapus; hubungi pemilik.')
    try { await request('/api/d1/commit',saved.commit) } // resolve uncertain prior attempt before UI opens
    catch(error){if(!definitivelyRejected(error))throw error;await outbox.write(key+':rejected',saved)}
    await outbox.write(key,null)
    snapshot=await request<D1Snapshot>('/api/d1/repo')
  }
  const initial=await decodeD1Snapshot(snapshot)
  let revision=snapshot.revision, previous=initial, pending:Pending|null=null, running=Promise.resolve()
  let writes=0, refreshing=false
  const driver:OnlineDriver={
    save(store){
      const run=async()=>{
        const signature=JSON.stringify(store)
        if(pending && pending.signature!==signature) throw new Error('Selesaikan penyimpanan yang tertunda sebelum perubahan lain.')
        if(!pending){
          const operations=await planD1Commit(snapshot.outletId,store,previous,new Date().toISOString())
          if(!operations.length)return
          const attempt={signature,store,commit:{requestId:crypto.randomUUID(),expectedRevision:revision,operations}}
          await outbox.write(key,attempt) // durable before any cloud mutation
          pending=attempt
        }
        const sent=pending
        let result:{revision:number;replayed:boolean}
        try {result=await request('/api/d1/commit',sent.commit)}
        catch(error){
          if(definitivelyRejected(error)){await outbox.write(key+':rejected',sent);await outbox.write(key,null);pending=null}
          throw error
        }
        await outbox.write(key,null)
        revision=result.revision;previous=sent.store;pending=null
      }
      writes++
      running=running.catch(()=>undefined).then(run).finally(()=>{writes--})
      return running
    },
    flush(){return running},
    async refresh(accept){
      if(writes||pending||refreshing)return 'deferred'
      refreshing=true
      const startRevision=revision
      try{
        const fresh=await request<D1Snapshot|{outletId:string;revision:number;unchanged:true}>('/api/d1/repo?since='+startRevision)
        if(fresh.outletId!==snapshot.outletId||!Number.isSafeInteger(fresh.revision)||fresh.revision<startRevision)throw new Error('Versi data cloud tidak valid.')
        // A local edit or save may have started while the network was pending.
        if(writes||pending||revision!==startRevision)return 'deferred'
        if(fresh.revision===startRevision)return 'current'
        if(!('rows' in fresh))throw new Error('Snapshot cloud belum lengkap.')
        const decoded=await decodeD1Snapshot(fresh)
        if(writes||pending||revision!==startRevision)return 'deferred'
        const next=initialOnlineStore(decoded)
        if(!accept(next))return 'deferred'
        revision=fresh.revision;previous=decoded;snapshot=fresh
        return 'updated'
      }finally{refreshing=false}
    }
  }
  return {initial,outletId:snapshot.outletId,driver}
}
