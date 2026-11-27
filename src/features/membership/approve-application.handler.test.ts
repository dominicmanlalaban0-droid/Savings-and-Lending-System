// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  generateTemporaryPassword,
  handleApproveApplication,
  parseBody,
  PASSWORD_LENGTH,
  type ApproveDeps,
} from '../../../supabase/functions/approve-application/handler.ts'

const APP_ID = '6f0c2a52-6a37-4d3e-9a43-0d2a1d8f9b10'
const ADMIN_ID = '11111111-1111-4111-8111-111111111111'
const NEW_USER_ID = '22222222-2222-4222-8222-222222222222'

function deps(overrides: Partial<ApproveDeps> = {}) {
  const d = {
    getCallerId: vi.fn(async () => ADMIN_ID as string | null),
    isAdmin: vi.fn(async () => true),
    getApplication: vi.fn(async () => ({
      id: APP_ID,
      email: 'fake.applicant@example.test',
      status: 'pending',
    })),
    createAuthUser: vi.fn(async () => NEW_USER_ID),
    finalize: vi.fn(async () => ({
      member_code: 'M-000042',
      email: 'fake.applicant@example.test',
    })),
    deleteAuthUser: vi.fn(async () => {}),
    generatePassword: vi.fn(() => 'TempPassw0rdTempPass'),
    log: vi.fn(),
    ...overrides,
  }
  return d
}

function request(
  body: unknown = { application_id: APP_ID, remarks: ' ok ' },
  init: { token?: string | null; method?: string } = {},
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const token = init.token === undefined ? 'caller.jwt' : init.token
  if (token) headers.Authorization = `Bearer ${token}`
  const method = init.method ?? 'POST'
  return new Request('http://localhost/functions/v1/approve-application', {
    method,
    headers,
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  })
}

async function call(req: Request, d: ApproveDeps) {
  const res = await handleApproveApplication(req, d)
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, res }
}

describe('approve-application handler: authentication & authorisation', () => {
  it('rejects a request without a bearer token (401) and creates nothing', async () => {
    const d = deps()
    const { status } = await call(request(undefined, { token: null }), d)
    expect(status).toBe(401)
    expect(d.getCallerId).not.toHaveBeenCalled()
    expect(d.createAuthUser).not.toHaveBeenCalled()
  })

  it('rejects an invalid token (401)', async () => {
    const d = deps({ getCallerId: vi.fn(async () => null) })
    const { status } = await call(request(), d)
    expect(status).toBe(401)
    expect(d.createAuthUser).not.toHaveBeenCalled()
  })

  it('rejects a non-admin caller (403), checked with the caller token, not the body', async () => {
    const d = deps({ isAdmin: vi.fn(async () => false) })
    const { status } = await call(
      request({ application_id: APP_ID, is_admin: true, role: 'admin', admin_id: ADMIN_ID }),
      d,
    )
    expect(status).toBe(403)
    expect(d.isAdmin).toHaveBeenCalledWith('caller.jwt')
    expect(d.getApplication).not.toHaveBeenCalled()
    expect(d.createAuthUser).not.toHaveBeenCalled()
    expect(d.finalize).not.toHaveBeenCalled()
  })

  it('treats an auth backend error as unauthenticated', async () => {
    const d = deps({ isAdmin: vi.fn(async () => Promise.reject(new Error('boom'))) })
    expect((await call(request(), d)).status).toBe(401)
    expect(d.createAuthUser).not.toHaveBeenCalled()
  })

  it('answers CORS preflight and refuses other methods', async () => {
    const d = deps()
    const pre = await handleApproveApplication(request(undefined, { method: 'OPTIONS' }), d)
    expect(pre.status).toBe(200)
    expect(pre.headers.get('Access-Control-Allow-Headers')).toContain('authorization')
    expect((await call(request(undefined, { method: 'GET' }), d)).status).toBe(405)
  })
})

