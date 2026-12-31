import type { AppSettings, ReceiptAlign, ReceiptFontSize } from '../domain/settings'
import type { PreOrder, Transaction } from '../domain/pos'
import { historyWibTimestamp } from '../domain/transaction-history'
import { getPrinterTransportStatus, sendReceiptText } from './printer-connection'

export type ReceiptBranding = {
  businessName?: string
  outletName?: string
  outletPhone?: string
  footer?: string
  promo?: string
  paperWidth?: 58 | 80
  headerAlign?: ReceiptAlign
  footerAlign?: ReceiptAlign
  fontSize?: ReceiptFontSize
  showOrderType?: boolean
  showPaymentDetail?: boolean
  copies?: number
  stagingDataset?: 'demo' | 'master'
  reprint?: boolean
}

const fallback: Required<ReceiptBranding> = {
  businessName: 'SABANA FRIED CHICKEN',
  outletName: 'Outlet utama',
  outletPhone: '',
  footer: 'Terima kasih',
  promo: '',
  paperWidth: 58,
  headerAlign: 'left',
  footerAlign: 'left',
  fontSize: 'normal',
  showOrderType: true,
  showPaymentDetail: true,
  copies: 1,
  stagingDataset:'demo',
  reprint:false,
}

const money = (value: number) => `Rp${value.toLocaleString('id-ID')}`

function resolveBranding(branding: ReceiptBranding = {}): Required<ReceiptBranding> {
  return {
    businessName: branding.businessName?.trim() || fallback.businessName,
    outletName: branding.outletName?.trim() || fallback.outletName,
    outletPhone: branding.outletPhone?.trim() ?? '',
    footer: branding.footer?.trim() || fallback.footer,
    promo: branding.promo?.trim() ?? '',
    paperWidth: branding.paperWidth === 80 ? 80 : fallback.paperWidth,
    headerAlign: branding.headerAlign === 'center' ? 'center' : fallback.headerAlign,
    footerAlign: branding.footerAlign === 'center' ? 'center' : fallback.footerAlign,
    fontSize: branding.fontSize === 'compact' || branding.fontSize === 'large' ? branding.fontSize : fallback.fontSize,
    showOrderType: branding.showOrderType !== false,
    showPaymentDetail: branding.showPaymentDetail !== false,
    copies: Math.min(3, Math.max(1, Math.trunc(branding.copies ?? fallback.copies))),
    stagingDataset:branding.stagingDataset==='master'?'master':'demo',
    reprint:branding.reprint===true,
  }
}

export function brandingFromSettings(settings: AppSettings, stagingDataset?:'master'): ReceiptBranding {
  return {
    businessName: settings.businessName,
    outletName: settings.outletName,
    outletPhone: settings.outletPhone,
    footer: settings.receiptFooter,
    promo: settings.receiptPromo,
    paperWidth: settings.printer.paperWidth,
    headerAlign: settings.printer.headerAlign,
    footerAlign: settings.printer.footerAlign,
    fontSize: settings.printer.fontSize,
    showOrderType: settings.printer.showOrderType,
    showPaymentDetail: settings.printer.showPaymentDetail,
    copies: settings.printer.copies,
    stagingDataset,
  }
}

function alignLine(text: string, width: number, align: ReceiptAlign): string {
  const clipped = text.length > width ? text.slice(0, width) : text
  if (align === 'left') return clipped
  return `${' '.repeat(Math.max(0, Math.floor((width - clipped.length) / 2)))}${clipped}`
}

/** Bungkus teks per kata agar tidak terpotong oleh lebar kertas thermal. */
function wrapLine(text: string, width: number): string[] {
  const lines: string[] = []
  let rest = text.trim()
  while (rest.length > width) {
    let cut = rest.lastIndexOf(' ', width)
    if (cut <= 0) cut = width
    lines.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) lines.push(rest)
  return lines
}

