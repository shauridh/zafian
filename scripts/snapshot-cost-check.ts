import assert from 'node:assert/strict'
import { snapshotCartItems, usageFromTransactions, cogsForTransactions, legacyCostCount } from '../src/domain/inventory'
import { normalizeStore } from '../src/lib/schema'
import { transactionFromRow, transactionRow } from '../src/lib/repo/mappers'
import type { Transaction } from '../src/domain/pos'
import type { Menu, Ingredient } from '../src/domain/catalog'
const ingredient:Ingredient={id:'beras',name:'Beras',category:'Pokok',unit:'g',costPerUnit:12.55,purchaseUnit:'kg',purchasePrice:12550,usagePerPurchaseUnit:1000,minStock:50}
const menu:Menu={id:'nasi',name:'Nasi',category:'Makanan',emoji:'🍚',price:5000,active:true,recipe:[{ingredientId:'beras',qty:75}]}
const items=snapshotCartItems([{id:'nasi',name:'Nasi',category:'Makanan',qty:2,price:5000}],[menu],[ingredient])
const t:Transaction={id:'sale',number:'POS-1',createdAt:'2026-12-28T06:00:00Z',orderType:'Takeaway',paymentMethod:'Cash',items,subtotal:10000,paidAmount:10000,change:0,status:'completed',shiftId:'shift'}
const altered={...menu,recipe:[{ingredientId:'beras',qty:100}]},expensive={...ingredient,costPerUnit:100}
assert.equal(cogsForTransactions([t],[altered],[expensive]),1882.5)
assert.equal(usageFromTransactions([t],[altered]).get('beras'),150)
assert.equal(cogsForTransactions([t],[],[]),1882.5)
const recovered=transactionFromRow(transactionRow(t,'outlet'))
assert.deepEqual(recovered.items,items)
const normalized=normalizeStore({transactions:[t]},{seed:false})
assert.deepEqual(normalized.transactions[0].items,items)
const legacy={...t,items:t.items.map(({recipeSnapshot,...i})=>i)}
assert.equal(legacyCostCount([legacy,t]),1)
assert.equal(cogsForTransactions([legacy],[altered],[expensive]),20000) // explicitly estimated legacy
assert.throws(()=>snapshotCartItems(items,[menu],[]),/Resep\/HPP/)
console.log('PASS sale-time HPP/usage immutable across recipe, cost, deleted menu; storage/row roundtrip; legacy flagged')
