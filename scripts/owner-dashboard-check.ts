import assert from 'node:assert/strict'
import { buildOwnerDashboard, resolveDashboardPeriod, wibDateInputValue } from '../src/domain/owner-dashboard'
import type { PosStore, Transaction, CartItem, Shift } from '../src/domain/pos'
import { initialPosStore } from '../src/domain/pos'
import { buildDemoStore } from '../cloudflare-d1/demo-data'

let checks = 0
function equal<T>(actual: T, expected: T, name: string) {
  assert.deepEqual(actual, expected, name); checks++
}
const now = new Date('2026-12-28T09:00:00Z')
const range = resolveDashboardPeriod('today', now)
const start = '2026-12-27T17:00:00.000Z'
const end = '2026-12-28T16:59:59.999Z'
const midday = '2026-12-28T05:00:00.000Z'
const outside = '2026-12-27T16:59:59.999Z'
const snapshot = (qty: number, unitCost: number) => [{ ingredientId: 'ingredient', qty, unitCost }]
const item = (price: number, qty = 1, recipeSnapshot: CartItem['recipeSnapshot'] = snapshot(1, 100)): CartItem =>
  ({ id: 'menu', name: 'Menu dummy', category: 'Paket dummy', price, qty, recipeSnapshot })
const tx = (id: string, extras: Partial<Transaction> = {}): Transaction => ({
  id, number: id, createdAt: midday, orderType: 'Takeaway', paymentMethod: 'Cash',
  items: [item(10000)], subtotal: 10000, paidAmount: 10000, change: 0, status: 'completed', shiftId: 'shift-a', ...extras,
})
const blank: PosStore = {
  ...initialPosStore, menus: [], ingredients: [], categories: [], ingredientCategories: [],
  transactions: [], shifts: [], cashMovements: [], expenses: [], stockMovements: [], preOrders: [], heldOrders: [], auditLog: [],
}
const cash = tx('cash', { createdAt: start, paidAmount: 20000, change: 10000, items: [item(5000, 2, snapshot(2, 750))] })
const qris = tx('qris', { createdAt: end, paymentMethod: 'QRIS', orderType: 'Dine in', subtotal: 20000, paidAmount: 20000,
  items: [item(20000, 1, snapshot(3, 1000))], note: 'QRIS dikonfirmasi manual; Ref: DEMO-001' })
const legacyQris = tx('legacy-qris', { paymentMethod: 'QRIS', subtotal: 30000, paidAmount: 30000, items: [item(30000)], note: 'QRIS lama' })
const unpaid = tx('unpaid', { paymentMethod: 'Unpaid', orderType: 'GoFood', subtotal: 15000, paidAmount: 0, items: [item(15000)] })
const partialCash = tx('partial', { subtotal: 12000, paidAmount: 4000, items: [item(12000)] })
const cancelled = tx('void', { status: 'cancelled', statusChangedAt: midday, subtotal: 50000, paidAmount: 50000, items: [item(50000)] })
const refunded = tx('refund', { status: 'refunded', statusChangedAt: midday, subtotal: 60000, paidAmount: 60000, items: [item(60000)] })
const malformed = tx('bad', { shiftId: 'some-other-shift', subtotal: 9000, paidAmount: 9000 }) // lines disagree
const previous = tx('prior', { createdAt: outside, shiftId: 'old', subtotal: 8000, paidAmount: 8000, items: [item(8000)] })
const tomorrow = tx('next', { createdAt: '2026-12-28T17:00:00.000Z', shiftId: 'next' })
const unplaced = tx('bad-date', { createdAt: '2026-12-28T05:00:00', shiftId: 'old' })
const shift: Shift = { id: 'shift-a', openedAt: start, closedAt: end, status: 'closed', openingFloat: 100000, actualCash: 117000 }
const fixture: PosStore = {
  ...blank,
  transactions: [cash, qris, legacyQris, unpaid, partialCash, cancelled, refunded, malformed, previous, tomorrow],
  shifts: [shift, { id: 'no-count', status: 'closed', openedAt: start, closedAt: midday, openingFloat: 10000 },
    { id: 'active', status: 'open', openedAt: midday, openingFloat: 20000, actualCash: 0 }],
  cashMovements: [
    { id: 'in', type: 'in', amount: 5000, shiftId: shift.id, createdAt: midday, note: 'demo in' },
    { id: 'out', type: 'out', amount: 1000, shiftId: shift.id, createdAt: midday, note: 'demo out' },
  ],
  expenses: [{ id: 'expense', createdAt: midday, category: 'Gaji', amount: 5000, note: 'dummy' },
    { id: 'outside-expense', createdAt: outside, category: 'Gaji', amount: 99999, note: 'dummy' }],
  stockMovements: [
    { id: 'count', createdAt: midday, ingredientId: 'ingredient', type: 'opname', qty: -2, unitCost: 100, totalCost: -200, note: 'dummy' },
    { id: 'purchase', createdAt: outside, ingredientId: 'ingredient', type: 'purchase', qty: 50, totalCost: 10000, note: 'dummy' },
  ],
  menus: [{ id: 'menu', name: 'Menu dummy', category: 'Paket dummy', price: 80000, emoji: '🍽️', active: true, recipe: [{ ingredientId: 'ingredient', qty: 20 }] }],
  ingredients: [{ id: 'ingredient', name: 'Bahan dummy', unit: 'g', category: 'Bahan', costPerUnit: 99999, purchaseUnit: 'pack', purchasePrice: 999999, usagePerPurchaseUnit: 10, minStock: 45 }],
}

