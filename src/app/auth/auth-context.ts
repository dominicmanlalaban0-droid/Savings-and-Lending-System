import { createContext, useContext } from 'react'
import type { Session } from '@supabase/supabase-js'
import type { Database } from '@/lib/database.types'

export type AppRole = Database['public']['Enums']['app_role']

/** The caller's own profiles row — only the columns routing needs. */
export type Profile = Pick<
  Database['public']['Tables']['profiles']['Row'],
  'id' | 'role' | 'must_change_password' | 'member_id'
>

/** `error` is `null` on success, otherwise a user-safe message. */
export type AuthResult = { error: string | null }

export type AuthContextValue = {
  session: Session | null
  profile: Profile | null
  role: AppRole | null
  /** True until the session (and, when signed in, the caller's profile) has been resolved. */
  loading: boolean
  signIn: (email: string, password: string) => Promise<AuthResult>
  signOut: () => Promise<void>
  /** updateUser({password}) then rpc('complete_password_change'), then reloads the profile. */
  changePassword: (password: string) => Promise<AuthResult>
}

export const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>')
  return value
}

/** Landing page for each role. */
export function homeFor(role: AppRole): '/admin' | '/portal' {
  return role === 'admin' ? '/admin' : '/portal'
}

/**
 * Only same-origin, absolute app paths are accepted as a post-login destination
 * (no `//host`, no `/\host`, no schemes, no auth pages).
 */
export function safeRedirectPath(path: unknown): string | null {
  if (typeof path !== 'string' || !path.startsWith('/')) return null
  if (path.startsWith('//') || path.startsWith('/\\')) return null
  if (path.startsWith('/login') || path.startsWith('/change-password')) return null
  return path
}

export const SIGN_IN_FAILED = 'Invalid email or password.'
export const SIGN_IN_UNAVAILABLE = 'Sign-in is temporarily unavailable. Please try again.'

/**
 * Maps any Supabase auth error to a message that never says which field was wrong
 * (nor whether the account exists or is confirmed).
 */
export function signInErrorMessage(error: { status?: number } | null | undefined): string {
  const status = error?.status
  if (status === undefined || status === 0 || status === 429 || status >= 500) {
    return SIGN_IN_UNAVAILABLE
  }
  return SIGN_IN_FAILED
}
