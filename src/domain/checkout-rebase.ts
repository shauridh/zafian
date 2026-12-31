import type { AuditEntry, PosStore, Transaction } from './pos'
import { snapshotCartItems } from './inventory'

/** Only an explicitly rejected (not ambiguous) checkout may be rebased. Never
 * re-quote an already tendered sale, move it to another shift or alter its ID. */
export function rebaseCheckout(fresh: PosStore, sale: Transaction, audit: AuditEntry, _master: boolean, _production: boolean): { next: PosStore; receipt: Transaction } {
  if (fresh.transactions.some(tx => tx.id === sale.id) || fresh.auditLog.some(a => a.id === audit.id))
    throw new Error('Referensi pesanan sudah ditemukan. Periksa riwayat; jangan terima pembayaran ulang.')
  if (!fresh.shifts.some(s => s.id === sale.shiftId && s.status === 'open'))
    throw new Error('Shift pesanan sudah ditutup. Hubungi pemilik untuk rekonsiliasi pembayaran.')
  if (sale.items.some(i => !fresh.menus.some(m => m.id === i.id && m.active && m.price === i.price && m.name === i.name)))
    throw new Error('Menu atau harga berubah. Jangan ubah nominal yang sudah dibayar; hubungi pemilik.')
  const updated=snapshotCartItems(sale.items,fresh.menus,fresh.ingredients)
  // The sale-time recipe and unit cost are fixed at confirmation; refuse drift.
  if (updated.some((item,i)=>JSON.stringify(item.recipeSnapshot)!==JSON.stringify(sale.items[i].recipeSnapshot)))
    throw new Error('Resep atau HPP berubah. Hubungi pemilik untuk rekonsiliasi pembayaran.')
  const receipt={...sale,number:'POS-'+fresh.nextTransactionNumber}
  return {receipt,next:{...fresh,transactions:[...fresh.transactions,receipt],nextTransactionNumber:fresh.nextTransactionNumber+1,
    auditLog:[...fresh.auditLog,{...audit,detail:audit.detail.replace(sale.number,receipt.number)}]}}
}
