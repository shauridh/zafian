import { useEffect, useMemo, useState } from 'react'
import {
  ArrowRight, Boxes, Clock3, Plus, Printer,
} from 'lucide-react'

import type { HourPoint, PaymentSlice, SummaryPeriod } from '../../domain/analytics'
import { buildOwnerDashboard, resolveDashboardPeriod, wibDateInputValue } from '../../domain/owner-dashboard'
import { topSellingMenus } from '../../domain/inventory'
import { hasOpeningStock } from '../../lib/master-stock-ui'
import type { OwnerTabProps } from './types'
import { money } from './ui'

const periodOptions: { id: SummaryPeriod; label: string }[] = [
  { id: 'today', label: 'Hari ini' },
  { id: '7d', label: '7 hari' },
  { id: '30d', label: '30 hari' },
  { id: 'month', label: 'Bulan ini' },
  { id: 'custom', label: 'Kustom' },
]

const percent = (value: number) => `${value.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`

const amount = (value: number | null | undefined) => value == null ? '—' : value < 0 ? `−${money(-value)}` : money(value)
const signed = (value: number | null | undefined) => value == null ? '—' : value > 0 ? `+${money(value)}` : amount(value)
const dateLabel = (value: string) => new Date(`${value}T12:00:00+07:00`).toLocaleDateString('id-ID', {day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Jakarta'})
const qty = (value:number) => value.toLocaleString('id-ID',{maximumFractionDigits:2})
function Metric({label,value,hint,kind}:{label:string;value:string;hint:string;kind?:string}) {
  return <article className={`dashboard-metric ${kind??''}`}><span>{label}</span><strong>{value}</strong><small>{hint}</small></article>
}
function Empty({children}:{children:string}) {
  return <div className="dashboard-empty" role="status">{children}</div>
}

function TrendChart({ points }: { points: ReturnType<typeof buildOwnerDashboard>['trend'] }) {
  const width = 380
  const height = 194
  const left = 62
  const right = 10
  const top = 18
  const bottom = 30
  const plotHeight = height - top - bottom
  const maxRevenue = Math.max(1, ...points.map((point) => point.revenue))
  const step = (width - left - right) / Math.max(1, points.length - 1)
  const baseY = top + plotHeight
  const coords = points.map((point, index) => ({
    point,
    x: left + index * step,
    y: top + plotHeight - (point.revenue / maxRevenue) * plotHeight,
  }))
  const linePath = coords.map((coord, index) => `${index === 0 ? 'M' : 'L'} ${coord.x.toFixed(1)} ${coord.y.toFixed(1)}`).join(' ')
  const areaPath = coords.length > 0
    ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${baseY} L ${coords[0].x.toFixed(1)} ${baseY} Z`
    : ''
  const labelEvery = Math.max(1, Math.ceil(points.length / 5))
  const total = points.reduce((sum, point) => sum + point.revenue, 0)
  if(total<=0) return <Empty>Belum ada penjualan lunas pada periode ini.</Empty>

  return (
    <svg
      className="owner-trend"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Grafik tren penjualan, total ${money(total)}`}
    >
      {[0, 0.25, 0.5, 0.75, 1].map((factor) => {
        const y = top + plotHeight * factor
        return <line key={factor} x1={left} x2={width - right} y1={y} y2={y} className="owner-trend-grid" />
      })}
      <text x={left - 6} y={top + 4} textAnchor="end" className="owner-trend-axis">{`Rp${maxRevenue.toLocaleString('id-ID',{notation:'compact',maximumFractionDigits:1})}`}</text>
      <text x={left - 6} y={baseY + 3} textAnchor="end" className="owner-trend-axis">Rp0</text>
      {areaPath && <path d={areaPath} className="owner-trend-area" />}
      {linePath && <path d={linePath} className="owner-trend-line" />}
      {coords.map((coord) => (
        <circle key={coord.point.key} cx={coord.x} cy={coord.y} r="3" className="owner-trend-dot">
          <title>{`${coord.point.detail}: ${money(coord.point.revenue)} • ${coord.point.transactions} transaksi`}</title>
        </circle>
      ))}
      {coords.map((coord, index) => (
        (index % labelEvery === 0 || index === coords.length - 1) && (
          <text key={`label-${coord.point.key}`} x={coord.x} y={height - 7} textAnchor={index === 0 ? 'start' : index === coords.length - 1 ? 'end' : 'middle'} className="owner-trend-label">{coord.point.label}</text>
        )
      ))}
    </svg>
  )
}

