// CSS cascade check on the actual source. Not browser geometry verification.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import postcss from 'postcss'
const root=postcss.parse(readFileSync(new URL('../src/styles.css',import.meta.url),'utf8'))
const matches=(media,w,h)=>{
 const alternatives=media.split(',')
 return alternatives.some(query=>{
  const terms=[...query.matchAll(/\((min|max)-(width|height):\s*(\d+)px\)/g)]
  return terms.every(([,mode,axis,n])=>mode==='min'?(axis==='width'?w:h)>=Number(n):(axis==='width'?w:h)<=Number(n))
 })
}
function styles(selector,w,h){
 const out={}
 root.walkRules(rule=>{
  if(!rule.selectors?.some(s=>s.trim()===selector))return
  for(let p=rule.parent;p;p=p.parent)if(p.type==='atrule'&&p.name==='media'&&!matches(p.params,w,h))return
  rule.walkDecls(d=>{
   out[d.prop]=d.value
   if(d.prop==='overflow'){out['overflow-x']=d.value;out['overflow-y']=d.value}
  })
 })
 return out
}
for(const [w,h] of [[360,640],[412,915],[320,480],[360,390]]){
 const base='.pos-screen.mobile-cart-open ',panel=styles(base+'.order-panel',w,h),items=styles(base+'.cart-list',w,h),footer=styles(base+'.order-footer',w,h),types=styles(base+'.order-types',w,h)
 assert.equal(panel.display,'grid');assert.equal(panel['grid-template-rows'],'auto auto minmax(0,1fr) auto')
 assert.equal(panel['overflow-y'],'hidden');assert.equal(panel['min-height'],'0');assert.equal(panel.height,'100%')
 assert.equal(items['grid-area'],'items');assert.equal(items['overflow-y'],'auto');assert.equal(items['min-height'],'0');assert.equal(items['max-height'],'none')
 assert.equal(types['grid-area'],'types');assert.equal(footer['grid-area'],'footer')
 assert.equal(styles(base+'.type-grid',w,h)['grid-template-columns'],'repeat(5,minmax(0,1fr))')
 assert.equal(styles(base+'.type-grid .type-btn',w,h)['min-height'],'48px')
 assert.equal(styles(base+'.order-footer > .checkout-btn',w,h)['min-height'],'48px')
 assert.equal(styles(base+'.pos-main',w,h).height,'100%')
 assert.equal(styles('.pos-screen.mobile-cart-open > .pos-topbar',w,h).display,'none')
 const shell=styles('.pos-shell.pos-screen',w,h);assert.equal(shell['overflow-y'],'hidden')
 console.log('PASS',w+'x'+h,'panel clipped, header/types fixed grid rows, items-only scroll, payment fixed footer and touch size')
}
const stage=readFileSync(new URL('../src/staging.css',import.meta.url),'utf8')
assert.match(stage,/\.sites-stage\s+\.pos-shell\.pos-screen\s*\{[^}]*height:calc\(100dvh - 26px\)/)
assert.match(readFileSync(new URL('../index.html',import.meta.url),'utf8'),/interactive-widget=resizes-content/)
console.log('PASS stage banner viewport allocation and keyboard resize hint (static CSS constraints; real browser geometry separate)')
