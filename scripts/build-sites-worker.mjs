import {readdirSync,readFileSync,writeFileSync,mkdirSync,statSync,copyFileSync,rmSync} from 'node:fs'
import {join,relative,extname} from 'node:path'
import {build} from 'esbuild'
const root='dist/client',files=[]
function walk(dir){for(const f of readdirSync(dir)){const p=join(dir,f);if(statSync(p).isDirectory())walk(p);else files.push(p)}}
walk(root)
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.json':'application/json','.webmanifest':'application/manifest+json','.ico':'image/x-icon','.txt':'text/plain; charset=utf-8'}
const map=Object.fromEntries(files.map(f=>['/'+relative(root,f),[types[extname(f)]??'application/octet-stream',readFileSync(f).toString('base64')]]))
mkdirSync('dist/server',{recursive:true});mkdirSync('dist/.openai',{recursive:true})
const generated=`import {siteWorker} from '../../cloudflare-d1/sites-auth.mjs';
const files=${JSON.stringify(map)};
async function assets(req){
 const url=new URL(req.url);if(req.method!=='GET'&&req.method!=='HEAD')return new Response('Method Not Allowed',{status:405});
 const path=url.pathname==='/'?'/index.html':url.pathname;
 // Retired one-time encrypted upload is no longer in the current build.
 if(path==='/prepared-master-v8.json')return new Response(req.method==='HEAD'?null:'Prepared import retired',{status:410,headers:{'Cache-Control':'private, no-store','Content-Type':'text/plain; charset=utf-8','X-Content-Type-Options':'nosniff'}});
 const row=Object.hasOwn(files,path)?files[path]:(path.includes('.')?null:files['/index.html']);
 if(!row)return new Response('Not Found',{status:404});
 const headers={'Content-Type':row[0],'Cache-Control':path.startsWith('/assets/')?'private, max-age=31536000, immutable':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'};
 if(path==='/sw.js')headers['Service-Worker-Allowed']='/';
 return new Response(req.method==='HEAD'?null:Uint8Array.from(atob(row[1]),c=>c.charCodeAt(0)),{headers});
}
export default siteWorker(assets);
`;
writeFileSync('dist/server/entry.mjs',generated)
await build({entryPoints:['dist/server/entry.mjs'],outfile:'dist/server/index.js',bundle:true,format:'esm',platform:'browser',minify:true,target:'es2022',logLevel:'silent'})
rmSync('dist/server/entry.mjs')
copyFileSync('.openai/hosting.json','dist/.openai/hosting.json')
mkdirSync('dist/drizzle',{recursive:true})
for(const f of readdirSync('drizzle'))if(f.endsWith('.sql'))copyFileSync(join('drizzle',f),join('dist/drizzle',f))
console.log('Sites Worker embedded',files.length,'assets;',statSync('dist/server/index.js').size,'bytes; D1 schema copied')
