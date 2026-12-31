import type { Dispatch, SetStateAction } from 'react'

import type { AppSettings } from '../../domain/settings'
import type { PosStore } from '../../domain/pos'

export type OwnerTab = 'ringkasan' | 'menu' | 'kategori' | 'stok' | 'forecast' | 'laporan' | 'pengaturan' | 'backup'

export type OwnerTabProps = {
  store: PosStore
  setStore: Dispatch<SetStateAction<PosStore>>
  notify: (message: string) => void
  goTab: (tab: OwnerTab) => void
  onSyncGuard?: (blocked: boolean) => void
  saveCloudSettings?: (settings:AppSettings)=>void
  settingsLocked?: boolean
  settingsPosting?: boolean
  settingsError?: string
  discardCloudSettings?: ()=>void
  isMasterDataset?: boolean
}
