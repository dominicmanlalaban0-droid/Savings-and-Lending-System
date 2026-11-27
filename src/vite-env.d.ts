/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Supabase API URL, e.g. http://127.0.0.1:54321 for the local stack. */
  readonly VITE_SUPABASE_URL: string
  /** Public anon key. The only Supabase key the browser may hold. */
  readonly VITE_SUPABASE_ANON_KEY: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