/** Teks struk siap kirim ke printer thermal 58/80 mm. */
export function buildReceiptText(transaction: Transaction, branding: ReceiptBranding = {}): string {
  const config = resolveBranding(branding)
  const width = config.paperWidth === 80 ? 42 : 32
  const line = '-'.repeat(width)
  const row = (label: string, value: string) => `${label}${' '.repeat(Math.max(1, width - label.length - value.length))}${value}`
  const rows: string[] = []
  if(transaction.number==='TES-PRINTER')rows.push(alignLine('UJI PRINTER - BUKAN TRANSAKSI',width,'center'))
  else if(import.meta.env?.VITE_PRODUCTION_POS!=='1'){
    if(import.meta.env?.VITE_STANDALONE_SESSION === '1')rows.push(alignLine('STAGING - BUKAN BUKTI BAYAR',width,'center'))
    else if(config.stagingDataset==='master'){rows.push(alignLine('MASTER IMPOR - STAGING',width,'center'));rows.push(alignLine('SIMULASI - BUKAN BUKTI BAYAR',width,'center'))}
    else if (import.meta.env?.VITE_SITES_AUTH === '1' || transaction.note?.includes('DATA DUMMY')) rows.push(alignLine('DATA DUMMY - BUKAN BUKTI BAYAR', width, 'center'))
  }
  rows.push(alignLine(config.businessName.toUpperCase(), width, config.headerAlign))
  if (config.outletName) rows.push(alignLine(config.outletName, width, config.headerAlign))
  if (config.outletPhone) rows.push(alignLine(config.outletPhone, width, config.headerAlign))
  rows.push(line)
  if(config.reprint)rows.push(alignLine('SALINAN - CETAK ULANG',width,'center'))
  rows.push(transaction.number)
  rows.push(new Date(transaction.createdAt).toLocaleString('id-ID'))
  if (config.showOrderType) rows.push(`Tipe: ${transaction.orderType}`)
  rows.push(line)
  for (const item of transaction.items) {
    const label = `${item.qty}x ${item.name}`
    rows.push(label.length > width ? `${label.slice(0, width - 1)}…` : label)
    const amount = money(item.price * item.qty)
    rows.push(row('', amount))
  }
  rows.push(line)
  rows.push(row('TOTAL', money(transaction.subtotal)))
  if (config.showPaymentDetail) {
    rows.push(row('BAYAR', money(transaction.paidAmount)))
    rows.push(row('KEMBALI', money(transaction.change)))
    rows.push(`Metode: ${transaction.paymentMethod}`)
    if(transaction.paymentMethod==='QRIS')rows.push('QRIS terkonfirmasi manual')
  }
  if (transaction.status !== 'completed') rows.push(`STATUS: ${transaction.status.toUpperCase()}`)
  rows.push(line)
  for (const footerLine of config.footer.split('\n')) rows.push(alignLine(footerLine, width, config.footerAlign))
  const promoLines = config.promo.split('\n').map((promoLine) => promoLine.trim()).filter(Boolean).slice(0, 3)
  if (promoLines.length > 0) {
    rows.push(line)
    for (const promoLine of promoLines) {
      for (const wrapped of wrapLine(promoLine, width)) rows.push(alignLine(wrapped, width, 'center'))
    }
  }
  return rows.join('\n')
}

/** The unique stored pre-order ID is its receipt reference (no new sale number). */
export function preOrderReference(order: Pick<PreOrder,'id'>):string {return 'PO-'+order.id.slice(-8).toUpperCase()}

/** Booking/DP evidence is not a sale receipt. A later completed order can instead
 * show the recorded settlement; no payment provider or stock mutation occurs. */
