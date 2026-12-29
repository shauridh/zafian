// Exact local compiled Worker route, never a live Sites request.
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {existsSync} from 'node:fs'
import assert from 'node:assert/strict'
const scriptPath=new URL('../dist/server/index.js',import.meta.url).pathname
assert.ok(!existsSync(new URL('../public/prepared-master-v8.json',import.meta.url)))
assert.ok(!existsSync(new URL('../dist/client/prepared-master-v8.json',import.meta.url)))
const mf=new Miniflare(convertV4MiniflareOptions({name:'retired-prepared-test',modules:true,scriptPath,compatibilityDate:'2026-09-29',d1Databases:{DB:'retired-prepared-local'},d1Persist:false}))
try{
 const local='http://localhost/prepared-master-v8.json',headers={'oai-authenticated-user-id':'local-test-owner'}
 assert.equal((await mf.dispatchFetch(local)).status,401)
 const r=await mf.dispatchFetch(local,{headers});assert.equal(r.status,410);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal(await r.text(),'Prepared import retired')
 const head=await mf.dispatchFetch(local,{headers,method:'HEAD'});assert.equal(head.status,410);assert.equal((await head.arrayBuffer()).byteLength,0);assert.equal(head.headers.get('cache-control'),'private, no-store')
 const sw=await (await mf.dispatchFetch('http://localhost/sw.js',{headers})).text();const precache=JSON.parse(sw.match(/const PRECACHE = (\[[\s\S]*?\]);/)[1]);assert.ok(!precache.includes('/prepared-master-v8.json'));assert.ok(sw.includes("url.pathname === '/prepared-master-v8.json'"))
 console.log('PASS compiled retired route 410/no-store/HEAD, anonymous denied, asset absent, service worker excludes retired path')
}finally{await mf.dispose()}
