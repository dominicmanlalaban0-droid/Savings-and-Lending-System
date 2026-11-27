import { afterEach, describe, expect, it, vi } from 'vitest'

const URL_VALUE = 'http://127.0.0.1:54321'
const ANON_VALUE = 'test-anon-key'

async function importFresh() {
  vi.resetModules()
  return import('./supabase')
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('supabase client module', () => {
  it('throws a clear error naming VITE_SUPABASE_URL when it is missing', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', '')
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', ANON_VALUE)
    await expect(importFresh()).rejects.toThrow(
      /Missing Supabase environment variable\(s\): VITE_SUPABASE_URL\./,
    )
  })

  it('throws a clear error naming VITE_SUPABASE_ANON_KEY when it is missing', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', URL_VALUE)
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '   ')
    await expect(importFresh()).rejects.toThrow(
      /Missing Supabase environment variable\(s\): VITE_SUPABASE_ANON_KEY\./,
    )
  })

  it('names both variables when both are missing', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', '')
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '')
    await expect(importFresh()).rejects.toThrow(
      'Missing Supabase environment variable(s): VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY.',
    )
  })

  it('builds a client from the URL and anon key when both are set', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', URL_VALUE)
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', ANON_VALUE)
    const { supabase } = await importFresh()
    expect(typeof supabase.from).toBe('function')
    expect(typeof supabase.auth.getSession).toBe('function')
  })
})

describe('readSupabaseEnv', () => {
  it('returns trimmed values', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', URL_VALUE)
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', ANON_VALUE)
    const { readSupabaseEnv } = await importFresh()
    expect(
      readSupabaseEnv({
        VITE_SUPABASE_URL: ` ${URL_VALUE} `,
        VITE_SUPABASE_ANON_KEY: ANON_VALUE,
      }),
    ).toEqual({ url: URL_VALUE, anonKey: ANON_VALUE })
  })

  it('treats undefined as missing', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', URL_VALUE)
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', ANON_VALUE)
    const { readSupabaseEnv } = await importFresh()
    expect(() => readSupabaseEnv({})).toThrow(/VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY/)
  })
})