equal(range.start.toISOString(), start, 'WIB midnight UTC offset')
equal(range.end.toISOString(), end, 'WIB inclusive final millisecond')
equal(range.startDate, '2026-12-28', 'WIB date start')
equal(wibDateInputValue(new Date(outside)), '2026-12-27', 'previous date at UTC boundary')
equal(resolveDashboardPeriod('month', new Date('2026-12-31T17:00:00Z')).startDate, '2027-01-01', 'new month WIB')
equal(resolveDashboardPeriod('7d', now).startDate, '2026-12-22', 'seven inclusive calendar days')
equal(resolveDashboardPeriod('custom', now, '2026-12-28', '2026-12-25').days, 4, 'reversed range normalized')
equal(resolveDashboardPeriod('custom', now, '2026-02-30', '2026-03-02').preset, '7d', 'invalid calendar fallback explicit')
const original = JSON.stringify(fixture)
const summary = buildOwnerDashboard(fixture, range)
const m = summary.metrics
equal(summary.paidTransactions.map(sale => sale.id), ['cash', 'qris'], 'only cash fully paid + explicitly confirmed QRIS')
equal([m.grossSales, m.discount, m.netSales], [30000, null, 30000], 'no invented discount')
equal([m.cashReceived, m.qrisReceived], [10000, 20000], 'cash tender less change + confirmed QRIS')
equal([m.transactions, m.items, m.averageTicket], [2, 3, 15000], 'paid count and items')
equal([m.unpaidCount, m.unpaidOutstanding], [2, 23000], 'partial cash/delivery separately, remaining by recorded tender')
equal([m.unconfirmedQrisCount, m.unconfirmedQrisAmount], [1, 30000], 'legacy QRIS not assumed confirmed')
equal([m.invalidCount, m.voidCount, m.refundCount], [1, 1, 1], 'mismatched line total, void and refund excluded')
equal([summary.voidEventCount, summary.refundEventCount], [1, 1], 'status change events explicit')
equal([m.hpp, m.knownHpp, m.hppMissingCount], [6000, 6000, 0], 'historic snapshots, not 99999 current ingredient cost')
equal([m.grossProfit, m.grossMargin], [24000, 80], 'gross profit only full paid + historical HPP')
equal([m.expenses, m.expenseCount, m.inventoryAdjustment, m.netOperationalProfit], [5000, 1, 200, 18800], 'expense and valued opname of exact period')
equal([m.previousRevenue, m.previousTransactions, m.revenueDelta], [8000, 1, 275], 'previous equal-duration period and delta')
equal(summary.trend.length, 24, 'single-day hourly trend')
equal([summary.trend[0].revenue, summary.trend[23].revenue], [10000, 20000], 'WIB midnight and 23:59:59 chart')
for (const [name, values] of [
  ['trend', summary.trend.map(point => point.revenue)], ['payments', summary.payments.map(slice => slice.value)],
  ['channels', summary.channels.map(row => row.revenue)], ['categories', summary.categories.map(row => row.revenue)],
  ['hours', summary.hours.map(row => row.revenue)],
] as const) equal(values.reduce((sum, value) => sum + value, 0), m.netSales, `${name} agrees with paid sales`)
equal(summary.cashVariance, { closedCount: 2, countedCount: 1, missingCount: 1, knownDifference: -1000, shortage: 1000, surplus: 0, difference: null }, 'closed counted only, partial period coverage not zero')
equal(buildOwnerDashboard({ ...fixture, shifts: [shift] }, range).cashVariance.difference, -1000, 'counted cash minus current expected')
equal(buildOwnerDashboard({ ...fixture, shifts: [{ ...shift, actualCash: 119000 }] }, range).cashVariance.surplus, 1000, 'cash surplus separate')
equal(summary.lowStock.map(row => row.ingredientId), ['ingredient'], 'current system stock threshold independent of paid period')
equal(summary.unplacedRecords.sales, 0, 'all primary fixture dates explicit')
const withUnplaced = buildOwnerDashboard({ ...fixture, transactions: [...fixture.transactions, unplaced] }, range)
equal([withUnplaced.unplacedRecords.sales, withUnplaced.metrics.netSales, withUnplaced.metrics.netOperationalProfit], [1, 30000, null], 'unplaced timestamp not assigned and operational net unavailable')
const missingExpenseDate = buildOwnerDashboard({ ...fixture, expenses: [...fixture.expenses, { ...fixture.expenses[0], createdAt: '2026-02-30T05:00:00Z' }] }, range)
equal([missingExpenseDate.unplacedRecords.expenses, missingExpenseDate.metrics.netOperationalProfit], [1, null], 'impossible expense date cannot silently enter a period')
equal(JSON.stringify(fixture), original, 'pure helper does not mutate data')

