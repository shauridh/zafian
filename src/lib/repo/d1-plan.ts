import type { PosStore } from '../../domain/pos'
import type { RepoGateway, Row, TableName } from './gateway'
import { saveStore, loadStore } from './snapshot'

export type D1Operation = {type:'upsert'; table:TableName; row:Row} | {type:'remove'; table:TableName; id:string}
export type D1Snapshot = {outletId:string; revision:number; rows:{table:TableName;row:Row}[]}

/** Reuse the existing Supabase row diff, but capture all effects before commit. */
export async function planD1Commit(outletId:string,next:PosStore,previous:PosStore|null,now:string):Promise<D1Operation[]> {
 const operations:D1Operation[]=[]
 const capture:RepoGateway={
  async list(){throw new Error('write-only plan')},
  async upsert(table,rows){operations.push(...rows.map(row=>({type:'upsert' as const,table,row})))},
  async remove(table,outlet,ids){if(outlet!==outletId)throw new Error('outlet mismatch');operations.push(...ids.map(id=>({type:'remove' as const,table,id})))},
 }
 await saveStore(capture,outletId,next,previous,now)
 return operations
}

/** Decode staged D1 row export using the same legacy mapping as Supabase. */
export async function decodeD1Snapshot(s:D1Snapshot):Promise<PosStore|null> {
 const readOnly:RepoGateway={
  async list(table,outlet){if(outlet!==s.outletId)throw new Error('outlet mismatch');return s.rows.filter(r=>r.table===table).map(r=>r.row)},
  async upsert(){throw new Error('read-only snapshot')},
  async remove(){throw new Error('read-only snapshot')},
 }
 return loadStore(readOnly,s.outletId)
}
