import { percentDelta, type CategoryRow, type ChannelRow, type HourPoint, type PaymentSlice, type PeriodRange, type SummaryPeriod, type TrendPoint } from './analytics'
import { hasConsistentSaleLines, isFullyReceivedSale, recordedTenderAmount } from './cashier'
import { readRecipeSnapshot, stockLevel, usageFromTransactions } from './inventory'
import { expectedCashForShift, type PosStore, type Shift, type Transaction } from './pos'

const DAY_MS = 86_400_000
const TIME_ZONE = 'Asia/Jakarta'
const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
const hourParts = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', hourCycle: 'h23' })
const short = new Intl.DateTimeFormat('id-ID', { timeZone: TIME_ZONE, day: 'numeric', month: 'short', year: 'numeric' })
const compact = new Intl.DateTimeFormat('id-ID', { timeZone: TIME_ZONE, day: 'numeric', month: 'short' })
const moneyNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER

/** Use the outlet's WIB date, independent of browser/server timezone. */
export function wibDateInputValue(date: Date): string {
  if (!Number.isFinite(date.getTime())) return ''
  const parts = dateParts.formatToParts(date)
  const part = (type: 'year' | 'month' | 'day') => parts.find(entry => entry.type === type)?.value ?? ''
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`
}

function parseWibDate(value: string | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00+07:00`)
  return wibDateInputValue(date) === value ? date : null
}
function wibStart(date: Date): Date {
  const parsed = parseWibDate(wibDateInputValue(date))
  if (!parsed) throw new RangeError('Tanggal periode WIB tidak valid.')
  return parsed
}
function addDays(date: Date, days: number): Date { return new Date(date.getTime() + days * DAY_MS) }

export type DashboardRange = PeriodRange & { startDate: string; endDate: string; timeZone: 'Asia/Jakarta' }

function withRange(preset: SummaryPeriod, first: Date, last: Date): DashboardRange {
  const start = wibStart(first)
  const lastStart = wibStart(last)
  const end = new Date(lastStart.getTime() + DAY_MS - 1)
  const startDate = wibDateInputValue(start), endDate = wibDateInputValue(end)
  const label = startDate === endDate ? short.format(start) : `${compact.format(start)} – ${short.format(end)}`
  return { preset, start, end, startDate, endDate, label, days: Math.round((end.getTime() - start.getTime() + 1) / DAY_MS), timeZone: TIME_ZONE }
}

/** Presets are inclusive WIB calendar days; invalid custom values resolve explicitly to 7d. */
export function resolveDashboardPeriod(preset: SummaryPeriod, now = new Date(), customStart?: string, customEnd?: string): DashboardRange {
  const today = wibStart(now)
  if (preset === 'today') return withRange('today', today, today)
  if (preset === '7d') return withRange('7d', addDays(today, -6), today)
  if (preset === '30d') return withRange('30d', addDays(today, -29), today)
  if (preset === 'month') {
    const first = parseWibDate(wibDateInputValue(today).slice(0, 7) + '-01')!
    return withRange('month', first, today)
  }
  const first = parseWibDate(customStart), last = parseWibDate(customEnd)
  if (!first || !last) return withRange('7d', addDays(today, -6), today)
  return first.getTime() <= last.getTime() ? withRange('custom', first, last) : withRange('custom', last, first)
}

function preceding(range: DashboardRange): DashboardRange {
  return withRange(range.preset, addDays(range.start, -range.days), addDays(range.start, -1))
}
export function timestampMs(iso: string | undefined): number | null {
  // Persisted timestamps include an explicit offset. Reject normalized invalid dates
  // and ambiguous local strings rather than attributing them to the wrong period.
  if (typeof iso !== 'string') return null
  const match = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:[Zz]|[+-]\d{2}:\d{2})$/.exec(iso)
  if (!match) return null
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const maxDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (month < 1 || month > 12 || day < 1 || day > maxDays[month - 1] || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59) return null
  const time = Date.parse(iso)
  return Number.isFinite(time) ? time : null
}
function inRange(iso: string | undefined, range: DashboardRange): boolean {
  const time = timestampMs(iso)
  return time !== null && time >= range.start.getTime() && time <= range.end.getTime()
}
function hourOf(iso: string): number {
  return Number(hourParts.formatToParts(new Date(iso)).find(part => part.type === 'hour')?.value)
}

/** Current confirmed manual QRIS checkout writes this explicit marker. No real-bank claim. */
function hasManualQrisEvidence(sale: Transaction): boolean {
  return typeof sale.note === 'string' && (
    sale.note === 'QRIS dikonfirmasi manual'
    || sale.note === 'QRIS dikonfirmasi manual • DATA DUMMY — bukan transaksi nyata'
    || /^QRIS dikonfirmasi manual; Ref: [\s\S]{1,100}$/.test(sale.note)
  )
}

