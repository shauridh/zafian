import { useRef, useState } from 'react'
import type { OwnerTabProps } from './types'
import type { PosStore } from '../../domain/pos'
import { planBulkTestOpening } from '../../lib/master-bulk-opening'
import { savePosStore } from '../../lib/persistence'
import { Modal } from './ui'

/** Staging only; never infers physical counts. Blank leaves that ingredient unchanged. */
export function BulkOpeningEditor({store,setStore,notify,onClose}: Pick<OwnerTabProps,'store'|'setStore'|'notify'> & {onClose:()=>void}) {
  const hasHistory=(id:string)=>store.stockMovements.some(movement=>movement.ingredientId===id)
  const eligible=store.ingredients.filter(item=>!hasHistory(item.id))
  const fill100=()=>Object.fromEntries(eligible.map(item=>[item.id,'100']))
  const [quantities,setQuantities]=useState<Record<string,string>>(fill100)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const lock=useRef(false)
  const attempt=useRef<{next:PosStore;added:number;skipped:number}|null>(null)
  const filled=eligible.filter(item=>(quantities[item.id]??'').trim()!=='')
  const invalid=filled.some(item=>!Number.isFinite(Number(quantities[item.id]))||Number(quantities[item.id])<0||Number(quantities[item.id])>1e9)
  const unavailable=store.ingredients.length-eligible.length
  const frozen=busy||Boolean(attempt.current)
  const dismiss=()=>{
    if(lock.current||attempt.current){setError('Penyimpanan belum terkonfirmasi. Coba simpan ulang dengan hitungan yang sama.');return}
    onClose()
  }
  const save=async()=>{
    if(lock.current)return
    if(!attempt.current){
      if(invalid||filled.length===0){setError('Isi jumlah uji ≥ 0 atau kosongkan bahan yang ingin dilewati.');return}
      try{attempt.current=planBulkTestOpening(store,quantities)}catch(err){setError(err instanceof Error?err.message:'Jumlah uji tidak valid.');return}
    }
    const pending=attempt.current
    if(!pending||pending.added===0){attempt.current=null;setError('Tidak ada bahan baru yang dapat dicatat.');return}
    lock.current=true;setBusy(true);setError('')
    try{
      await savePosStore(pending.next)
      setStore(pending.next)
      attempt.current=null
      onClose()
      notify(`Saldo awal uji staging: ${pending.added} bahan tersimpan. Bukan stok fisik.`)
    }catch(err){
      const status=typeof err==='object'&&err!==null?Number((err as {status?:number}).status):0
      if([400,403,409,413,415,422].includes(status)){attempt.current=null;setError('Saldo awal uji ditolak. Belum ada perubahan terkonfirmasi. Muat ulang outlet bila data berubah.')}
      else setError('Penyimpanan belum terkonfirmasi. Coba simpan ulang dengan hitungan yang sama.')
    }finally{lock.current=false;setBusy(false)}
  }
  return <Modal eyebrow="MASTER IMPOR · UJI STAGING" title="Saldo awal uji massal" onClose={dismiss} wide>
    <div className="bulk-opening-intro">
      <p className="owner-muted">Angka simulasi, bukan stok fisik. Default 100 per satuan pakai, bukan per pack. Tidak masuk laba/rugi atau selisih opname.</p>
      <div className="bulk-opening-controls">
        <button className="owner-ghost" data-autofocus="true" disabled={frozen} onClick={()=>setQuantities(fill100())}>Isi semua 100</button>
        <button className="owner-ghost" disabled={frozen} onClick={()=>setQuantities({})}>Kosongkan</button>
      </div>
    </div>
    <p className="bulk-opening-summary" role="status">{filled.length} bahan akan dicatat · {store.ingredients.length-filled.length} dilewati{unavailable>0?` (${unavailable} sudah punya riwayat)`:''}</p>
    <div className="bulk-opening-list" aria-label="Daftar saldo awal uji" tabIndex={0}>
      {store.ingredients.map(item=>{
        const locked=hasHistory(item.id)
        return <label className="bulk-opening-row" key={item.id}>
          <span><strong>{item.name}</strong><small>{item.category||'Bahan baku'} · satuan pakai {item.unit}</small></span>
          {locked?<span className="owner-pill ok">Sudah ada riwayat</span>:<input type="number" inputMode="decimal" min="0" step="any" placeholder="Lewati" value={quantities[item.id]??''} aria-label={`Saldo awal uji ${item.name} (${item.unit})`} disabled={frozen} onChange={event=>setQuantities(current=>({...current,[item.id]:event.target.value}))}/>}
        </label>
      })}
    </div>
    <div className="bulk-opening-footer">
      <p className="owner-muted">Kosong = lewati; 0 = catat nol. Bahan dengan riwayat tidak dapat diubah.</p>
      {error&&<p className="auth-error" role="alert">{error}</p>}
      <div className="editor-actions"><button className="owner-ghost" disabled={frozen} onClick={dismiss}>Batal</button><button className="owner-primary" disabled={busy||invalid||(!attempt.current&&filled.length===0)} onClick={()=>void save()}>{busy?'Menyimpan…':attempt.current?'Coba simpan lagi':`Konfirmasi ${filled.length} bahan uji`}</button></div>
    </div>
  </Modal>
}
