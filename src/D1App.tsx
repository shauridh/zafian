import { useEffect,useState,useRef,type FormEvent } from 'react'
import {Dialog} from './components/Dialog'
import {planMasterImport,applyMasterImport,type MasterImportPlan,type MasterImportStatus} from './lib/repo/master-import-client'
import {App} from './App'
import './staging.css'
import {setOnlineDriver,setOnlineSignOutHandler,signOutOnline} from './lib/online'
import type {OnlineDriver} from './lib/online'
import {openD1Driver} from './lib/repo/d1-driver'
import {initialOnlineStore} from './lib/repo/snapshot'
import {PRIMARY_STORAGE_KEY,primeStorageCache} from './lib/storage'

type PreparedStatus=MasterImportStatus&{prepared:boolean;preparedHash?:string;preparedCounts?:MasterImportStatus['counts'];preparedChunks?:number}

type DemoSeedStatus = {state:string;canSeed:boolean;version:string;counts?:{menus:number;ingredients:number;sales:number;shifts:number;stock:number};error?:string}

type ActivationBridge={postMessage:(s:string)=>void;onmessage:((event:{data:string})=>void)|null}
function nativeActivation(op:'get'|'ack'):Promise<{invite?:string|null;ok?:boolean}> {
  return new Promise((resolve,reject)=>{
    const b=(window as unknown as {SabanaDeviceActivation?:ActivationBridge}).SabanaDeviceActivation
    if(!b){reject(new Error('Perbarui APK Zafian untuk akses perangkat.'));return}
    const id=crypto.randomUUID()
    const cleanup=()=>{clearTimeout(timer);b.onmessage=null}
    const timer=setTimeout(()=>{cleanup();reject(new Error('Aktivasi belum merespons. Coba lagi.'))},5000)
    b.onmessage=e=>{try{const x=JSON.parse(e.data);if(x?.id!==id)return;cleanup();resolve(x)}catch{cleanup();reject(new Error('Respons aktivasi tidak valid.'))}}
    try{b.postMessage(JSON.stringify({id,op}))}catch{cleanup();reject(new Error('Aktivasi belum tersedia. Coba lagi.'))}
  })
}
const deviceRequest=(path:string,data?:unknown)=>fetch('/api/auth/device/'+path,{method:data===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Sabana-Client':'standalone-v1'},...(data===undefined?{}:{body:JSON.stringify(data)})})
type DeviceList={devices:{device_id:string;created_at:number;expires_at:number;absolute_expires_at:number}[];invite:{expires_at:number;remaining:number}|null}

/** Explicit D1 build only. No Supabase or offline/demo fallback after failed login. */
export function D1App({storageWarning}:{storageWarning?:string}) {
  const sitesIdentity = import.meta.env.VITE_SITES_AUTH === '1'
  const standaloneSession = !sitesIdentity && import.meta.env.VITE_STANDALONE_SESSION === '1'
  const production = standaloneSession&&import.meta.env.VITE_PRODUCTION_POS==='1'
  const privateApk=production&&/(?:^| )ZafianPOSAndroid\/1\.1\.0(?: |$)/.test(navigator.userAgent)
  const nativeBusy=useRef(false)
  const [bootReady,setBootReady]=useState(false)
  const [deviceDialog,setDeviceDialog]=useState(false)
  const [deviceList,setDeviceList]=useState<DeviceList|null>(null)
  const [deviceError,setDeviceError]=useState('')
  const [deviceBusy,setDeviceBusy]=useState(false)
  const dataset:'demo'|'master'=sitesIdentity&&new URLSearchParams(window.location.search).get('dataset')==='master'?'master':'demo'
  const isMasterDataset=dataset==='master'
  const booted = useRef(false)
  const [credential,setCredential]=useState('')
  const [driver,setDriver]=useState<OnlineDriver|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [blank,setBlank]=useState(false)
  const [seedBusy,setSeedBusy]=useState(false)
  const [seedMessage,setSeedMessage]=useState('')
  const [seedState,setSeedState]=useState<DemoSeedStatus|null>(null)
  const [datasetDialog,setDatasetDialog]=useState(false)
  const [datasetGuard,setDatasetGuard]=useState<string|null>(null)
  const [masterStatus,setMasterStatus]=useState<MasterImportStatus|null>(null)
  const [masterStatusLoading,setMasterStatusLoading]=useState(false)
  const [masterPlan,setMasterPlan]=useState<MasterImportPlan|null>(null)
  const [masterPlanBusy,setMasterPlanBusy]=useState(false)
  const [masterImportBusy,setMasterImportBusy]=useState(false)
  const [switchBusy,setSwitchBusy]=useState(false)
  const [masterError,setMasterError]=useState('')
  const [masterMessage,setMasterMessage]=useState('')
  const [progress,setProgress]=useState({completed:0,total:0})
  const [preparedStatus,setPreparedStatus]=useState<PreparedStatus|null>(null)
  const [preparedDialog,setPreparedDialog]=useState(false)
  const [preparedBusy,setPreparedBusy]=useState(false)
  const [preparedError,setPreparedError]=useState('')
  const [preparedProgress,setPreparedProgress]=useState({completed:0,total:0})
  const preparedLock=useRef(false)
  async function preparedRequest(path:string,body?:unknown):Promise<PreparedStatus>{
    const res=await fetch('/api/d1/prepared-master/'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-Sabana-Client':'standalone-v1'},credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{body:JSON.stringify(body)})})
    const status=await res.json() as PreparedStatus&{error?:string}
    if(!res.ok)throw new Error(status.error??'Impor belum dapat dilanjutkan.')
    return status
  }
  async function inspectPrepared(){
    setPreparedError('')
    try{const status=await preparedRequest('status');setPreparedStatus(status);return status}
    catch{setPreparedError('Status impor belum tersedia. Periksa koneksi dan muat ulang.');return null}
  }
  useEffect(()=>{if(standaloneSession&&driver)void inspectPrepared()},[standaloneSession,driver])
  async function openPrepared(){
    if(preparedBusy||datasetGuard)return
    setPreparedDialog(true);await inspectPrepared()
  }
  async function confirmPrepared(){
    if(preparedLock.current||datasetGuard||!preparedStatus?.prepared||!preparedStatus.preparedHash)return
    preparedLock.current=true;setPreparedBusy(true);setPreparedError('')
    const manifestHash=preparedStatus.preparedHash,total=preparedStatus.preparedChunks??0
    try{
      if(driver)await driver.flush()
      let status=await preparedRequest('start',{manifestHash})
      if(status.state!=='ready'){
        setPreparedProgress({completed:status.receivedChunks.length,total})
        for(let index=0;index<total;index++){
          if(status.receivedChunks.includes(index))continue
          status=await preparedRequest('chunk',{manifestHash,index})
          setPreparedProgress({completed:status.receivedChunks.length,total})
        }
        status=await preparedRequest('finish',{manifestHash})
      }
      if(status.state!=='ready')throw new Error('Impor belum aktif.')
      window.location.reload()
    }catch(err){
      setPreparedError('Impor belum selesai. Data lama tetap aman. '+(err instanceof Error?err.message:'Coba lagi.'))
      try{setPreparedStatus(await preparedRequest('status'))}catch{/* retain status for retry */}
      preparedLock.current=false;setPreparedBusy(false)
    }
  }
  const standaloneImportDialog=()=> <Dialog heading="Impor master Zafian" variant="history" eyebrow={production?"MASTER · OUTLET PRODUKSI":"MASTER · SIMULASI STAGING"} onClose={()=>{if(!preparedBusy)setPreparedDialog(false)}}>
    <p className="modal-muted">Hanya kategori, bahan, harga, menu, foto dan resep. {production?'Outlet produksi dimulai tanpa shift atau stok.':'Shift yang sudah ada dipertahankan.'} Stok belum dihitung; tidak ada penjualan atau riwayat kas yang diimpor.</p>
    {preparedStatus?.state==='ready'?<p role="status">Master sudah aktif. Muat ulang untuk melihat katalog.</p>:preparedStatus?.prepared?<><div className="master-import-preview"><strong>{preparedStatus.preparedCounts?.menu_items??0} menu · {preparedStatus.preparedCounts?.ingredients??0} bahan · {(preparedStatus.preparedCounts?.menu_categories??0)+(preparedStatus.preparedCounts?.ingredient_categories??0)} kategori</strong><p>{preparedStatus.preparedChunks??0} bagian master siap diperiksa. {production?'Tidak menyalin stok, shift atau transaksi.':'Tidak mengubah shift atau pengaturan.'}</p></div>{preparedBusy&&<div role="status"><progress max={Math.max(1,preparedProgress.total)} value={preparedProgress.completed}/><p>{preparedProgress.completed}/{preparedProgress.total} bagian · validasi dan aktivasi atomik</p></div>}<button type="button" className="checkout-btn" data-autofocus="true" disabled={preparedBusy||Boolean(datasetGuard)} onClick={()=>void confirmPrepared()}>{preparedBusy?'Mengimpor…':preparedStatus.state==='staging'?'Lanjutkan impor master':production?'Konfirmasi impor master produksi':'Konfirmasi impor master & pertahankan shift'}</button></>:<p role="status">Master belum siap atau outlet sudah memiliki data yang tidak boleh ditimpa. Tidak ada data yang diubah.</p>}
    {preparedError&&<p className="auth-error" role="alert">{preparedError}</p>}
    <button type="button" className="owner-ghost" disabled={preparedBusy} onClick={()=>void inspectPrepared()}>Muat ulang status</button>
  </Dialog>
  const importLock=useRef(false)
  const switchLock=useRef(false)
  const retiredLinkSeen=useRef(false)
  const retiredLinkHandled=useRef(false)
  // The one-time prepared import is complete. Strip an old URL fragment
  // without reading, retaining, decoding or transmitting its secret.
  useEffect(()=>{
    if(!sitesIdentity||!window.location.hash.startsWith('#masterImport='))return
    retiredLinkSeen.current=true
    window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search)
  },[sitesIdentity])

  const inspectMaster=async()=>{
    setMasterStatusLoading(true);setMasterError('')
    try{
      const response=await fetch('/api/d1/master-status',{cache:'no-store'})
      const status=await response.json() as MasterImportStatus&{error?:string}
      if(!response.ok||!['empty','staging','ready'].includes(status.state))throw new Error('Status master belum dapat diakses. Periksa koneksi dan sesi pemilik.')
      setMasterStatus(status);return status
    }catch(err){setMasterStatus(null);setMasterError(err instanceof Error?err.message:'Status master belum tersedia.');return null}
    finally{setMasterStatusLoading(false)}
  }
  const showDatasetDialog=()=>{setDatasetDialog(true);void inspectMaster()}
  useEffect(()=>{
    if(!sitesIdentity||!driver||!retiredLinkSeen.current||retiredLinkHandled.current)return
    retiredLinkHandled.current=true
    setDatasetDialog(true);setMasterPlan(null)
    void inspectMaster().then(status=>{
      if(status?.state==='ready')setMasterMessage('Master sudah aktif. Ketuk Buka pada Master impor · staging. Tautan impor satu kali sudah dinonaktifkan.')
      else if(status)setMasterMessage('Tautan impor satu kali sudah dinonaktifkan. Gunakan berkas JSON master jika impor masih diperlukan.')
    })
  },[sitesIdentity,driver])

  const selectMasterFile=async(file:File|undefined)=>{
    if(!file||masterPlanBusy||masterImportBusy)return
    setMasterPlanBusy(true);setMasterError('');setMasterMessage('');setMasterPlan(null)
    try{
      const planned=await planMasterImport(file)
      if(masterStatus?.state==='staging'&&masterStatus.manifestHash!==planned.manifestHash)throw new Error('Impor belum selesai. Pilih berkas yang sama untuk melanjutkan, tidak perlu membuat impor baru.')
      setMasterPlan(planned);setProgress({completed:masterStatus?.receivedChunks.length??0,total:planned.chunks.length})
    }catch(err){setMasterError(err instanceof Error?err.message:'Berkas tidak dapat diperiksa.')}
    finally{setMasterPlanBusy(false)}
  }
  const runMasterImport=async()=>{
    if(!masterPlan||!masterStatus?.canImport||importLock.current)return
    importLock.current=true;setMasterImportBusy(true);setMasterError('');setMasterMessage('')
    try{
      const status=await applyMasterImport(masterPlan,(completed,total)=>setProgress({completed,total}))
      if(status.state!=='ready')throw new Error('Impor belum aktif. Gunakan berkas yang sama untuk melanjutkan.')
      setMasterStatus(status);setMasterPlan(null);setMasterMessage('Master sudah diaktifkan secara atomik. Data contoh tetap terpisah; buka Master impor jika siap.')
    }catch(err){setMasterError(err instanceof Error?err.message:'Impor belum selesai. Coba lagi dengan berkas yang sama.')}
    finally{importLock.current=false;setMasterImportBusy(false)}
  }
  const switchDataset=async(target:'demo'|'master')=>{
    if(target===dataset||switchLock.current||masterImportBusy||datasetGuard||(target==='master'&&masterStatus?.state!=='ready'))return
    switchLock.current=true;setSwitchBusy(true);setMasterError('')
    try{
      if(driver)await driver.flush()
      const url=new URL(window.location.href)
      if(target==='master')url.searchParams.set('dataset','master')
      else url.searchParams.delete('dataset')
      window.location.assign(url.toString())
    }catch(err){setMasterError('Data saat ini belum berhasil disimpan. Perpindahan dibatalkan. '+(err instanceof Error?err.message:''));switchLock.current=false;setSwitchBusy(false)}
  }
  const countLabel=(counts:MasterImportStatus['counts'])=>`${counts.menu_items??0} menu · ${counts.ingredients??0} bahan · ${(counts.menu_categories??0)+(counts.ingredient_categories??0)} kategori`
  const datasetPanel=()=> <Dialog heading="Data staging & impor master" variant="history" eyebrow="PEMILIK · DATA TERISOLASI" onClose={()=>{if(!masterImportBusy&&!switchBusy)setDatasetDialog(false)}}>
    <p className="modal-muted">Hanya staging simulasi. Data contoh dan master impor tersimpan pada outlet/revisi terpisah. Perpindahan tidak menggabungkan transaksi, stok atau kas.</p>
    <div className="master-dataset-cards">
      <article className="master-dataset-card"><div><strong>Data contoh</strong><small>Katalog, transaksi, stok dummy.</small></div><button type="button" className="owner-ghost" disabled={dataset==='demo'||Boolean(datasetGuard)||switchBusy||masterImportBusy} onClick={()=>void switchDataset('demo')}>{dataset==='demo'?'Aktif':'Buka'}</button></article>
      <article className="master-dataset-card"><div><strong>Master impor · staging</strong><small>{masterStatusLoading?'Memeriksa status…':masterStatus?.state==='ready'?'Master aktif · '+countLabel(masterStatus.counts):masterStatus?.state==='staging'?'Impor bertahap belum diaktifkan':masterStatus?.state==='empty'?'Belum ada master impor':'Status belum tersedia'}</small></div><button type="button" className="owner-ghost" disabled={dataset==='master'||masterStatus?.state!=='ready'||Boolean(datasetGuard)||switchBusy||masterImportBusy} onClick={()=>void switchDataset('master')}>{dataset==='master'?'Aktif':masterStatus?.state==='ready'?'Buka':'Belum siap'}</button></article>
    </div>
    {datasetGuard&&<p className="owner-setting-note" role="status">{datasetGuard}</p>}
    {masterStatus?.state==='staging'&&<p className="owner-setting-note">Impor belum aktif. {masterStatus.receivedChunks.length}/{masterStatus.totalChunks??'—'} bagian diterima. Pilih berkas ekspor yang sama untuk melanjutkan.</p>}
    {masterStatus?.canImport&&masterStatus.state!=='ready'&&<section className="master-import-form">
      <h3>Impor berkas master Supabase</h3><p className="modal-muted">JSON ekspor master tervalidasi, maksimal 10 MB. Hanya menu, kategori, bahan, harga, resep, dan foto. Tidak memindahkan penjualan, shift, stok awal, kas, ataupun pembayaran.</p>
      <label className="master-file-field"><span>Pilih berkas JSON master</span><input aria-label="Pilih berkas JSON master" type="file" disabled={masterPlanBusy||masterImportBusy} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';void selectMasterFile(file)}}/><small>Semua jenis berkas dapat dipilih; hanya JSON master yang valid akan diterima.</small></label>
      {masterPlanBusy&&<p role="status">Memeriksa format, referensi dan identitas berkas…</p>}
      {masterPlan&&<div className="master-import-preview" aria-label="Pratinjau master impor">
        <strong>Pratinjau • {masterPlan.summary.sourceOutletName}</strong><p>{countLabel(masterPlan.summary.counts)} · {masterPlan.summary.imageCount} foto · {masterPlan.chunks.reduce((count,chunk)=>count+chunk.reduce((sum,entry)=>sum+(entry.table==='menu_items'&&Array.isArray(entry.row.recipe)?entry.row.recipe.length:0),0),0)} baris BOM</p>
        <p>{masterPlan.summary.emptyBomCount>0?`${masterPlan.summary.emptyBomCount} menu tanpa resep; HPP belum lengkap.`:'Resep referensinya valid.'} Stok awal tetap belum dihitung. Tidak ada transaksi yang diimpor.</p>
        <p>File {(masterPlan.summary.fileBytes/1024/1024).toFixed(2)} MB · {masterPlan.summary.chunkCount} bagian. Data contoh tidak diubah.</p>
        {masterImportBusy&&<div role="status"><progress max={Math.max(1,progress.total)} value={progress.completed}/><p>{progress.completed}/{progress.total} bagian · menunggu aktivasi atomik</p></div>}
        <button type="button" className="checkout-btn" disabled={masterImportBusy||switchBusy} onClick={()=>void runMasterImport()}>{masterImportBusy?'Mengimpor…':progress.completed>0?'Lanjutkan impor berkas yang sama':'Konfirmasi impor master terisolasi'}</button>
      </div>}
    </section>}
    {masterMessage&&<p className="owner-setting-note" role="status">{masterMessage}</p>}
    {masterError&&<p className="auth-error" role="alert">{masterError}</p>}
    <button type="button" className="owner-ghost" disabled={masterStatusLoading||masterImportBusy||switchBusy} data-autofocus="true" onClick={()=>void inspectMaster()}>{masterStatusLoading?'Memeriksa…':'Muat ulang status master'}</button>
  </Dialog>

  const inspectSeed=async()=>{
    try{
      const response=await fetch('/api/d1/demo-status',{cache:'no-store'})
      const result=await response.json() as DemoSeedStatus
      if(response.ok)setSeedState(result)
    }catch{/* manual seed remains available; do not hide errors from explicit action */}
  }
  const fillDemo=async()=>{
    if(seedBusy||isMasterDataset)return
    setSeedBusy(true);setSeedMessage('')
    try{
      if(driver)await driver.flush()
      const response=await fetch('/api/d1/demo-seed',{method:'POST',cache:'no-store'})
      const result=await response.json() as DemoSeedStatus
      if(!response.ok)throw new Error(result.error??'Tidak dapat menghubungi server staging')
      setSeedState(result)
      if(result.state==='already_seeded'){
        setSeedMessage('Data contoh siap. Memuat ulang outlet…')
        window.location.replace('/?v=demo-seed-v2')
        return
      }
      setSeedMessage('Outlet sudah memiliki data. Data Anda tidak diubah.')
    }catch(err){setSeedMessage('Data contoh belum dapat dimuat: '+(err instanceof Error?err.message:'Periksa koneksi.'))}
    finally{setSeedBusy(false)}
  }
  const seedPanel=()=> <div className="sites-seed-panel" role="status">
    <div><strong>{seedState?.state==='has_data'?'Data outlet dipertahankan':'Katalog belum terisi?'}</strong>
    <span>{seedMessage|| (seedState?.state==='setup_only'?'Shift/pengaturan kosong tetap dipertahankan. Data contoh ditambahkan terpisah.':seedState?.state==='has_data'?'Outlet sudah berisi data bisnis; tidak akan ditimpa.':seedState?.state==='already_seeded'?'Data contoh terdeteksi. Muat ulang data dari server.':'Isi 11 menu, stok, dan 56 penjualan dummy.')}</span></div>
    {seedState?.state!=='has_data'&&<button className="sites-seed-button" type="button" disabled={seedBusy} onClick={()=>void fillDemo()}>{seedBusy?'Memuat…':seedState?.state==='already_seeded'?'Muat ulang data':'Isi data contoh'}</button>}
  </div>

  useEffect(()=>{
    setOnlineSignOutHandler(async()=>{
      if(privateApk&&!window.confirm('Cabut akses HP ini? Untuk masuk lagi, pemilik perlu menyediakan APK privat baru.'))return
      if(driver)await driver.flush()
      if(standaloneSession){
        const response=await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Sabana-Client':'standalone-v1'},body:'{}'})
        if(!response.ok)throw new Error('Keluar belum berhasil. Coba lagi.')
      }
      setOnlineDriver(null)
      primeStorageCache(PRIMARY_STORAGE_KEY,initialOnlineStore(null))
      setDriver(null)
      if(sitesIdentity)window.top?.location.assign('/signout-with-chatgpt?return_to=/')
    })
    return ()=>setOnlineSignOutHandler(null)
  },[driver,sitesIdentity,standaloneSession,privateApk])
  useEffect(()=>{
    if(!privateApk||!driver)return
    let stopped=false, checking=false
    const check=async()=>{
      if(stopped||checking||document.visibilityState==='hidden')return
      checking=true
      try{
        const r=await fetch('/api/auth/session',{credentials:'same-origin',cache:'no-store'})
        if(!stopped&&r.status===401){
          setOnlineDriver(null)
          primeStorageCache(PRIMARY_STORAGE_KEY,initialOnlineStore(null))
          setDriver(null);setBootReady(true);setError('Akses HP ini sudah dicabut atau berakhir.')
        }
      }catch{/* temporary connectivity is not a revocation */}
      finally{checking=false}
    }
    const timer=window.setInterval(()=>void check(),60000)
    const visible=()=>void check()
    document.addEventListener('visibilitychange',visible)
    return()=>{stopped=true;window.clearInterval(timer);document.removeEventListener('visibilitychange',visible)}
  },[privateApk,driver])
  async function openOutlet(){
    const opened=await openD1Driver({token:standaloneSession?undefined:credential.trim(),sitesIdentity,standaloneSession,dataset})
    primeStorageCache(PRIMARY_STORAGE_KEY,initialOnlineStore(opened.initial))
    setOnlineDriver(opened.driver)
    setBlank((opened.initial?.menus.length??0)===0)
    setDriver(opened.driver)
    if(sitesIdentity&&!isMasterDataset&&(opened.initial?.menus.length??0)===0)void inspectSeed()
  }
  async function resumeNative(){
    if(nativeBusy.current)return
    nativeBusy.current=true;setBusy(true);setError('')
    try{
      let response=await deviceRequest('resume',{})
      let resumed=response.ok?await response.json() as {kind:string}:null
      if(response.status===401||resumed?.kind==='owner'){
        const {invite}=await nativeActivation('get')
        if(typeof invite==='string'&&/^[A-Za-z0-9_-]{43}$/.test(invite)){
          response=await deviceRequest('redeem',{invite})
          if(!response.ok)throw new Error(response.status===429?'Tunggu satu menit dan coba lagi.':response.status>=500?'Server belum tersedia. Coba lagi.':'Akses APK sudah habis atau dicabut. Hubungi pemilik untuk APK baru.')
          resumed=await response.json() as {kind:string}
        }
      }
      if(!resumed)throw new Error(response.status===401?'Akses HP belum aktif atau sudah dicabut. Hubungi pemilik untuk APK baru.':'Koneksi belum tersedia. Coba lagi.')
      if(resumed.kind==='device')await nativeActivation('ack').catch(()=>{})
      await openOutlet()
    }catch(err){setError(err instanceof Error?err.message:'Tidak dapat membuka kasir. Periksa koneksi.')}
    finally{nativeBusy.current=false;setBusy(false);setBootReady(true)}
  }
  async function inspectDevices(){
    setDeviceBusy(true);setDeviceError('')
    try{const r=await deviceRequest('list');if(!r.ok)throw new Error('Masuk dengan kode pemilik di browser untuk mengelola perangkat.');setDeviceList(await r.json() as DeviceList)}
    catch(e){setDeviceError(e instanceof Error?e.message:'Daftar perangkat tidak dapat dibuka.')}
    finally{setDeviceBusy(false)}
  }
  async function revokeDevices(){
    if(deviceBusy||!window.confirm('Cabut semua akses APK privat? Semua HP kasir akan keluar; data penjualan dan stok tetap tersimpan.'))return
    setDeviceBusy(true);setDeviceError('')
    try{const r=await deviceRequest('revoke',{all:true});if(!r.ok)throw new Error('Akses belum dapat dicabut. Coba lagi.');await inspectDevices()}
    catch(e){setDeviceError(e instanceof Error?e.message:'Gagal mencabut akses.')}
    finally{setDeviceBusy(false)}
  }
  const devicePanel=()=> <Dialog heading="Akses APK privat" variant="history" eyebrow="PEMILIK · KEAMANAN" onClose={()=>setDeviceDialog(false)}>
    <p className="modal-muted">File APK privat adalah kunci pemasangan. Jangan bagikan ke pihak lain. Mencabut akses tidak menghapus data toko.</p>
    {deviceList&&<><p><strong>{deviceList.devices.length} perangkat aktif</strong></p><p>{deviceList.invite?('Sisa pemasangan baru: '+deviceList.invite.remaining+' · sampai '+new Date(deviceList.invite.expires_at*1000).toLocaleDateString('id-ID')):'Tidak ada undangan pemasangan aktif.'}</p><button type="button" className="checkout-btn" disabled={deviceBusy} onClick={()=>void revokeDevices()}>Cabut semua akses APK</button></>}
    {deviceError&&<p className="auth-error" role="alert">{deviceError}</p>}
    <button type="button" className="owner-ghost" disabled={deviceBusy} onClick={()=>void inspectDevices()}>Muat ulang status</button>
  </Dialog>
  const login=async(e?:FormEvent<HTMLFormElement>)=>{
    e?.preventDefault()
    if(busy)return
    setBusy(true);setError('')
    try{
      if(standaloneSession&&credential){
        const response=await fetch('/api/auth/login',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Sabana-Client':'standalone-v1'},body:JSON.stringify({code:credential.trim()})})
        if(!response.ok)throw new Error(response.status===429?'Terlalu banyak percobaan. Tunggu satu menit.':'Kode salah atau koneksi belum tersedia.')
      }
      await openOutlet()
    }catch(err){if(!(standaloneSession&&!credential&&(err as {status?:number})?.status===401))setError(err instanceof Error?err.message:'Tidak dapat masuk. Periksa koneksi.')}
    finally{setCredential('');setBusy(false)}
  }
  useEffect(()=>{if((sitesIdentity||standaloneSession)&&!booted.current){booted.current=true;if(privateApk)void resumeNative();else void login()}},[sitesIdentity,standaloneSession,privateApk])
  if(driver&&production&&preparedStatus?.state!=='ready')return <div className="auth-screen"><div className="auth-card"><span className="eyebrow">SABANA POS · PRODUKSI</span><h1>Siapkan outlet produksi</h1><p className="auth-hint">Aktifkan master menu dan bahan terlebih dahulu. Tidak ada stok, shift, kas atau transaksi yang dipindahkan dari staging. Sebelum melayani pembeli, hitung stok fisik dan lengkapi resep yang belum ada.</p>{preparedError&&<p className="auth-error" role="alert">{preparedError}</p>}<button type="button" className="auth-submit" disabled={preparedBusy} onClick={()=>void openPrepared()}>Impor master produksi</button><button type="button" className="auth-secondary" disabled={preparedBusy} onClick={()=>void inspectPrepared()}>Muat ulang status</button><button type="button" className="auth-secondary" disabled={preparedBusy} onClick={()=>void signOutOnline().catch(()=>setPreparedError('Keluar belum berhasil. Coba lagi.'))}>Keluar dari akun</button>{preparedDialog&&standaloneImportDialog()}</div></div>
  if(driver)return sitesIdentity?<div className={blank&&!isMasterDataset?"sites-stage sites-stage-with-seed":"sites-stage"}><aside className="sites-stage-banner master-stage-banner"><div><strong>{isMasterDataset?'MASTER IMPOR · STAGING':'DATA CONTOH · STAGING'}</strong><small>PRIVAT · TRANSAKSI SIMULASI</small></div><button className="dataset-menu-button" type="button" aria-label="Kelola data staging dan impor master" onClick={showDatasetDialog}>Data & impor</button></aside>{blank&&!isMasterDataset&&seedPanel()}<App storageWarning={storageWarning} isMasterDataset={isMasterDataset} onDatasetGuard={setDatasetGuard}/>{datasetDialog&&datasetPanel()}</div>:standaloneSession?<div className="sites-stage"><aside className="sites-stage-banner"><div><strong>{production?'SABANA POS · PRODUKSI':'STAGING · OUTLET UJI'}</strong><small>{production?'OUTLET AKTIF · DATA NYATA':'TRANSAKSI SIMULASI · BUKAN PRODUKSI'}</small></div>{production&&!privateApk&&<button className="dataset-menu-button" type="button" onClick={()=>{setDeviceDialog(true);void inspectDevices()}}>Akses APK</button>}{preparedStatus?.state!=='ready'&&<button className="dataset-menu-button" type="button" disabled={Boolean(datasetGuard)||preparedBusy} onClick={()=>void openPrepared()}>Impor master</button>}</aside><App storageWarning={storageWarning} isMasterDataset onDatasetGuard={setDatasetGuard}/>{preparedDialog&&standaloneImportDialog()}{deviceDialog&&devicePanel()}</div>:<App storageWarning={storageWarning}/>
  if(sitesIdentity)return <div className="auth-screen"><div className="auth-card"><span className="eyebrow">SABANA POS · STAGING PRIVAT</span><h1>{busy?"Memuat outlet Anda…":"Outlet belum dapat dibuka"}</h1><p className="auth-hint">{isMasterDataset?'Master impor tidak memakai seed dummy atau transaksi lama. Ini bukan sistem produksi.':'Outlet contoh diisi katalog, stok, dan transaksi dummy tanpa menimpa data. Ini bukan sistem produksi.'}</p>{!busy&&!isMasterDataset&&seedPanel()}{isMasterDataset&&<p className="auth-hint">Master impor hanya dapat dibuka setelah aktivasi selesai; data contoh tetap terpisah.</p>}{isMasterDataset&&<button type="button" className="auth-secondary" onClick={()=>{const url=new URL(window.location.href);url.searchParams.delete('dataset');window.location.assign(url.toString())}}>Buka Data contoh</button>}{error&&<p role="alert" className="auth-error">{error}</p>}<button type="button" className="auth-submit" disabled={busy} onClick={()=>void login()}>Coba lagi</button><a target="_top" href="/signin-with-chatgpt?return_to=/" className="auth-secondary">Masuk dengan ChatGPT</a></div></div>
  if(privateApk)return <div className="auth-screen"><div className="auth-card"><span className="eyebrow">ZAFIAN POS · PRODUKSI</span><h1>{!bootReady||busy?'Membuka kasir…':'Akses perangkat kasir'}</h1><p className="auth-hint">{busy||!bootReady?'Menghubungkan HP ini ke outlet secara aman.':'APK privat membuka kasir otomatis setelah akses perangkat valid.'}</p>{error&&<p role="alert" className="auth-error">{error}</p>}{bootReady&&<button type="button" className="auth-submit" disabled={busy} onClick={()=>void resumeNative()}>Coba lagi</button>}</div></div>
  return <div className="auth-screen"><form className="auth-card" onSubmit={login}>
    <span className="eyebrow">{production?'SABANA POS · PRODUKSI':'SABANA POS · CLOUDFLARE STAGING'}</span>
    <h1>Masuk sebagai pemilik</h1>
    <p className="auth-hint">Gunakan kode akses owner yang dibuat oleh pengelola outlet. Outlet baru kosong, tanpa katalog contoh.</p>
    <label className="auth-label" htmlFor="owner-code">Kode akses</label>
    <input id="owner-code" aria-label="Kode akses owner" type="password" value={credential} onChange={e=>setCredential(e.target.value.trim())} autoComplete="current-password" required minLength={43} maxLength={128} disabled={busy}/>
    {error&&<p className="auth-error" role="alert">{error}</p>}
    {storageWarning&&<p className="auth-error" role="status">{storageWarning}</p>}
    <button type="submit" className="auth-submit" disabled={busy||credential.length!==43}>{busy?'Memeriksa data outlet…':'Masuk'}</button>
    <p className="auth-hint">{standaloneSession?'Kode tidak disimpan oleh aplikasi. Sesi aman 8 jam; keluar setelah selesai menggunakan perangkat bersama.':'Kode tidak disimpan dalam APK atau browser. Masukkan kembali setelah menutup aplikasi.'}</p>
  </form></div>
}
