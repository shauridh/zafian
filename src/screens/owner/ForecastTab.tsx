import { useMemo } from 'react'
import { AlertTriangle, Boxes, ShoppingCart, TrendingUp } from 'lucide-react'

import { inventoryRows, legacyCostCount, readRecipeSnapshot, usageFromTransactions } from '../../domain/inventory'
import { buildOwnerDashboard, resolveDashboardPeriod, wibDateInputValue } from '../../domain/owner-dashboard'
import { hasOpeningStock } from '../../lib/master-stock-ui'
import type { PosStore } from '../../domain/pos'
import { money } from './ui'

export function ForecastTab({ store, isMasterDataset=false }: { store: PosStore; isMasterDataset?: boolean }) {
  const systemRows = useMemo(() => inventoryRows(store.ingredients, store.menus, store.transactions, store.stockMovements), [store])
  const now=Date.now()
  const recent=isMasterDataset?buildOwnerDashboard(store,resolveDashboardPeriod('7d',new Date(now))).paidTransactions.filter(t=>Date.parse(t.createdAt)<=now):store.transactions.filter((transaction) => transaction.status === 'completed' && now - new Date(transaction.createdAt).getTime() <= 7 * 24 * 60 * 60 * 1000 && new Date(transaction.createdAt).getTime() <= now)
  const saleDays = new Set(recent.map(transaction=>wibDateInputValue(new Date(transaction.createdAt)))).size
  const missingRecipe=isMasterDataset&&recent.some(transaction=>transaction.items.some(item=>!readRecipeSnapshot(item.recipeSnapshot)?.length))
  const enough = saleDays >= 3&&!missingRecipe
  const known=(id:string)=>!isMasterDataset||hasOpeningStock(store,id)
  const unknownCount=isMasterDataset?systemRows.filter(row=>!known(row.ingredientId)).length:0
  const verifiedUsage=isMasterDataset&&enough?usageFromTransactions(recent,store.menus):null
  const rows=verifiedUsage?systemRows.map(row=>{
    const weeklyNeed=verifiedUsage.get(row.ingredientId)??0
    const ingredient=store.ingredients.find(item=>item.id===row.ingredientId)
    const purchaseQty=known(row.ingredientId)&&ingredient&&ingredient.usagePerPurchaseUnit>0?Math.max(0,Math.ceil((weeklyNeed+row.minStock-row.stock)/ingredient.usagePerPurchaseUnit)):0
    return {...row,dailyNeed:weeklyNeed/7,weeklyNeed,purchaseQty}
  }):systemRows
  const critical=rows.filter(row=>known(row.ingredientId)&&row.stock<row.minStock)
  const legacy = legacyCostCount(store.transactions)
  const suggestions = enough ? rows.filter(row=>known(row.ingredientId)&&row.purchaseQty > 0) : []
  const anyKnown=rows.some(row=>known(row.ingredientId))

  return (
    <>
      <section className="owner-stats">
        <article className="owner-stat">
          <span className="owner-stat-icon"><Boxes size={18} /></span>
          <div><span>Bahan dipantau</span><strong>{rows.length}</strong><small>{recent.length} transaksi {isMasterDataset?'lunas':'selesai'} dalam 7 hari</small></div>
        </article>
        <article className="owner-stat">
          <span className="owner-stat-icon"><AlertTriangle size={18} /></span>
          <div><span>Di bawah minimum</span><strong>{isMasterDataset&&!anyKnown?'—':critical.length}</strong><small>{isMasterDataset&&!anyKnown?'Saldo awal belum dihitung':critical.length === 0 ? (unknownCount>0?'Bahan terhitung tidak kritis':'Semua stok tercatat aman') : 'Periksa stok fisik'}</small></div>
        </article>
        <article className="owner-stat">
          <span className="owner-stat-icon"><ShoppingCart size={18} /></span>
          <div><span>Saran pembelian</span><strong>{enough&&anyKnown ? suggestions.length : '—'}</strong><small>{enough&&anyKnown ? 'Bahan terhitung dengan kebutuhan mingguan' : 'Data/stock awal belum cukup'}</small></div>
        </article>
      </section>

      <section className="owner-panel">
        <div className="owner-panel-head">
          <div><h2>Kebutuhan harian & mingguan</h2><p className="owner-muted">{isMasterDataset?'Estimasi dari transaksi lunas tercatat dan resep historis nonkosong pada 7 hari WIB. Kebutuhan mingguan = harian × 7.':'Dihitung dari pemakaian resep pada transaksi selesai. Kebutuhan mingguan = harian × 7.'}</p></div>
          <span className="owner-count"><TrendingUp size={13} /> 7 hari</span>
        </div>
        {!enough && <p className="owner-setting-note" role="status">Data forecast belum cukup ({saleDays} hari dengan penjualan{isMasterDataset?' lunas':''}). Perlu minimal 3 hari dengan penjualan dalam 7 hari{isMasterDataset?' dan resep historis yang lengkap':''}. Angka proyeksi dan saran pembelian belum tersedia.</p>}
        {unknownCount>0&&<p className="owner-setting-note" role="status">{unknownCount} bahan belum punya saldo awal fisik. Stok dan saran pembeliannya belum tersedia; tidak dianggap stok nol.</p>}
        {missingRecipe&&<p className="owner-setting-note" role="status">Ada penjualan lunas tanpa resep historis lengkap. Forecast belum dapat dihitung tanpa menebak pemakaian.</p>}
        {legacy > 0 && <p className="owner-setting-note" role="status">{legacy} transaksi lama tidak memiliki snapshot resep/HPP. Stok dan pemakaian dari transaksi lama masih berupa estimasi memakai resep yang tersedia sekarang.</p>}
        {critical.length > 0 && <div className="forecast-alert-list"><strong>Prioritas stok minimum</strong><p className="owner-muted">Cek stok fisik sebelum membuat pembelian.</p>{critical.slice(0,5).map(row=><div key={row.ingredientId}><span>{row.name}</span><b>{Math.round(row.stock)} / min. {row.minStock} {row.unit}</b></div>)}{critical.length>5 && <small>+{critical.length-5} bahan lainnya di tabel</small>}</div>}
        {!rows.length && <p className="owner-setting-note">Belum ada bahan dipantau. Tambahkan bahan dan resep menu melalui Bahan & stok dan Menu & HPP.</p>}
        {rows.length>0&&<div className="owner-table-wrap forecast-table" tabIndex={0} aria-label="Tabel forecast bahan, geser untuk seluruh kolom">
          <table className="owner-data">
            <thead><tr><th>Bahan</th><th>Harian</th><th>Mingguan</th><th>Stok</th><th>Saran beli</th><th>Estimasi biaya</th></tr></thead>
            <tbody>
              {rows.map((row) => {
                const ingredient = store.ingredients.find((item) => item.id === row.ingredientId)
                return <tr key={row.ingredientId}>
                  <td><strong>{row.name}</strong><span className="owner-cell-sub">{row.unit}</span></td>
                  <td>{enough ? row.dailyNeed.toFixed(1) : "—"}</td>
                  <td>{enough ? row.weeklyNeed.toFixed(1) : "—"}</td>
                  <td>{known(row.ingredientId)?<span className={row.stock < row.minStock ? 'owner-pill danger' : 'owner-pill ok'}>{Math.round(row.stock)}</span>:<span className="owner-pill warn">Belum dihitung</span>}</td>
                  <td>{enough && known(row.ingredientId) && row.purchaseQty > 0 ? `${row.purchaseQty} × ${ingredient?.purchaseUnit ?? 'pack'}` : '—'}</td>
                  <td>{enough && known(row.ingredientId) && row.purchaseQty > 0 ? money(row.purchaseQty * (ingredient?.purchasePrice ?? 0)) : '—'}</td>
                </tr>
              })}
            </tbody>
          </table>
        </div>}
        <p className="owner-muted">Forecast bersifat teoretis. Penyesuaian stok dan waste tetap perlu dicatat di tab Bahan & stok.</p>
      </section>
    </>
  )
}
