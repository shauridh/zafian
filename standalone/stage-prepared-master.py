#!/usr/bin/env python3
"""Only stage hidden prepared inbox; never catalog/sales/stock or activate. Pipe plan privately."""
import argparse, json, os, re, sys, tomllib, urllib.request, urllib.error
p=argparse.ArgumentParser()
for name in ['account','database','database-name','outlet','owner','approved-sha','auth-file']:p.add_argument('--'+name,required=True)
p.add_argument('--apply',action='store_true',required=True)
a=p.parse_args()
assert re.fullmatch(r'[0-9a-f]{32}',a.account)
for value in [a.database,a.outlet,a.owner]:assert re.fullmatch(r'[a-f0-9-]{36}',value)
assert re.fullmatch(r'[a-f0-9]{64}',a.approved_sha)
assert a.database_name=='zafian-sabana-production', 'Production operator target only.'
assert os.stat(a.auth_file).st_mode & 0o077==0
plan=json.load(sys.stdin);manifest=plan['manifest'];chunks=plan['chunks'];mh=plan['manifestHash']
assert manifest['sourceFileSha256']==a.approved_sha and re.fullmatch(r'[a-f0-9]{64}',mh)
assert len(chunks)==len(manifest['chunks']) and all(c['manifestHash']==mh and c['index']==i and len(c['rows'])==manifest['chunks'][i]['count'] for i,c in enumerate(chunks))
assert sum(len(c['rows']) for c in chunks)==sum(manifest['counts'].values())
with open(a.auth_file,'rb') as f:token=tomllib.load(f)['oauth_token']
base=f'https://api.cloudflare.com/client/v4/accounts/{a.account}/d1/database/{a.database}'
def call(url,body=None):
 req=urllib.request.Request(url,data=json.dumps(body,ensure_ascii=False,separators=(',',':')).encode() if body is not None else None,headers={'Authorization':'Bearer '+token,'Content-Type':'application/json','Accept':'application/json'},method='POST' if body is not None else 'GET')
 try:
  with urllib.request.urlopen(req,timeout=60) as r:j=json.load(r)
 except urllib.error.HTTPError as e:
  try:j=json.load(e)
  except:j={}
  raise RuntimeError('Cloudflare request failed '+str(e.code)+' codes '+str([x.get('code') for x in j.get('errors',[])])) from None
 if not j.get('success'):raise RuntimeError('Cloudflare operation unsuccessful')
 return j['result']
def query(sql,params=[]):
 result=call(base+'/query',{'sql':sql,'params':params})
 if not all(x.get('success') for x in result):raise RuntimeError('D1 query unsuccessful')
 return result[0].get('results',[])
info=call(base);assert info['uuid']==a.database and info['name']==a.database_name
# Only aggregate metadata and eligibility; never fetch business records.
gate=query("""SELECT revision,(SELECT count(*) FROM repo_rows WHERE outlet_id=outlets.id) row_count,(SELECT count(*) FROM repo_rows WHERE outlet_id=outlets.id AND table_name='shifts' AND json_extract(data,'$.status')='open') open_shifts,(SELECT count(*) FROM repo_rows WHERE outlet_id=outlets.id AND table_name NOT IN('app_settings','pos_documents','shifts')) business_rows,(SELECT count(*) FROM repo_rows WHERE outlet_id=outlets.id AND table_name='pos_documents' AND row_id<>'audit_log' AND json_array_length(json_extract(data,'$.data'))>0) other_docs,(SELECT count(*) FROM owner_credentials WHERE id=? AND outlet_id=outlets.id AND active=1) active_owner FROM outlets WHERE id=?""",[a.owner,a.outlet])
assert gate==[{'revision':0,'row_count':0,'open_shifts':0,'business_rows':0,'other_docs':0,'active_owner':1}], 'Target not fresh empty production outlet; stop.'
existing=query('SELECT manifest_hash,owner_id FROM standalone_prepared_import WHERE outlet_id=?',[a.outlet])
if existing:
 assert existing==[{'manifest_hash':mh,'owner_id':a.owner}], 'Another prepared plan exists; stop.'
else:
 query('INSERT INTO standalone_prepared_import VALUES(?,?,?,?,strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\'))',[a.outlet,a.owner,mh,json.dumps(manifest,ensure_ascii=False,separators=(',',':'))])
# Individual bounded parameterized inserts. Exact readback equality check selects only boolean.
for i,c in enumerate(chunks):
 payload=json.dumps(c,ensure_ascii=False,separators=(',',':'));assert len(payload.encode())<300000
 old=query('SELECT payload=? exact FROM standalone_prepared_chunks WHERE outlet_id=? AND chunk_index=?',[payload,a.outlet,i])
 if old:
  assert old==[{'exact':1}], 'Existing chunk differs; stop.'
 else:
  query('INSERT INTO standalone_prepared_chunks VALUES(?,?,?)',[a.outlet,i,payload])
 check=query('SELECT payload=? exact FROM standalone_prepared_chunks WHERE outlet_id=? AND chunk_index=?',[payload,a.outlet,i])
 assert check==[{'exact':1}]
 print('Verified hidden chunk',i+1,'of',len(chunks),flush=True)
# No owner session, no catalog import, no activation.
assert query('SELECT count(*) n FROM standalone_prepared_chunks WHERE outlet_id=?',[a.outlet])==[{'n':len(chunks)}]
assert query('SELECT revision FROM outlets WHERE id=?',[a.outlet])==[{'revision':0}]
print('Prepared inbox complete; owner must authenticate and explicitly confirm. Outlet revision unchanged.')
