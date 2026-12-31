import assert from 'node:assert/strict'
import type {Transaction,PreOrder} from '../src/domain/pos'
import {filterTransactions,emptyHistoryFilters,historyDateError,historyWibTimestamp} from '../src/domain/transaction-history'
import {buildPreOrderReceiptText,preOrderReference} from '../src/lib/receipt'
const now=new Date('2026-12-31T17:00:00Z') // Jan 1 midnight WIB, regardless of host timezone
const tx=(id:string,createdAt:string,paymentMethod:Transaction['paymentMethod']='Cash',status:Transaction['status']='completed'):Transaction=>({id,number:'POS-'+id,createdAt,paymentMethod,status,orderType:'Takeaway',items:[{id:'menu',name:'Ayam',category:'Paket',price:20000,qty:1}],subtotal:20000,paidAmount:paymentMethod==='Unpaid'?0:20000,change:0,shiftId:'shift'})
const transactions=[tx('100','2026-12-31T16:59:59.999Z'),tx('101','2026-12-31T17:00:00Z','QRIS'),tx('102','2027-01-01T01:00:00Z','Cash','cancelled'),tx('103','2027-01-01T03:00:00Z','Unpaid'),tx('104','2027-01-01T04:00:00Z','QRIS','refunded'),tx('99','2026-12-23T00:00:00Z'),tx('98','2026-02-30T10:00:00Z')]
const before=JSON.stringify(transactions),ids=(patch:Partial<typeof emptyHistoryFilters>)=>filterTransactions(transactions,{...emptyHistoryFilters,...patch},now).map(t=>t.id)
assert.deepEqual(ids({period:'today'}),['104','103','102','101'])
assert.deepEqual(ids({period:'7d'}),['104','103','102','101','100'])
assert.deepEqual(ids({period:'month'}),['104','103','102','101'])
assert.deepEqual(ids({period:'custom',start:'2026-12-31',end:'2026-12-31'}),['100'])
assert.deepEqual(ids({payment:'QRIS',status:'refunded'}),['104'])
assert.deepEqual(ids({query:' pos-101 ',payment:'QRIS',status:'completed'}),['101'])
assert.deepEqual(ids({payment:'Unpaid',status:'completed'}),['103'])
assert.deepEqual(ids({period:'custom',start:'2027-01-02',end:'2027-01-01'}),[])
assert.ok(historyDateError({...emptyHistoryFilters,period:'custom',start:'2026-02-30',end:'2027-01-01'}))
assert.equal(JSON.stringify(transactions),before)
assert.match(historyWibTimestamp('2026-12-31T17:00:00Z'),/Jan/)
const order:PreOrder={id:'synthetic-preorder-reference-00001234',customerName:'Pelanggan Uji',createdAt:'2026-12-31T03:00:00Z',pickupAt:'2027-01-01T10:00',items:[{id:'menu',name:'Paket ayam crispy sambal nasi dan es teh',category:'Paket',price:20000,qty:2}],orderType:'Takeaway',total:40000,dp:10000,paymentMethod:'Cash',status:'dp_received'}
const cfg={paperWidth:58 as const,businessName:'Zafian Test',reprint:true},text=buildPreOrderReceiptText(order,cfg)
assert.match(text,/BUKTI PRE-ORDER \/ DP/);assert.match(text,/SALINAN - CETAK ULANG/);assert.match(text,/PO-00001234/);assert.match(text,/DP TERCATAT\s+Rp10\.000/);assert.match(text,/SISA\s+Rp30\.000/);assert.match(text,/STATUS: DP DITERIMA/);assert.match(text,/Ambil:.*10[.:]00/);assert.ok(!text.includes('LUNAS TERCATAT'));assert.ok(text.split('\n').every(line=>line.length<=32));assert.equal(preOrderReference(order),'PO-00001234')
const draft=buildPreOrderReceiptText({...order,dp:0,status:'draft'},cfg);assert.match(draft,/Belum ada DP/);assert.doesNotMatch(draft,/VOID|DIBATALKAN/)
const linked={...tx('200','2026-12-31T10:00:00Z'),id:'sale'};const settled=buildPreOrderReceiptText({...order,status:'completed',transactionId:'sale'},cfg,linked);assert.match(settled,/PELUNASAN\s+Rp30\.000/);assert.match(settled,/SISA\s+Rp0/);assert.match(settled,/STATUS: LUNAS TERCATAT/)
const refund=buildPreOrderReceiptText({...order,status:'completed',transactionId:'sale'},cfg,{...linked,status:'refunded'});assert.match(refund,/REFUND/);assert.doesNotMatch(refund,/LUNAS TERCATAT/)
const missing=buildPreOrderReceiptText({...order,status:'completed',transactionId:'missing'},cfg);assert.match(missing,/PERLU VERIFIKASI/);assert.doesNotMatch(missing,/LUNAS TERCATAT/)
const missingProcessing=buildPreOrderReceiptText({...order,status:'processing',transactionId:'missing'},cfg);assert.match(missingProcessing,/PERLU VERIFIKASI/);assert.doesNotMatch(missingProcessing,/LUNAS TERCATAT|STATUS: DIPROSES/)
const voidProcessing=buildPreOrderReceiptText({...order,status:'processing',transactionId:'sale'},cfg,{...linked,status:'cancelled'});assert.match(voidProcessing,/VOID/);assert.doesNotMatch(voidProcessing,/LUNAS TERCATAT/)
assert.equal(JSON.stringify(order),JSON.stringify({...order}))
console.log('PASS WIB year boundary, combined filters, invalid date, pure read-only search; preorder DP/draft/settled/refund/missing reference, 58mm width and stable receipt ID')
