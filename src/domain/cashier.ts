import type { Menu } from './catalog'
import type { Transaction } from './pos'

const MAX_RUPIAH = 100_000_000_000
export const isSaleRupiah = (value: number): boolean => Number.isSafeInteger(value) && value >= 0 && value <= MAX_RUPIAH
const rupiah = isSaleRupiah

/** The current schema records no discounts: line totals must agree with the recorded subtotal. */
export function hasConsistentSaleLines(sale: Transaction): boolean {
  return rupiah(sale.subtotal) && sale.subtotal > 0 && Array.isArray(sale.items) && sale.items.length > 0
    && sale.items.every(item => rupiah(item.price) && Number.isSafeInteger(item.qty) && item.qty > 0 && rupiah(item.price * item.qty))
    && sale.items.reduce((sum, item) => sum + item.price * item.qty, 0) === sale.subtotal
}

/** Received amount as recorded, not bank verification. Null means malformed tender. */
export function recordedTenderAmount(sale: Transaction): number | null {
  if (!rupiah(sale.subtotal) || !rupiah(sale.paidAmount) || !rupiah(sale.change)) return null
  if (sale.paymentMethod === 'Cash') {
    const received = sale.paidAmount - sale.change
    return received >= 0 && received <= sale.subtotal ? received : null
  }
  if (sale.paymentMethod === 'QRIS') return sale.change === 0 && sale.paidAmount <= sale.subtotal ? sale.paidAmount : null
  if (sale.paymentMethod === 'Unpaid') return sale.paidAmount === 0 && sale.change === 0 ? 0 : null
  return null
}

/** Recorded full tender and internally consistent sale; caller decides QRIS evidence requirements. */
export function isFullyReceivedSale(sale: Transaction): boolean {
  return sale.status === 'completed' && (sale.paymentMethod === 'Cash' || sale.paymentMethod === 'QRIS')
    && hasConsistentSaleLines(sale) && recordedTenderAmount(sale) === sale.subtotal
}

/**
 * Rank currently active products by units from recorded, fully received sales.
 * A completed status alone is insufficient: delivery 'Unpaid', cancelled,
 * refunded, partial deposits and malformed tender/item totals are excluded.
 * Older transactions whose separate pre-order settlement isn't reflected in
 * their received amount are conservatively excluded, not inferred as paid.
 */
export function topPaidMenuIds(
  transactions: Transaction[],
  activeMenus: Pick<Menu, 'id' | 'active'>[],
  limit = 4,
): string[] {
  const active = new Set(activeMenus.filter(menu => menu.active === true).map(menu => menu.id))
  const totals = new Map<string, number>()
  for (const sale of transactions) {
    if (!isFullyReceivedSale(sale)) continue
    for (const item of sale.items) {
      if (active.has(item.id)) totals.set(item.id, Math.min(Number.MAX_SAFE_INTEGER, (totals.get(item.id) ?? 0) + item.qty))
    }
  }
  return [...totals]
    .sort(([left, lQty], [right, rQty]) => rQty - lQty || (left < right ? -1 : left > right ? 1 : 0))
    .slice(0, Number.isSafeInteger(limit) ? Math.max(0, Math.min(limit, 12)) : 4)
    .map(([id]) => id)
}

/**
 * Exact amount first, then up to three distinct, safely representable amounts
 * above the bill. Prefer close rounded amounts, retaining the next available
 * single-note denomination when one exists. No zero, short or duplicate preset.
 */
export function cashQuickAmounts(total: number): number[] {
  if (!rupiah(total) || total <= 0) return []
  const notes = [1_000, 2_000, 5_000, 10_000, 20_000, 50_000, 100_000]
  const steps = [...(total < 10_000 ? [1_000] : []), 5_000, 10_000, 20_000, 50_000, 100_000]
  const candidates = [...new Set([
    ...notes,
    ...steps.map(step => (Math.floor(total / step) + 1) * step),
  ])].filter(value => rupiah(value) && value > total).sort((a, b) => a - b)
  const higher = candidates.slice(0, 3)
  const nextNote = notes.find(note => note > total)
  if (nextNote !== undefined && !higher.includes(nextNote)) {
    higher.pop()
    higher.push(nextNote)
    higher.sort((a, b) => a - b)
  }
  return [total, ...higher]
}