export function buildPreOrderReceiptText(order:PreOrder, branding:ReceiptBranding={}, linked?:Transaction):string {
  const config=resolveBranding(branding),width=config.paperWidth===80?42:32,line='-'.repeat(width)
  const rows:string[]=[]
  const clean=(v:string)=>v.replace(/[\x00-\x1f\x7f]/g,' ')
  const add=(v:string)=>rows.push(...wrapLine(clean(v),width))
  const pair=(label:string,value:string)=>{if(label.length+value.length+1>width){add(label);add(value)}else rows.push(label+' '.repeat(width-label.length-value.length)+value)}
  if(import.meta.env?.VITE_PRODUCTION_POS!=='1'){
    if(import.meta.env?.VITE_STANDALONE_SESSION==='1')add('STAGING - BUKAN BUKTI BAYAR')
    else if(config.stagingDataset==='master'){add('MASTER IMPOR - STAGING');add('SIMULASI - BUKAN BUKTI BAYAR')}
    else if(import.meta.env?.VITE_SITES_AUTH==='1')add('DATA DUMMY - BUKAN BUKTI BAYAR')
  }
  for(const v of [config.businessName.toUpperCase(),config.outletName,config.outletPhone])if(v)for(const part of wrapLine(clean(v),width))rows.push(alignLine(part,width,config.headerAlign))
  rows.push(line)
  const validLink=Boolean(linked&&order.transactionId&&linked.id===order.transactionId)
  const inactive=order.status==='cancelled'||(validLink&&linked?.status!=='completed')
  const settled=order.status==='completed'&&validLink&&linked?.status==='completed'
  add(settled?'BUKTI PELUNASAN PRE-ORDER':'BUKTI PRE-ORDER / DP')
  if(config.reprint)add('SALINAN - CETAK ULANG')
  add(preOrderReference(order));add('ID: '+order.id)
  add('Dipesan: '+historyWibTimestamp(order.createdAt)+' WIB')
  // datetime-local from the pickup form is an outlet wall time, not UTC.
  const pickup=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(order.pickupAt)?order.pickupAt+'+07:00':order.pickupAt
  add('Ambil: '+historyWibTimestamp(pickup)+' WIB')
  add('Nama: '+order.customerName)
  if(config.showOrderType)add('Tipe: '+order.orderType)
  if(validLink&&linked)add('Struk: '+linked.number)
  rows.push(line)
  for(const item of order.items){add(item.qty+'x '+item.name);pair('',money(item.price*item.qty))}
  rows.push(line);pair('TOTAL PESANAN',money(order.total));pair('DP TERCATAT',money(order.dp))
  if(order.dp>0)add('Metode DP: '+(order.paymentMethod==='QRIS'?'QRIS manual':order.paymentMethod==='Unpaid'?'Belum dibayar':order.paymentMethod))
  if(inactive){add(order.status==='cancelled'?'STATUS: DIBATALKAN':`STATUS TRANSAKSI: ${linked?.status==='refunded'?'REFUND':'VOID'}`);add('Bukan bukti lunas. Periksa pengembalian dana.')}
  else if(settled){pair('PELUNASAN',money(Math.max(0,order.total-order.dp)));pair('SISA',money(0));if(order.total>order.dp)add('Metode pelunasan: '+(order.paymentMethod==='QRIS'?'QRIS manual':order.paymentMethod));add('STATUS: LUNAS TERCATAT')}
  else if((order.status==='completed'||order.status==='processing')&&!validLink){add('STATUS: PERLU VERIFIKASI');add('Referensi penjualan belum valid.')}
  else {pair('SISA',money(Math.max(0,order.total-order.dp)));add(order.status==='processing'?'STATUS: DIPROSES':order.status==='dp_received'?'STATUS: DP DITERIMA':'STATUS: PESANAN DICATAT');add(order.dp===0?'Belum ada DP. Bukan bukti bayar.':order.dp===order.total?'DP penuh; bukan struk penjualan.':'Bukti DP, bukan bukti lunas.');if(order.paymentMethod==='QRIS'&&order.dp>0)add('QRIS dicatat manual')}
  rows.push(line);for(const v of config.footer.split('\n'))for(const part of wrapLine(clean(v),width))rows.push(alignLine(part,width,config.footerAlign))
  return rows.join('\n')
}

