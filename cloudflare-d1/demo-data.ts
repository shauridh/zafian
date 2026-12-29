import type { Ingredient,Menu,RecipeLine } from '../src/domain/catalog'
import { snapshotCartItems,cogsForTransactions,usageFromTransactions,inventoryRows,stockLevel,type StockMovement } from '../src/domain/inventory'
import { SCHEMA_VERSION,expectedCashForShift,type PosStore,type Transaction,type Shift,type AuditEntry,type CashMovement } from '../src/domain/pos'
import type {Expense} from '../src/domain/accounting'
import { createDefaultSettings } from '../src/domain/settings'
import { planD1Commit,type D1Operation } from '../src/lib/repo/d1-plan'
const DAY=86400000,HOUR=3600000
const demo='DATA DUMMY — bukan transaksi nyata'
const ingredient=(id:string,name:string,category:string,unit:string,purchaseUnit:string,packQty:number,purchasePrice:number,minStock:number):Ingredient=>({
 id,name,category,unit,purchaseUnit,purchasePrice,usagePerPurchaseUnit:packQty,costPerUnit:purchasePrice/packQty,minStock,
})
const ingredients:Ingredient[]=[
 ingredient('demo-dada','Ayam dada','Protein','potong','pack 10 potong',10,68000,12),
 ingredient('demo-paha','Ayam paha','Protein','potong','pack 10 potong',10,58000,12),
 ingredient('demo-sayap','Ayam sayap','Protein','potong','pack 10 potong',10,45000,10),
 ingredient('demo-tepung','Tepung bumbu','Bumbu & minyak','g','pack 1 kg',1000,32000,500),
 ingredient('demo-minyak','Minyak goreng','Bumbu & minyak','ml','pouch 2 L',2000,36000,750),
 ingredient('demo-beras','Beras','Bahan pokok','g','karung 5 kg',5000,70000,1500),
 ingredient('demo-box','Dus makanan','Kemasan','pcs','pack 100',100,40000,15),
 ingredient('demo-bowl','Paper bowl','Kemasan','pcs','pack 50',50,55000,10),
 ingredient('demo-geprek','Sambal geprek','Bumbu & minyak','g','pack 1 kg',1000,45000,250),
 ingredient('demo-bbq','Saus BBQ','Bumbu & minyak','g','botol 500 g',500,30000,150),
 ingredient('demo-mentai','Saus mentai','Bumbu & minyak','g','botol 500 g',500,35000,150),
 ingredient('demo-kentang','Kentang beku','Bahan pokok','g','pack 2 kg',2000,40000,500),
 ingredient('demo-bakso','Bakso ayam','Protein','g','pack 1 kg',1000,32000,300),
 ingredient('demo-roll','Chicken roll','Protein','pcs','pack 20',20,38000,5),
]
const recipe=(pairs:[string,number][]):RecipeLine[]=>pairs.map(([id,qty])=>({ingredientId:'demo-'+id,qty}))
const menu=(id:string,name:string,category:string,price:number,image:string,lines:[string,number][]):Menu=>({
 id:'demo-'+id,name,category,price,emoji:category==='Saus'?'🌶️':category==='Rice bowl'?'🍚':'🍗',imageUrl:'/menu/'+image+'.svg',active:true,recipe:recipe(lines),
})
const chicken=(id:string):[string,number][]=>[[id,1],['tepung',35],['minyak',15],['beras',75],['box',1],['geprek',10]]
const ricebowl=(sauce:string):[string,number][]=>[['dada',1],['tepung',30],['minyak',12],['beras',80],['bowl',1],[sauce,18]]
const menus:Menu[]=[
 menu('paket-dada','Paket Dada Nasi','Paket',22000,'paket-dada',chicken('dada')),
 menu('paket-paha','Paket Paha Nasi','Paket',20000,'paket-paha',chicken('paha')),
 menu('paket-sayap','Paket Sayap Nasi','Paket',18000,'paket-sayap',chicken('sayap')),
 menu('rice-bbq','Rice Bowl BBQ','Rice bowl',24000,'ricebowl-bbq',ricebowl('bbq')),
 menu('rice-geprek','Rice Bowl Geprek','Rice bowl',23000,'ricebowl-geprek',ricebowl('geprek')),
 menu('rice-katsu','Rice Bowl Katsu Mentai','Rice bowl',26000,'ricebowl-katsu',ricebowl('mentai')),
 menu('kentang','Kentang Goreng','Snack',12000,'snack-kentang',[['kentang',100],['minyak',8],['box',1]]),
 menu('bakso','Bakso Ayam','Snack',10000,'snack-bakso',[['bakso',80],['minyak',8],['box',1]]),
 menu('roll','Chicken Roll','Snack',14000,'snack-roll',[['roll',3],['minyak',8],['box',1]]),
 menu('geprek','Ekstra Sambal Geprek','Saus',3000,'saus-geprek',[['geprek',15]]),
 menu('mentai','Ekstra Saus Mentai','Saus',4000,'saus-mentai',[['mentai',15]]),
]
const iso=(n:number)=>new Date(n).toISOString()
const assert=(condition:unknown,message:string)=>{if(!condition)throw new Error('demo fixture: '+message)}
export function buildDemoStore(now=new Date(),closeLast=false):PosStore {
 const localDay=new Date(now.getTime()+7*HOUR).toISOString().slice(0,10)
 const today=Date.parse(localDay+'T00:00:00+07:00'),first=today-13*DAY
 const transactions:Transaction[]=[],shifts:Shift[]=[],cashMovements:CashMovement[]=[],stockMovements:StockMovement[]=[],expenses:Expense[]=[],auditLog:AuditEntry[]=[]
 let auditSeq=0
 const audit=(createdAt:string,action:AuditEntry['action'],detail:string)=>auditLog.push({id:'demo-audit-'+(++auditSeq),createdAt,action,detail:'DATA DUMMY • '+detail})
 for(let day=0;day<14;day++){
  const base=first+day*DAY,final=day===13
  // All timestamps are genuine sample-time chronology in WIB, never future.
  const span=final?Math.max(0,now.getTime()-base):12*HOUR
  const opened=base+(final?Math.min(8*HOUR,Math.floor(span/8)):8*HOUR)
  const last=final?now.getTime():base+20*HOUR
  const shift:Shift={id:'demo-shift-'+String(day+1).padStart(2,'0'),openedAt:iso(opened),openingFloat:150000,status:'open'}
  shifts.push(shift);audit(shift.openedAt,'shift_open','Modal awal Rp150.000')
  for(let saleIndex=0;saleIndex<4;saleIndex++){
   const seq=transactions.length+1,createdAt=iso(opened+Math.floor((last-opened)*(saleIndex+1)/6))
   const main=menus[(day*3+saleIndex)%6],side=menus[6+((day+saleIndex)%5)]
   const selection=[{...main,qty:saleIndex===2?2:1},...(saleIndex%2===0?[{...side,qty:1}]:[])]
   const items=snapshotCartItems(selection,menus,ingredients)
   const subtotal=items.reduce((n,i)=>n+i.price*i.qty,0),method=(day+saleIndex)%3===0?'QRIS':'Cash'
   const paidAmount=method==='Cash'?Math.ceil(subtotal/5000)*5000:subtotal
   transactions.push({id:'demo-sale-'+String(seq).padStart(3,'0'),number:'POS-'+seq,createdAt,orderType:saleIndex===1?'Dine in':'Takeaway',paymentMethod:method,items,subtotal,paidAmount,change:paidAmount-subtotal,status:'completed',note:method==='QRIS'?'QRIS dikonfirmasi manual • '+demo:demo,shiftId:shift.id})
   audit(createdAt,'sale','POS-'+seq+' • '+method+(method==='QRIS'?' manual simulasi':''))
  }
  const movementAt=iso(opened+Math.floor((last-opened)*5/6))
  if(day%3===0){cashMovements.push({id:'demo-cash-in-'+day,createdAt:movementAt,type:'in',amount:25000,note:'DATA DUMMY • tambahan uang kas',shiftId:shift.id});audit(movementAt,'cash_in','Tambahan uang kas Rp25.000')}
  if(day%4===1){cashMovements.push({id:'demo-cash-out-'+day,createdAt:movementAt,type:'out',amount:10000,note:'DATA DUMMY • kas keluar',shiftId:shift.id});audit(movementAt,'cash_out','Kas keluar Rp10.000')}
  if(day%3===1){expenses.push({id:'demo-expense-'+day,createdAt:movementAt,category:day%2===0?'Listrik & air':'Transportasi',amount:15000+day*1000,note:'DATA DUMMY • biaya operasional contoh'});audit(movementAt,'expense','Biaya operasional contoh')}
  if(!final||closeLast){
   const expected=shift.openingFloat+transactions.filter(t=>t.shiftId===shift.id&&t.paymentMethod==='Cash').reduce((sum,t)=>sum+t.paidAmount-t.change,0)+cashMovements.filter(m=>m.shiftId===shift.id).reduce((sum,m)=>sum+(m.type==='in'?m.amount:-m.amount),0)
   shift.closedAt=iso(last);shift.actualCash=expected-(day%5===0?2000:0);shift.status='closed'
   audit(shift.closedAt,'shift_close','Kas aktual Rp'+shift.actualCash+' (simulasi)')
  }
 }
 const used=usageFromTransactions(transactions,menus)
 for(const ing of ingredients){
  const packCount=Math.max(1,Math.ceil(((used.get(ing.id)??0)*1.08)/ing.usagePerPurchaseUnit))
  const m:StockMovement={id:'demo-stock-'+String(stockMovements.length+1).padStart(3,'0'),createdAt:iso(first+HOUR),ingredientId:ing.id,type:'purchase',qty:packCount*ing.usagePerPurchaseUnit,totalCost:packCount*ing.purchasePrice,note:'DATA DUMMY • persediaan awal ('+packCount+' kemasan)'}
  stockMovements.push(m);audit(m.createdAt,'purchase',ing.name+' persediaan awal')
 }
 const ing=ingredients[0]
 const restock:StockMovement={id:'demo-stock-'+String(stockMovements.length+1).padStart(3,'0'),createdAt:iso(first+7*DAY+HOUR),ingredientId:ing.id,type:'purchase',qty:ing.usagePerPurchaseUnit,totalCost:ing.purchasePrice,note:'DATA DUMMY • pembelian tambahan'}
 stockMovements.push(restock);audit(restock.createdAt,'purchase','Pembelian tambahan '+ing.name)
 for(const key of ['demo-tepung','demo-box']){
  const i=ingredients.find(x=>x.id===key)!,system=stockLevel(key,stockMovements,used),counted=Math.max(0,system-(i.unit==='pcs'?2:30))
  const m:StockMovement={id:'demo-stock-'+String(stockMovements.length+1).padStart(3,'0'),createdAt:iso(now.getTime()),ingredientId:key,type:'opname',qty:counted-system,totalCost:0,unitCost:i.costPerUnit,countedQty:counted,systemQty:system,note:'DATA DUMMY • hitung stok contoh'}
  stockMovements.push(m);audit(m.createdAt,'opname',i.name+' sistem '+system+' → fisik '+counted)
 }
 const heldItems=[{id:menus[1].id,name:menus[1].name,category:menus[1].category,price:menus[1].price,qty:1,emoji:menus[1].emoji,imageUrl:menus[1].imageUrl}]
 const draftItems=[{id:menus[2].id,name:menus[2].name,category:menus[2].category,price:menus[2].price,qty:2,emoji:menus[2].emoji,imageUrl:menus[2].imageUrl}]
 audit(iso(now.getTime()),'preorder','Pesanan contoh belum dibayar; tidak masuk penjualan')
 const settings={...createDefaultSettings(),outletName:'Outlet Demo Sabana',receiptFooter:'DATA DUMMY — BUKAN TRANSAKSI NYATA',receiptPromo:'Simulasi staging • tidak menerima pembayaran sungguhan'}
 auditLog.sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt))
 const store:PosStore={schemaVersion:SCHEMA_VERSION,menus,ingredients,categories:['Paket','Rice bowl','Snack','Saus'].map((name,i)=>({id:'demo-category-'+i,name})),ingredientCategories:['Protein','Bumbu & minyak','Bahan pokok','Kemasan'].map((name,i)=>({id:'demo-ingredient-category-'+i,name})),transactions,shifts,cashMovements,stockMovements,expenses,auditLog,heldOrders:[{id:'demo-held-1',createdAt:iso(now.getTime()),items:heldItems,orderType:'Takeaway'}],preOrders:[{id:'demo-preorder-1',createdAt:iso(now.getTime()),customerName:'Pelanggan Dummy',pickupAt:iso(now.getTime()+DAY),items:draftItems,orderType:'Takeaway',total:36000,dp:0,paymentMethod:'QRIS',status:'draft',note:demo}],settings,nextTransactionNumber:transactions.length+1}
 // Independent checks using the actual domain functions and fixture constants.
 assert(transactions.length===56&&shifts.length===14,'14 days × four sales')
 assert(shifts.filter(s=>s.status==='open').length===(closeLast?0:1),'open shift count')
 assert(transactions.every(t=>t.subtotal===t.items.reduce((n,i)=>n+i.price*i.qty,0)&&t.paidAmount-t.change===t.subtotal&&Date.parse(t.createdAt)<=now.getTime()),'tender/total/time')
 assert(shifts.filter(s=>s.status==='closed').every(s=>expectedCashForShift(store,s)-s.actualCash!>=0&&expectedCashForShift(store,s)-s.actualCash!<=2000),'cash reconciliation')
 assert(cogsForTransactions([{...transactions[0],items:snapshotCartItems([{...menus[0],qty:1}],menus,ingredients)}],[],[])===10090,'literal Paket Dada HPP Rp10.090')
 assert(inventoryRows(ingredients,menus,transactions,stockMovements).every(x=>x.stock>=0),'nonnegative stock')
 assert(new Set(transactions.map(t=>new Date(Date.parse(t.createdAt)+7*HOUR).toISOString().slice(0,10))).size===14,'14 distinct WIB sales days')
 return store
}
export async function demoOperations(outletId:string,now:Date,closeLast=false):Promise<D1Operation[]>{
 const store=buildDemoStore(now,closeLast)
 return planD1Commit(outletId,store,null,now.toISOString())
}
