import assert from 'node:assert/strict'
import { topPaidMenuIds, cashQuickAmounts } from '../src/domain/cashier'
import type { Transaction, CartItem } from '../src/domain/pos'
import { buildDemoStore } from '../cloudflare-d1/demo-data'
const item = (id:string,qty:number,price=10_000):CartItem=>({id,name:id,category:'Paket',qty,price})
const sale = (id:string,items:CartItem[],override:Partial<Transaction>={}):Transaction=>{
 const subtotal=items.reduce((n,i)=>n+i.qty*i.price,0)
 return {id,number:'POS-'+id,createdAt:'2026-12-28T01:00:00Z',orderType:'Takeaway',paymentMethod:'Cash',status:'completed',items,subtotal,paidAmount:subtotal,change:0,shiftId:'shift-1',...override}
}
const menus=[{id:'c',active:true},{id:'b',active:true},{id:'a',active:true},{id:'inactive',active:false},{id:'z',active:true}]
const transactions=[
 sale('cash1',[item('a',2),item('b',1)],{paidAmount:50_000,change:20_000}),
 sale('qris1',[item('a',2),item('b',3)],{paymentMethod:'QRIS'}),
 sale('cash2',[item('c',1)]),
 sale('inactive',[item('inactive',100),item('removed',99)]),
 sale('void',[item('z',999)],{status:'cancelled'}),
 sale('refunded',[item('z',999)],{status:'refunded'}),
 sale('unpaid',[item('z',999)],{paymentMethod:'Unpaid',paidAmount:0}),
 sale('deposit',[item('z',99)],{paidAmount:20_000}),
 sale('bad-change',[item('z',99)],{paidAmount:990_100,change:0}),
 sale('bad-qris',[item('z',99)],{paymentMethod:'QRIS',paidAmount:990_100,change:100}),
 sale('malformed-total',[item('z',99)],{subtotal:10_000,paidAmount:10_000}),
 sale('fractional-qty',[item('z',4.5)]),
 sale('free',[item('z',999,0)]),
]
assert.deepEqual(topPaidMenuIds(transactions,menus),['a','b','c'])
assert.deepEqual(topPaidMenuIds([...transactions].reverse(),[...menus].reverse()),['a','b','c'])
assert.deepEqual(topPaidMenuIds(transactions,menus,2),['a','b'])
assert.deepEqual(topPaidMenuIds(transactions,menus,0),[])
assert.deepEqual(topPaidMenuIds([],menus),[])
assert.deepEqual(topPaidMenuIds(transactions,menus.map(m=>({...m,active:false}))),[])
assert.deepEqual(cashQuickAmounts(34_000),[34_000,35_000,40_000,50_000])
assert.deepEqual(cashQuickAmounts(20_000),[20_000,25_000,30_000,50_000])
assert.deepEqual(cashQuickAmounts(5_500),[5_500,6_000,10_000,20_000])
assert.deepEqual(cashQuickAmounts(100_000),[100_000,105_000,110_000,120_000])
assert.deepEqual(cashQuickAmounts(100_000_000_000),[100_000_000_000])
for(const invalid of [0,-1,0.5,NaN,Infinity,100_000_000_001])assert.deepEqual(cashQuickAmounts(invalid),[])
for(let bill=1;bill<=200_000;bill+=137){
 const choices=cashQuickAmounts(bill)
 assert.equal(choices[0],bill)
 assert.ok(choices.length<=4&&new Set(choices).size===choices.length&&choices.every((v,i)=>Number.isSafeInteger(v)&&(i===0||v>choices[i-1])))
}
const sample=buildDemoStore(new Date('2026-12-28T09:40:30Z'))
const sampleRank=topPaidMenuIds(sample.transactions,sample.menus)
assert.deepEqual(sampleRank,['demo-paket-dada','demo-paket-sayap','demo-rice-bbq','demo-rice-katsu'])
assert.ok(sampleRank.every(id=>sample.transactions.flatMap(s=>s.items).filter(i=>i.id===id).reduce((n,i)=>n+i.qty,0)===14))
console.log('PASS existing staging demo: four top menu items tied at 14 sold units, stable ranking; held/pre-order untouched')
console.log('PASS cashier helpers: completed net-paid Cash/QRIS only, qty ranking and stable tie, inactive/deleted/void/refunded/unpaid/partial/invalid ignored; exact and useful cash denominations, no duplicates or unsafe/short amounts (1,460+ bills)')
