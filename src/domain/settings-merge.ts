import type { AppSettings } from './settings'
/** Merge only fields deliberately edited, preserving unrelated cloud changes. */
export function mergeSettings(base:AppSettings,draft:AppSettings,fresh:AppSettings):AppSettings {
 const pick=<T>(old:T,wanted:T,now:T,label:string):T=>{
  if(Object.is(old,wanted))return now
  if(!Object.is(old,now)&&!Object.is(wanted,now))throw new Error('Pengaturan '+label+' berubah di HP lain. Batalkan draf dan periksa nilai terbaru.')
  return wanted
 }
 const printer={...fresh.printer}
 for(const key of Object.keys(printer) as (keyof AppSettings['printer'])[]){
  Object.assign(printer,{[key]:pick(base.printer[key],draft.printer[key],fresh.printer[key],key)})
 }
 return {...fresh,printer,businessName:pick(base.businessName,draft.businessName,fresh.businessName,'nama usaha'),
  outletName:pick(base.outletName,draft.outletName,fresh.outletName,'nama outlet'),
  outletPhone:pick(base.outletPhone,draft.outletPhone,fresh.outletPhone,'telepon'),
  receiptFooter:pick(base.receiptFooter,draft.receiptFooter,fresh.receiptFooter,'footer struk'),
  receiptPromo:pick(base.receiptPromo,draft.receiptPromo,fresh.receiptPromo,'promo'),
  theme:pick(base.theme,draft.theme,fresh.theme,'tema')}
}
