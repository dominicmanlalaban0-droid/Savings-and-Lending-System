import type { ReactElement } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AuthContext, SIGN_IN_FAILED, type AuthContextValue } from '@/app/auth/auth-context'
import { ChangePasswordPage } from './ChangePasswordPage'
import { LoginPage } from './LoginPage'
import { changePasswordSchema, loginSchema } from './schemas'

function authValue(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
    session: null,
    profile: null,
    role: null,
    loading: false,
    signIn: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => {}),
    changePassword: vi.fn(async () => ({ error: null })),
    ...overrides,
  }
}

function renderWith(ui: ReactElement, value: AuthContextValue) {
  return render(
    <AuthContext.Provider value={value}>
      <MemoryRouter>{ui}</MemoryRouter>
    </AuthContext.Provider>,
  )
}

const type = (label: RegExp, text: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } })

describe('loginSchema', () => {
  it('accepts a valid email and non-empty password (trimming the email)', () => {
    expect(loginSchema.parse({ email: ' a@b.test ', password: 'x' })).toEqual({
      email: 'a@b.test',
      password: 'x',
    })
  })
  it.each([
    [{ email: '', password: 'x' }],
    [{ email: 'not-an-email', password: 'x' }],
    [{ email: 'a@b.test', password: '' }],
  ])('rejects %j', (input) => {
    expect(loginSchema.safeParse(input).success).toBe(false)
  })
})

describe('changePasswordSchema', () => {
  it('accepts ≥ 8 chars with a matching confirmation', () => {
    expect(
      changePasswordSchema.safeParse({ password: '12345678', confirm: '12345678' }).success,
    ).toBe(true)
  })
  it('rejects < 8 chars', () => {
    expect(
      changePasswordSchema.safeParse({ password: '1234567', confirm: '1234567' }).success,
    ).toBe(false)
  })
  it('rejects a mismatched confirmation on the confirm field', () => {
    const result = changePasswordSchema.safeParse({ password: '12345678', confirm: '12345679' })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.path).toEqual(['confirm'])
  })
  it('rejects more than 72 characters', () => {
    const long = 'a'.repeat(73)
    expect(changePasswordSchema.safeParse({ password: long, confirm: long }).success).toBe(false)
  })
})

describe('<LoginPage />', () => {
  it('shows validation errors and does not call signIn for an invalid form', async () => {
    const value = authValue()
    renderWith(<LoginPage />, value)
    type(/email/i, 'nope')
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
    expect(await screen.findByText('Enter a valid email address.')).toBeInTheDocument()
    expect(screen.getByText('Enter your password.')).toBeInTheDocument()
    expect(value.signIn).not.toHaveBeenCalled()
  })

  it('submits the trimmed email and password', async () => {
    const value = authValue()
    renderWith(<LoginPage />, value)
    type(/email/i, '  admin@example.test ')
    type(/password/i, 'password123')
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
    await waitFor(() =>
      expect(value.signIn).toHaveBeenCalledWith('admin@example.test', 'password123'),
    )
  })

  it('shows the auth error as one generic alert, not attached to a field', async () => {
    const value = authValue({ signIn: vi.fn(async () => ({ error: SIGN_IN_FAILED })) })
    renderWith(<LoginPage />, value)
    type(/email/i, 'admin@example.test')
    type(/password/i, 'wrong-password')
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password.')
    expect(screen.getByLabelText(/email/i)).not.toHaveAttribute('aria-invalid')
    expect(screen.getByLabelText(/password/i)).not.toHaveAttribute('aria-invalid')
  })
})

describe('<ChangePasswordPage />', () => {
  it('requires at least 8 characters', async () => {
    const value = authValue()
    renderWith(<ChangePasswordPage />, value)
    type(/^new password/i, 'short')
    type(/confirm new password/i, 'short')
    fireEvent.click(screen.getByRole('button', { name: /change password/i }))
    expect(await screen.findByText('Use at least 8 characters.')).toBeInTheDocument()
    expect(value.changePassword).not.toHaveBeenCalled()
  })

  it('requires the confirmation to match', async () => {
    const value = authValue()
    renderWith(<ChangePasswordPage />, value)
    type(/^new password/i, 'longenough1')
    type(/confirm new password/i, 'longenough2')
    fireEvent.click(screen.getByRole('button', { name: /change password/i }))
    expect(await screen.findByText('Passwords do not match.')).toBeInTheDocument()
    expect(value.changePassword).not.toHaveBeenCalled()
  })

  it('calls changePassword with the new password when valid', async () => {
    const value = authValue()
    renderWith(<ChangePasswordPage />, value)
    type(/^new password/i, 'longenough1')
    type(/confirm new password/i, 'longenough1')
    fireEvent.click(screen.getByRole('button', { name: /change password/i }))
    await waitFor(() => expect(value.changePassword).toHaveBeenCalledWith('longenough1'))
  })

  it('shows a server error', async () => {
    const value = authValue({
      changePassword: vi.fn(async () => ({ error: 'Could not change your password.' })),
    })
    renderWith(<ChangePasswordPage />, value)
    type(/^new password/i, 'longenough1')
    type(/confirm new password/i, 'longenough1')
    fireEvent.click(screen.getByRole('button', { name: /change password/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not change your password.')
  })
})
