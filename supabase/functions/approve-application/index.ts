// approve-application Edge Function (Deno entrypoint, S10).
//
// Wires the pure handler (handler.ts) to supabase-js. The service-role key is read from
// Deno.env here and ONLY here; it is never returned to the caller. Request handling, auth
// checks and compensation live in handler.ts (unit-tested under Vitest with injected deps).
import { createClient } from 'npm:@supabase/supabase-js@2.119.2'
import { handleApproveApplication, type ApproveDeps } from './handler.ts'

function requireEnv(name: string): string {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`approve-application: missing env ${name}`)
  return value
}

const SUPABASE_URL = requireEnv('SUPABASE_URL')
const SUPABASE_ANON_KEY = requireEnv('SUPABASE_ANON_KEY')
const SERVICE_ROLE_KEY = requireEnv('SUPABASE_SERVICE_ROLE_KEY')

const noSession = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }

/** Client acting AS THE CALLER (anon key + caller's JWT): RLS and is_admin() apply to them. */
function callerClient(token: string) {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: noSession,
    global: { headers: { Authorization: `Bearer ${token}` } },
  })
}

/** Privileged client: auth admin API + finalize_application_approval (service_role only). */
const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: noSession })

const deps: ApproveDeps = {
  async getCallerId(token) {
    const { data, error } = await callerClient(token).auth.getUser(token)
    if (error || !data.user) return null
    return data.user.id
  },
  async isAdmin(token) {
    const { data, error } = await callerClient(token).rpc('is_admin')
    if (error) throw new Error(error.message)
    return data === true
  },
  async getApplication(token, applicationId) {
    const { data, error } = await callerClient(token)
      .from('membership_applications')
      .select('id, email, status')
      .eq('id', applicationId)
      .maybeSingle()
    if (error) throw new Error(error.message)
    return data
  },
  async createAuthUser(email, password) {
    const { data, error } = await serviceClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    })
    if (error || !data.user) throw new Error(error?.message ?? 'createUser returned no user')
    return data.user.id
  },
  async finalize({ applicationId, userId, remarks, adminId }) {
    const { data, error } = await serviceClient.rpc('finalize_application_approval', {
      p_application_id: applicationId,
      p_user_id: userId,
      p_remarks: remarks,
      p_admin_id: adminId,
    })
    if (error) throw new Error(`${error.code ?? ''} ${error.message}`.trim())
    const result = data as { member_code?: unknown; email?: unknown } | null
    if (typeof result?.member_code !== 'string' || typeof result.email !== 'string') {
      throw new Error('finalize_application_approval returned an unexpected result')
    }
    return { member_code: result.member_code, email: result.email }
  },
  async deleteAuthUser(userId) {
    const { error } = await serviceClient.auth.admin.deleteUser(userId)
    if (error) throw new Error(error.message)
  },
  // Never log the request body or the password: only messages and ids.
  log: (message, detail) => console.error(message, detail ?? {}),
}

Deno.serve((req) => handleApproveApplication(req, deps))