const missing = buildOwnerDashboard({ ...fixture, transactions: [cash, { ...qris, items: [item(20000, 1, undefined)].map(i => ({ ...i, recipeSnapshot: undefined })) }] }, range).metrics
equal([missing.knownHpp, missing.hpp, missing.hppMissingCount, missing.hppComplete], [3000, null, 1, false], 'legacy HPP unknown, known subset explicit')
equal([missing.grossProfit, missing.grossMargin, missing.netOperationalProfit], [null, null, null], 'no fake profit with legacy costs')
const malformedCost = buildOwnerDashboard({ ...blank, transactions: [{ ...cash, items: [item(5000, 2, snapshot(1, -2))] }] }, range).metrics
equal(malformedCost.hpp, null, 'invalid historical cost unavailable')
const recipeFree = buildOwnerDashboard({ ...blank, transactions: [{ ...cash, items: [item(5000, 2, [])] }] }, range).metrics
equal([recipeFree.hpp, recipeFree.hppMissingCount], [null, 1], 'empty food BOM does not prove zero cost')
const explicitZero = buildOwnerDashboard({ ...blank, transactions: [{ ...cash, items: [item(5000, 2, snapshot(1, 0))] }] }, range).metrics
equal(explicitZero.hpp, 0, 'nonempty historical recipe with explicitly recorded zero unit cost is known')
const emptyBomStock = buildOwnerDashboard({ ...fixture, transactions: [{ ...cash, items: [item(5000, 2, [])] }] }, range)
equal([emptyBomStock.stockLegacyUsageCount, emptyBomStock.stockUnresolvedUsageCount], [0, 1], 'empty BOM remains unresolved, not retroactively replaced')
const missingOpname = buildOwnerDashboard({ ...fixture, stockMovements: [{ ...fixture.stockMovements[0], unitCost: undefined }] }, range).metrics
equal([missingOpname.inventoryAdjustment, missingOpname.netOperationalProfit], [null, null], 'unvalued opname makes operational net unknown')
const missingExpense = buildOwnerDashboard({ ...fixture, expenses: [{ ...fixture.expenses[0], amount: NaN }] }, range).metrics
equal([missingExpense.expenses, missingExpense.netOperationalProfit], [null, null], 'invalid expense cannot become zero')
const falseMarker = buildOwnerDashboard({ ...blank, transactions: [{ ...qris, note: 'Belum QRIS dikonfirmasi manual' }] }, range).metrics
equal([falseMarker.transactions, falseMarker.unconfirmedQrisCount], [0, 1], 'substring is not confirmation')
const demoMarker = buildOwnerDashboard({ ...blank, transactions: [{ ...qris, note: 'QRIS dikonfirmasi manual • DATA DUMMY — bukan transaksi nyata' }] }, range).metrics
equal([demoMarker.transactions, demoMarker.qrisReceived], [1, 20000], 'exact existing v5 dummy manual QRIS evidence recognized')
const unsupportedMarker = buildOwnerDashboard({ ...blank, transactions: [{ ...qris, note: 'QRIS dikonfirmasi manual • another note' }] }, range).metrics
equal(unsupportedMarker.transactions, 0, 'arbitrary marker suffix is not confirmation')
const invalidStock = buildOwnerDashboard({ ...fixture, ingredients: [{ ...fixture.ingredients[0], minStock: NaN }] }, range)
equal([invalidStock.lowStock.length, invalidStock.stockInvalidCount], [0, 1], 'invalid threshold not safe zero')
const unresolvedStock = buildOwnerDashboard({ ...blank, transactions: [{ ...cash, items: [{ ...cash.items[0], recipeSnapshot: undefined }] }] }, range)
equal([unresolvedStock.stockLegacyUsageCount, unresolvedStock.stockUnresolvedUsageCount], [1, 1], 'legacy missing current recipe conspicuous')
const partialQris = buildOwnerDashboard({ ...blank, transactions: [{ ...qris, paidAmount: 5000 }] }, range).metrics
equal([partialQris.transactions, partialQris.unpaidCount, partialQris.unpaidOutstanding], [0, 1, 15000], 'confirmed but partially recorded QRIS excluded')
const empty = buildOwnerDashboard(blank, range)
equal([empty.metrics.netSales, empty.metrics.hpp, empty.metrics.grossProfit, empty.metrics.netOperationalProfit, empty.metrics.grossMargin, empty.peakHour], [0, 0, 0, 0, null, null], 'empty valid period no NaN or fake margin')
equal(empty.cashVariance.difference, null, 'no cash count cannot become zero variance')
const longer = buildOwnerDashboard(fixture, resolveDashboardPeriod('custom', now, '2026-11-01', '2026-12-28'))
equal(longer.trend.reduce((sum, bucket) => sum + bucket.revenue, 0), longer.metrics.netSales, 'weekly buckets include full range exactly')