describe('approve-application handler: validation', () => {
  it.each([
    ['not json', 'not-json{'],
    ['array', []],
    ['missing id', { remarks: 'x' }],
    ['bad uuid', { application_id: 'abc' }],
    ['remarks not string', { application_id: APP_ID, remarks: 5 }],
    ['remarks too long', { application_id: APP_ID, remarks: 'x'.repeat(1001) }],
  ])('rejects %s with 400 and creates nothing', async (_label, body) => {
    const d = deps()
    const { status } = await call(request(body), d)
    expect(status).toBe(400)
    expect(d.createAuthUser).not.toHaveBeenCalled()
  })

  it('parseBody trims remarks and maps blank to null', () => {
    expect(parseBody({ application_id: APP_ID, remarks: '  ' })).toEqual({
      application_id: APP_ID,
      remarks: null,
    })
    expect(parseBody({ application_id: APP_ID.toUpperCase() })).toEqual({
      application_id: APP_ID,
      remarks: null,
    })
  })

  it('404 when the application is not visible, 409 when not pending', async () => {
    const d1 = deps({ getApplication: vi.fn(async () => null) })
    expect((await call(request(), d1)).status).toBe(404)
    const d2 = deps({
      getApplication: vi.fn(async () => ({
        id: APP_ID,
        email: 'x@example.test',
        status: 'rejected',
      })),
    })
    expect((await call(request(), d2)).status).toBe(409)
    expect(d1.createAuthUser).not.toHaveBeenCalled()
    expect(d2.createAuthUser).not.toHaveBeenCalled()
  })
})

describe('approve-application handler: success', () => {
  it('creates the user, finalizes with the verified admin id and returns credentials once', async () => {
    const log = vi.fn()
    const d = deps({ log })
    const { status, body, res } = await call(request(), d)
    expect(status).toBe(200)
    expect(body).toEqual({
      member_code: 'M-000042',
      email: 'fake.applicant@example.test',
      temporary_password: 'TempPassw0rdTempPass',
    })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(d.getApplication).toHaveBeenCalledWith('caller.jwt', APP_ID)
    expect(d.createAuthUser).toHaveBeenCalledWith(
      'fake.applicant@example.test',
      'TempPassw0rdTempPass',
    )
    expect(d.finalize).toHaveBeenCalledWith({
      applicationId: APP_ID,
      userId: NEW_USER_ID,
      remarks: 'ok',
      adminId: ADMIN_ID,
    })
    expect(d.deleteAuthUser).not.toHaveBeenCalled()
    // The password is never logged.
    expect(JSON.stringify(log.mock.calls)).not.toContain('TempPassw0rdTempPass')
  })

  it('returns 409 without finalizing when the auth user cannot be created', async () => {
    const d = deps({ createAuthUser: vi.fn(async () => Promise.reject(new Error('exists'))) })
    expect((await call(request(), d)).status).toBe(409)
    expect(d.finalize).not.toHaveBeenCalled()
    expect(d.deleteAuthUser).not.toHaveBeenCalled()
  })
})

describe('approve-application handler: compensation', () => {
  it('deletes the created auth user when finalize fails and returns no password', async () => {
    const d = deps({
      finalize: vi.fn(async () => Promise.reject(new Error('55000 already approved'))),
    })
    const { status, body } = await call(request(), d)
    expect(status).toBe(409)
    expect(d.deleteAuthUser).toHaveBeenCalledWith(NEW_USER_ID)
    expect(body).not.toHaveProperty('temporary_password')
    expect(JSON.stringify(body)).not.toContain('TempPassw0rdTempPass')
  })

  it('reports 500 (and logs the orphan id) when compensation itself fails', async () => {
    const d = deps({
      finalize: vi.fn(async () => Promise.reject(new Error('db down'))),
      deleteAuthUser: vi.fn(async () => Promise.reject(new Error('auth down'))),
    })
    const { status, body } = await call(request(), d)
    expect(status).toBe(500)
    expect(body).not.toHaveProperty('temporary_password')
    expect(d.log).toHaveBeenCalledWith(
      expect.stringContaining('COMPENSATION FAILED'),
      expect.objectContaining({ user_id: NEW_USER_ID }),
    )
  })
})

describe('generateTemporaryPassword', () => {
  it('is long, mixed and different each time', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 200; i++) {
      const p = generateTemporaryPassword()
      expect(p).toHaveLength(PASSWORD_LENGTH)
      expect(p.length).toBeGreaterThanOrEqual(16)
      expect(p).toMatch(/^[A-HJ-NP-Za-km-z2-9]+$/)
      expect(p).toMatch(/[A-Z]/)
      expect(p).toMatch(/[a-z]/)
      expect(p).toMatch(/[0-9]/)
      seen.add(p)
    }
    expect(seen.size).toBe(200)
  })

  it('draws from the injected CSPRNG and rejects biased bytes', () => {
    const rng = vi.fn((a: Uint8Array) => {
      // 255 is above the rejection limit and must be skipped; the rest cycle through values.
      for (let i = 0; i < a.length; i++) a[i] = i % 2 === 0 ? 255 : (i * 7) % 228
      return a
    })
    const p = generateTemporaryPassword(rng)
    expect(rng).toHaveBeenCalled()
    expect(p).toHaveLength(PASSWORD_LENGTH)
  })
})