type SaleScope = {
  paid: Transaction[]
  unpaidCount: number
  unpaidOutstanding: number
  unconfirmedQrisCount: number
  unconfirmedQrisAmount: number
  invalidCount: number
  voidCount: number
  refundCount: number
}
function scopeSales(transactions: Transaction[], range: DashboardRange): SaleScope {
  const result: SaleScope = { paid: [], unpaidCount: 0, unpaidOutstanding: 0, unconfirmedQrisCount: 0, unconfirmedQrisAmount: 0, invalidCount: 0, voidCount: 0, refundCount: 0 }
  for (const sale of transactions) {
    if (!inRange(sale.createdAt, range)) continue
    if (sale.status === 'cancelled') { result.voidCount++; continue }
    if (sale.status === 'refunded') { result.refundCount++; continue }
    const received = recordedTenderAmount(sale)
    if (sale.status !== 'completed' || !hasConsistentSaleLines(sale) || received === null) { result.invalidCount++; continue }
    if (!isFullyReceivedSale(sale)) {
      result.unpaidCount++
      result.unpaidOutstanding += sale.subtotal - received
      continue
    }
    if (sale.paymentMethod === 'QRIS' && !hasManualQrisEvidence(sale)) {
      result.unconfirmedQrisCount++
      result.unconfirmedQrisAmount += sale.subtotal
      continue
    }
    result.paid.push(sale)
  }
  return result
}

function historicalHpp(transactions: Transaction[]) {
  let knownHpp = 0, hppMissingCount = 0, hppMissingItemCount = 0
  for (const sale of transactions) {
    let missing = false
    for (const item of sale.items) {
      const snapshot = readRecipeSnapshot(item.recipeSnapshot)
      // Food menu without BOM has no evidence of zero real production cost.
      // v5 has no explicit zero-cost/non-food marker for an empty recipe.
      if (snapshot === undefined || snapshot.length === 0) { missing = true; hppMissingItemCount++; continue }
      const cost = snapshot.reduce((sum, line) => sum + line.qty * line.unitCost, 0) * item.qty
      if (!moneyNumber(cost) || !moneyNumber(knownHpp + cost)) { missing = true; hppMissingItemCount++; continue }
      knownHpp += cost
    }
    if (missing) hppMissingCount++
  }
  return { knownHpp, hppMissingCount, hppMissingItemCount, hppComplete: hppMissingCount === 0, hpp: hppMissingCount ? null : knownHpp }
}

function recordedExpenses(store: PosStore, range: DashboardRange) {
  const entries = store.expenses.filter(entry => inRange(entry.createdAt, range))
  let knownExpenses = 0, expenseMissingCount = 0
  for (const entry of entries) {
    if (!moneyNumber(entry.amount) || !moneyNumber(knownExpenses + entry.amount)) { expenseMissingCount++; continue }
    knownExpenses += entry.amount
  }
  return { knownExpenses, expenseCount: entries.length, expenseMissingCount, expenses: expenseMissingCount ? null : knownExpenses }
}
function recordedInventoryAdjustment(store: PosStore, range: DashboardRange) {
  let knownInventoryAdjustment = 0, inventoryAdjustmentMissingCount = 0
  for (const movement of store.stockMovements) {
    if (movement.type !== 'opname' || movement.qty === 0 || !inRange(movement.createdAt, range)) continue
    if (!Number.isFinite(movement.qty) || !moneyNumber(movement.unitCost) || !moneyNumber(Math.abs(movement.qty) * movement.unitCost)) {
      inventoryAdjustmentMissingCount++; continue
    }
    // A shortage increases expense; a surplus reduces it. Cost comes only from opname snapshot.
    knownInventoryAdjustment -= movement.qty * movement.unitCost
  }
  return { knownInventoryAdjustment, inventoryAdjustmentMissingCount, inventoryAdjustment: inventoryAdjustmentMissingCount ? null : knownInventoryAdjustment }
}

function validShiftExpected(store: PosStore, shift: Shift): number | null {
  if (!moneyNumber(shift.openingFloat)) return null
  for (const sale of store.transactions) {
    if (sale.shiftId !== shift.id || sale.status !== 'completed' || sale.paymentMethod !== 'Cash') continue
    if (recordedTenderAmount(sale) === null) return null
  }
  for (const move of store.cashMovements) {
    if (move.shiftId !== shift.id) continue
    if (!moneyNumber(move.amount) || (move.type !== 'in' && move.type !== 'out')) return null
  }
  const expected = expectedCashForShift(store, shift)
  return moneyNumber(expected) ? expected : null
}

