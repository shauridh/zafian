import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith('.')&&context.parentURL?.startsWith('file:')){const u=new URL(specifier,context.parentURL);if(existsSync(fileURLToPath(u)+'.ts'))return nextResolve(u.href+'.ts',context)}return nextResolve(specifier,context)}})
const {planMasterImport}=await import('../src/lib/repo/master-import-client.ts')
const [mode,path,approvedSha]=process.argv.slice(2)
if(!['--dry-run','--pipe-private-plan'].includes(mode)||!path||!approvedSha)throw Error('Usage: --dry-run|--pipe-private-plan private-export-path approved-sha')
const plan=await planMasterImport(new File([readFileSync(path)],'authorized-master.json'))
assert.equal(plan.manifest.sourceFileSha256,approvedSha,'approved source SHA mismatch')
const chunks=plan.chunks.map((rows,index)=>({manifestHash:plan.manifestHash,index,rows}))
const blockSizes=chunks.map(x=>Buffer.byteLength(JSON.stringify(x)))
assert.ok(blockSizes.every(x=>x<300000))
if(mode==='--dry-run')console.log(JSON.stringify({sourceHash:plan.manifest.sourceFileSha256,manifestHash:plan.manifestHash,counts:plan.summary.counts,images:plan.summary.imageCount,emptyBom:plan.summary.emptyBomCount,chunks:chunks.length,maxChunkBytes:Math.max(...blockSizes)}))
else {
 if(process.stdout.isTTY)throw Error('Never display private plan; pipe directly to authorized operator command')
 process.stdout.write(JSON.stringify({manifest:plan.manifest,manifestHash:plan.manifestHash,chunks}))
}