function PaymentDonut({ slices, total }: { slices: PaymentSlice[]; total: number }) {
  if(total<=0) return <Empty>Belum ada pembayaran lunas pada periode ini.</Empty>
  const value = (key: PaymentSlice['key']) => slices.find((slice) => slice.key === key)?.value ?? 0
  const cash = value('cash')
  const qris = value('qris')
  const cashEnd = total > 0 ? (cash / total) * 100 : 0
  const qrisEnd = total > 0 ? ((cash + qris) / total) * 100 : 0
  const background = total > 0
    ? `conic-gradient(var(--pay-cash) 0 ${cashEnd}%, var(--pay-qris) ${cashEnd}% ${qrisEnd}%, var(--pay-unpaid) ${qrisEnd}% 100%)`
    : undefined

  return (
    <div className="owner-payment-body">
      <div className="owner-donut" style={{ background }} role="img" aria-label={`Komposisi pembayaran dari total ${money(total)}`}>
        <div className="owner-donut-center">
          <span>Total</span>
          <strong>{money(total)}</strong>
        </div>
      </div>
      <div className="owner-payment-legend">
        {slices.filter(slice=>slice.key!=='unpaid').map((slice) => (
          <div className="owner-payment-legend-row" key={slice.key}>
            <span className={`owner-pay-dot ${slice.key}`} />
            <div><strong>{slice.label}</strong><small>{money(slice.value)} • {percent(slice.share)}</small></div>
          </div>
        ))}
      </div>
    </div>
  )
}

function HourChart({ hours, peakHour }: { hours: HourPoint[]; peakHour: HourPoint | null }) {
  if(!peakHour) return <Empty>Belum ada pola jam berdasarkan penjualan lunas.</Empty>
  const maxRevenue = Math.max(1, ...hours.map((hour) => hour.revenue))
  return (
    <>
      <p className="owner-muted">
        {peakHour ? `Puncak ${peakHour.label} • ${peakHour.transactions} transaksi • ${money(peakHour.revenue)}` : 'Belum ada transaksi pada periode ini.'}
      </p>
      <div className="owner-hour-chart" role="img" aria-label="Grafik pola jam pesanan">
        {hours.map((hour) => (
          <div className="owner-hour-col" key={hour.hour}>
            <i
              className={hour.revenue > 0 ? 'owner-hour-bar has-value' : 'owner-hour-bar'}
              style={{ height: `${hour.revenue > 0 ? Math.max(5, (hour.revenue / maxRevenue) * 100) : 0}%` }}
              title={`${hour.label} • ${money(hour.revenue)} • ${hour.transactions} transaksi`}
            />
            <span>{hour.hour % 6 === 0 ? String(hour.hour).padStart(2, '0') : ''}</span>
          </div>
        ))}
      </div>
    </>
  )
}

function BarList({ rows }: { rows: { key: string; label: string; value: number; meta: string }[] }) {
  const max = Math.max(1, ...rows.map((row) => row.value))
  if (rows.length === 0) return <p className="owner-muted">Belum ada data pada periode ini.</p>
  return (
    <div className="owner-bar-list">
      {rows.map((row) => (
        <div className="owner-bar-row" key={row.key}>
          <div className="owner-bar-copy"><strong>{row.label}</strong><small>{row.meta}</small></div>
          <div className="owner-bar-track"><i style={{ width: `${(row.value / max) * 100}%` }} /></div>
          <b>{money(row.value)}</b>
        </div>
      ))}
    </div>
  )
}

