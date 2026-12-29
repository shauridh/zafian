import assert from 'node:assert/strict'
import {buildDemoStore,demoOperations} from './demo-data'
import {buildOverviewSummary,resolvePeriod} from '../src/domain/analytics'
import {cogsForTransactions,inventoryRows,usageFromTransactions} from '../src/domain/inventory'
import {buildJournals,trialBalance,pnl} from '../src/domain/accounting'
import {buildReceiptText} from '../src/lib/receipt'
const now=new Date('2026-12-28T09:40:30.000Z')
const realNow=Date.now
Date.now=()=>now.getTime()
try{
 const store=buildDemoStore(now),m=buildOverviewSummary(store,resolvePeriod('30d',now)).metrics
 // Hand-calculated known amounts; not assertions derived from implementation.
 assert.equal(store.menus.length,11);assert.equal(store.categories.length,4);assert.equal(store.ingredients.length,14);assert.equal(store.shifts.length,14)
 assert.equal(store.transactions.length,56);assert.equal(m.revenue,1805000);assert.equal(m.cashReceived,1175000);assert.equal(m.qrisReceived,630000);assert.equal(m.received,1805000)
 assert.equal(m.cogs,786788);assert.equal(m.grossProfit,1018212);assert.equal(m.expenses,110000);assert.equal(m.inventoryAdjustment,1760);assert.equal(m.netProfit,906452)
 const first=store.transactions[0]
 // 22000+12000 sale; 6800+1120+270+1050+400+450 = 10090, fries 2000+144+400 = 2544.
 assert.equal(first.subtotal,34000);assert.equal(first.paymentMethod,'QRIS');assert.equal(first.paidAmount,34000);assert.equal(first.change,0)
 assert.equal(cogsForTransactions([first],[],[]),12634);assert.equal(first.subtotal-12634,21366)
 assert.ok(buildReceiptText(first,{businessName:'Keep existing name'}).includes('DATA DUMMY - BUKAN BUKTI BAYAR'))
 assert.equal(store.heldOrders[0].items[0].price,20000);assert.equal(store.preOrders[0].total,36000);assert.equal(store.preOrders[0].dp,0)
 assert.equal(m.transactions,56);assert.equal(m.received,1805000) // held/draft excluded
 const flour=store.stockMovements.filter(s=>s.ingredientId==='demo-tepung')
 assert.equal(flour[0].qty,3000);assert.equal(usageFromTransactions(store.transactions,store.menus).get('demo-tepung'),2275)
 assert.equal(flour[1].systemQty,725);assert.equal(flour[1].countedQty,695);assert.equal(flour[1].qty,-30)
 const row=inventoryRows(store.ingredients,store.menus,store.transactions,store.stockMovements,7).find(r=>r.ingredientId==='demo-tepung')!
 assert.equal(row.stock,695);assert.equal(row.weeklyNeed,1130);assert.equal(row.purchaseQty,1) // 1kg pack
 const journals=buildJournals({transactions:store.transactions,cashMovements:store.cashMovements,stockMovements:store.stockMovements,expenses:store.expenses,hppOf:t=>cogsForTransactions([t],[],[])})
 const trial=trialBalance(journals);assert.ok(trial.balanced)
 assert.equal(pnl(journals).grossProfit,1018212)
 const ops=await demoOperations('fixture-outlet',now)
 assert.ok(ops.length<500&&ops.every(op=>op.type==='upsert'&&op.row.outlet_id==='fixture-outlet'))
 console.log(JSON.stringify({status:'PASS',menus:11,ingredients:14,shifts:14,sales:56,metrics:m,example:{number:'POS-1',price:34000,hpp:12634,grossProfit:21366,method:'QRIS manual simulated'},held:20000,draftUnpaid:36000,flour:{opening:3000,usage:2275,book:725,counted:695,variance:-30,stock:695,weeklyNeed:1130,orderPacks:1},operations:ops.length},null,2))
}finally{Date.now=realNow}