function closedCashVariance(store: PosStore, range: DashboardRange) {
  const closed = store.shifts.filter(shift => shift.status === 'closed' && inRange(shift.closedAt, range))
  let countedCount = 0, knownDifference = 0, shortage = 0, surplus = 0
  for (const shift of closed) {
    const expected = validShiftExpected(store, shift)
    if (!moneyNumber(shift.actualCash) || expected === null) continue
    const difference = shift.actualCash - expected
    if (!Number.isFinite(difference) || Math.abs(knownDifference + difference) > Number.MAX_SAFE_INTEGER) continue
    countedCount++
    knownDifference += difference
    if (difference < 0) shortage -= difference
    else surplus += difference
  }
  const missingCount = closed.length - countedCount
  return {
    closedCount: closed.length, countedCount, missingCount, knownDifference, shortage, surplus,
    // No counted shift is not a measured zero; partial coverage is reported separately.
    difference: countedCount > 0 && missingCount === 0 ? knownDifference : null,
  }
}

function currentLowStock(store: PosStore) {
  // Stock is current system estimate, not a period-end stock reconstruction.
  // Inventory includes all completed fulfilments incl unpaid, matching the existing stock domain.
  // Existing inventory intentionally estimates legacy usage via the current recipe.
  // Normalize malformed history to that same legacy fallback, then disclose coverage.
  let stockLegacyUsageCount = 0, stockUnresolvedUsageCount = 0
  const stockTransactions = store.transactions.map(sale => {
    if (sale.status !== 'completed') return sale
    let legacy = false, unresolved = false
    const items = sale.items.map(item => {
      const snapshot = readRecipeSnapshot(item.recipeSnapshot)
      if (snapshot !== undefined) {
        if (snapshot.length === 0) unresolved = true
        // Do not retroactively substitute a later BOM for an explicitly empty one.
        return item
      }
      legacy = true
      const menu = store.menus.find(menu => menu.id === item.id)
      if (!menu || menu.recipe.length === 0 || menu.recipe.some(line => !Number.isFinite(line.qty) || line.qty <= 0 || !store.ingredients.some(ingredient => ingredient.id === line.ingredientId))) unresolved = true
      return { ...item, recipeSnapshot: undefined }
    })
    if (legacy) stockLegacyUsageCount++
    if (unresolved) stockUnresolvedUsageCount++
    return { ...sale, items }
  })
  const usage = usageFromTransactions(stockTransactions, store.menus)
  const rows = store.ingredients.map(ingredient => ({
    ingredientId: ingredient.id, name: ingredient.name, unit: ingredient.unit,
    stock: stockLevel(ingredient.id, store.stockMovements, usage), minStock: ingredient.minStock,
  }))
  const valid = rows.filter(row => Number.isFinite(row.stock) && moneyNumber(row.minStock))
  const lowStock = valid.filter(row => row.stock < row.minStock)
  return { lowStock, stockLegacyUsageCount, stockUnresolvedUsageCount, stockInvalidCount: rows.length - valid.length }
}

function paidCharts(transactions: Transaction[], range: DashboardRange, revenue: number) {
  const hours: HourPoint[] = Array.from({ length: 24 }, (_, hour) => ({ hour, label: `${String(hour).padStart(2, '0')}:00`, revenue: 0, transactions: 0 }))
  // Longer selections stay lossless but bounded for small Android screens.
  const step = range.days <= 45 ? 1 : Math.max(7, Math.ceil(range.days / 60))
  const trend: TrendPoint[] = range.days === 1
    ? hours.map(hour => ({ key: `h-${hour.hour}`, label: hour.label, detail: hour.label, revenue: 0, transactions: 0 }))
    : Array.from({ length: Math.ceil(range.days / step) }, (_, index) => {
      const date = addDays(range.start, index * step)
      const last = addDays(range.start, Math.min(range.days - 1, (index + 1) * step - 1))
      return { key: `${step === 1 ? 'd' : 'w'}-${wibDateInputValue(date)}`, label: compact.format(date),
        detail: step === 1 ? short.format(date) : `${compact.format(date)} – ${short.format(last)}`, revenue: 0, transactions: 0 }
    })
  const channels = new Map<string, { revenue: number; transactions: number }>()
  const categories = new Map<string, { revenue: number; items: number }>()
  let cash = 0, qris = 0
  for (const sale of transactions) {
    const hour = hourOf(sale.createdAt)
    const bucket = hours[hour]
    if (bucket) { bucket.revenue += sale.subtotal; bucket.transactions++ }
    const index = range.days === 1 ? hour : Math.floor((Date.parse(sale.createdAt) - range.start.getTime()) / (DAY_MS * step))
    if (trend[index]) { trend[index].revenue += sale.subtotal; trend[index].transactions++ }
    if (sale.paymentMethod === 'Cash') cash += sale.subtotal
    if (sale.paymentMethod === 'QRIS') qris += sale.subtotal
    const channel = channels.get(sale.orderType) ?? { revenue: 0, transactions: 0 }
    channel.revenue += sale.subtotal; channel.transactions++
    channels.set(sale.orderType, channel)
    for (const item of sale.items) {
      const category = categories.get(item.category) ?? { revenue: 0, items: 0 }
      category.revenue += item.price * item.qty; category.items += item.qty
      categories.set(item.category, category)
    }
  }
  const share = (amount: number) => revenue > 0 ? amount / revenue * 100 : 0
  const payments: PaymentSlice[] = [
    { key: 'cash', label: 'Cash', value: cash, share: share(cash) },
    { key: 'qris', label: 'QRIS manual terkonfirmasi', value: qris, share: share(qris) },
  ]
  const channelRows: ChannelRow[] = [...channels.entries()].map(([key, value]) => ({ key, label: key, ...value, share: share(value.revenue) })).sort((a, b) => b.revenue - a.revenue)
  const categoryRows: CategoryRow[] = [...categories.entries()].map(([key, value]) => ({ key, label: key, ...value, share: share(value.revenue) })).sort((a, b) => b.revenue - a.revenue)
  const peakHour = hours.reduce<HourPoint | null>((best, point) => point.transactions > 0 && (!best || point.transactions > best.transactions || (point.transactions === best.transactions && point.revenue > best.revenue)) ? point : best, null)
  return { trend, payments, channels: channelRows, categories: categoryRows, hours, peakHour, cash, qris }
}