export function OverviewTab({ store, goTab, isMasterDataset=false }: OwnerTabProps) {
  const [now,setNow]=useState(()=>new Date())
  const [period, setPeriod] = useState<SummaryPeriod>('today')
  const [customStart, setCustomStart] = useState(() => wibDateInputValue(new Date(Date.now() - 29*86400000)))
  const [customEnd, setCustomEnd] = useState(() => wibDateInputValue(new Date()))
  useEffect(()=>{const timer=window.setInterval(()=>setNow(new Date()),60000);return()=>window.clearInterval(timer)},[])
  const range=useMemo(()=>resolveDashboardPeriod(period,now,customStart,customEnd),[period,now,customStart,customEnd])
  const summary=useMemo(()=>buildOwnerDashboard(store,range),[store,range])
  const {metrics:m,cashVariance}=summary
  const lowStock=isMasterDataset?summary.lowStock.filter(row=>hasOpeningStock(store,row.ingredientId)):summary.lowStock
  const unknownOpening=isMasterDataset?store.ingredients.filter(item=>!hasOpeningStock(store,item.id)).length:0
  const countedIngredients=store.ingredients.length-unknownOpening
  const today=wibDateInputValue(now)
  const periodLabel=range.startDate===range.endDate?dateLabel(range.startDate):`${dateLabel(range.startDate)} – ${dateLabel(range.endDate)}`
  const selectedPeriod=periodOptions.find(option=>option.id===range.preset)?.label??'Hari ini'
  const top=topSellingMenus(summary.paidTransactions,5)
  const activeMenus=store.menus.filter(menu=>menu.active).length
  const hasSales=m.transactions>0
  const hasOperatingData=hasSales||m.expenseCount>0||(m.inventoryAdjustment!=null&&m.inventoryAdjustment!==0)
  const noSalesHint='Belum ada transaksi lunas'
  const hppHint=!hasSales?noSalesHint:m.hppComplete?'Snapshot resep saat transaksi':`${money(m.knownHpp)} terverifikasi • ${m.hppMissingCount} transaksi belum lengkap`
  const grossHint=!hasSales?noSalesHint:m.grossProfit==null?'Perlu HPP historis lengkap':m.grossMargin==null?'Omzet lunas dikurangi HPP':`Margin ${percent(m.grossMargin)}`
  const unplaced=summary.unplacedRecords
  const hasUnplacedFinancial=unplaced.sales+unplaced.expenses+unplaced.opnames>0
  const netResult=hasUnplacedFinancial?null:m.netOperationalProfit
  const netHint=hasUnplacedFinancial?'Ada catatan tanpa tanggal valid':netResult==null?'HPP/biaya/selisih opname belum lengkap':'Omzet lunas − HPP − biaya ± selisih opname'
  const cashResult=unplaced.closedShifts>0?null:cashVariance.difference
  const cashHint=unplaced.closedShifts>0?'Ada shift tutup tanpa tanggal valid':cashVariance.closedCount===0?'Belum ada shift tutup dalam periode':cashResult==null?`${cashVariance.countedCount}/${cashVariance.closedCount} shift dapat direkonsiliasi`:`${cashVariance.countedCount} shift dihitung • menurut catatan saat ini`
  return (
    <div className="owner-dashboard">
      <section className="owner-period-bar dashboard-period">
        <div className="owner-period-copy"><span className="dashboard-date">Hari ini, {dateLabel(today)} WIB</span><strong>{selectedPeriod}</strong><small>{periodLabel} • WIB (UTC+7)</small></div>
        <div className="owner-period-tabs" role="group" aria-label="Filter periode ringkasan">
          {periodOptions.map(option=><button key={option.id} className={period===option.id?'owner-period-tab active':'owner-period-tab'} aria-pressed={period===option.id} aria-label={`Periode ${option.label}`} onClick={()=>setPeriod(option.id)}>{option.label}</button>)}
        </div>
        {period==='custom'&&<div className="owner-period-custom">
          <label>Dari <input type="date" aria-label="Tanggal mulai ringkasan" value={customStart} max={customEnd||today} onChange={event=>setCustomStart(event.target.value)}/></label>
          <label>Sampai <input type="date" aria-label="Tanggal akhir ringkasan" value={customEnd} min={customStart} max={today} onChange={event=>setCustomEnd(event.target.value)}/></label>
        </div>}
        {period==='custom'&&range.preset!=='custom'&&<p className="dashboard-notice" role="status">Rentang kustom belum lengkap. Menampilkan tujuh hari terakhir sampai kedua tanggal valid.</p>}
      </section>

      <section className="owner-stats dashboard-stats" aria-label="Ringkasan omzet dan laba">
        <article className="dashboard-hero" data-metric="paid-revenue">
          <div className="dashboard-hero-main"><span>Omzet lunas</span><strong>{amount(m.netSales)}</strong><small>{hasSales?`${m.transactions} transaksi lunas · ${m.items} item terjual`:'Belum ada transaksi lunas pada periode ini.'}</small>
            {hasSales&&<small className="dashboard-comparison">{m.revenueDelta==null?'Belum ada pembanding omzet yang valid':`${m.revenueDelta>=0?'+':''}${percent(m.revenueDelta)} vs periode sebelumnya`}</small>}
          </div>
          <div className="dashboard-tender"><div><span>Tunai</span><b>{amount(m.cashReceived)}</b></div><div><span>QRIS lunas</span><b>{amount(m.qrisReceived)}</b></div></div>
          <small className="dashboard-scope">Hanya transaksi selesai yang lunas menurut catatan, termasuk QRIS yang dikonfirmasi manual. Pesanan belum dibayar dan transaksi dibatalkan tidak masuk omzet. Laba operasional mengikuti cakupan omzet lunas, bukan laba rugi akrual.</small>
        </article>
        <Metric label="HPP terverifikasi" value={hasSales?amount(m.hpp):'—'} hint={hppHint} kind={hasSales&&!m.hppComplete?'dashboard-missing':''}/>
        <Metric label="Laba kotor" value={hasSales?amount(m.grossProfit):'—'} hint={grossHint}/>
        <Metric label="Biaya tercatat" value={amount(m.expenses)} hint={m.expenses==null?`${m.expenseMissingCount} catatan biaya tidak valid`:`${m.expenseCount} catatan biaya periode ini`}/>
        <Metric label="Laba bersih operasional" value={hasOperatingData?amount(netResult):'—'} hint={hasOperatingData||hasUnplacedFinancial?netHint:'Belum ada penjualan atau biaya tercatat'}/>
        {!m.hppComplete&&hasSales&&<p className="dashboard-notice" role="status">HPP belum lengkap. Laba kotor dan laba bersih tidak ditampilkan sampai biaya historis dapat dihitung tanpa estimasi harga sekarang.</p>}
        {Object.values(unplaced).some(count=>count>0)&&<p className="dashboard-notice" role="status">Catatan tanpa tanggal valid tidak dimasukkan ke periode: {unplaced.sales} penjualan, {unplaced.expenses} biaya, {unplaced.opnames} opname, {unplaced.closedShifts} shift tutup.</p>}
      </section>

      <section className="dashboard-ops" aria-label="Tindak lanjut outlet">
        <article className="owner-panel dashboard-operation">
          <div className="dashboard-operation-head"><div><h2>Belum lunas</h2><p className="owner-muted">Di luar omzet lunas periode ini</p></div></div>
          <strong className="dashboard-operation-value">{amount(m.unpaidOutstanding)}</strong>
          <p>{m.unpaidCount} transaksi belum lunas / kurang bayar.</p>
          {m.unconfirmedQrisCount>0&&<p className="dashboard-alert-text">{m.unconfirmedQrisCount} QRIS ({amount(m.unconfirmedQrisAmount)}) belum memiliki catatan konfirmasi manual; tidak diasumsikan lunas.</p>}
          {m.invalidCount>0&&<p className="dashboard-alert-text">{m.invalidCount} transaksi tidak dapat divalidasi.</p>}
          {m.voidCount+m.refundCount>0&&<p className="owner-muted">{m.voidCount} void · {m.refundCount} refund dikecualikan.</p>}
        </article>
        <article className="owner-panel dashboard-operation">
          <div className="dashboard-operation-head"><div><h2>Selisih kas</h2><p className="owner-muted">Shift ditutup dalam periode</p></div></div>
          <strong className={`dashboard-operation-value ${cashResult!=null&&cashResult!==0?'dashboard-alert-text':''}`}>{signed(cashResult)}</strong>
          <p>{cashHint}</p>
          {(cashVariance.missingCount>0||unplaced.closedShifts>0)&&<p className="owner-muted">Belum lengkap: {cashVariance.countedCount>0?`subtotal dari shift yang bisa diperiksa ${signed(cashVariance.knownDifference)}.`:'belum ada penghitungan kas valid.'}</p>}
          {cashVariance.countedCount>0&&<div className="dashboard-reconcile"><span>Kurang {amount(cashVariance.shortage)}</span><span>Lebih {amount(cashVariance.surplus)}</span></div>}
          <p className="owner-muted">Shift aktif tidak dianggap sudah dihitung.</p>
        </article>
        <article className="owner-panel dashboard-operation dashboard-stock">
          <div className="dashboard-operation-head"><div><h2>Stok di bawah minimum</h2><p className="owner-muted">Kondisi stok sekarang, bukan historis periode</p></div><button className="owner-ghost" onClick={()=>goTab('stok')}>Buka stok</button></div>
          <strong className="dashboard-operation-value">{isMasterDataset&&countedIngredients===0?'—':`${lowStock.length} bahan`}</strong>
          {store.ingredients.length===0?<Empty>Belum ada bahan baku terdaftar.</Empty>:isMasterDataset&&countedIngredients===0?<p>Saldo awal belum dihitung. Belum dapat menilai stok minimum.</p>:lowStock.length===0?<p>{summary.stockInvalidCount>0||summary.stockUnresolvedUsageCount>0?'Belum dapat memastikan seluruh stok berada di atas minimum.':summary.stockLegacyUsageCount>0?'Belum ada peringatan dari stok sistem; periksa stok fisik.':isMasterDataset&&unknownOpening>0?'Bahan yang sudah dihitung tidak di bawah minimum.':'Bahan yang tercatat tidak di bawah batas minimum.'}</p>:<div className="dashboard-stock-list">{lowStock.slice(0,6).map(row=><div key={row.ingredientId}><div><strong>{row.name}</strong><span>Stok {qty(row.stock)} · min {qty(row.minStock)} {row.unit}</span></div><b>{qty(Math.max(0,row.minStock-row.stock))} {row.unit}</b></div>)}</div>}
          {unknownOpening>0&&<p className="dashboard-notice">{unknownOpening} bahan belum punya saldo awal fisik. Tidak dihitung sebagai stok nol atau kekurangan.</p>}
          {lowStock.length>6&&<small className="owner-muted">+{lowStock.length-6} bahan lain, lihat Bahan & stok.</small>}
          {summary.stockLegacyUsageCount>0&&<p className="dashboard-notice">Stok teoretis mengandung estimasi pemakaian dari {summary.stockLegacyUsageCount} transaksi tanpa snapshot resep. Periksa stok fisik.</p>}
          {summary.stockInvalidCount>0&&<p className="dashboard-notice">{summary.stockInvalidCount} bahan tidak memiliki stok atau batas minimum yang valid; belum dapat diperiksa.</p>}
          {summary.stockUnresolvedUsageCount>0&&<p className="dashboard-notice">{summary.stockUnresolvedUsageCount} pemakaian historis belum memiliki resep yang bisa ditelusuri; stok perlu diverifikasi fisik.</p>}
        </article>
      </section>

      <section className="owner-insight-grid">
        <article className="owner-panel owner-trend-panel">
          <div className="owner-panel-head"><div><h2>Tren penjualan lunas</h2><p className="owner-muted">{periodLabel} • total {amount(m.netSales)}</p></div></div>
          {hasSales&&<div className="owner-chart-kpis"><div><span>Rata-rata / hari</span><b>{amount(m.averageDailyRevenue)}</b></div><div><span>Rata-rata transaksi</span><b>{amount(m.averageTicket)}</b></div><div><span>Transaksi lunas</span><b>{m.transactions}</b></div></div>}
          <TrendChart points={summary.trend}/>
        </article>
        <article className="owner-panel owner-payment-panel">
          <div className="owner-panel-head"><div><h2>Komposisi pembayaran</h2><p className="owner-muted">Hanya nominal transaksi lunas.</p></div></div>
          <PaymentDonut slices={summary.payments} total={m.netSales}/>
        </article>
      </section>
      <section className="owner-quick" aria-label="Aksi cepat pemilik">
        <button onClick={()=>goTab('menu')}><span className="owner-quick-icon"><Plus size={17}/></span><div><strong>Menu baru</strong><small>Tambah menu, foto, dan resep</small></div><ArrowRight size={16}/></button>
        <button onClick={()=>goTab('stok')}><span className="owner-quick-icon"><Boxes size={17}/></span><div><strong>Catat pembelian</strong><small>Beberapa bahan sekaligus</small></div><ArrowRight size={16}/></button>
        <button onClick={()=>goTab('pengaturan')}><span className="owner-quick-icon"><Printer size={17}/></span><div><strong>Atur printer</strong><small>Kertas 58/80 mm & cetak otomatis</small></div><ArrowRight size={16}/></button>
      </section>
      <div className="owner-two-col">
        <section className="owner-panel"><div className="owner-panel-head"><div><h2>Menu terlaris</h2><p className="owner-muted">Berdasarkan item transaksi lunas • {activeMenus} menu aktif.</p></div><button className="owner-link" onClick={()=>goTab('laporan')}>Lihat laporan</button></div>
          {top.length===0?<Empty>Belum ada penjualan lunas pada periode ini.</Empty>:<div className="owner-rank-list">{top.map((item,index)=><div className="owner-rank-row" key={item.id}><span className="owner-rank">{index+1}</span><div><strong>{item.name}</strong><small>{item.qty} porsi terjual</small></div><b>{money(item.revenue)}</b></div>)}</div>}
        </section>
        <section className="owner-panel"><div className="owner-panel-head"><div><h2>Kanal pesanan</h2><p className="owner-muted">Kontribusi penjualan lunas per tipe.</p></div></div><BarList rows={summary.channels.map(channel=>({key:channel.key,label:channel.label,value:channel.revenue,meta:`${percent(channel.share)} • ${channel.transactions} transaksi`}))}/></section>
      </div>
      <div className="owner-two-col">
        <section className="owner-panel"><div className="owner-panel-head"><div><h2>Kategori teratas</h2><p className="owner-muted">Kontribusi penjualan lunas per kategori.</p></div></div><BarList rows={summary.categories.slice(0,6).map(category=>({key:category.key,label:category.label,value:category.revenue,meta:`${percent(category.share)} • ${category.items} item`}))}/></section>
        <section className="owner-panel"><div className="owner-panel-head"><div><h2>Pola jam pesanan</h2><p className="owner-muted">Distribusi transaksi lunas sepanjang hari WIB.</p></div><span className="owner-pill"><Clock3 size={11}/> 24 jam</span></div><HourChart hours={summary.hours} peakHour={summary.peakHour}/></section>
      </div>
    </div>
  )
}
