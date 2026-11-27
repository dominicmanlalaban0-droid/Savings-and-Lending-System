import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { fetchSettings, updateSettings, type SettingsFormValues } from './settings'

export type GetClient = () => Promise<TypedSupabaseClient>

/** The supabase client is loaded lazily so importing this module never requires env vars. */
export const loadClient: GetClient = () => import('@/lib/supabase').then((m) => m.supabase)

export const settingsQueryKey = ['system-settings'] as const

/** Organisation settings (readable by every signed-in user). For use by later slices too. */
export function useSettings(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: settingsQueryKey,
    queryFn: async () => fetchSettings(await getClient()),
  })
}

/** Admin-only save (RLS rejects anyone else). Refreshes the cached settings on success. */
export function useUpdateSettings(getClient: GetClient = loadClient) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (values: SettingsFormValues) => updateSettings(await getClient(), values),
    onSuccess: (saved) => {
      queryClient.setQueryData(settingsQueryKey, saved)
    },
  })
}
