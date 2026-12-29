import type { PosStore, AuditEntry } from '../domain/pos'
import type { StockMovement } from '../domain/inventory'
import { createId } from './id'
import { OPENING_STOCK_PREFIX } from './master-stock-ui'

/** Master staging ONLY: a test quantity is not a count of physical goods.
 * Existing opening counts (including zero), or any stock history, are never
 * replaced. The owner-scoped Worker independently enforces one opening per
 * ingredient. A confirmation must commit this whole immutable plan at once.
 */
export function bulkTestOpeningSummary(store:PosStore):{eligible:number;skipped:number}{
 const history=new Set(store.stockMovements.map(x=>x.ingredientId))
 const eligible=store.ingredients.filter(x=>!history.has(x.id)).length
 return {eligible,skipped:store.ingredients.length-eligible}
}
export function planBulkTestOpening(
 store:PosStore,quantities:Record<string,string|number>,makeId:()=>string=createId,now:string=new Date().toISOString(),
):{next:PosStore;added:number;skipped:number;skippedExisting:number;skippedBlank:number}{
 if(!Number.isFinite(Date.parse(now)))throw new Error('Waktu saldo awal tidak valid.')
 const ids=new Set(store.ingredients.map(x=>x.id))
 if(ids.size!==store.ingredients.length||Object.keys(quantities).some(key=>!ids.has(key)))throw new Error('Daftar bahan berubah. Muat ulang sebelum mencatat saldo awal.')
 const history=new Set(store.stockMovements.map(x=>x.ingredientId))
 let skippedExisting=0,skippedBlank=0
 const planned:{ingredient:PosStore['ingredients'][number];qty:number}[]=[]
 for(const ingredient of store.ingredients){
  if(history.has(ingredient.id)){skippedExisting++;continue}
  const value=Object.hasOwn(quantities,ingredient.id)?quantities[ingredient.id]:undefined
  if(value===undefined||typeof value==='string'&&value.trim()===''){skippedBlank++;continue}
  if(typeof value==='string'&&!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))throw new Error('Jumlah uji tidak valid untuk '+ingredient.name+'.')
  const qty=typeof value==='number'?value:Number(value)
  if(!Number.isFinite(qty)||qty<0||qty>1_000_000_000)throw new Error('Jumlah uji harus antara 0 dan 1 miliar satuan pakai: '+ingredient.name+'.')
  planned.push({ingredient,qty})
 }
 const skipped=skippedExisting+skippedBlank
 if(!planned.length)return {next:store,added:0,skipped,skippedExisting,skippedBlank}
 const used=new Set([...store.stockMovements.map(x=>x.id),...store.auditLog.map(x=>x.id)])
 const uniqueId=()=>{const id=makeId();if(!id||used.has(id))throw new Error('Identitas pencatatan ganda. Coba lagi.');used.add(id);return id}
 const movements:StockMovement[]=[],audit:AuditEntry[]=[]
 for(const {ingredient,qty} of planned){
  const note=OPENING_STOCK_PREFIX+'UJI STAGING — '+qty+' '+ingredient.unit+'; bukan stok fisik'
  movements.push({id:uniqueId(),createdAt:now,ingredientId:ingredient.id,type:'adjustment',qty,totalCost:0,note})
  audit.push({id:uniqueId(),createdAt:now,action:'adjustment',detail:'Saldo awal UJI STAGING '+ingredient.name+': '+qty+' '+ingredient.unit+'; bukan hitung fisik'})
 }
 return {next:{...store,stockMovements:[...store.stockMovements,...movements],auditLog:[...store.auditLog,...audit]},added:planned.length,skipped,skippedExisting,skippedBlank}
}
