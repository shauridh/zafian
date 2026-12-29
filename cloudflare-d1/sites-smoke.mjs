import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {readFileSync,existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {registerHooks} from 'node:module'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
registerHooks({resolve(specifier,context,nextResolve){
 if(specifier.startsWith('.')&&context.parentURL?.startsWith('file:')){
  const url=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(url)+'.ts'))return nextResolve(url.href+'.ts',context)
 }
 return nextResolve(specifier,context)
}})
const {decodeD1Snapshot}=await import('../src/lib/repo/d1-plan.ts')
const {cogsForTransactions,inventoryRows}=await import('../src/domain/inventory.ts')
const {buildOverviewSummary,resolvePeriod}=await import('../src/domain/analytics.ts')
const {buildOwnerDashboard,resolveDashboardPeriod}=await import('../src/domain/owner-dashboard.ts')
const {createDefaultSettings}=await import('../src/domain/settings.ts')
const mf=new Miniflare(convertV4MiniflareOptions({name:'sabana-sites-test',modules:true,scriptPath:new URL('../dist/server/index.js',import.meta.url).pathname,compatibilityDate:'2026-09-29',d1Databases:{DB:'sabana-sites-ephemeral'},d1Persist:false}))
const outlet=id=>'outlet-'+createHash('sha256').update('sabana-sites-v1:'+id).digest('hex')
try {
 const db=await mf.getD1Database('DB')
 const statements=readFileSync(new URL('../drizzle/0000_sabana.sql',import.meta.url),'utf8').split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean)
 for(const s of statements)await db.prepare(s).run()
 const call=async(path,id,body)=>mf.dispatchFetch('http://localhost'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(id?{'oai-authenticated-user-id':id}:{Authorization:'Bearer '+'x'.repeat(43)})},...(body?{body:JSON.stringify(body)}:{})})
 const json=async(...args)=>{const r=await call(...args);return {status:r.status,...await r.json()}}
 assert.equal((await json('/api/d1/repo',null)).status,401)
 assert.equal((await json('/api/d1/demo-status',null)).status,401)
 assert.equal((await json('/api/d1/demo-seed',null,{})).status,401)
 assert.equal((await call('/',null)).status,401)
 const home=await call('/','owner-A');assert.equal(home.status,200);const html=await home.text();assert.match(html,/<div id="root"/)
 const asset=html.match(/src="([^"]+\.js)"/)[1];const js=await call(asset,'owner-A');assert.equal(js.status,200);assert.match(js.headers.get('content-type'),/javascript/)
 // Two authenticated reads race. Seed marker plus revision guard means one transaction only.
 const [a,b]=await Promise.all([json('/api/d1/repo','owner-A'),json('/api/d1/repo','owner-A')])
 assert.equal(a.status,200,JSON.stringify(a));assert.deepEqual(a,b);assert.equal(a.revision,1)
 const store=await decodeD1Snapshot(a)
 assert.equal(store.menus.length,11);assert.equal(store.ingredients.length,14);assert.equal(store.transactions.length,56);assert.equal(store.shifts.length,14);assert.equal(store.transactions.at(-1).number,'POS-56')
 assert.equal(store.heldOrders.length,1);assert.equal(store.preOrders[0].dp,0)
 const summary=buildOverviewSummary(store,resolvePeriod('30d')).metrics
 assert.equal(summary.revenue,1805000);assert.equal(summary.cashReceived,1175000);assert.equal(summary.qrisReceived,630000);assert.equal(summary.cogs,786788);assert.equal(summary.grossProfit,1018212)
 const dashboard=buildOwnerDashboard(store,resolveDashboardPeriod('30d'))
 assert.equal(dashboard.metrics.transactions,56)
 assert.equal(dashboard.metrics.netSales,1805000)
 assert.equal(dashboard.metrics.cashReceived,1175000)
 assert.equal(dashboard.metrics.qrisReceived,630000)
 assert.equal(dashboard.metrics.unconfirmedQrisCount,0)
 assert.equal(dashboard.metrics.hpp,786788)
 assert.equal(dashboard.metrics.grossProfit,1018212)
 assert.equal(dashboard.metrics.expenses,110000)
 assert.equal(dashboard.metrics.inventoryAdjustment,1760)
 assert.equal(dashboard.metrics.netOperationalProfit,906452)
 assert.equal(dashboard.cashVariance.countedCount,13)
 assert.equal(dashboard.cashVariance.difference,-6000)
 assert.equal(dashboard.trend.reduce((sum,point)=>sum+point.revenue,0),dashboard.metrics.netSales)
 console.log('PASS v6 owner dashboard from actual Workerd-seeded D1 snapshot: paid/HPP/operating/shift/trend reconciled')

 const pos1=store.transactions.find(t=>t.number==='POS-1');assert.equal(pos1.subtotal,34000);assert.equal(cogsForTransactions([pos1],[],[]),12634)
 const flour=inventoryRows(store.ingredients,store.menus,store.transactions,store.stockMovements).find(i=>i.ingredientId==='demo-tepung');assert.equal(flour.stock,695)
 const photo=await call(store.menus[0].imageUrl,'owner-A');assert.equal(photo.status,200);assert.match(photo.headers.get('content-type'),/image\/svg/)
 assert.deepEqual(await json('/api/d1/repo','owner-A'),a) // reload never reseeds
 const cached=await call('/api/d1/repo?old-shell=1','owner-A')
 assert.equal(cached.headers.get('cache-control'),'no-store');assert.equal((await cached.json()).revision,1)
 assert.equal((await json('/api/d1/demo-status','owner-A')).state,'already_seeded')
 assert.equal((await json('/api/d1/demo-seed','owner-A',{})).revision,1)
 // Existing initialized-but-business-empty outlet: settings and empty doc preserved.
 const blankId='owner-blank',blankOutlet=outlet(blankId),settings={...createDefaultSettings(),outletName:'Keep This Name'}
 const blankCommit={requestId:'old-empty-init',expectedRevision:0,operations:[{type:'upsert',table:'app_settings',row:{outlet_id:blankOutlet,data:settings}},{type:'upsert',table:'pos_documents',row:{outlet_id:blankOutlet,key:'audit_log',data:[]}}]}
 assert.equal((await json('/api/d1/commit',blankId,blankCommit)).status,200)
 const blank=await json('/api/d1/repo',blankId);assert.equal(blank.status,200,JSON.stringify(blank));assert.equal(blank.revision,2)
 const blankStore=await decodeD1Snapshot(blank);assert.equal(blankStore.settings.outletName,'Keep This Name');assert.equal(blankStore.transactions.length,56)
 assert.deepEqual(blank.rows.find(r=>r.table==='app_settings').row.data,settings)
 assert.deepEqual(await json('/api/d1/repo',blankId),blank)
 // A separate owner with existing business data must not seed or overwrite anything.
 const existing='owner-existing',existingOutlet=outlet(existing)
 const c={requestId:'keep-existing',expectedRevision:0,operations:[{type:'upsert',table:'menu_categories',row:{outlet_id:existingOutlet,id:'keep',name:'Existing category'}}]}
 assert.equal((await json('/api/d1/commit',existing,c)).status,200)
 const existingRows=await json('/api/d1/repo',existing);assert.equal(existingRows.revision,1);assert.equal(existingRows.rows.length,1);assert.equal(existingRows.rows[0].row.name,'Existing category')
 assert.equal((await json('/api/d1/demo-status',existing)).state,'has_data')
 assert.equal((await json('/api/d1/demo-seed',existing,{})).state,'has_data')
 assert.deepEqual(await json('/api/d1/repo',existing),existingRows)
 // Reproduce live empty cashier with an existing user-opened shift and audit.
 const setup='owner-setup',setupOutlet=outlet(setup),openedAt=new Date().toISOString(),shift={outlet_id:setupOutlet,id:'existing-user-shift',opened_at:openedAt,closed_at:null,opening_float:350000,actual_cash:null,status:'open'}
 const originalAudit=[{id:'user-audit',createdAt:openedAt,action:'shift_open',detail:'Float Rp350.000'}]
 const setupCommit={requestId:'setup-only',expectedRevision:0,operations:[{type:'upsert',table:'shifts',row:shift},{type:'upsert',table:'pos_documents',row:{outlet_id:setupOutlet,key:'audit_log',data:originalAudit}}]}
 assert.equal((await json('/api/d1/commit',setup,setupCommit)).status,200)
 const before=await json('/api/d1/repo',setup);assert.equal(before.revision,1);assert.equal(before.rows.length,2)
 const status=await json('/api/d1/demo-status',setup);assert.equal(status.state,'setup_only');assert.equal(status.canSeed,true);assert.equal(status.counts.shifts,1)
 const [fill1,fill2]=await Promise.all([json('/api/d1/demo-seed',setup,{}),json('/api/d1/demo-seed',setup,{})])
 assert.equal(fill1.status,200,JSON.stringify(fill1));assert.equal(fill2.status,200,JSON.stringify(fill2));assert.equal(fill1.state,'already_seeded');assert.equal(fill2.revision,2)
 const after=await json('/api/d1/repo',setup);assert.equal(after.revision,2)
 assert.deepEqual(after.rows.find(r=>r.table==='shifts'&&r.row.id===shift.id).row,shift)
 const afterStore=await decodeD1Snapshot(after)
 assert.equal(afterStore.menus.length,11);assert.equal(afterStore.transactions.length,56);assert.equal(afterStore.shifts.length,15)
 assert.equal(afterStore.shifts.filter(s=>s.status==='open').length,1);assert.equal(afterStore.shifts.find(s=>s.status==='open').id,shift.id)
 assert.ok(afterStore.transactions.every(t=>Date.parse(t.createdAt)<Date.parse(openedAt)&&t.shiftId!==shift.id))
 assert.deepEqual(afterStore.auditLog.slice(0,1),originalAudit)
 assert.deepEqual(await json('/api/d1/repo',setup),after)
 assert.equal((await json('/api/d1/commit','owner-A',{...c,expectedRevision:1})).status,403)
 // A second independent blank owner receives their own seed, never the other outlet's rows.
 const other=await json('/api/d1/repo','owner-B');assert.equal(other.revision,1);assert.notEqual(other.outletId,a.outletId);assert.ok(other.rows.every(r=>r.row.outlet_id===other.outletId))
 const count=await db.prepare("SELECT count(*) n FROM commits WHERE request_id='sites-demo-v1'").first();assert.equal(count.n,4)
 await db.prepare('UPDATE owner_credentials SET active=0 WHERE outlet_id=?').bind(a.outletId).run()
 assert.equal((await json('/api/d1/repo','owner-A')).status,401)
 console.log('PASS compiled Sites Worker: auth, concurrent exactly-once seed, initialized blank settings preserved, nonempty existing untouched, reload no duplicate, correct 56-sales/HPP/stock/forecast data, manual safe setup-only seed preserves existing open shift/audit, duplicate manual click safe, no-store stale shell/API, isolated owner scopes, revoked denied')
}finally{await mf.dispose()}
