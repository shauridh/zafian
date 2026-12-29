import {readFileSync} from 'node:fs'
export async function migrateLocal(db){
 for(const file of ['0001_repo.sql','0002_sessions.sql','0003_master_import.sql','0004_device_access.sql']){
  const source=readFileSync('standalone/migrations/'+file,'utf8')
  const parts=[]
  if(file==='0001_repo.sql')parts.push(...source.split('--> statement-breakpoint').map(x=>x.trim()).filter(Boolean))
  else{
   let lineBuffer=''
   for(const line of source.split('\n')){
    if(!line.trim())continue
    lineBuffer+=line+'\n'
    if(line.trim().endsWith(';')&&(!lineBuffer.trim().startsWith('CREATE TRIGGER')||line.trim()==='END;')){parts.push(lineBuffer.trim());lineBuffer=''}
   }
   if(lineBuffer.trim())throw Error('incomplete migration')
  }
  for(const part of parts)await db.prepare(part).run()
 }
}
