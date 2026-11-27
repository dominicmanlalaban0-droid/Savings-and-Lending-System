#!/usr/bin/env node
// S12 · Live REST isolation check against the LOCAL Supabase stack.
//
// Signs in the seeded member.one / member.two accounts with the public anon key (never the
// service-role key) and asserts, through PostgREST + RLS, that each member sees only their own
// members/profiles rows, gets 0 rows for the other member's ids, sees no applications/audit
// rows, gets no admin-only member notes, and cannot call admin-only RPCs. An admin session
// confirms the notes exist (so the member checks are not vacuous). Exits non-zero on failure.
//
// Usage: npm run test:isolation   (needs `npm run db:start` and `npm run db:reset`)
// The URL and anon key come from `npx supabase status -o env`; override with
// SUPABASE_URL / SUPABASE_ANON_KEY if needed.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

const PASSWORD = 'password123'
const MEMBERS = ['member.one@example.test', 'member.two@example.test']
const ADMIN = 'admin@example.test'

function localEnv() {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY) {
    return { url: process.env.SUPABASE_URL, anonKey: process.env.SUPABASE_ANON_KEY }
  }
  const out = execFileSync('npx', ['supabase', 'status', '-o', 'env'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const vars = {}
  for (const line of out.split('\n')) {
    const m = line.match(/^([A-Z_]+)="?([^"]*)"?$/)
    if (m) vars[m[1]] = m[2]
  }
  if (!vars.API_URL || !vars.ANON_KEY) throw new Error('API_URL / ANON_KEY not found in status')
  return { url: vars.API_URL, anonKey: vars.ANON_KEY }
}

const { url, anonKey } = localEnv()
const host = new URL(url).hostname
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
  console.error(`Refusing to run against non-local Supabase at ${url}`)
  process.exit(2)
}

let failures = 0
function check(label, ok, detail = '') {
  if (ok) console.log(`ok   - ${label}`)
  else {
    failures += 1
    console.log(`FAIL - ${label}${detail ? ` (${detail})` : ''}`)
  }
}

const newClient = () =>
  createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } })

async function signIn(email) {
  const client = newClient()
  const { data, error } = await client.auth.signInWithPassword({ email, password: PASSWORD })
  if (error || !data.user) throw new Error(`sign-in failed for ${email}: ${error?.message}`)
  return { email, client, userId: data.user.id }
}