/** Paid-only operational dashboard. Does not rewrite accounting reports or infer missing records. */
export function buildOwnerDashboard(store: PosStore, range: DashboardRange) {
  const previous = preceding(range)
  const scope = scopeSales(store.transactions, range)
  const priorScope = scopeSales(store.transactions, previous)
  const paidTransactions = scope.paid
  const netSales = paidTransactions.reduce((sum, sale) => sum + sale.subtotal, 0)
  const previousRevenue = priorScope.paid.reduce((sum, sale) => sum + sale.subtotal, 0)
  const items = paidTransactions.reduce((sum, sale) => sum + sale.items.reduce((count, item) => count + item.qty, 0), 0)
  const history = historicalHpp(paidTransactions)
  const expense = recordedExpenses(store, range)
  const adjustment = recordedInventoryAdjustment(store, range)
  const grossProfit = history.hpp === null ? null : netSales - history.hpp
  // Missing/ambiguous dates prevent period-complete operational profit, even
  // when the paid subtotal of correctly dated qualifying rows is still useful.
  const unplacedRecords = {
    sales: store.transactions.filter(sale => timestampMs(sale.createdAt) === null).length,
    expenses: store.expenses.filter(entry => timestampMs(entry.createdAt) === null).length,
    opnames: store.stockMovements.filter(move => move.type === 'opname' && timestampMs(move.createdAt) === null).length,
    closedShifts: store.shifts.filter(shift => shift.status === 'closed' && timestampMs(shift.closedAt) === null).length,
  }
  const netOperationalProfit = grossProfit === null || expense.expenses === null || adjustment.inventoryAdjustment === null
    || unplacedRecords.sales > 0 || unplacedRecords.expenses > 0 || unplacedRecords.opnames > 0
    ? null : grossProfit - expense.expenses - adjustment.inventoryAdjustment
  const { cash, qris, ...charts } = paidCharts(paidTransactions, range, netSales)
  const { paid: _paid, ...exclusions } = scope
  return {
    range, previous, paidTransactions, ...charts, ...currentLowStock(store),
    // Refund/void status excludes original sale from paid period; reversal date events separately identifiable.
    voidEventCount: store.transactions.filter(sale => sale.status === 'cancelled' && inRange(sale.statusChangedAt, range)).length,
    refundEventCount: store.transactions.filter(sale => sale.status === 'refunded' && inRange(sale.statusChangedAt, range)).length,
    cashVariance: closedCashVariance(store, range),
    unplacedRecords,
    metrics: {
      // No discount field exists in v5. Gross line total = recorded paid subtotal for valid sales only.
      grossSales: netSales, discount: null as number | null, netSales,
      transactions: paidTransactions.length, items,
      averageTicket: paidTransactions.length ? netSales / paidTransactions.length : 0,
      averageDailyRevenue: netSales / range.days,
      cashReceived: cash, qrisReceived: qris,
      ...exclusions, ...history, ...expense, ...adjustment,
      grossProfit, grossMargin: grossProfit === null || netSales === 0 ? null : grossProfit / netSales * 100,
      netOperationalProfit,
      previousRevenue, previousTransactions: priorScope.paid.length,
      revenueDelta: percentDelta(netSales, previousRevenue),
      transactionDelta: percentDelta(paidTransactions.length, priorScope.paid.length),
    },
  }
}

export type OwnerDashboard = ReturnType<typeof buildOwnerDashboard>
