import {randomBytes,randomUUID,createHash} from 'node:crypto'
if(process.argv[2]!=='--new-empty-outlet')throw new Error('Run interactively with --new-empty-outlet only. Never redirect token to Git or logs.')
const outlet=randomUUID(), owner=randomUUID(),token=randomBytes(32).toString('base64url'),hash=createHash('sha256').update(token).digest('hex')
console.log('PRIVATE OWNER CODE (share securely with owner only, never commit):',token)
console.log('Apply the following SQL only to the verified authorized EMPTY staging database:')
console.log(`INSERT INTO outlets(id) VALUES('${outlet}');\nINSERT INTO owner_credentials(id,outlet_id,token_hash) VALUES('${owner}','${outlet}','${hash}');`)
