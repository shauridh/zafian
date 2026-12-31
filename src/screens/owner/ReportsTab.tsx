import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'

import { balanceSheet, buildJournals, pnl, trialBalance, type Expense, type ExpenseCategory } from '../../domain/accounting'
import { cogsForTransactions, legacyCostCount } from '../../domain/inventory'
import { createId } from '../../lib/id'
import type { OwnerTabProps } from './types'
import { money } from './ui'

const expenseCategories: ExpenseCategory[] = ['Bahan', 'Gaji', 'Sewa', 'Listrik & air', 'Internet', 'Transportasi', 'Perawatan', 'Platform', 'Lain-lain']

export function ReportsTab({ store, setStore, notify, isMasterDataset=false }: Pick<OwnerTabProps, 'store' | 'setStore' | 'notify' | 'isMasterDataset'>) {
  const [expenseCategory, setExpenseCategory] = useState<ExpenseCategory>('Lain-lain')
  const [expenseAmount, setExpenseAmount] = useState('')
  const [expenseNote, setExpenseNote] = useState('')

  const journals = useMemo(() => buildJournals({
    transactions: store.transactions,
    cashMovements: store.cashMovements,
    stockMovements: store.stockMovements,
    expenses: store.expenses,
    hppOf: (transaction) => cogsForTransactions([transaction], store.menus, store.ingredients),
  }), [store])
  const legacyCount = legacyCostCount(store.transactions)
  const emptyBomCount = store.transactions.filter(t=>t.status==='completed'&&t.items.some(item=>Array.isArray(item.recipeSnapshot)&&item.recipeSnapshot.length===0)).length
  const hppLabel = emptyBomCount>0?'belum lengkap':legacyCount>0?'estimasi':null
  const profit = pnl(journals)
  const trial = trialBalance(journals)
  const sheet = balanceSheet(journals)

  const addExpense = () => {
    const amount = Number(expenseAmount)
    if (!Number.isFinite(amount) || amount <= 0) { notify('Isi nominal biaya'); return }
    const expense: Expense = { id: createId(), createdAt: new Date().toISOString(), category: expenseCategory, amount, note: expenseNote.trim() || expenseCategory }
    setStore((current) => ({
      ...current,
      expenses: [...current.expenses, expense],
      auditLog: [...current.auditLog, { id: createId(), createdAt: new Date().toISOString(), action: 'expense' as const, detail: `${expense.category} ${money(amount)}` }],
    }))
    setExpenseAmount('')
    setExpenseNote('')
    notify('Biaya operasional tersimpan')
  }

  return (
    <>
      {isMasterDataset&&<p className="owner-setting-note" role="status">Master impor hanya membawa data katalog dan resep; {import.meta.env.VITE_PRODUCTION_POS==='1'?'transaksi/jurnal di sini adalah catatan outlet setelah aktivasi.':'transaksi/jurnal di sini berasal dari simulasi setelah aktivasi.'} Saldo awal stok fisik mencatat kuantitas saja, sehingga neraca belum mencerminkan nilai persediaan awal.</p>}
      <div className="report-period"><strong>Seluruh riwayat tercatat</strong><span>{store.transactions.filter(t=>t.status==='completed').length} transaksi selesai · {store.expenses.length} catatan biaya</span></div>
      {legacyCount>0 && <p className="owner-setting-note" role="status">{legacyCount} transaksi lama tidak memiliki snapshot HPP. HPP/laba lama merupakan estimasi dari katalog saat ini, bukan biaya historis terverifikasi.</p>}
      {emptyBomCount>0&&<p className="owner-setting-note" role="status">{emptyBomCount} transaksi menyimpan resep kosong. Jurnal belum memuat biaya bahan tersebut; HPP dan laba belum lengkap.</p>}
      <div className="owner-two-col">
        <section className="owner-panel">
          <h2>Laba rugi (jurnal)</h2>
          <p className="owner-muted">Seluruh transaksi selesai termasuk piutang, biaya tercatat dan opname. Berbeda dari Ringkasan omzet lunas per periode.</p>
          <div className="owner-metric-list">
            <div><span>Penjualan</span><b>{money(profit.revenue)}</b></div>
            <div><span>{hppLabel?`HPP (${hppLabel})`:'Harga pokok penjualan'}</span><b>{emptyBomCount>0?money(profit.cogs)+' tercatat':'−'+money(profit.cogs)}</b></div>
            <div className="strong"><span>{hppLabel?`Laba kotor (${hppLabel})`:'Laba kotor'}</span><b>{emptyBomCount>0?'Belum lengkap':money(profit.grossProfit)}</b></div>
            <div><span>Beban operasional</span><b>{profit.operatingExpenses >= 0 ? '−' : '+'}{money(Math.abs(profit.operatingExpenses))}</b></div>
            {profit.inventoryAdjustment !== 0 && (
              <div><span>Termasuk selisih persediaan</span><b>{profit.inventoryAdjustment >= 0 ? '−' : '+'}{money(Math.abs(profit.inventoryAdjustment))}</b></div>
            )}
            <div className="strong report-net"><span>{hppLabel?`Laba bersih (${hppLabel})`:'Laba bersih'}</span><b>{emptyBomCount>0?'Belum lengkap':money(profit.netProfit)}</b></div>
          </div>
        </section>

        <section className="owner-panel">
          <h2>Neraca (jurnal)</h2>
          <p className="owner-muted">Aset = liabilitas + ekuitas: {Math.abs(sheet.totalAssets - (sheet.totalLiabilities + sheet.totalEquity)) < 1 ? 'seimbang' : 'periksa jurnal'}.</p>
          <div className="owner-metric-list">
            <div className="strong"><span>Aset</span><b>{money(sheet.totalAssets)}</b></div>
            <div className="strong"><span>Liabilitas</span><b>{money(sheet.totalLiabilities)}</b></div>
            <div className="strong"><span>Ekuitas</span><b>{money(sheet.totalEquity)}</b></div>
          </div>
        </section>
      </div>

      <section className="owner-panel">
        <div className="owner-panel-head">
          <div><h2>Catat biaya operasional</h2><p className="owner-muted">Beban langsung mengurangi laba dan kas.</p></div>
        </div>
        <div className="owner-form report-expense-form">
          <label><span>Kategori biaya</span><select value={expenseCategory} onChange={(event) => setExpenseCategory(event.target.value as ExpenseCategory)} aria-label="Kategori biaya">{expenseCategories.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
          <label><span>Nominal (Rp)</span><input type="number" inputMode="numeric" min="0" placeholder="Nominal" aria-label="Nominal biaya" value={expenseAmount} onChange={(event) => setExpenseAmount(event.target.value)} /></label>
          <label><span>Keterangan</span><input placeholder="Keterangan" value={expenseNote} onChange={(event) => setExpenseNote(event.target.value)} /></label>
          <button className="owner-primary" onClick={addExpense}><Plus size={15} /> Simpan biaya</button>
        </div>
        {store.expenses.length === 0 ? <p className="owner-muted">Belum ada biaya tercatat.</p> : store.expenses.slice(-5).reverse().map((expense) => <div className="owner-row" key={expense.id}><span>{expense.category} • {expense.note}</span><b>{money(expense.amount)}</b></div>)}
      </section>

      <section className="owner-panel">
        <div className="owner-panel-head">
          <div><h2>Neraca saldo</h2><p className="owner-muted">{trial.balanced ? 'Seimbang' : 'Tidak seimbang'} • Debit {money(trial.debit)} • Kredit {money(trial.credit)}</p></div>
          <span className={trial.balanced ? 'owner-pill ok' : 'owner-pill danger'}>{trial.balanced ? 'BALANCE' : 'PERIKSA'}</span>
        </div>
      </section>
    </>
  )
}
