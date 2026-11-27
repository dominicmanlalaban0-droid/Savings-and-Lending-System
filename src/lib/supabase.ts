import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from './database.types'

export type TypedSupabaseClient = SupabaseClient<Database>

type SupabaseEnv = {
  VITE_SUPABASE_URL?: string
  VITE_SUPABASE_ANON_KEY?: string
}

/**
 * Reads the public Supabase settings, failing loudly when one is missing.
 * Only the URL and the public anon key are read: privileged keys never belong in the browser.
 */
export function readSupabaseEnv(env: SupabaseEnv): { url: string; anonKey: string } {
  const url = env.VITE_SUPABASE_URL?.trim()
  const anonKey = env.VITE_SUPABASE_ANON_KEY?.trim()
  const missing = [
    url ? null : 'VITE_SUPABASE_URL',
    anonKey ? null : 'VITE_SUPABASE_ANON_KEY',
  ].filter((name): name is string => name !== null)

  if (!url || !anonKey) {
    throw new Error(
      `Missing Supabase environment variable(s): ${missing.join(', ')}. ` +
        'Copy .env.example to .env.local and fill in the values from `npx supabase status`.',
    )
  }
  return { url, anonKey }
}

export function createSupabaseClient(env: SupabaseEnv = import.meta.env): TypedSupabaseClient {
  const { url, anonKey } = readSupabaseEnv(env)
  return createClient<Database>(url, anonKey)
}

/** Shared browser client, typed against the generated schema. */
export const supabase: TypedSupabaseClient = createSupabaseClient()
