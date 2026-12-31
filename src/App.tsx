import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type Dispatch, type SetStateAction } from 'react'
import { Banknote, ChefHat, ChevronRight, Cloud, CreditCard, History, MoreHorizontal, SlidersHorizontal, Moon, Package, Plus, Printer, Receipt, Save, ShoppingBag, Sun } from 'lucide-react'
import { cashMovementsForShift, cashSalesForShift, cashShortAgainstFloat, expectedCashForShift, handoverToOwner, type CartItem, type CashMovement, type HeldOrder, type PaymentMethod, type PosStore, type PreOrder, type Shift, type Transaction } from './domain/pos'
import { createAndStoreBackup, ensureDailyBackup } from './lib/backup'
import { snapshotCartItems } from './domain/inventory'
import { wibDateInputValue } from './domain/owner-dashboard'
import { emptyHistoryFilters, filterTransactions, historyDateError, historyFilterCount, historyWibTimestamp, type HistoryFilters } from './domain/transaction-history'
import type { AppSettings } from './domain/settings'
import { mergeSettings } from './domain/settings-merge'
import { rebaseCheckout } from './domain/checkout-rebase'
import { cashQuickAmounts, topPaidMenuIds } from './domain/cashier'
import { createId } from './lib/id'
import { getOnlineDriver, isOnlineMode } from './lib/online'
import { loadPosStore, savePosStore } from './lib/persistence'
import { describeStorageError } from './lib/storage'
import { brandingFromSettings, printOutcomeMessage, printReceiptPreferred, printPreOrderReceiptPreferred, preOrderReference } from './lib/receipt'
import { Dialog } from './components/Dialog'
import { MenuThumb } from './components/MenuThumb'
import type { OwnerTab } from './screens/owner/types'
import { incompleteRecipeMenus, missingOpeningIngredients, insufficientStockIngredients } from './lib/master-stock-ui'

// Mode pemilik tidak pernah dibuka kasir, jadi chunk-nya dipisah dari bundle awal.
// Chunk diambil di latar belakang saat kasir bekerja, lalu dipakai langsung —
// tanpa batas Suspense, sehingga mode pemilik tetap terbuka seketika.
type OwnerScreenComponent = ComponentType<{
  store: PosStore
  setStore: Dispatch<SetStateAction<PosStore>>
  onBack: () => void
  darkMode: boolean
  onToggleTheme: () => void
  initialTab?: OwnerTab
  isMasterDataset?: boolean
  onTabChange?: (tab: OwnerTab) => void
  onSyncGuard?: (blocked: boolean) => void
  syncLabel?: string
  saveCloudSettings?: (settings:AppSettings)=>void
  settingsLocked?: boolean
  settingsPosting?: boolean
  settingsError?: string
  discardCloudSettings?: ()=>void
}>

