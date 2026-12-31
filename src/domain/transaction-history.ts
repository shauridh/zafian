import type { PaymentMethod, Transaction, TransactionStatus } from './pos'
import { resolveDashboardPeriod, timestampMs, wibDateInputValue } from './owner-dashboard'

export type HistoryPeriod = 'all' | 'today' | '7d' | 'month' | 'custom'
export type HistoryFilters = { query: string; period: HistoryPeriod; start: string; end: string; payment: 'all' | PaymentMethod; status: 'all' | TransactionStatus }
export const emptyHistoryFilters: HistoryFilters = {query:'',period:'all',start:'',end:'',payment:'all',status:'all'}
const validDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&wibDateInputValue(new Date(value+'T00:00:00+07:00'))===value
export function historyDateError(filters: HistoryFilters): string {
  if(filters.period!=='custom')return ''
  if(!validDate(filters.start)||!validDate(filters.end))return 'Isi kedua tanggal.'
  return filters.start>filters.end?'Tanggal awal tidak boleh melebihi tanggal akhir.':''
}
export function historyFilterCount(filters: HistoryFilters): number {
  return Number(filters.period!=='all')+Number(filters.payment!=='all')+Number(filters.status!=='all')
}
/** Filtering is read-only. Periods use outlet WIB calendar days, not phone timezone. */
export function filterTransactions(transactions: readonly Transaction[], filters:HistoryFilters, now=new Date()): Transaction[] {
  if(historyDateError(filters))return []
  let range: {startDate:string;endDate:string}|null=null
  if(filters.period==='custom')range={startDate:filters.start,endDate:filters.end}
  else if(filters.period!=='all')range=resolveDashboardPeriod(filters.period,now)
  const query=filters.query.trim().toLocaleLowerCase('id-ID')
  return transactions.filter(tx=>{
    if(query&&!tx.number.toLocaleLowerCase('id-ID').includes(query))return false
    if(filters.payment!=='all'&&tx.paymentMethod!==filters.payment)return false
    if(filters.status!=='all'&&tx.status!==filters.status)return false
    if(range){const time=timestampMs(tx.createdAt);if(time===null)return false;const date=wibDateInputValue(new Date(time));if(!date||date<range.startDate||date>range.endDate)return false}
    return true
  }).sort((a,b)=>(timestampMs(b.createdAt)??0)-(timestampMs(a.createdAt)??0)||b.number.localeCompare(a.number,'id-ID',{numeric:true})||b.id.localeCompare(a.id))
}
export function historyWibTimestamp(iso:string):string {
  const date=new Date(iso)
  if(!Number.isFinite(date.getTime()))return 'Tanggal tidak valid'
  return new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Jakarta',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(date)
}