async function main() {
  const sessions = []
  for (const email of MEMBERS) sessions.push(await signIn(email))

  // Discover each member's own ids using only their own session (no filters: RLS decides).
  for (const s of sessions) {
    const profiles = await s.client.from('profiles').select('id, role, member_id')
    const members = await s.client.from('members').select('id, member_code, email')
    s.profiles = profiles
    s.members = members
    s.memberId = members.data?.[0]?.id ?? null
  }

  for (const [i, me] of sessions.entries()) {
    const other = sessions[1 - i]
    const who = me.email.split('@')[0]
    console.log(`# ${who}`)

    check(`${who}: profiles query succeeds`, !me.profiles.error, me.profiles.error?.message)
    check(
      `${who}: sees exactly 1 profile, their own`,
      me.profiles.data?.length === 1 && me.profiles.data[0].id === me.userId,
      JSON.stringify(me.profiles.data?.map((p) => p.id)),
    )
    check(`${who}: own profile role is member`, me.profiles.data?.[0]?.role === 'member')
    check(`${who}: members query succeeds`, !me.members.error, me.members.error?.message)
    check(
      `${who}: sees exactly 1 member, their own (linked + same email)`,
      me.members.data?.length === 1 &&
        me.members.data[0].id === me.profiles.data?.[0]?.member_id &&
        me.members.data[0].email === me.email,
      JSON.stringify(me.members.data?.map((m) => m.member_code)),
    )

    // The portal's own query: profiles → members, no filter.
    const portal = await me.client
      .from('profiles')
      .select('member_id, member:members(id, member_code, full_name)')
      .maybeSingle()
    check(
      `${who}: portal query (profiles → members) returns own member`,
      !portal.error && portal.data?.member?.id === me.memberId,
      portal.error?.message,
    )

    const byId = await me.client.from('members').select('id').eq('id', other.memberId)
    check(
      `${who}: other member's id → 0 rows`,
      !byId.error && byId.data.length === 0,
      byId.error?.message ?? `${byId.data?.length} rows`,
    )
    const profById = await me.client.from('profiles').select('id').eq('id', other.userId)
    check(
      `${who}: other member's profile id → 0 rows`,
      !profById.error && profById.data.length === 0,
      profById.error?.message ?? `${profById.data?.length} rows`,
    )
    const profByMember = await me.client
      .from('profiles')
      .select('id')
      .eq('member_id', other.memberId)
    check(
      `${who}: profile linked to other member → 0 rows`,
      !profByMember.error && profByMember.data.length === 0,
      profByMember.error?.message ?? `${profByMember.data?.length} rows`,
    )

    const apps = await me.client.from('membership_applications').select('id')
    check(
      `${who}: membership_applications → 0 rows`,
      !apps.error && apps.data.length === 0,
      apps.error?.message ?? `${apps.data?.length} rows`,
    )
    const audit = await me.client.from('audit_logs').select('id')
    check(
      `${who}: audit_logs → 0 rows`,
      !audit.error && audit.data.length === 0,
      audit.error?.message ?? `${audit.data?.length} rows`,
    )
    // Admin-only notes (S12): not a members column, member_notes hidden, embed comes back null.
    const star = await me.client.from('members').select('*')
    check(
      `${who}: members?select=* has no notes field`,
      !star.error && star.data.length === 1 && !('notes' in star.data[0]),
      star.error?.message ?? JSON.stringify(Object.keys(star.data?.[0] ?? {})),
    )
    const notes = await me.client.from('member_notes').select('member_id, notes')
    check(
      `${who}: member_notes → 0 rows (own or other)`,
      !notes.error && notes.data.length === 0,
      notes.error?.message ?? `${notes.data?.length} rows`,
    )
    const embedded = await me.client.from('members').select('id, member_notes(notes)')
    check(
      `${who}: embedded member_notes is null`,
      !embedded.error && embedded.data.length === 1 && embedded.data[0].member_notes === null,
      embedded.error?.message ?? JSON.stringify(embedded.data),
    )
    const setNotes = await me.client.rpc('set_member_notes', {
      p_member_id: me.memberId,
      p_notes: 'isolation probe',
    })
    check(
      `${who}: set_member_notes refused`,
      setNotes.error?.code === '42501',
      setNotes.error?.code ?? 'no error',
    )

    const settings = await me.client.from('system_settings').select('id')
    check(
      `${who}: system_settings → only the single org-wide row`,
      !settings.error && settings.data.length === 1,
      settings.error?.message ?? `${settings.data?.length} rows`,
    )

    // RLS filters the row, so nothing is updated (and nothing is audited).
    const upd = await me.client
      .from('members')
      .update({ full_name: 'Isolation probe' })
      .eq('id', other.memberId)
      .select('id')
    check(
      `${who}: update of other member affects 0 rows`,
      upd.error ? true : upd.data.length === 0,
      `${upd.data?.length} rows`,
    )

    const reject = await me.client.rpc('reject_application', {
      p_application_id: randomUUID(),
      p_remarks: 'isolation probe',
    })
    check(
      `${who}: reject_application refused`,
      reject.error?.code === '42501',
      reject.error?.code ?? 'no error',
    )
    // S14 · contributions: own rows only, totals only for self, no recording.
    const contribs = await me.client.from('contributions').select('id, member_id')
    check(
      `${who}: contributions → only own rows (and at least one seeded)`,
      !contribs.error &&
        contribs.data.length > 0 &&
        contribs.data.every((c) => c.member_id === me.memberId),
      contribs.error?.message ?? JSON.stringify(contribs.data?.map((c) => c.member_id)),
    )
    const otherContribs = await me.client
      .from('contribution_details')
      .select('id')
      .eq('member_id', other.memberId)
    check(
      `${who}: other member's contribution_details → 0 rows`,
      !otherContribs.error && otherContribs.data.length === 0,
      otherContribs.error?.message ?? `${otherContribs.data?.length} rows`,
    )
    const totals = await me.client
      .from('member_contribution_totals')
      .select('member_id, total_savings_centavos::text')
    check(
      `${who}: member_contribution_totals → exactly own row`,
      !totals.error && totals.data.length === 1 && totals.data[0].member_id === me.memberId,
      totals.error?.message ?? JSON.stringify(totals.data),
    )
    const recordContribution = await me.client.rpc('record_contribution', {
      p_member_id: me.memberId,
      p_txn_date: '2026-04-01',
      p_amount_centavos: 100,
      p_payment_method: 'cash',
      p_account_id: randomUUID(),
    })
    check(
      `${who}: record_contribution refused`,
      recordContribution.error?.code === '42501',
      recordContribution.error?.code ?? 'no error',
    )

    const code = await me.client.rpc('next_member_code')
    check(
      `${who}: next_member_code refused`,
      code.error?.code === '42501',
      code.error?.code ?? `returned ${JSON.stringify(code.data)}`,
    )
  }

  check(
    'the two members have distinct member ids',
    Boolean(sessions[0].memberId) && sessions[0].memberId !== sessions[1].memberId,
  )

  console.log('# admin (control)')
  const admin = await signIn(ADMIN)
  const adminNotes = await admin.client
    .from('member_notes')
    .select('member_id')
    .in(
      'member_id',
      sessions.map((s) => s.memberId),
    )
  check(
    'admin: reads the seeded notes of both members',
    !adminNotes.error && adminNotes.data.length === 2,
    adminNotes.error?.message ?? `${adminNotes.data?.length} rows`,
  )
  const adminContribs = await admin.client
    .from('contributions')
    .select('member_id')
    .in(
      'member_id',
      sessions.map((s) => s.memberId),
    )
  check(
    'admin: reads the seeded contributions of both members',
    !adminContribs.error &&
      sessions.every((s) => adminContribs.data.some((c) => c.member_id === s.memberId)),
    adminContribs.error?.message ?? `${adminContribs.data?.length} rows`,
  )
  await admin.client.auth.signOut()

  console.log('# anon')
  const anon = newClient()
  for (const table of [
    'members',
    'profiles',
    'membership_applications',
    'audit_logs',
    'member_notes',
    'contributions',
    'contribution_details',
    'member_contribution_totals',
  ]) {
    const r = await anon.from(table).select('*')
    check(
      `anon: ${table} not readable`,
      Boolean(r.error) || r.data.length === 0,
      `${r.data?.length} rows`,
    )
  }

  for (const s of sessions) await s.client.auth.signOut()
}

try {
  await main()
} catch (err) {
  failures += 1
  console.log(`FAIL - ${err instanceof Error ? err.message : String(err)}`)
}

console.log(failures === 0 ? '\nmember isolation: PASS' : `\nmember isolation: FAIL (${failures})`)
process.exit(failures === 0 ? 0 : 1)
