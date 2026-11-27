import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  AuthContext,
  signInErrorMessage,
  type AuthContextValue,
  type AuthResult,
  type Profile,
} from './auth-context'

/** The supabase client is loaded lazily so importing the app never requires env vars. */
const loadClient = (): Promise<TypedSupabaseClient> =>
  import('@/lib/supabase').then((m) => m.supabase)

const PROFILE_COLUMNS = 'id, role, must_change_password, member_id'
const PASSWORD_CHANGE_FAILED = 'Could not change your password. Please try again.'

type ProfileState = { userId: string; profile: Profile | null }

export function AuthProvider({
  children,
  getClient = loadClient,
}: {
  children: ReactNode
  getClient?: () => Promise<TypedSupabaseClient>
}) {
  const [session, setSession] = useState<Session | null>(null)
  const [sessionReady, setSessionReady] = useState(false)
  const [profileState, setProfileState] = useState<ProfileState | null>(null)

  // Session: initial read + subscription. Persistence and token refresh use supabase-js defaults.
  useEffect(() => {
    let active = true
    let unsubscribe: (() => void) | undefined

    getClient()
      .then(async (client) => {
        if (!active) return
        const { data } = client.auth.onAuthStateChange((_event, next) => {
          // Keep this callback synchronous: supabase-js warns against awaiting client calls here.
          if (active) setSession(next)
        })
        unsubscribe = () => data.subscription.unsubscribe()
        const { data: current } = await client.auth.getSession()
        if (!active) return
        setSession(current.session)
        setSessionReady(true)
      })
      .catch(() => {
        // No client (e.g. missing env): behave as signed out rather than hang on "loading".
        if (active) setSessionReady(true)
      })

    return () => {
      active = false
      unsubscribe?.()
    }
  }, [getClient])

  const userId = session?.user.id ?? null

  const fetchProfile = useCallback(
    async (id: string): Promise<Profile | null> => {
      const client = await getClient()
      const { data, error } = await client
        .from('profiles')
        .select(PROFILE_COLUMNS)
        .eq('id', id)
        .maybeSingle()
      return error ? null : data
    },
    [getClient],
  )

  // Profile: (re)load the caller's own row whenever the signed-in user changes.
  useEffect(() => {
    if (!userId) return
    let active = true
    fetchProfile(userId)
      .catch(() => null)
      .then((profile) => {
        if (active) setProfileState({ userId, profile })
      })
    return () => {
      active = false
    }
  }, [userId, fetchProfile])

  const profile = userId && profileState?.userId === userId ? profileState.profile : null
  const loading = !sessionReady || (userId !== null && profileState?.userId !== userId)

  const signIn = useCallback(
    async (email: string, password: string): Promise<AuthResult> => {
      try {
        const client = await getClient()
        const { error } = await client.auth.signInWithPassword({ email, password })
        return { error: error ? signInErrorMessage(error) : null }
      } catch {
        return { error: signInErrorMessage(null) }
      }
    },
    [getClient],
  )

  const signOut = useCallback(async () => {
    try {
      const client = await getClient()
      await client.auth.signOut()
    } finally {
      setSession(null)
      setProfileState(null)
    }
  }, [getClient])

  const changePassword = useCallback(
    async (password: string): Promise<AuthResult> => {
      if (!userId) return { error: 'You are signed out. Please sign in again.' }
      try {
        const client = await getClient()
        const { error: updateError } = await client.auth.updateUser({ password })
        if (updateError) {
          if (updateError.code === 'same_password') {
            return { error: 'The new password must be different from your current password.' }
          }
          if (updateError.code === 'weak_password') {
            return { error: 'That password is too weak. Choose a longer, less common password.' }
          }
          return { error: PASSWORD_CHANGE_FAILED }
        }
        // Only reached once the password really changed.
        const { error: rpcError } = await client.rpc('complete_password_change')
        if (rpcError) {
          return { error: 'Your password was changed but could not be confirmed. Please retry.' }
        }
        const fresh = await fetchProfile(userId)
        setProfileState({ userId, profile: fresh })
        return { error: null }
      } catch {
        return { error: PASSWORD_CHANGE_FAILED }
      }
    },
    [getClient, fetchProfile, userId],
  )

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      profile,
      role: profile?.role ?? null,
      loading,
      signIn,
      signOut,
      changePassword,
    }),
    [session, profile, loading, signIn, signOut, changePassword],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