type OrderType = 'Takeaway' | 'Dine in' | 'GoFood' | 'GrabFood' | 'ShopeeFood'
type Payment = 'Cash' | 'QRIS'
type MenuItem = { id: string; name: string; category: string; price: number; emoji: string; imageUrl?: string }
type CartLine = MenuItem & { qty: number }
const persistCartLine = ({imageUrl,...line}:CartLine):CartItem=>({...line,...(imageUrl&&!/^data:image\//i.test(imageUrl)?{imageUrl}:{})})
type PendingCommit = { next: PosStore; kind: 'checkout' | 'preorder-create' | 'preorder-start' | 'preorder-settle' | 'void' | 'settings'; settingsBase?:AppSettings; settingsDraft?:AppSettings; success: string; receipt?: Transaction; preOrderReceiptId?: string }
const orderTypes: OrderType[] = ['Takeaway', 'Dine in', 'GoFood', 'GrabFood', 'ShopeeFood']
const orderIcons: Record<OrderType, string> = { Takeaway: '/icons/takeaway.svg', 'Dine in': '/icons/dine-in.svg', GoFood: '/icons/gofood.svg', GrabFood: '/icons/grabfood.svg', ShopeeFood: '/icons/shopeefood.svg' }
const d1Mode = import.meta.env.VITE_POS_BACKEND === 'd1'
const money = (n: number) => `Rp${n.toLocaleString('id-ID')}`

type AppProps = { storageWarning?: string; isMasterDataset?: boolean; onDatasetGuard?: (reason: string | null) => void }

export function App({ storageWarning, isMasterDataset=false, onDatasetGuard }: AppProps = {}) {
  const [screen, setScreen] = useState<'pos' | 'owner'>('pos')
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' ? true : navigator.onLine)
  const [category, setCategory] = useState('Semua')
  const [menuSearch, setMenuSearch] = useState('')
  const [mobileCartOpen, setMobileCartOpen] = useState(false)
  const [cart, setCart] = useState<CartLine[]>([])
  const [orderType, setOrderType] = useState<OrderType>('Takeaway')
  const [payment, setPayment] = useState<Payment>('Cash')
  const [preOrderPayment, setPreOrderPayment] = useState<Payment>('Cash')
  const [printPreOrderAfterSave,setPrintPreOrderAfterSave]=useState(true)
  const [qrisConfirmed, setQrisConfirmed] = useState(false)
  const [qrisAmount, setQrisAmount] = useState('')
  const [qrisReference, setQrisReference] = useState('')
  const [preOrderQrisConfirmed, setPreOrderQrisConfirmed] = useState(false)
  const [confirmedSettlementId, setConfirmedSettlementId] = useState('')
  const [posting, setPosting] = useState(false)
  const [commitQueued, setCommitQueued] = useState(false)
  const printingRef=useRef(false)
  const [printingReceiptId,setPrintingReceiptId]=useState<string|null>(null)
  const [receiptPrintStatuses,setReceiptPrintStatuses]=useState<Record<string,string>>({})
  const [commitError, setCommitError] = useState('')
  const [settingsCanDiscard,setSettingsCanDiscard]=useState(false)
  const postingRef = useRef(false)
  const pendingCommitRef = useRef<PendingCommit | null>(null)
  const commitLocked = posting || commitQueued
  const [modal, setModal] = useState<'checkout' | 'more' | 'history' | 'transaction-detail' | 'preorder' | 'preorder-list' | 'held-orders' | 'cash-movement' | 'close-shift' | 'open-shift' | null>(null)
  const [message, setMessage] = useState('')
  const [cash, setCash] = useState('')
  const [cashPresetSelected, setCashPresetSelected] = useState(false)
  const [deliveryNote, setDeliveryNote] = useState('')
  const [dp, setDp] = useState('')
  const [cashMovementType, setCashMovementType] = useState<'in' | 'out'>('in')
  const [movementAmount, setMovementAmount] = useState('')
  const [movementNote, setMovementNote] = useState('')
  const [actualCash, setActualCash] = useState('')
  const [closeShiftNote, setCloseShiftNote] = useState('')
  const [openingFloat, setOpeningFloat] = useState('350000')
  const [openingNote, setOpeningNote] = useState('')
  const [historyPage, setHistoryPage] = useState(1)
  const [historyFilters,setHistoryFilters]=useState<HistoryFilters>(emptyHistoryFilters)
  const [historyFilterOpen,setHistoryFilterOpen]=useState(false)
  const [selectedTransactionId, setSelectedTransactionId] = useState('')
  const [voidReason, setVoidReason] = useState('')
  const [returnStockConfirmed,setReturnStockConfirmed] = useState(false)
  const [refundQrisConfirmed,setRefundQrisConfirmed] = useState(false)
  const [preOrderCustomer, setPreOrderCustomer] = useState('')
  const [preOrderPickup, setPreOrderPickup] = useState('')
  const [store, setStoreState] = useState<PosStore>(() => loadPosStore({ seed: !isOnlineMode() }))
  const [activeShiftId, setActiveShiftId] = useState(() => store.shifts.find((shift) => shift.status === 'open')?.id ?? '')
  const [ownerTab, setOwnerTab] = useState<OwnerTab>('ringkasan')
  const [storageError, setStorageError] = useState('')
  const [storageWarningDismissed, setStorageWarningDismissed] = useState(false)
  const [closingShift, setClosingShift] = useState(false)
  const [OwnerScreenView, setOwnerScreenView] = useState<OwnerScreenComponent | null>(null)
  useEffect(()=>{
    const reason=commitLocked||closingShift?'Penyimpanan transaksi masih berjalan.':storageError?'Selesaikan kegagalan penyimpanan terlebih dahulu.':modal?'Tutup dialog transaksi sebelum berpindah data.':cart.length>0?'Selesaikan atau tahan keranjang sebelum berpindah data.':screen==='owner'?'Kembali ke Kasir untuk menghindari kehilangan formulir yang belum disimpan.':null
    onDatasetGuard?.(reason)
  },[onDatasetGuard,commitLocked,closingShift,storageError,modal,cart.length,screen])

  const storeRef = useRef(store)
  // Keep the latest local edit synchronously visible to an in-flight refresh.
  const setStore: Dispatch<SetStateAction<PosStore>> = useCallback((update) => {
    const next=typeof update==='function'?update(storeRef.current):update
    storeRef.current=next
    setStoreState(next)
  },[])
  const lastSavedRef = useRef<PosStore | null>(null)
  const darkMode = store.settings.theme === 'dark'
  const toggleTheme = () => setStore((current) => ({ ...current, settings: { ...current.settings, theme: current.settings.theme === 'dark' ? 'light' : 'dark' } }))
  const held = store.heldOrders
  const menu: MenuItem[] = store.menus.filter((item) => item.active).map((item) => ({ id: item.id, name: item.name, category: item.category, price: item.price, emoji: item.emoji, imageUrl: item.imageUrl }))
  const topMenuIds = useMemo(() => topPaidMenuIds(store.transactions, store.menus, 4), [store.transactions,store.menus])
  const quickMenuItems = topMenuIds.length
    ? topMenuIds.flatMap(id => menu.filter(item => item.id === id))
    : menu.slice(0, 4)

  const activeShift = store.shifts.find((shift) => shift.id === activeShiftId && shift.status === 'open')
  const shiftCash = activeShift ? cashSalesForShift(store, activeShift.id) : 0
  const shiftQris = activeShift ? store.transactions.filter((item) => item.shiftId === activeShift.id && item.paymentMethod === 'QRIS' && item.status === 'completed').reduce((sum, item) => sum + item.subtotal, 0) : 0
  const historyPageSize = 6
  const historyDay=wibDateInputValue(new Date())
  const sortedTransactions = useMemo(()=>filterTransactions(store.transactions,historyFilters),[store.transactions,historyFilters,historyDay])
  const historyPageCount = Math.max(1, Math.ceil(sortedTransactions.length / historyPageSize))
  const currentHistoryPage=Math.min(historyPage,historyPageCount)
  const historyPageItems = sortedTransactions.slice((currentHistoryPage - 1) * historyPageSize, currentHistoryPage * historyPageSize)
  const activeHistoryFilters=historyFilterCount(historyFilters)
  const historyFiltered=activeHistoryFilters>0||Boolean(historyFilters.query.trim())
  const historyError=historyDateError(historyFilters)
  const changeHistory=(patch:Partial<HistoryFilters>)=>{setHistoryFilters(current=>({...current,...patch}));setHistoryPage(1)}
  const resetHistory=()=>{setHistoryFilters(emptyHistoryFilters);setHistoryPage(1)}
  useEffect(()=>{if(historyPage>historyPageCount)setHistoryPage(historyPageCount)},[historyPage,historyPageCount])
  const selectedTransaction = store.transactions.find((item) => item.id === selectedTransactionId)
  const shiftCashIn = activeShift ? cashMovementsForShift(store, activeShift.id, 'in') : 0
  const shiftCashOut = activeShift ? cashMovementsForShift(store, activeShift.id, 'out') : 0
  const shiftExpectedCash = activeShift ? expectedCashForShift(store, activeShift) : 0
  // Kas fisik yang sudah dihitung kasir; null berarti hitungan belum diisi.
  const shiftCountedCash = actualCash.trim() !== '' && Number.isFinite(Number(actualCash)) ? Number(actualCash) : null
  // Setoran ke owner memakai kas fisik bila ada, selain itu perkiraan dari kas seharusnya.
  const shiftHandover = activeShift ? handoverToOwner(activeShift, shiftCountedCash ?? shiftExpectedCash) : 0
  const shiftHandoverShort = activeShift && shiftCountedCash !== null ? cashShortAgainstFloat(activeShift, shiftCountedCash) : 0
  useEffect(() => {
    if (postingRef.current || lastSavedRef.current === store) return
    let active = true
    void savePosStore(store)
      .then(() => { if (active) { lastSavedRef.current = store; setStorageError('') } })
      .catch((error: unknown) => { if (active) setStorageError(describeStorageError(error)) })
    return () => { active = false }
  }, [store])
  useEffect(() => {
    // Chunk mode pemilik diambil lebih awal agar terbuka tanpa jeda. Saat offline
    // chunk bisa gagal dimuat; percobaan diulang ketika mode pemilik dibuka.
    if (OwnerScreenView) return
    let active = true
    void import('./screens/OwnerScreen')
      .then((module) => { if (active) setOwnerScreenView(() => module.OwnerScreen) })
      .catch(() => { /* dicoba lagi saat mode pemilik dibuka */ })
    return () => { active = false }
  }, [OwnerScreenView, screen])
  // Refresh read-only views and idle cashier state in place. Editing, pending
  // payments and unsaved snapshots keep their original optimistic revision.
  const syncSafeRef=useRef(false)
  const cartRef=useRef(cart)
  useLayoutEffect(()=>{cartRef.current=cart},[cart])
  const ownerSyncBlocked=useRef(false)
  const guardOwnerSync=useCallback((blocked:boolean)=>{ownerSyncBlocked.current=blocked},[])
  const [syncState,setSyncState]=useState<'checking'|'synced'|'paused'|'offline'>('checking')
  const safeView=!commitLocked&&!closingShift&&!storageError&&
    (screen==='pos'?(!modal||modal==='history'||modal==='more'||modal==='held-orders'||(modal==='preorder-list'&&!confirmedSettlementId)):
      ownerTab!=='backup')
  useLayoutEffect(()=>{syncSafeRef.current=safeView},[safeView])
  const syncNow=useRef<()=>void>(()=>{})
  useEffect(()=>{
    const driver=getOnlineDriver()
    if(!driver?.refresh)return
    let alive=true, busy=false
    const tick=async()=>{
      if(!alive||busy||document.visibilityState==='hidden')return
      if(!navigator.onLine){setSyncState('offline');return}
      const canAccept=()=>alive&&syncSafeRef.current&&!ownerSyncBlocked.current&&!document.querySelector('.owner-layout [role=dialog]')&&!postingRef.current&&!pendingCommitRef.current&&lastSavedRef.current===storeRef.current
      if(!canAccept()){setSyncState('paused');return}
      busy=true
      try{
        const result=await driver.refresh!(next=>{
          if(!canAccept())return false
          lastSavedRef.current=next
          setStore(next)
          setActiveShiftId(id=>next.shifts.some(s=>s.id===id&&s.status==='open')?id:next.shifts.find(s=>s.status==='open')?.id??'')
          // Update an uncharged cart to the current catalog, including price.
          // A removed/inactive product is removed rather than sold at stale price.
          if(cartRef.current.some(line=>{const item=next.menus.find(m=>m.id===line.id&&m.active);return !item||item.price!==line.price||item.name!==line.name}))setMessage('Menu atau harga berubah dari HP lain. Periksa keranjang sebelum pembayaran.')
          setCart(current=>current.flatMap(line=>{
            const item=next.menus.find(m=>m.id===line.id&&m.active)
            return item?[{id:item.id,name:item.name,category:item.category,price:item.price,emoji:item.emoji,imageUrl:item.imageUrl,qty:line.qty}]:[]
          }))
          return true
        })
        if(alive)setSyncState(result==='deferred'?'paused':'synced')
      }catch{if(alive)setSyncState('offline')}
      finally{busy=false}
    }
    syncNow.current=()=>void tick()
    const timer=window.setInterval(()=>void tick(),5000)
    const wake=()=>void tick()
    window.addEventListener('online',wake);window.addEventListener('focus',wake)
    document.addEventListener('visibilitychange',wake)
    void tick()
    return()=>{alive=false;syncNow.current=()=>{};window.clearInterval(timer);window.removeEventListener('online',wake);window.removeEventListener('focus',wake);document.removeEventListener('visibilitychange',wake)}
  },[setStore])
  useEffect(()=>{if(safeView)syncNow.current()},[safeView])
  useEffect(() => {
    let active = true
    const runDailyBackup = () => {
      void ensureDailyBackup(storeRef.current).catch((error: unknown) => {
        if (active) setStorageError(`Backup harian gagal: ${describeStorageError(error)}`)
      })
    }
    runDailyBackup()
    const timer = window.setInterval(runDailyBackup, 30 * 60 * 1000)
    return () => { active = false; window.clearInterval(timer) }
  }, [])
  useEffect(() => { const goOnline = () => setOnline(true); const goOffline = () => setOnline(false); window.addEventListener('online', goOnline); window.addEventListener('offline', goOffline); return () => { window.removeEventListener('online', goOnline); window.removeEventListener('offline', goOffline) } }, [])
  useEffect(() => { if (!message) return; const timer = setTimeout(() => setMessage(''), 3000); return () => clearTimeout(timer) }, [message])

  const categories = ['Semua', ...store.categories.map((item) => item.name)]
  const activeCategory = categories.includes(category) ? category : 'Semua'
  const shiftSales = new Map<string, number>()
  if (activeShift) {
    for (const transaction of store.transactions) {
      if (transaction.shiftId !== activeShift.id || transaction.status !== 'completed') continue
      for (const item of transaction.items) shiftSales.set(item.id, (shiftSales.get(item.id) ?? 0) + item.qty)
    }
  }
  const filtered = menu
    .filter((item) => (activeCategory === 'Semua' || item.category === activeCategory) && (!menuSearch.trim() || `${item.name} ${item.category}`.toLocaleLowerCase('id-ID').includes(menuSearch.trim().toLocaleLowerCase('id-ID'))))
    .sort((a, b) => (shiftSales.get(b.id) ?? 0) - (shiftSales.get(a.id) ?? 0))
  const subtotal = useMemo(() => cart.reduce((sum, line) => sum + line.price * line.qty, 0), [cart])
  const unopenedCart = useMemo(()=>isMasterDataset?missingOpeningIngredients(store,cart):[],[store,cart,isMasterDataset])
  const missingBomCart=useMemo(()=>isMasterDataset?incompleteRecipeMenus(store,cart):[],[store,cart,isMasterDataset])
  const insufficientCart=useMemo(()=>import.meta.env.VITE_PRODUCTION_POS==='1'?insufficientStockIngredients(store,cart):[],[store,cart])
  const quickCashAmounts = useMemo(() => cashQuickAmounts(subtotal), [subtotal])
  const cashValue = Number(cash)
  const canPayCash = payment !== 'Cash' || (cash.trim() !== '' && Number.isSafeInteger(cashValue) && cashValue >= subtotal)
  const qrisAmountMatchesTotal=qrisAmount.trim()!==''&&Number.isSafeInteger(Number(qrisAmount))&&Number(qrisAmount)===subtotal
  const canConfirmQris = payment !== 'QRIS' || (qrisConfirmed && qrisAmountMatchesTotal)
  const cashShortfall = payment === 'Cash' && cash.trim() !== '' && Number.isFinite(cashValue) && cashValue < subtotal ? subtotal - cashValue : 0
  const add = (item: MenuItem) => setCart((current) => current.some((line) => line.id === item.id) ? current.map((line) => line.id === item.id ? { ...line, qty: line.qty + 1 } : line) : [...current, { ...item, qty: 1 }])
  const update = (id: string, delta: number) => setCart((current) => current.flatMap((line) => line.id === id && line.qty + delta <= 0 ? [] : line.id === id ? [{ ...line, qty: line.qty + delta }] : [line]))
  const isDeliveryChannel = ['GoFood', 'GrabFood', 'ShopeeFood'].includes(orderType)
  const closeCommitDialog = () => {
    if (postingRef.current || pendingCommitRef.current) {
      setCommitError(current=>current||'Penyimpanan belum terkonfirmasi. Coba lagi dengan pesanan yang sama; jangan menerima pembayaran dua kali.')
      return
    }
    setCommitError('')
    setModal(null)
  }

  // Reprints always use an existing transaction snapshot and never call save.
  // A native transport submission is not a physical printer acknowledgement.
  const requestReceiptPrint=async(transaction:Transaction,settings:PosStore['settings'],reprint=false)=>{
    const linkedOrder=storeRef.current.preOrders.find(order=>order.transactionId===transaction.id)
    if(linkedOrder){await requestPreOrderPrint(linkedOrder,storeRef.current,reprint);return}
    const remember=(message:string)=>setReceiptPrintStatuses(previous=>({...previous,[transaction.id]:message}))
    if(printingRef.current){
      const message='Printer masih memproses struk lain. Transaksi tetap tersimpan; periksa printer, lalu cetak ulang jika perlu.'
      remember(message);setMessage('Transaksi '+transaction.number+' tersimpan. '+message);return
    }
    printingRef.current=true;setPrintingReceiptId(transaction.id)
    remember('Mengirim struk...')
    try {
      const outcome=await printReceiptPreferred(transaction,{...brandingFromSettings(settings,isMasterDataset?'master':undefined),reprint})
      const message=printOutcomeMessage(outcome)
      remember(message)
      setMessage('Transaksi '+transaction.number+' tersimpan. '+message)
    } catch {
      const message='Status cetak belum terkonfirmasi. Periksa struk fisik sebelum cetak ulang.'
      remember(message);setMessage('Transaksi '+transaction.number+' tersimpan. '+message)
    } finally {printingRef.current=false;setPrintingReceiptId(null)}
  }

  const requestPreOrderPrint=async(order:PreOrder,snapshot:PosStore,reprint=false)=>{
    const key='preorder:'+order.id
    const remember=(message:string)=>setReceiptPrintStatuses(previous=>({...previous,[key]:message,...(order.transactionId?{[order.transactionId]:message}:{})}))
    if(printingRef.current){const m='Printer masih memproses struk lain. Coba cetak ulang setelah selesai.';remember(m);setMessage(m);return}
    printingRef.current=true;setPrintingReceiptId(key);remember('Mengirim bukti pre-order…')
    try{
      const linked=snapshot.transactions.find(tx=>tx.id===order.transactionId)
      const outcome=await printPreOrderReceiptPreferred(order,{...brandingFromSettings(snapshot.settings,isMasterDataset?'master':undefined),reprint},linked)
      const result=printOutcomeMessage(outcome);remember(result);setMessage(`${preOrderReference(order)} tersimpan. ${result}`)
    }catch{const m='Status cetak belum terkonfirmasi. Periksa struk fisik sebelum cetak ulang.';remember(m);setMessage(m)}
    finally{printingRef.current=false;setPrintingReceiptId(null)}
  }

  // Hold one immutable attempt until the storage promise confirms it. On a failed
  // acknowledgment retry exactly the same transaction and IDs, not a fresh sale.
  const postCommit = async (candidate?: PendingCommit) => {
    if (postingRef.current) return
    if (!pendingCommitRef.current && candidate) pendingCommitRef.current = candidate
    const initialAttempt = pendingCommitRef.current
    if (!initialAttempt) return
    let attempt:PendingCommit=initialAttempt
    postingRef.current = true
    setPosting(true)
    setCommitQueued(true)
    setCommitError('')
    setSettingsCanDiscard(false)
    let explicitRejection=false
    try {
      // Never rebase an unknown ACK/network failure. The D1 driver retries the
      // exact persisted request; only an explicit stale-revision rejection permits
      // a fresh snapshot, with the SAME sale ID, tender, shift, and item details.
      for(let retries=0;;retries++){
        try{explicitRejection=false;await savePosStore(attempt.next);break}
        catch(error){
          const code=(error as {code?:string})?.code
          explicitRejection=[400,403,409,413,415,422].includes(Number((error as {status?:number})?.status))
          if(!d1Mode||!['checkout','settings'].includes(attempt.kind)||retries>=2||!['revision_conflict','write_conflict'].includes(code??'')||lastSavedRef.current!==storeRef.current)throw error
          const driver=getOnlineDriver()
          if(!driver?.refresh)throw error
          const rejected=attempt, audit=rejected.next.auditLog.at(-1)
          if(!audit)throw error
          let recovered:PendingCommit|undefined
          const result=await driver.refresh(fresh=>{
            if(rejected.kind==='checkout'&&rejected.receipt&&audit.action==='sale'){
              const revised=rebaseCheckout(fresh,rejected.receipt,audit,isMasterDataset,import.meta.env.VITE_PRODUCTION_POS==='1')
              recovered={...rejected,...revised}
            }else if(rejected.kind==='settings'&&rejected.settingsBase&&rejected.settingsDraft&&audit.action==='settings_update'){
              const settings=mergeSettings(rejected.settingsBase,rejected.settingsDraft,fresh.settings)
              recovered={...rejected,next:{...fresh,settings,auditLog:[...fresh.auditLog,audit]}}
            }else return false
            lastSavedRef.current=fresh;setStore(fresh)
            return true
          })
          if(result!=='updated'||!recovered)throw error
          attempt=recovered;pendingCommitRef.current=attempt
        }
      }
      lastSavedRef.current = attempt.next
      storeRef.current = attempt.next
      setStore(attempt.next)
      setStorageError('')
      pendingCommitRef.current = null
      setCommitQueued(false)
      if (attempt.kind === 'checkout') {
        setCart([])
        setModal(null)
        setMobileCartOpen(false)
        setCash('')
        setCashPresetSelected(false)
        setDeliveryNote('')
        setQrisConfirmed(false)
        setQrisAmount('')
        setQrisReference('')
      } else if (attempt.kind === 'preorder-create') {
        setCart([])
        setModal(null)
        setMobileCartOpen(false)
        setDp('')
        setPreOrderCustomer('')
        setPreOrderPickup('')
        setPreOrderPayment('Cash')
        setPreOrderQrisConfirmed(false)
      } else if (attempt.kind === 'void') {
        setVoidReason('');setReturnStockConfirmed(false);setRefundQrisConfirmed(false)
      } else if (attempt.kind === 'preorder-settle') {
        setConfirmedSettlementId('')
      }
      setMessage(attempt.success)
      if(attempt.preOrderReceiptId){const order=attempt.next.preOrders.find(item=>item.id===attempt.preOrderReceiptId);if(order)void requestPreOrderPrint(order,attempt.next)}
      if (attempt.receipt && attempt.next.settings.printer.autoPrint && attempt.receipt.paymentMethod !== 'Unpaid') {
        // Printing cannot precede a confirmed durable commit. A printer failure does
        // not clear a sale or retry payment; the receipt remains in history.
        void requestReceiptPrint(attempt.receipt,attempt.next.settings)
      }
    } catch (error) {
      if(attempt.kind==='settings')setSettingsCanDiscard(explicitRejection)
      const code=(error as {code?:string})?.code
      const explanation:Record<string,string>={insufficient_stock:'Stok bahan terkini tidak cukup.',opening_stock_required:'Saldo awal bahan belum tercatat.',master_bom_required:'BOM/resep menu belum lengkap.',menu_price_or_status_stale:'Menu atau harga berubah.',recipe_snapshot_mismatch:'Resep atau HPP berubah.',sale_shift_not_open:'Shift sudah ditutup.',preorder_sale_inactive:'Transaksi pre-order sudah tidak aktif.'}
      setCommitError(attempt.kind==='settings'?'Pengaturan belum tersimpan: '+describeStorageError(error):explanation[code??'']?`${explanation[code!]} Penyimpanan ditolak. Jangan terima pembayaran ulang; hubungi pemilik.`:`Simpan belum terkonfirmasi: ${describeStorageError(error)}. Coba simpan pesanan yang sama; jangan terima pembayaran ulang.`)
    } finally {
      postingRef.current = false
      setPosting(false)
    }
  }

  const saveCloudSettings=(settings:AppSettings)=>{
    if(pendingCommitRef.current){if(pendingCommitRef.current.kind==='settings')void postCommit();return}
    const current=storeRef.current
    if(lastSavedRef.current!==current){setCommitError('Tunggu penyimpanan data lain selesai, lalu coba lagi.');return}
    const audit={id:createId(),createdAt:new Date().toISOString(),action:'settings_update' as const,detail:'Pengaturan outlet diperbarui'}
    void postCommit({kind:'settings',settingsBase:current.settings,settingsDraft:settings,next:{...current,settings,auditLog:[...current.auditLog,audit]},success:'Pengaturan tersimpan di cloud'})
  }
  const discardCloudSettings=()=>{
    if(postingRef.current||!settingsCanDiscard||pendingCommitRef.current?.kind!=='settings')return
    pendingCommitRef.current=null;setCommitQueued(false);setSettingsCanDiscard(false);setCommitError('')
  }

  const finish = (label = 'Transaksi tersimpan • struk tersedia di riwayat') => {
    if (pendingCommitRef.current) { void postCommit(); return }
    if (!activeShift || cart.length === 0) return
    if(missingBomCart.length){setCommitError('Lengkapi resep menu dahulu: '+missingBomCart.join(', '));return}
    if(unopenedCart.length){setCommitError('Catat saldo awal bahan terlebih dahulu: '+unopenedCart.join(', '));return}
    if(insufficientCart.length){setCommitError('Stok tidak cukup: '+insufficientCart.join(', ')+'. Jangan terima pembayaran ulang.');return}
    const paymentMethod: PaymentMethod = isDeliveryChannel ? 'Unpaid' : payment
    if (!Number.isSafeInteger(subtotal) || subtotal < 0) {
      setCommitError('Total rupiah tidak valid. Periksa harga dan jumlah menu.')
      return
    }
    if (paymentMethod === 'Cash' && !canPayCash) {
      setCommitError('Uang diterima harus bilangan rupiah utuh, minimal sebesar total.')
      return
    }
    if (paymentMethod === 'QRIS' && !canConfirmQris) {
      setCommitError('Cek dana pada kanal merchant yang sah dan konfirmasi nominal yang sama dengan total.')
      return
    }
    try {
      const paidAmount = paymentMethod === 'Cash' ? cashValue : paymentMethod === 'QRIS' ? subtotal : 0
      const note = paymentMethod === 'QRIS'
        ? `QRIS dikonfirmasi manual${qrisReference.trim() ? '; Ref: ' + qrisReference.trim().slice(0, 100) : ''}`
        : deliveryNote || undefined
      const transaction: Transaction = {
        id: createId(), number: `POS-${store.nextTransactionNumber}`, createdAt: new Date().toISOString(),
        orderType, paymentMethod, items: snapshotCartItems(cart, store.menus, store.ingredients),
        subtotal, paidAmount, change: paymentMethod === 'Cash' ? paidAmount - subtotal : 0,
        status: 'completed', note, shiftId: activeShift.id,
      }
      const next: PosStore = { ...store, transactions: [...store.transactions, transaction], nextTransactionNumber: store.nextTransactionNumber + 1,
        auditLog: [...store.auditLog, { id: createId(), createdAt: new Date().toISOString(), action: 'sale', detail: `${transaction.number} • ${orderType} • ${paymentMethod}${paymentMethod === 'QRIS' ? ' manual terkonfirmasi' : ''}` }] }
      void postCommit({next, kind: 'checkout', success: label, receipt: transaction})
    } catch (error) { setCommitError(describeStorageError(error)) }
  }

  const resumeHeldOrder = (order: HeldOrder) => { setCart(order.items.map((item) => ({ ...item, emoji: item.emoji ?? '🍽️', imageUrl:item.imageUrl??menu.find(entry=>entry.id===item.id)?.imageUrl }))); setOrderType(order.orderType); setStore((current) => ({ ...current, heldOrders: current.heldOrders.filter((item) => item.id !== order.id) })); setModal(null); setMessage('Pesanan dilanjutkan ke keranjang') }
  const removeHeldOrder = (id: string) => setStore((current) => ({ ...current, heldOrders: current.heldOrders.filter((item) => item.id !== id) }))
  const createPreOrder = () => {
    if (pendingCommitRef.current) { void postCommit(); return }
    if (!activeShift || !cart.length) { setCommitError('Buka shift dan pilih menu terlebih dahulu.'); return }
    const dpAmount = dp.trim() === '' ? 0 : Number(dp)
    if(missingBomCart.length){setCommitError('Lengkapi resep menu dahulu: '+missingBomCart.join(', '));return}
    if(dpAmount>0&&unopenedCart.length){setCommitError('Catat saldo awal bahan sebelum menerima DP: '+unopenedCart.join(', '));return}
    if (!Number.isSafeInteger(dpAmount) || dpAmount < 0 || dpAmount > subtotal) {
      setCommitError('DP harus berupa rupiah utuh antara nol dan total pesanan.'); return
    }
    if (dpAmount > 0 && preOrderPayment === 'QRIS' && !preOrderQrisConfirmed) {
      setCommitError('Cek dan konfirmasi DP QRIS secara manual terlebih dahulu.'); return
    }
    const preOrder: PreOrder = { id: createId(), createdAt: new Date().toISOString(), customerName: preOrderCustomer.trim() || 'Pelanggan',
      pickupAt: preOrderPickup || new Date().toISOString(), items: cart.map(persistCartLine), orderType, total: subtotal, dp: dpAmount,
      paymentMethod: preOrderPayment, status: dpAmount > 0 ? 'dp_received' : 'draft' }
    const next: PosStore = { ...store, preOrders: [...store.preOrders, preOrder], auditLog: [...store.auditLog, {
      id: createId(), createdAt: new Date().toISOString(), action: 'preorder',
      detail: `${preOrder.customerName} • DP ${money(dpAmount)}${dpAmount > 0 && preOrderPayment === 'QRIS' ? ' • QRIS manual terkonfirmasi' : ''}`
    }] }
    void postCommit({next, kind: 'preorder-create', success: `Pre-order tersimpan • DP ${money(dpAmount)}`,preOrderReceiptId:printPreOrderAfterSave?preOrder.id:undefined})
  }
  const startPreOrder = (order: PreOrder) => {
    if (pendingCommitRef.current) { void postCommit(); return }
    if (!activeShift) { setModal('open-shift'); return }
    if (order.status !== 'draft' && order.status !== 'dp_received') return
    const missingBom=isMasterDataset?incompleteRecipeMenus(store,order.items):[]
    if(missingBom.length){setCommitError('Lengkapi resep menu dahulu: '+missingBom.join(', '));return}
    const unopened=isMasterDataset?missingOpeningIngredients(store,order.items):[]
    if(unopened.length){setCommitError('Catat saldo awal bahan dahulu: '+unopened.join(', '));return}
    const shortage=import.meta.env.VITE_PRODUCTION_POS==='1'?insufficientStockIngredients(store,order.items):[]
    if(shortage.length){setCommitError('Stok tidak cukup: '+shortage.join(', '));return}
    try {
      const transaction: Transaction = { id: createId(), number: `POS-${store.nextTransactionNumber}`, createdAt: new Date().toISOString(),
        orderType: order.orderType, paymentMethod: order.paymentMethod, items: snapshotCartItems(order.items, store.menus, store.ingredients),
        subtotal: order.total, paidAmount: order.dp, change: 0, status: 'completed', note: `Pre-order ${order.customerName}`, shiftId: activeShift.id }
      const next: PosStore = { ...store, transactions: [...store.transactions, transaction], nextTransactionNumber: store.nextTransactionNumber + 1,
        preOrders: store.preOrders.map((item) => item.id === order.id ? { ...item, status: 'processing', transactionId: transaction.id } : item) }
      void postCommit({next, kind: 'preorder-start', success: `Pre-order ${order.customerName} mulai diproses • penjualan diakui`})
    } catch (error) { setCommitError(describeStorageError(error)) }
  }
  const settlePreOrder = (order: PreOrder) => {
    if (pendingCommitRef.current) { void postCommit(); return }
    if (order.status !== 'processing') return
    const linked=store.transactions.find(tx=>tx.id===order.transactionId)
    if (!linked || linked.status!=='completed') {setCommitError('Pelunasan tidak tersedia: transaksi terkait tidak aktif atau belum ditemukan.');return}
    const remaining = Math.max(0, order.total - order.dp)
    if (remaining > 0 && !activeShift) { setCommitError('Buka shift untuk mencatat pelunasan.'); return }
    if (remaining > 0 && order.paymentMethod === 'QRIS' && confirmedSettlementId !== order.id) {
      setCommitError('Periksa dana pelunasan di kanal merchant dan konfirmasi QRIS manual.'); return
    }
    const cashMovement: CashMovement | null = remaining > 0 && order.paymentMethod === 'Cash' && activeShift
      ? { id: createId(), createdAt: new Date().toISOString(), type: 'in', amount: remaining, note: `Pelunasan ${order.customerName}`, shiftId: activeShift.id }
      : null
    const next: PosStore = { ...store, preOrders: store.preOrders.map((item) => item.id === order.id ? { ...item, status: 'completed' } : item),
      cashMovements: cashMovement ? [...store.cashMovements, cashMovement] : store.cashMovements,
      auditLog: [...store.auditLog, { id: createId(), createdAt: new Date().toISOString(), action: 'preorder',
        detail: `Pelunasan ${order.customerName} • ${money(remaining)}${remaining > 0 && order.paymentMethod === 'QRIS' ? ' • QRIS manual terkonfirmasi' : ''}` }] }
    void postCommit({next, kind: 'preorder-settle', success: `Pre-order ${order.customerName} selesai${remaining > 0 ? ` • pelunasan ${money(remaining)}` : ''}`,preOrderReceiptId:next.settings.printer.autoPrint?order.id:undefined})
  }
  const setCashDigit = (digit: string) => {if(cashPresetSelected){setCashPresetSelected(false);setCash(digit==='00'?'0':digit);return}setCash(value=>value==='0'?digit:`${value}${digit}`)}
  const deleteCashDigit=()=>{setCash(value=>value.slice(0,-1));setCashPresetSelected(false)}
  const clearCash=()=>{setCash('');setCashPresetSelected(false)}

  // PIN pemilik dinonaktifkan: mode pemilik dan aksi sensitif langsung dijalankan.
  const requestOwnerAccess = (tab: OwnerTab) => { setOwnerTab(tab); setScreen('owner') }

  const retryStorage = () => {
    if (pendingCommitRef.current) { void postCommit(); return }
    void savePosStore(store)
      .then(() => { lastSavedRef.current = store; setStorageError(''); setMessage('Data berhasil disimpan') })
      .catch((error: unknown) => { setStorageError(describeStorageError(error)) })
  }

  const voidSelectedTransaction = () => {
    if (pendingCommitRef.current) { void postCommit(); return }
    if (!selectedTransaction || selectedTransaction.status !== 'completed') return
    if (!voidReason.trim()) { setMessage('Isi alasan void terlebih dahulu'); return }
    if(d1Mode && (!returnStockConfirmed || (selectedTransaction.paymentMethod==='QRIS'&&!refundQrisConfirmed))) return
    const reason = d1Mode ? '[stok kembali] '+(selectedTransaction.paymentMethod==='QRIS'?'[refund QRIS manual] ':'')+voidReason.trim() : voidReason.trim()
    const next = {
      ...store,
      transactions: store.transactions.map((item) => item.id === selectedTransaction.id ? { ...item, status: 'cancelled' as const, statusReason: reason, statusChangedAt: new Date().toISOString() } : item),
      auditLog: [...store.auditLog, { id: createId(), createdAt: new Date().toISOString(), action: 'void' as const, detail: `${selectedTransaction.number} — ${reason}` }],
    }
    if(d1Mode) void postCommit({next,kind:'void',success:`${selectedTransaction.number} di-void`})
    else {setStore(next);setVoidReason('');setMessage(`${selectedTransaction.number} di-void`)}
  }

  const performCloseShift = async (countedCash: number) => {
    if (!activeShift || closingShift) return
    setClosingShift(true)
    try {
      // Snapshot diambil tepat sebelum shift ditutup; bila backup gagal, shift tetap terbuka.
      await createAndStoreBackup(store, 'before-shift-close')
      const closedStore: PosStore = {
        ...store,
        shifts: store.shifts.map((shift) => shift.id === activeShift.id ? { ...shift, actualCash: countedCash, closedAt: new Date().toISOString(), status: 'closed' as const } : shift),
        auditLog: [...store.auditLog, { id: createId(), createdAt: new Date().toISOString(), action: 'shift_close' as const, detail: `Kas aktual ${money(countedCash)} • setor owner ${money(handoverToOwner(activeShift, countedCash))}` }],
      }
      await savePosStore(closedStore)
      lastSavedRef.current = closedStore
      setStore(closedStore)
      setActiveShiftId('')
      setActualCash('')
      setCloseShiftNote('')
      setModal(null)
      setMessage(`Shift ditutup • setor owner ${money(handoverToOwner(activeShift, countedCash))} • backup tersimpan`)
    } catch (error) {
      const detail = describeStorageError(error)
      setStorageError(`Tutup shift dibatalkan: ${detail}`)
      setMessage('Tutup shift dibatalkan karena backup atau penyimpanan gagal')
    } finally {
      setClosingShift(false)
    }
  }

  const requestCloseShift = () => {
    const countedCash = Number(actualCash)
    if (!activeShift) { setMessage('Tidak ada shift aktif'); return }
    if (actualCash.trim() === '' || !Number.isFinite(countedCash) || countedCash < 0) { setMessage('Isi uang fisik aktual terlebih dahulu'); return }
    void performCloseShift(countedCash)
  }

  const openShift = () => {
    const parsed = Number(openingFloat)
    const opening = Number.isFinite(parsed) && parsed >= 0 ? parsed : 350000
    const shift: Shift = { id: createId(), openedAt: new Date().toISOString(), openingFloat: opening, status: 'open' }
    const note = openingNote.trim()
    setStore((current) => ({
      ...current,
      shifts: [...current.shifts, shift],
      auditLog: [...current.auditLog, { id: createId(), createdAt: new Date().toISOString(), action: 'shift_open' as const, detail: `Float ${money(opening)}${note ? ` • ${note}` : ''}` }],
    }))
    setActiveShiftId(shift.id)
    setOpeningNote('')
    setModal(null)
    setMessage(`Shift dibuka • float ${money(opening)}`)
  }

  const syncLabel=syncState==='synced'?'Data sinkron':syncState==='paused'?'Sinkron dilanjutkan setelah edit':syncState==='offline'?'Koneksi sync terputus':'Memeriksa data cloud'
  const storageAlerts = <>
    {storageError && <div className="storage-alert danger" role="alert"><strong>Data gagal disimpan</strong><span>{storageError}</span><div><button onClick={retryStorage}>Coba lagi</button><button onClick={() => setStorageError('')}>Tutup</button></div></div>}
    {storageWarning && !storageWarningDismissed && <div className="storage-alert warning" role="status"><strong>Perhatian penyimpanan</strong><span>{storageWarning}</span><div><button onClick={() => setStorageWarningDismissed(true)}>Mengerti</button></div></div>}
  </>

  if (screen === 'owner') return <>
    {OwnerScreenView
      ? <OwnerScreenView store={store} setStore={setStore} onBack={() => setScreen('pos')} darkMode={darkMode} onToggleTheme={toggleTheme} initialTab={ownerTab} onTabChange={setOwnerTab} onSyncGuard={guardOwnerSync} syncLabel={getOnlineDriver()?.refresh?syncLabel:undefined} isMasterDataset={isMasterDataset} saveCloudSettings={d1Mode?saveCloudSettings:undefined} settingsLocked={commitLocked&&pendingCommitRef.current?.kind==='settings'} settingsPosting={posting} settingsError={ownerTab==='pengaturan'?commitError:undefined} discardCloudSettings={settingsCanDiscard?discardCloudSettings:undefined} />
      : <div className="boot-screen">Memuat mode pemilik…</div>}
    {storageAlerts}
  </>

  return <div className={`pos-shell pos-screen${darkMode ? ' dark-theme' : ''}${mobileCartOpen ? ' mobile-cart-open' : ''}`}>
    <header className="pos-topbar">
      <div className="brand"><div className="brand-mark">{import.meta.env.VITE_PRODUCTION_POS==='1'?<img src="/favicon.svg" alt="Zafian POS" width="32" height="32"/>:<ChefHat size={20} />}</div><div><strong>{import.meta.env.VITE_PRODUCTION_POS==='1'?'Zafian POS':'Sabana POS'}</strong><span>{store.settings.outletName}{getOnlineDriver()?.refresh&&<small className="sync-indicator" role="status" aria-label={syncLabel}> · {syncLabel}</small>}</span>{store.settings.outletPhone && <span className="brand-phone">{store.settings.outletPhone}</span>}</div></div>
      <div className="top-actions"><button className="top-status printer-status" onClick={() => requestOwnerAccess('pengaturan')} aria-label="Pengaturan printer" title="Pengaturan printer"><Printer size={17} /></button><button className={`top-status save-status${online ? '' : ' offline'}`} onClick={() => { void savePosStore(store).then(() => { lastSavedRef.current = store; setMessage(d1Mode ? 'Penyimpanan cloud terkonfirmasi' : online ? 'Tersimpan di perangkat' : 'Offline • data tersimpan di perangkat') }).catch((error: unknown) => setStorageError(describeStorageError(error))) }} aria-label={d1Mode ? (online ? 'Cloud, simpan ulang data' : 'Offline, penyimpanan cloud tidak tersedia') : online ? 'Online, klik untuk simpan ulang data ke perangkat' : 'Offline, data tersimpan lokal'} title={d1Mode ? (online ? 'Simpan ke cloud' : 'Offline — penyimpanan cloud tidak tersedia') : online ? 'Online — simpan ke perangkat' : 'Offline — tersimpan lokal'}><Save size={17} /></button><button className="top-status history-status" onClick={() => setModal('history')} aria-label="Riwayat transaksi" title="Riwayat transaksi"><History size={17} /></button><button className="top-status theme-status" onClick={toggleTheme} aria-label={darkMode ? 'Gunakan tema terang' : 'Gunakan tema gelap'} title={darkMode ? 'Tema terang' : 'Tema gelap'}>{darkMode ? <Sun size={17} /> : <Moon size={17} />}</button><button className="icon-btn" onClick={() => setModal('more')} aria-label="Menu"><MoreHorizontal /></button><button className="avatar" onClick={() => requestOwnerAccess('ringkasan')} aria-label="Buka mode pemilik" title="Mode pemilik">P</button></div>
    </header>
    <main className="pos-main">
      <section className="catalog">
        <div className="catalog-controls">
          <div className="catalog-heading"><div><span className="catalog-outlet">{store.settings.outletName || 'Sabana POS'}</span><h1>Menu kasir</h1></div><span className={activeShift ? 'register-shift is-open' : 'register-shift'}>{activeShift ? 'Shift aktif' : 'Shift belum dibuka'}</span></div>
        <div className="cashier-search"><input type="search" placeholder="Cari nama menu…" aria-label="Cari menu" value={menuSearch} onChange={(event) => setMenuSearch(event.target.value)} />{menuSearch && <button className="clear-search" aria-label="Hapus pencarian menu" onClick={() => setMenuSearch('')} type="button">×</button>}</div>
        <div className="category-row" role="group" aria-label="Kategori menu">{categories.map((item) => <button key={item} className={activeCategory === item ? 'category active' : 'category'} aria-pressed={activeCategory === item} onClick={() => setCategory(item)}>{item}</button>)}</div>
        {activeCategory==='Semua'&&!menuSearch.trim()&&quickMenuItems.length>0&&<section className="cashier-quick" aria-label="Menu cepat" data-ranked={topMenuIds.length>0?'true':'false'}>
          <div className="cashier-quick-heading"><h2>{topMenuIds.length>0?'Terlaris':'Menu cepat'}</h2><span>{topMenuIds.length>0?'Dari penjualan lunas':'Urutan katalog · belum ada penjualan lunas'}</span></div>
          <div className="cashier-quick-list" role="group" aria-label={topMenuIds.length>0?'Tambah menu terlaris':'Tambah menu cepat'}>
            {quickMenuItems.map(item=><button key={item.id} type="button" className="cashier-quick-item" onClick={()=>add(item)} aria-label={`Tambah cepat ${item.name} ${money(item.price)}`}>
              <span className="cashier-quick-thumb"><MenuThumb name={item.name} emoji={item.emoji} imageUrl={item.imageUrl}/></span>
              <span className="cashier-quick-copy"><strong>{item.name}</strong><small>{money(item.price)}</small></span>
              <span className="cashier-quick-count" aria-hidden="true">{cart.find(line=>line.id===item.id)?.qty??'+'}</span>
            </button>)}
          </div>
        </section>}
        <div className="catalog-results"><span>{filtered.length} menu tersedia</span><span>{d1Mode && !online ? 'Offline • cloud tidak tersedia' : 'Pilih menu untuk menambah'}</span></div>
        </div>
        <div className="menu-grid">{filtered.map((item) => <button className="menu-card" key={item.id} data-in-cart={cart.find(line=>line.id===item.id)?.qty || undefined} onClick={() => add(item)} aria-label={`Tambah ${item.name} ${money(item.price)}`}><div className="menu-art"><MenuThumb name={item.name} emoji={item.emoji} imageUrl={item.imageUrl} />{cart.some(line=>line.id===item.id)&&<span className="menu-selected-count" aria-label={`${cart.find(line=>line.id===item.id)?.qty} di keranjang`}>{cart.find(line=>line.id===item.id)?.qty}×</span>}</div><div className="menu-info"><strong>{item.name}</strong><span>{item.category}</span><b>{money(item.price)}</b></div><span className="add-btn" aria-hidden="true"><Plus size={17} /></span></button>)}{filtered.length === 0 && <div className="catalog-empty">{menuSearch.trim() ? "Tidak ada hasil. Hapus kata pencarian atau pilih kategori lain." : "Belum ada menu aktif di kategori ini."}</div>}</div>
      </section>
      <aside className="order-panel" aria-label="Keranjang pesanan">
        <div className="order-head"><button className="mobile-cart-back" type="button" aria-label="Kembali ke menu" onClick={() => setMobileCartOpen(false)}><ChevronRight size={20} aria-hidden="true" /><span>Menu</span></button><div className="order-title"><span className="eyebrow">TRANSAKSI #{store.nextTransactionNumber}</span><h2>Keranjang</h2></div><div className="order-head-actions"><button className="held-btn icon-only" onClick={() => setModal('preorder-list')} aria-label="Daftar pre-order" title="Daftar pre-order"><Package size={17} />{store.preOrders.filter((item) => item.status !== 'completed' && item.status !== 'cancelled').length > 0 && <span className="held-count">{store.preOrders.filter((item) => item.status !== 'completed' && item.status !== 'cancelled').length}</span>}</button><button className="held-btn icon-only" onClick={() => setModal('held-orders')} aria-label="Pesanan ditahan" title="Pesanan ditahan"><img src="/icons/held.svg" alt="" />{held.length > 0 && <span className="held-count">{held.length}</span>}</button></div></div>
        <div className="order-types"><div className="order-type-label"><span>Tipe pesanan</span><b>{orderType === "Takeaway" ? "Bungkus" : orderType === "Dine in" ? "Makan di sini" : orderType}</b></div><div className="type-grid" role="group" aria-label="Tipe pesanan">{orderTypes.map((type) => <button key={type} className={orderType === type ? 'type-btn active' : 'type-btn'} onClick={() => setOrderType(type)} aria-label={type} aria-pressed={orderType === type} title={type}><img src={orderIcons[type]} alt="" /><span>{type === "Takeaway" ? "Bungkus" : type === "Dine in" ? "Makan sini" : type}</span></button>)}</div></div>
        {!activeShift ? <div className="empty-cart"><div className="empty-icon"><Banknote /></div><strong>Shift belum dibuka</strong><span>Buka shift terlebih dahulu untuk mulai menerima transaksi</span><button className="checkout-btn open-shift-inline" onClick={() => setModal('open-shift')}>Buka shift</button></div> : cart.length === 0 ? <div className="empty-cart"><div className="empty-icon"><ShoppingBag /></div><strong>Keranjang masih kosong</strong><span>Pilih menu untuk mulai membuat pesanan</span></div> : <div className="cart-list" role="region" aria-label="Daftar item keranjang" tabIndex={0}>{cart.map((line) => <div className="cart-line" key={line.id}><div className="cart-thumb"><MenuThumb name={line.name} emoji={line.emoji} imageUrl={line.imageUrl} /></div><div className="cart-detail"><strong>{line.name}</strong><span>{money(line.price)}</span></div><div className="qty"><button onClick={() => update(line.id, -1)} aria-label={`Kurangi ${line.name}`}><span aria-hidden="true">−</span></button><b aria-label={`Jumlah ${line.name}`}>{line.qty}</b><button onClick={() => update(line.id, 1)} aria-label={`Tambah ${line.name}`}><span aria-hidden="true">+</span></button></div><b className="line-total">{money(line.price * line.qty)}</b></div>)}</div>}
        <div className="order-footer"><div className="totals"><span>Subtotal <b>{money(subtotal)}</b></span><span>Diskon <b>—</b></span><div><strong>Total</strong><strong className="total-price">{money(subtotal)}</strong></div></div><button className="checkout-btn" disabled={!cart.length || !activeShift||insufficientCart.length>0} onClick={() => { if(missingBomCart.length){requestOwnerAccess('menu');return} if(unopenedCart.length){requestOwnerAccess('stok');return} setCash(''); setCashPresetSelected(false); setQrisConfirmed(false); setQrisAmount(String(subtotal)); setQrisReference(''); setCommitError(''); setModal('checkout') }}>{missingBomCart.length?'Lengkapi resep':unopenedCart.length?'Catat saldo awal':insufficientCart.length?'Stok tidak cukup':'Proses pesanan'} <ChevronRight size={18} /></button>{missingBomCart.length>0&&<p className="master-opening-cart-note" role="status">HPP belum lengkap: {missingBomCart.slice(0,3).join(', ')}{missingBomCart.length>3?'…':''}.</p>}{unopenedCart.length>0&&<p className="master-opening-cart-note" role="status">{unopenedCart.length} bahan belum punya saldo awal: {unopenedCart.slice(0,3).join(', ')}{unopenedCart.length>3?'…':''}.</p>}{insufficientCart.length>0&&<p className="master-opening-cart-note" role="status">Stok tidak cukup: {insufficientCart.slice(0,3).join(', ')}{insufficientCart.length>3?'…':''}. Kurangi pesanan atau catat pembelian aktual.</p>}<div className="quick-actions"><button onClick={() => { if (!activeShift) { setModal('open-shift'); return } if (cart.length) { const heldOrder: HeldOrder = { id: createId(), createdAt: new Date().toISOString(), items: cart.map(persistCartLine), orderType }; setStore((current) => ({ ...current, heldOrders: [...current.heldOrders, heldOrder] })); setCart([]); setMessage('Pesanan ditahan') } }}><Receipt size={16} /> Tahan pesanan</button><button onClick={() => { if (!activeShift) { setModal('open-shift'); return } setPrintPreOrderAfterSave(store.settings.printer.autoPrint); setModal('preorder') }}><Package size={16} /> Pre-order + DP</button></div></div>
      </aside>
    </main>
    <div className="mobile-cart-dock">
      <button type="button" className="mobile-cart-cta" onClick={() => { if (!activeShift) setModal('open-shift'); else setMobileCartOpen(true) }}>
        <div><strong>{!activeShift ? 'Buka shift' : `Keranjang · ${cart.reduce((count, line) => count + line.qty, 0)} item`}</strong><small>{!activeShift ? 'Catat modal awal kasir' : 'Periksa pesanan'}</small></div>
        {activeShift ? <b>{money(subtotal)} <ChevronRight size={17} aria-hidden="true" /></b> : <ChevronRight size={20} aria-hidden="true" />}
      </button>
    </div>
    {message && <div className="toast" role="status" aria-live="polite"><span className="live-dot" aria-hidden="true" />{message}</div>}
    {modal === 'checkout' && <Dialog eyebrow={`CHECKOUT • ${orderType.toUpperCase()}`} heading="Pilih pembayaran" onClose={closeCommitDialog} fitVisualViewport>
      <p className="modal-muted">Total yang harus dibayar</p>
      <div className="modal-total">{money(subtotal)}</div>
      <div className="checkout-tender-scroll"><fieldset className="commit-fields" disabled={commitLocked}>
        {isDeliveryChannel ? <>
          <p className="modal-muted">{orderType} dicatat sebagai kanal pesanan. Tidak ada pembayaran di aplikasi.</p>
          <label className="cash-field"><span>Catatan pesanan (opsional)</span><textarea className="cash-input note-input" value={deliveryNote} onChange={(e) => setDeliveryNote(e.target.value)} /></label>
        </> : <>
          <div className="payment-grid" role="group" aria-label="Metode pembayaran">
            <button className={payment === 'Cash' ? 'payment active' : 'payment'} onClick={() => {setPayment('Cash');setQrisConfirmed(false)}} aria-pressed={payment === 'Cash'} data-autofocus={payment==='Cash'&&!quickCashAmounts.length?'true':undefined}><Banknote /><span>Cash</span></button>
            <button className={payment === 'QRIS' ? 'payment active' : 'payment'} onClick={() => {setPayment('QRIS');setQrisConfirmed(false);setQrisAmount(String(subtotal))}} aria-pressed={payment === 'QRIS'} data-autofocus={payment==='QRIS'?'true':undefined}><CreditCard /><span>QRIS manual</span></button>
          </div>
          {payment === 'Cash' ? <>
            <div className="cash-keypad-field"><label className="cash-field"><span>Uang diterima</span><input className="cash-input cash-display-input" type="text" readOnly inputMode="none" autoComplete="off" placeholder="0" aria-label="Uang diterima" aria-describedby="cash-keypad-help" value={cash} onKeyDown={event=>{if(/^[0-9]$/.test(event.key)){event.preventDefault();setCashDigit(event.key)}else if(event.key==='Backspace'){event.preventDefault();deleteCashDigit()}else if(event.key==='Delete'){event.preventDefault();clearCash()}}}/></label><button type="button" className="cash-clear" onClick={clearCash} disabled={!cash} aria-label="Kosongkan uang diterima">Hapus</button></div>
            <small id="cash-keypad-help" className="cash-keypad-help">Gunakan tombol angka atau pilihan nominal.</small>
            <div className="cash-presets" role="group" aria-label="Nominal tunai cepat">{quickCashAmounts.map((value, index) => <button key={value} type="button" data-cash-amount={value} data-autofocus={index===0?'true':undefined} aria-pressed={cash.trim()!==''&&cashValue===value} className={index === 0 ? 'exact-cash' : undefined} onClick={() => { setCash(String(value)); setCashPresetSelected(true) }}>{index === 0 ? <><span>Uang pas</span><small>{money(value)}</small></> : money(value)}</button>)}</div>
            {cash.trim()!==''&&(!Number.isSafeInteger(cashValue)||cashValue<0) ? <p className="cash-short" role="alert">Masukkan nominal rupiah utuh yang valid.</p> : cashShortfall > 0 ? <p className="cash-short" role="alert">Uang diterima kurang {money(cashShortfall)}.</p> : null}
            {cash.trim()!==''&&canPayCash && <div className="change">Kembalian <b>{money(cashValue - subtotal)}</b></div>}
            <div className="numpad">{['1','2','3','4','5','6','7','8','9','00','0','⌫'].map((key) => <button key={key} type="button" onClick={() => key === '⌫' ? deleteCashDigit() : setCashDigit(key)} aria-label={key === '⌫' ? 'Hapus digit terakhir' : `Digit ${key}`}>{key}</button>)}</div>
          </> : <div className="qris-manual">
            <p className="qris-note"><strong>{qrisConfirmed && qrisAmountMatchesTotal ? 'Siap dicatat manual' : 'Menunggu konfirmasi'}</strong><br/>Periksa dana masuk di aplikasi merchant, bukan tangkapan layar pelanggan. POS tidak membuat QR atau memverifikasi bank.</p>
            <label className="cash-field"><span>Nominal yang diterima (Rp)</span><input className="cash-input" type="number" inputMode="numeric" min={0} step={1} aria-label="Nominal QRIS yang diterima" value={qrisAmount} onChange={(e) => {setQrisAmount(e.target.value);setQrisConfirmed(false)}} /></label>
            <details className="qris-reference"><summary>Referensi transaksi (opsional)</summary><label className="cash-field"><span>Referensi</span><input className="cash-input" aria-label="Referensi transaksi QRIS" value={qrisReference} maxLength={100} onChange={(e) => setQrisReference(e.target.value)} /></label></details>
          </div>}
        </>}
      </fieldset></div>
      <div className="checkout-action">
      {!isDeliveryChannel&&payment==='QRIS'&&<fieldset className="checkout-qris-confirm" disabled={commitLocked} aria-label="Konfirmasi pembayaran QRIS">
        {!qrisAmountMatchesTotal&&<p className="cash-short" role="alert">Nominal harus sama dengan total {money(subtotal)}.</p>}
        <label className="qris-check"><input type="checkbox" checked={qrisConfirmed} disabled={!qrisAmountMatchesTotal} onChange={event=>setQrisConfirmed(event.target.checked)}/><span>Saya sudah cek dana {money(subtotal)} benar-benar masuk di akun merchant.</span></label>
      </fieldset>}
      {commitError && <p className="cash-short" role="alert">{commitError}</p>}
      <button className="checkout-btn" onClick={() => finish(isDeliveryChannel ? `${orderType} tersimpan • tanpa pembayaran` : undefined)}
        disabled={posting || (!commitQueued && (!canPayCash || !canConfirmQris) && !isDeliveryChannel)}>
        {posting ? 'Menyimpan transaksi…' : commitQueued ? 'Coba simpan lagi' : isDeliveryChannel ? 'Simpan pesanan' : store.settings.printer.autoPrint ? 'Bayar & cetak struk' : 'Simpan pembayaran'}
        {!posting && <Printer size={18} />}
      </button></div>
    </Dialog>}
    {modal === 'history' && <Dialog eyebrow="DATA TRANSAKSI" heading="Riwayat transaksi" variant="transaction-history" onClose={() => setModal(null)}>
      <div className="history-tools">
        <label className="history-search"><span className="sr-only">Cari nomor struk</span><input type="search" aria-label="Cari nomor struk" placeholder="Cari nomor struk…" value={historyFilters.query} onChange={e=>changeHistory({query:e.target.value})}/></label>
        <button type="button" className={`history-filter-toggle${historyFilterOpen||activeHistoryFilters?' active':''}`} aria-expanded={historyFilterOpen} aria-controls="history-filter-panel" data-autofocus="true" onClick={()=>setHistoryFilterOpen(open=>!open)}><SlidersHorizontal size={16}/> Filter{activeHistoryFilters>0&&<span className="history-filter-count">{activeHistoryFilters}</span>}</button>
      </div>
      {historyFilterOpen&&<div id="history-filter-panel" className="history-filter-panel" aria-label="Filter riwayat transaksi">
        <label className="history-filter-period"><span>Tanggal (WIB)</span><select aria-label="Periode transaksi" value={historyFilters.period} onChange={e=>changeHistory({period:e.target.value as HistoryFilters['period']})}><option value="all">Semua tanggal</option><option value="today">Hari ini</option><option value="7d">7 hari terakhir</option><option value="month">Bulan ini</option><option value="custom">Rentang tanggal</option></select></label>
        {historyFilters.period==='custom'&&<><label><span>Dari</span><input aria-label="Tanggal awal" type="date" value={historyFilters.start} onChange={e=>changeHistory({start:e.target.value})}/></label><label><span>Sampai</span><input aria-label="Tanggal akhir" type="date" value={historyFilters.end} onChange={e=>changeHistory({end:e.target.value})}/></label></>}
        <label><span>Pembayaran</span><select aria-label="Filter pembayaran" value={historyFilters.payment} onChange={e=>changeHistory({payment:e.target.value as HistoryFilters['payment']})}><option value="all">Semua metode</option><option value="Cash">Cash</option><option value="QRIS">QRIS</option><option value="Unpaid">Belum dibayar</option></select></label>
        <label><span>Status</span><select aria-label="Filter status" value={historyFilters.status} onChange={e=>changeHistory({status:e.target.value as HistoryFilters['status']})}><option value="all">Semua status</option><option value="completed">Selesai</option><option value="cancelled">Void</option><option value="refunded">Refund</option></select></label>
        {historyError&&<p role="alert" className="history-filter-error">{historyError}</p>}
      </div>}
      <div className="history-result-summary"><p className="modal-muted" aria-live="polite">{historyFiltered?`${sortedTransactions.length} dari ${store.transactions.length} transaksi`:`${store.transactions.length} transaksi tersimpan • ketuk untuk detail`}</p>{historyFiltered&&<button className="history-reset" type="button" onClick={resetHistory}>Reset</button>}</div>
      <div className="history-list history-filter-list">{historyPageItems.length === 0 ? <div className="history-empty">{historyFiltered?'Tidak ada transaksi yang cocok.':'Belum ada transaksi tersimpan.'}</div> : historyPageItems.map((transaction) => <button className="history-row" key={transaction.id} onClick={() => { setSelectedTransactionId(transaction.id); setVoidReason(''); setReturnStockConfirmed(false); setRefundQrisConfirmed(false); setModal('transaction-detail') }}><div><strong>{transaction.number}</strong><span>{historyWibTimestamp(transaction.createdAt)} WIB • {transaction.orderType}</span></div><div><b>{money(transaction.subtotal)}</b><span>{transaction.status === 'completed' ? transaction.paymentMethod==='Unpaid'?'Belum dibayar':transaction.paymentMethod : transaction.status === 'refunded' ? 'Refund' : 'Void'}</span></div></button>)}</div>
      {historyPageCount > 1 && <div className="history-pagination"><button disabled={currentHistoryPage <= 1} onClick={() => setHistoryPage(currentHistoryPage-1)}>‹ Sebelumnya</button><span>Halaman {currentHistoryPage} / {historyPageCount}</span><button disabled={currentHistoryPage >= historyPageCount} onClick={() => setHistoryPage(currentHistoryPage+1)}>Berikutnya ›</button></div>}
      <button className="checkout-btn" onClick={() => setModal(null)}>Tutup</button>
    </Dialog>}
    {modal === 'transaction-detail' && selectedTransaction && <Dialog eyebrow="STRUK TRANSAKSI" label={`Detail transaksi ${selectedTransaction.number}`} variant="history" onClose={d1Mode?closeCommitDialog:()=>setModal(null)}><div className="receipt">{import.meta.env.VITE_PRODUCTION_POS!=='1'&&(import.meta.env.VITE_SITES_AUTH === '1'||import.meta.env.VITE_STANDALONE_SESSION === '1') && <div className="receipt-status">{import.meta.env.VITE_STANDALONE_SESSION==='1'?'STAGING · BUKAN BUKTI BAYAR':isMasterDataset?'MASTER IMPOR · SIMULASI · BUKAN BUKTI BAYAR':'DATA DUMMY · BUKAN BUKTI BAYAR'}</div>}<div className="receipt-head"><strong>{store.settings.businessName.toUpperCase()}</strong><span>{store.settings.outletName}</span>{store.settings.outletPhone && <span>{store.settings.outletPhone}</span>}</div><div className="receipt-meta"><span>{selectedTransaction.number}</span><span>{historyWibTimestamp(selectedTransaction.createdAt)+' WIB'}</span><span>{selectedTransaction.orderType}</span></div><div className="receipt-rule" /><div className="detail-items">{selectedTransaction.items.map((item) => <div className="detail-item" key={item.id}><span>{item.qty}× {item.name}</span><b>{money(item.price * item.qty)}</b></div>)}</div><div className="receipt-rule" /><div className="receipt-total"><span>TOTAL</span><b>{money(selectedTransaction.subtotal)}</b></div><div className="receipt-meta"><span>{selectedTransaction.paymentMethod==='QRIS'?'QRIS (konfirmasi manual)':selectedTransaction.paymentMethod}</span><span>Bayar {money(selectedTransaction.paidAmount)}</span><span>Kembali {money(selectedTransaction.change)}</span></div>{selectedTransaction.status !== 'completed' && <div className="receipt-status">{selectedTransaction.status==='refunded'?'REFUND':'VOID'}{selectedTransaction.statusReason ? ` — ${selectedTransaction.statusReason}` : ''}</div>}<div className="receipt-foot">{store.settings.receiptFooter}</div>{store.settings.receiptPromo.trim() && <div className="receipt-promo">{store.settings.receiptPromo}</div>}</div>{selectedTransaction.status === 'completed' && <label className="cash-field"><span>Alasan void (wajib)</span><input className="cash-input void-reason" placeholder="Alasan void (wajib)" aria-label="Alasan void" value={voidReason} disabled={commitLocked} onChange={(e) => setVoidReason(e.target.value)} /></label>}{d1Mode&&selectedTransaction.status==='completed'&&<div className="qris-manual"><p>Void mengembalikan stok resep. Jika barang sudah dibuat/dikeluarkan, diperlukan koreksi stok terpisah yang diaudit. Aplikasi tidak memproses refund elektronik.</p><label className="qris-check"><input type="checkbox" checked={returnStockConfirmed} disabled={commitLocked} onChange={e=>setReturnStockConfirmed(e.target.checked)}/><span>Barang belum dibuat/dikeluarkan; stok memang harus kembali.</span></label>{selectedTransaction.paymentMethod==='QRIS'&&<label className="qris-check"><input type="checkbox" checked={refundQrisConfirmed} disabled={commitLocked} onChange={e=>setRefundQrisConfirmed(e.target.checked)}/><span>Pengembalian dana telah diverifikasi merchant (manual).</span></label>}</div>}{commitError&&d1Mode&&<p className="cash-short" role="alert">{commitError}</p>}<div className="detail-actions"><button className="detail-action danger" disabled={selectedTransaction.status!=='completed'||posting||(d1Mode&&!commitQueued&&(!returnStockConfirmed||(selectedTransaction.paymentMethod==='QRIS'&&!refundQrisConfirmed)))} onClick={voidSelectedTransaction}>{posting?'Menyimpan…':commitQueued?'Coba simpan lagi':'Void'}</button><button className="detail-action primary" disabled={commitLocked||printingReceiptId!==null} onClick={() => { void requestReceiptPrint(selectedTransaction,store.settings,true) }}><Printer size={16} /> {printingReceiptId===selectedTransaction.id||printingReceiptId==='preorder:'+store.preOrders.find(order=>order.transactionId===selectedTransaction.id)?.id?'Mengirim…':'Cetak ulang'}</button></div><p className="modal-muted" role="status">{receiptPrintStatuses[selectedTransaction.id]??'Periksa struk fisik sebelum cetak ulang. Cetak ulang memakai nomor transaksi yang sama, tanpa penjualan baru.'}</p><button className="owner-ghost history-back" disabled={commitLocked} onClick={()=>setModal('history')}>Kembali ke riwayat</button></Dialog>}
    {modal === 'preorder' && <Dialog eyebrow="PRE-ORDER" heading="Buat pesanan dengan DP" onClose={closeCommitDialog}>
      <p className="modal-muted">Pesanan dicatat dan stok berkurang saat mulai diproses.</p>
      <fieldset className="commit-fields" disabled={commitLocked}>
      <label className="cash-field"><span>Nama pelanggan</span><input className="cash-input" value={preOrderCustomer} onChange={(e) => setPreOrderCustomer(e.target.value)} /></label>
      <label className="cash-field"><span>Jam pengambilan (WIB)</span><input className="cash-input" type="datetime-local" value={preOrderPickup} onChange={(e) => setPreOrderPickup(e.target.value)} /></label>
      <div className="payment-grid" role="group" aria-label="Metode pembayaran DP">
        <button className={preOrderPayment === 'Cash' ? 'payment active' : 'payment'} onClick={() => {setPreOrderPayment('Cash');setPreOrderQrisConfirmed(false)}} aria-pressed={preOrderPayment === 'Cash'}><Banknote /><span>Cash</span></button>
        <button className={preOrderPayment === 'QRIS' ? 'payment active' : 'payment'} onClick={() => {setPreOrderPayment('QRIS');setPreOrderQrisConfirmed(false)}} aria-pressed={preOrderPayment === 'QRIS'}><CreditCard /><span>QRIS manual</span></button>
      </div>
      <div className="dp-presets">{[25, 50, 75, 100].map((percent) => <button key={percent} onClick={() => {setDp(String(Math.round(subtotal * percent / 100)));setPreOrderQrisConfirmed(false)}} aria-label={`DP ${percent} persen`}>{percent}%<small>{money(Math.round(subtotal * percent / 100))}</small></button>)}</div>
      <label className="cash-field"><span>Nominal DP</span><input className="cash-input" type="number" min={0} max={subtotal} step={1} inputMode="numeric" value={dp} onChange={(e) => {setDp(e.target.value);setPreOrderQrisConfirmed(false)}} /></label>
      {preOrderPayment === 'QRIS' && Number(dp) > 0 && <label className="qris-check"><input type="checkbox" checked={preOrderQrisConfirmed} onChange={(e)=>setPreOrderQrisConfirmed(e.target.checked)} /><span>DP sudah masuk dan saya konfirmasi di kanal merchant secara manual.</span></label>}
      <label className="qris-check"><input type="checkbox" checked={printPreOrderAfterSave} onChange={e=>setPrintPreOrderAfterSave(e.target.checked)}/><span>Cetak bukti pre-order setelah tersimpan</span></label>
      </fieldset>
      {commitError && <p className="cash-short" role="alert">{commitError}</p>}
      <button className="checkout-btn" disabled={posting||(!commitQueued&&preOrderPayment==='QRIS'&&Number(dp)>0&&!preOrderQrisConfirmed)} onClick={createPreOrder}>{posting?'Menyimpan…':commitQueued?'Coba simpan lagi':printPreOrderAfterSave?'Simpan & cetak pre-order':'Simpan pre-order'}</button>
    </Dialog>}
    {modal === 'open-shift' && <Dialog eyebrow="MULAI OPERASIONAL" heading="Buka shift kasir" variant="small" onClose={() => setModal(null)}><p className="modal-muted">Masukkan float awal. Nilai default Rp350.000 dan dapat ditambah jika diperlukan.</p><label className="cash-field"><span>Float awal</span><input id="opening-float" className="cash-input" type="number" inputMode="numeric" min={0} value={openingFloat} placeholder="Float awal" aria-label="Float awal" onChange={(e) => setOpeningFloat(e.target.value)} /></label><textarea className="cash-input note-input" placeholder="Catatan pembukaan (opsional)" aria-label="Catatan pembukaan" value={openingNote} onChange={(e) => setOpeningNote(e.target.value)} /><button className="checkout-btn" onClick={openShift}>Buka shift</button></Dialog>}
    {modal === 'more' && <Dialog eyebrow="SHIFT AKTIF" heading="Ringkasan kasir" variant="small" onClose={() => setModal(null)}><div className="summary-row"><span>Float awal</span><b>{activeShift ? money(activeShift.openingFloat) : money(0)}</b></div><div className="summary-row"><span>Penjualan cash</span><b>{money(shiftCash)}</b></div><div className="summary-row"><span>Total QRIS</span><b>{money(shiftQris)}</b></div><div className="summary-row"><span>Cash in</span><b>{money(shiftCashIn)}</b></div><div className="summary-row"><span>Cash out</span><b>{money(shiftCashOut)}</b></div><div className="summary-row"><span>Kas seharusnya</span><b>{activeShift ? money(expectedCashForShift(store, activeShift)) : money(0)}</b></div><div className="more-actions"><button disabled={!activeShift} onClick={() => { setMovementAmount(''); setMovementNote(''); setModal('cash-movement') }}><Banknote size={16} /> Cash in/out</button><button disabled={!activeShift} onClick={() => { setActualCash(''); setCloseShiftNote(''); setModal('close-shift') }}><Cloud size={16} /> Tutup shift</button></div><button className="checkout-btn" onClick={() => setModal(null)}>Tutup</button></Dialog>}
    {modal === 'held-orders' && <Dialog eyebrow="PESANAN DITAHAN" heading="Lanjutkan pesanan" variant="history" onClose={() => setModal(null)}><p className="modal-muted">{held.length} pesanan tersimpan di perangkat ini</p><div className="history-list">{held.length === 0 ? <div className="history-empty">Belum ada pesanan ditahan.</div> : held.map((order) => <div className="held-row" key={order.id}><div className="held-copy"><strong>{order.items.reduce((sum, item) => sum + item.qty, 0)} item • {order.orderType}</strong><span>{order.items.map((item) => `${item.qty}× ${item.name}`).join(', ')}</span><span>{new Date(order.createdAt).toLocaleString('id-ID')}</span></div><div className="held-side"><b>{money(order.items.reduce((sum, item) => sum + item.price * item.qty, 0))}</b><div className="held-actions"><button onClick={() => resumeHeldOrder(order)}>Lanjutkan</button><button className="danger" onClick={() => removeHeldOrder(order.id)}>Hapus</button></div></div></div>)}</div><button className="checkout-btn" onClick={() => setModal(null)}>Tutup</button></Dialog>}
    {modal === 'preorder-list' && <Dialog eyebrow="PRE-ORDER" heading="Daftar pre-order" variant="history" onClose={closeCommitDialog}>
      <p className="modal-muted">Penjualan diakui saat pesanan mulai diproses. Cetak bukti tidak membuat penjualan baru.</p>
      <div className="history-list">{store.preOrders.length === 0 ? <div className="history-empty">Belum ada pre-order.</div> : [...store.preOrders].reverse().map(order=>{
        const remaining=order.status==='completed'?0:Math.max(0,order.total-order.dp),key='preorder:'+order.id
        const linked=store.transactions.find(tx=>tx.id===order.transactionId),missingLinked=(order.status==='processing'||order.status==='completed')&&!linked,invalidLinked=missingLinked||Boolean(linked&&linked.status!=='completed')
        return <div className="held-row preorder-receipt-row" key={order.id}>
          <div className="held-copy"><strong>{order.customerName} • {order.orderType}</strong><span>{preOrderReference(order)} · {invalidLinked?(missingLinked?'Referensi penjualan tidak ditemukan':linked?.status==='refunded'?'Transaksi refund':'Transaksi void'):order.status==='dp_received'?'DP diterima':order.status==='processing'?'Diproses':order.status==='completed'?'Selesai':order.status==='cancelled'?'Dibatalkan':'Draft'}</span><span>{order.items.map(item=>`${item.qty}× ${item.name}`).join(', ')}</span><span>Total {money(order.total)} • DP {money(order.dp)}{order.status!=='cancelled'&&!invalidLinked?' • Sisa '+money(remaining):''}</span></div>
          <div className="held-actions preorder-receipt-actions">
            {(order.status==='draft'||order.status==='dp_received')&&<button disabled={commitLocked} onClick={()=>startPreOrder(order)}>Mulai proses</button>}
            {order.status==='processing'&&!invalidLinked&&<>{order.paymentMethod==='QRIS'&&remaining>0&&<label className="qris-check"><input type="checkbox" checked={confirmedSettlementId===order.id} disabled={commitLocked} onChange={e=>setConfirmedSettlementId(e.target.checked?order.id:'')}/><span>Dana QRIS telah dicek di kanal merchant.</span></label>}<button disabled={commitLocked||(order.paymentMethod==='QRIS'&&remaining>0&&confirmedSettlementId!==order.id)} onClick={()=>settlePreOrder(order)}>Pelunasan</button></>}
            <button type="button" aria-label={'Cetak bukti '+preOrderReference(order)} disabled={commitLocked||printingReceiptId!==null} onClick={()=>void requestPreOrderPrint(order,store,true)}><Printer size={15}/>{printingReceiptId===key?'Mengirim…':'Cetak bukti'}</button>
          </div>
          {receiptPrintStatuses[key]&&<p className="modal-muted preorder-print-status" role="status">{receiptPrintStatuses[key]}</p>}
        </div>
      })}</div>
      {commitError&&<p className="cash-short" role="alert">{commitError}</p>}{commitQueued?<button className="checkout-btn" disabled={posting} onClick={()=>void postCommit()}>{posting?'Menyimpan…':'Coba simpan lagi'}</button>:<button className="checkout-btn" onClick={closeCommitDialog}>Tutup</button>}
    </Dialog>}
    {modal === 'cash-movement' && <Dialog eyebrow="SHIFT AKTIF" heading="Cash in / out" variant="small" onClose={() => setModal(null)}><div className="movement-tabs" role="group" aria-label="Jenis pergerakan kas"><button className={cashMovementType === 'in' ? 'movement-tab active' : 'movement-tab'} onClick={() => setCashMovementType('in')} aria-pressed={cashMovementType === 'in'}>Cash in</button><button className={cashMovementType === 'out' ? 'movement-tab active' : 'movement-tab'} onClick={() => setCashMovementType('out')} aria-pressed={cashMovementType === 'out'}>Cash out</button></div><label className="cash-field"><span>Nominal</span><input className="cash-input" type="number" inputMode="numeric" min={0} placeholder="Nominal" aria-label="Nominal cash movement" value={movementAmount} onChange={(e) => setMovementAmount(e.target.value)} /></label><textarea className="cash-input note-input" placeholder="Catatan wajib, misalnya: beli es batu" aria-label="Catatan cash movement" value={movementNote} onChange={(e) => setMovementNote(e.target.value)} /><button className="checkout-btn" onClick={() => { const amount = Number(movementAmount); const note = movementNote.trim(); if (!activeShift) { setModal(null); setMessage('Buka shift terlebih dahulu'); return } if (!Number.isFinite(amount) || amount <= 0 || !note) { setMessage('Isi nominal dan catatan terlebih dahulu'); return } const movement: CashMovement = { id: createId(), createdAt: new Date().toISOString(), type: cashMovementType, amount, note, shiftId: activeShift.id }; setStore((current) => ({ ...current, cashMovements: [...current.cashMovements, movement], auditLog: [...current.auditLog, { id: createId(), createdAt: new Date().toISOString(), action: cashMovementType === 'in' ? 'cash_in' as const : 'cash_out' as const, detail: `${money(amount)} — ${note}` }] })); setMovementAmount(''); setMovementNote(''); setModal(null); setMessage(`${cashMovementType === 'in' ? 'Cash in' : 'Cash out'} tersimpan`) }}>Simpan cash movement</button></Dialog>}
    {modal === 'close-shift' && <Dialog eyebrow="KONSOLIDASI SHIFT" heading="Tutup shift" variant="small" onClose={() => setModal(null)}><p className="modal-muted">Backup otomatis dibuat sebelum shift ditutup; setoran ke owner dihitung dari kas fisik yang dihitung.</p><div className="summary-row"><span>Float awal</span><b>{activeShift ? money(activeShift.openingFloat) : money(0)}</b></div><div className="summary-row"><span>Penjualan cash</span><b>{money(shiftCash)}</b></div><div className="summary-row"><span>Total QRIS</span><b>{money(shiftQris)}</b></div><div className="summary-row"><span>Cash in</span><b>{money(shiftCashIn)}</b></div><div className="summary-row"><span>Cash out</span><b>{money(shiftCashOut)}</b></div><div className="summary-row"><span>Kas seharusnya</span><b>{money(shiftExpectedCash)}</b></div><div className="summary-row handover-row"><span>Setor ke owner</span><b>{money(shiftHandover)}</b></div><p className="handover-note">{shiftCountedCash === null ? `Perkiraan dari kas seharusnya ${money(shiftExpectedCash)}; isi uang fisik aktual untuk angka final. Float awal ${money(activeShift?.openingFloat ?? 0)} tetap di kasir.` : shiftHandoverShort > 0 ? `Kas fisik kurang ${money(shiftHandoverShort)} dari float awal ${money(activeShift?.openingFloat ?? 0)} — tidak ada setoran ke owner.` : `Uang fisik ${money(shiftCountedCash)} dikurangi float awal ${money(activeShift?.openingFloat ?? 0)}; float tetap di kasir.`}</p>{actualCash !== '' && activeShift && <div className="summary-row shift-difference"><span>Selisih</span><b>{money(Number(actualCash) - expectedCashForShift(store, activeShift))}</b></div>}<label className="cash-field"><span>Uang fisik aktual</span><input className="cash-input" type="number" inputMode="numeric" min={0} placeholder="Uang fisik aktual" aria-label="Uang fisik aktual" value={actualCash} onChange={(e) => setActualCash(e.target.value)} /></label><textarea className="cash-input note-input" placeholder="Catatan serah-terima (opsional)" aria-label="Catatan serah-terima" value={closeShiftNote} onChange={(e) => setCloseShiftNote(e.target.value)} /><button className="checkout-btn" onClick={requestCloseShift} disabled={closingShift}>{closingShift ? 'Menyiapkan backup…' : 'Konfirmasi tutup shift'}</button></Dialog>}
    {storageAlerts}
  </div>
}