// Exercise the exact current staging seed in memory; do not write or reseed anything.
const demo = buildDemoStore(now)
const demoSummary = buildOwnerDashboard(demo, resolveDashboardPeriod('30d', now))
const demoPaidTotal = demo.transactions.reduce((sum, sale) => sum + sale.subtotal, 0)
const demoQrisTotal = demo.transactions.filter(sale => sale.paymentMethod === 'QRIS').reduce((sum, sale) => sum + sale.subtotal, 0)
equal(demoSummary.metrics.transactions, 56, 'actual staging dummy seed all 56 paid sales counted')
equal([demoSummary.metrics.netSales, demoSummary.metrics.qrisReceived, demoSummary.metrics.unconfirmedQrisCount], [demoPaidTotal, demoQrisTotal, 0], 'actual dummy marker and paid totals')
equal([demoSummary.metrics.hppComplete, demoSummary.cashVariance.closedCount, demoSummary.cashVariance.countedCount], [true, 13, 13], 'actual staging seed historical cost and counted closed shifts')
equal(demoSummary.trend.reduce((sum, point) => sum + point.revenue, 0), demoPaidTotal, 'actual staging trend reconciles')
console.log(`PASS ${checks} owner dashboard checks (WIB, paid-only, history HPP, expenses, cash count, stock, chart consistency)`)
