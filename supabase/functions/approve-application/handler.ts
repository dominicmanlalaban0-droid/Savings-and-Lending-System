/**
 * approve-application — request handling (S10).
 *
 * Pure TypeScript with injected dependencies: no Deno globals, no URL imports, so it runs both
 * in the Edge Runtime (via index.ts) and under Vitest. All privileged operations are behind
 * `ApproveDeps`; index.ts wires them to supabase-js with the service-role key read from Deno.env.
 *
 * Flow:
 *   1. Bearer token required → the caller is resolved by Supabase Auth (401 otherwise).
 *   2. is_admin() is evaluated by the database WITH THE CALLER'S TOKEN (403 otherwise).
 *      Nothing in the request body is trusted for identity or role.
 *   3. Body `{ application_id: uuid, remarks?: string ≤ 1000 }` is validated (400).
 *   4. The application is read with the caller's token (admin RLS); it must be pending.
 *   5. An auth user is created with a crypto-random temporary password, email confirmed.
 *   6. public.finalize_application_approval() finishes everything in one DB transaction.
 *      If it fails, the auth user created in step 5 is deleted (compensation).
 *   7. `{ member_code, email, temporary_password }` is returned once, with Cache-Control: no-store.
 *      The password is never logged or stored.
 */

export type ApplicationSummary = { id: string; email: string; status: string }

export type FinalizeArgs = {
  applicationId: string
  userId: string
  remarks: string | null
  adminId: string
}

export interface ApproveDeps {
  /** Verifies the JWT with Supabase Auth; returns the caller's user id, or null if invalid. */
  getCallerId(token: string): Promise<string | null>
  /** `rpc('is_admin')` executed with the caller's token. */
  isAdmin(token: string): Promise<boolean>
  /** Reads the application with the caller's token (admin RLS); null when not visible. */
  getApplication(token: string, applicationId: string): Promise<ApplicationSummary | null>
  /** auth.admin.createUser({ email, password, email_confirm: true }); returns the new user id. */
  createAuthUser(email: string, password: string): Promise<string>
  /** rpc('finalize_application_approval') with the service role; returns the member code. */
  finalize(args: FinalizeArgs): Promise<{ member_code: string; email: string }>
  /** auth.admin.deleteUser(id) — compensation. */
  deleteAuthUser(userId: string): Promise<void>
  generatePassword?: () => string
  log?: (message: string, detail?: Record<string, unknown>) => void
}

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const REMARKS_MAX = 1000

export const PASSWORD_LENGTH = 20
/** No look-alike characters (0/O, 1/l/I) — the admin reads the password out to the member. */
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'

/**
 * Crypto-random temporary password: 20 characters from a 57-symbol alphabet (~116 bits),
 * unbiased (rejection sampling), with at least one upper-case letter, lower-case letter and digit.
 */
export function generateTemporaryPassword(
  getRandomValues: (array: Uint8Array) => Uint8Array = (a) => crypto.getRandomValues(a),
): string {
  const n = PASSWORD_ALPHABET.length
  const limit = 256 - (256 % n) // reject bytes ≥ limit to avoid modulo bias
  for (;;) {
    let out = ''
    while (out.length < PASSWORD_LENGTH) {
      const bytes = getRandomValues(new Uint8Array(PASSWORD_LENGTH * 2))
      for (const b of bytes) {
        if (b < limit && out.length < PASSWORD_LENGTH) out += PASSWORD_ALPHABET[b % n]
      }
    }
    if (/[A-Z]/.test(out) && /[a-z]/.test(out) && /[0-9]/.test(out)) return out
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}

const fail = (status: number, error: string) => json(status, { error })

export type ApproveBody = { application_id: string; remarks: string | null }

/** Validates the JSON body. Unknown keys are ignored; nothing in the body is used for identity. */
export function parseBody(raw: unknown): ApproveBody | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return 'Body must be a JSON object.'
  }
  const { application_id, remarks } = raw as Record<string, unknown>
  if (typeof application_id !== 'string' || !UUID_RE.test(application_id)) {
    return 'application_id must be a UUID.'
  }
  if (remarks !== undefined && remarks !== null && typeof remarks !== 'string') {
    return 'remarks must be a string.'
  }
  const trimmed = typeof remarks === 'string' ? remarks.trim() : ''
  if (trimmed.length > REMARKS_MAX) return `remarks must be at most ${REMARKS_MAX} characters.`
  return { application_id: application_id.toLowerCase(), remarks: trimmed === '' ? null : trimmed }
}

function bearerToken(req: Request): string | null {
  const header = req.headers.get('Authorization') ?? ''
  const match = /^Bearer\s+(\S+)$/i.exec(header)
  return match?.[1] ?? null
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function handleApproveApplication(req: Request, deps: ApproveDeps): Promise<Response> {
  const log = deps.log ?? (() => {})

  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS })
  if (req.method !== 'POST') return fail(405, 'Method not allowed.')

  // 1–2. Identity and role come from the verified token only.
  const token = bearerToken(req)
  if (!token) return fail(401, 'Missing bearer token.')
  let callerId: string | null
  let admin: boolean
  try {
    callerId = await deps.getCallerId(token)
    if (!callerId) return fail(401, 'Invalid or expired session.')
    admin = await deps.isAdmin(token)
  } catch (err) {
    log('approve-application: auth check failed', { error: errorText(err) })
    return fail(401, 'Invalid or expired session.')
  }
  if (!admin) return fail(403, 'Only administrators can approve applications.')

  // 3. Body.
  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return fail(400, 'Body must be valid JSON.')
  }
  const body = parseBody(raw)
  if (typeof body === 'string') return fail(400, body)

  // 4. Application (caller's token: admin RLS).
  let application: ApplicationSummary | null
  try {
    application = await deps.getApplication(token, body.application_id)
  } catch (err) {
    log('approve-application: could not load application', { error: errorText(err) })
    return fail(500, 'Could not load the application.')
  }
  if (!application) return fail(404, 'Application not found.')
  if (application.status !== 'pending') {
    return fail(409, `This application has already been ${application.status}.`)
  }

  // 5. Auth user with a one-time temporary password.
  const temporaryPassword = (deps.generatePassword ?? generateTemporaryPassword)()
  let userId: string
  try {
    userId = await deps.createAuthUser(application.email, temporaryPassword)
  } catch (err) {
    log('approve-application: createUser failed', { error: errorText(err) })
    return fail(
      409,
      'Could not create a login for this email address (it may already have an account).',
    )
  }

  // 6. Finish in one DB transaction; compensate on any failure.
  let result: { member_code: string; email: string }
  try {
    result = await deps.finalize({
      applicationId: body.application_id,
      userId,
      remarks: body.remarks,
      adminId: callerId,
    })
  } catch (err) {
    log('approve-application: finalize failed; deleting the created auth user', {
      error: errorText(err),
      user_id: userId,
    })
    try {
      await deps.deleteAuthUser(userId)
    } catch (cleanupErr) {
      log('approve-application: COMPENSATION FAILED — orphan auth user needs manual removal', {
        error: errorText(cleanupErr),
        user_id: userId,
      })
      return fail(500, 'Approval failed and the new login could not be removed. Contact support.')
    }
    return fail(409, 'Approval failed; nothing was changed. Refresh and try again.')
  }

  // 7. Returned exactly once; never stored or logged.
  return json(200, {
    member_code: result.member_code,
    email: result.email,
    temporary_password: temporaryPassword,
  })
}
