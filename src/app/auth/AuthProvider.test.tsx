import { useEffect } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import type { Session } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  SIGN_IN_FAILED,
  SIGN_IN_UNAVAILABLE,
  signInErrorMessage,
  useAuth,
  type AuthContextValue,
  type Profile,
} from './auth-context'
import { AuthProvider } from './AuthProvider'

type Listener = (event: string, session: Session | null) => void

function fakeClient(opts: { session?: Session | null; profile?: Profile | null } = {}) {
  let listener: Listener | null = null
  let profile = opts.profile ?? null
  const calls: string[] = []
  const eq = vi.fn((_col: string, id: string) => ({
    maybeSingle: async () => {
      calls.push(`profiles:${id}`)
      return { data: profile && profile.id === id ? profile : null, error: null }
    },
  }))
  const select = vi.fn(() => ({ eq }))
  const client = {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: opts.session ?? null }, error: null })),
      onAuthStateChange: vi.fn((cb: Listener) => {
        listener = cb
        return { data: { subscription: { unsubscribe: vi.fn() } } }
      }),
      signInWithPassword: vi.fn(async () => ({ data: {}, error: null as unknown })),
      signOut: vi.fn(async () => ({ error: null })),
      updateUser: vi.fn(async () => {
        calls.push('updateUser')
        return { data: {}, error: null as unknown }
      }),
    },
    from: vi.fn(() => ({ select })),
    rpc: vi.fn(async (name: string) => {
      calls.push(`rpc:${name}`)
      if (profile) profile = { ...profile, must_change_password: false }
      return { data: null, error: null as unknown }
    }),
  }
  return {
    client,
    calls,
    select,
    emit: (event: string, session: Session | null) => listener?.(event, session),
    getClient: async () => client as unknown as TypedSupabaseClient,
  }
}

const session = (id: string) => ({ user: { id } }) as Session
const MEMBER: Profile = { id: 'u1', role: 'member', must_change_password: true, member_id: 'm1' }

const probe: { current: AuthContextValue | null } = { current: null }
const latest = (): AuthContextValue => {
  if (!probe.current) throw new Error('Probe not rendered')
  return probe.current
}
function Probe() {
  const auth = useAuth()
  useEffect(() => {
    probe.current = auth
  })
  return (
    <output data-testid="state">
      {auth.loading ? 'loading' : `${auth.session?.user.id ?? 'none'}:${auth.role ?? '-'}`}
    </output>
  )
}

function renderProvider(fake: ReturnType<typeof fakeClient>) {
  return render(
    <AuthProvider getClient={fake.getClient}>
      <Probe />
    </AuthProvider>,
  )
}

const state = () => screen.getByTestId('state').textContent

describe('<AuthProvider />', () => {
  it('starts loading, then resolves to signed out', async () => {
    const fake = fakeClient()
    renderProvider(fake)
    expect(state()).toBe('loading')
    await waitFor(() => expect(state()).toBe('none:-'))
    expect(fake.client.auth.onAuthStateChange).toHaveBeenCalledTimes(1)
  })

  it("restores a persisted session and loads only the caller's own profile row", async () => {
    const fake = fakeClient({ session: session('u1'), profile: MEMBER })
    renderProvider(fake)
    // The probe ref is written in an effect after the DOM commit, so it is asserted inside
    // waitFor together with the rendered state (it may lag the DOM by one tick).
    await waitFor(() => {
      expect(state()).toBe('u1:member')
      expect(latest().profile).toEqual(MEMBER)
    })
    expect(fake.client.from).toHaveBeenCalledWith('profiles')
    expect(fake.select).toHaveBeenCalledWith('id, role, must_change_password, member_id')
    expect(fake.calls).toEqual(['profiles:u1'])
  })

  it('follows onAuthStateChange (sign-in, then sign-out)', async () => {
    const fake = fakeClient({ profile: MEMBER })
    renderProvider(fake)
    await waitFor(() => expect(state()).toBe('none:-'))
    act(() => fake.emit('SIGNED_IN', session('u1')))
    await waitFor(() => expect(state()).toBe('u1:member'))
    act(() => fake.emit('SIGNED_OUT', null))
    await waitFor(() => expect(state()).toBe('none:-'))
    expect(latest().profile).toBeNull()
  })

  it('signIn maps auth errors to a generic message', async () => {
    const fake = fakeClient()
    fake.client.auth.signInWithPassword.mockResolvedValueOnce({
      data: {},
      error: { status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' },
    })
    renderProvider(fake)
    await waitFor(() => expect(state()).toBe('none:-'))
    await expect(latest().signIn('a@b.test', 'x')).resolves.toEqual({ error: SIGN_IN_FAILED })
    expect(fake.client.auth.signInWithPassword).toHaveBeenCalledWith({
      email: 'a@b.test',
      password: 'x',
    })
  })

  it('signOut calls supabase and clears the session', async () => {
    const fake = fakeClient({ session: session('u1'), profile: MEMBER })
    renderProvider(fake)
    await waitFor(() => expect(state()).toBe('u1:member'))
    await act(() => latest().signOut())
    expect(fake.client.auth.signOut).toHaveBeenCalledTimes(1)
    expect(state()).toBe('none:-')
  })

  it('changePassword: updateUser, then complete_password_change, then reloads the profile', async () => {
    const fake = fakeClient({ session: session('u1'), profile: MEMBER })
    renderProvider(fake)
    await waitFor(() => expect(latest().profile?.must_change_password).toBe(true))
    let result: unknown
    await act(async () => {
      result = await latest().changePassword('new-password-1')
    })
    expect(result).toEqual({ error: null })
    expect(fake.client.auth.updateUser).toHaveBeenCalledWith({ password: 'new-password-1' })
    expect(fake.calls).toEqual([
      'profiles:u1',
      'updateUser',
      'rpc:complete_password_change',
      'profiles:u1',
    ])
    expect(latest().profile?.must_change_password).toBe(false)
  })

  it('changePassword does not clear the flag when updateUser fails', async () => {
    const fake = fakeClient({ session: session('u1'), profile: MEMBER })
    fake.client.auth.updateUser.mockResolvedValueOnce({
      data: {},
      error: { status: 422, code: 'same_password', message: 'same' },
    })
    renderProvider(fake)
    await waitFor(() => expect(state()).toBe('u1:member'))
    let result: { error: string | null } = { error: null }
    await act(async () => {
      result = await latest().changePassword('new-password-1')
    })
    expect(result.error).toMatch(/different/)
    expect(fake.client.rpc).not.toHaveBeenCalled()
    expect(latest().profile?.must_change_password).toBe(true)
  })

  it('treats a missing client as signed out instead of hanging', async () => {
    render(
      <AuthProvider getClient={() => Promise.reject(new Error('no env'))}>
        <Probe />
      </AuthProvider>,
    )
    await waitFor(() => expect(state()).toBe('none:-'))
  })
})

describe('signInErrorMessage', () => {
  it.each([
    [{ status: 400 }, SIGN_IN_FAILED],
    [{ status: 422 }, SIGN_IN_FAILED],
    [{ status: 429 }, SIGN_IN_UNAVAILABLE],
    [{ status: 500 }, SIGN_IN_UNAVAILABLE],
    [{}, SIGN_IN_UNAVAILABLE],
    [null, SIGN_IN_UNAVAILABLE],
  ])('%j → %s', (error, expected) => {
    expect(signInErrorMessage(error)).toBe(expected)
  })
})