export function printPreOrderReceiptPreferred(order:PreOrder, branding:ReceiptBranding={}, linked?:Transaction):Promise<PrintOutcome>{
  return printTextPreferred(buildPreOrderReceiptText(order,branding,linked),preOrderReference(order),branding)
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function openReceiptWindow(title: string, text: string, config: Required<ReceiptBranding>): boolean {
  if (typeof window === 'undefined') return false
  const width = config.paperWidth === 80 ? '80mm' : '58mm'
  const baseSize = config.paperWidth === 80 ? 12 : 11
  const fontSize = config.fontSize === 'compact' ? baseSize - 1 : config.fontSize === 'large' ? baseSize + 2 : baseSize
  const lineHeight = config.fontSize === 'compact' ? 1.3 : config.fontSize === 'large' ? 1.55 : 1.45
  const win = window.open('', '_blank', 'width=420,height=680')
  if (!win) return false
  const copies = Array.from({ length: config.copies }, () => `<pre>${escapeHtml(text)}</pre>`).join('')
  win.document.write(`<!doctype html><html><head><title>${escapeHtml(title)}</title><style>\n    @page { size: ${width} auto; margin: 3mm; }\n    body { margin: 0; width: ${width}; padding: 0; background: #fff; color: #000; }\n    pre { margin: 0; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: ${fontSize}px; line-height: ${lineHeight}; white-space: pre-wrap; page-break-after: always; }\n    pre:last-child { page-break-after: auto; }\n  </style></head><body>${copies}</body></html>`)
  win.document.close()
  win.focus()
  win.print()
  return true
}

export type PrintOutcome =
  | { mode: 'native'; deviceName: string }
  | { mode: 'bluetooth'; deviceName: string }
  | { mode: 'dialog' }
  | { mode: 'blocked' }
  | { mode: 'busy' }
  | { mode: 'failed'; error: string }

export function printOutcomeMessage(outcome: PrintOutcome): string {
  if (outcome.mode === 'native') return `Struk dikirim ke ${outcome.deviceName} (native). Periksa hasil cetak fisik.`
  if (outcome.mode === 'bluetooth') return `Struk dikirim ke ${outcome.deviceName} (Bluetooth). Periksa hasil cetak fisik.`
  if (outcome.mode === 'dialog') return 'Dialog cetak dibuka. Hasil cetak fisik belum diverifikasi.'
  if (outcome.mode === 'busy') return 'Printer masih memproses kiriman lain. Tunggu dan periksa hasil sebelum cetak ulang.'
  if (outcome.mode === 'failed') return `Status cetak belum terkonfirmasi: ${outcome.error}. Periksa struk fisik sebelum cetak ulang.`
  return 'Dialog cetak diblokir. Gunakan riwayat untuk cetak ulang jika diperlukan.'
}

// A printer byte stream is not a transaction and must not interleave jobs.
// No auto-retry/fallback after a failed or ambiguous send (it may be partial).
let printInFlight=false
async function printTextPreferred(text: string, title: string, branding: ReceiptBranding = {}): Promise<PrintOutcome> {
  if(printInFlight)return {mode:'busy'}
  printInFlight=true
  try {
    const config = resolveBranding(branding)
    const active = getPrinterTransportStatus()
    if (active.kind === 'native' || active.canSend) {
      await sendReceiptText(text, config.copies, config.fontSize)
      const deviceName = active.deviceName ?? 'Printer thermal'
      return { mode: active.kind === 'native' ? 'native' : 'bluetooth', deviceName }
    }
    return openReceiptWindow(title, text, config) ? { mode: 'dialog' } : { mode: 'blocked' }
  } catch (error) {
    return { mode: 'failed', error: error instanceof Error ? error.message : 'Gagal mengirim ke printer' }
  } finally { printInFlight=false }
}

/** Cetak lewat printer Bluetooth jika terhubung; jika tidak, pakai dialog print WebView. */
export function printReceiptPreferred(transaction: Transaction, branding: ReceiptBranding = {}): Promise<PrintOutcome> {
  return printTextPreferred(buildReceiptText(transaction, branding), transaction.number, branding)
}

function testTransaction(): Transaction {
  return {
    id: 'test-print',
    number: 'TES-PRINTER',
    createdAt: new Date().toISOString(),
    orderType: 'Takeaway',
    paymentMethod: 'Cash',
    items: [{ id: 'contoh', name: 'Contoh menu', category: 'Contoh', price: 15000, qty: 1 }],
    subtotal: 15000,
    paidAmount: 20000,
    change: 5000,
    status: 'completed',
    shiftId: '',
  }
}

export function buildTestReceiptText(branding: ReceiptBranding = {}): string {
  return buildReceiptText(testTransaction(), branding)
}

export function printTestReceiptPreferred(branding: ReceiptBranding = {}): Promise<PrintOutcome> {
  return printTextPreferred(buildTestReceiptText(branding), 'Tes printer', branding)
}
