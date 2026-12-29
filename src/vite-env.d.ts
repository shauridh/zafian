/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_POS_BACKEND?: string
  readonly VITE_SITES_AUTH?: string
  readonly VITE_STANDALONE_SESSION?: string
  readonly VITE_PRODUCTION_POS?: string
  /** URL project Supabase, mis. https://xxxx.supabase.co */
  readonly VITE_SUPABASE_URL?: string
  /** Anon/publishable key — aman di browser karena RLS menjaga data. */
  readonly VITE_SUPABASE_ANON_KEY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
