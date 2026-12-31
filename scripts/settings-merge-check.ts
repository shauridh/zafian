import assert from 'node:assert/strict'
import {createDefaultSettings} from '../src/domain/settings'
import {mergeSettings} from '../src/domain/settings-merge'
const base=createDefaultSettings()
const draft={...base,businessName:'New',outletName:'New outlet',outletPhone:'081234',receiptFooter:'Thanks',receiptPromo:'Promo',theme:'dark' as const,
 printer:{deviceName:'RPP02N',paperWidth:80 as const,autoPrint:true,headerAlign:'center' as const,footerAlign:'center' as const,fontSize:'large' as const,showOrderType:false,showPaymentDetail:false,copies:3}}
const fresh={...base,ingredientUsage:{ingredient:2}}
assert.deepEqual(mergeSettings(base,draft,fresh),{...draft,ingredientUsage:{ingredient:2}})
assert.deepEqual(mergeSettings(base,{...base,receiptFooter:'draft'}, {...base,outletName:'cloud'}),{...base,receiptFooter:'draft',outletName:'cloud'})
assert.throws(()=>mergeSettings(base,{...base,receiptFooter:'draft'}, {...base,receiptFooter:'cloud'}),/berubah di HP lain/)
assert.throws(()=>mergeSettings(base,{...base,printer:{...base.printer,copies:2}}, {...base,printer:{...base.printer,copies:3}}),/berubah di HP lain/)
assert.deepEqual(mergeSettings(base,base,fresh),fresh)
console.log('PASS all settings fields, ingredient usage preserved, unrelated updates merge, competing edits refused')
