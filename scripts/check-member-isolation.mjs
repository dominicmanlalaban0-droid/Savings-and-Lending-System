#!/usr/bin/env node
// S12 · Live REST isolation check against the LOCAL Supabase stack.
//
// Signs in the seeded member.one / member.two accounts with the public anon key (never the
// service-role key) and asserts, through PostgREST + RLS, that each member sees only their own
// members/profiles rows, gets 0 rows for the other member's ids, sees no applications/audit
// rows, gets no admin-only member notes, and cannot call admin-only RPCs.
// S15: each member uploads a tiny receipt into the private payment-receipts bucket (own
// folder); the other member can neither read, list, overwrite nor delete it, and sees none of
// the other's payment submissions. (Uploads use fresh uuids; `db:reset` clears them.)
// S16: members cannot verify/reject or read the pending count; the admin queue query works. An admin session
// confirms the notes exist (so the member checks are not vacuous). Exits non-zero on failure.
// S20: each member reads only their own loan applications / loans / loan_details and cannot use
// the admin-only admin_create_loan_application; the admin reads both members' seeded loans.
// S23: loan_repayments / repayment_allocations / loan_repayment_submissions are own-rows-only and
// not writable; record/verify/reject repayment RPCs are admin-only; the admin queue embeds work.
// S22: release_loan is admin-only; loan_reminder_schedule / loan_state are own-rows-only and
// never writable through the API.
// S25: loan_overdue_evaluations are own-rows-only and not writable; run_overdue_evaluation is
// admin-only; evaluate_loan_overdue is not callable through the API.
// S24: loan_balances / loan_statement are own-rows-only and not writable; loan_quote() quotes the
// caller's own loan and refuses another member's (42501); anon can neither read nor quote.
// S27: general_transactions is admin-only (members 0 rows, anon refused); record_general_
// transaction / approve_ / reject_ / reverse_transaction / income_expense_summary are admin-only.
// S28: fund_transfers / fund_transfer_details are admin-only (members 0 rows, anon refused);
// record_ / approve_ / reject_ / reverse_fund_transfer are admin-only; the admin reads the seed.
// S29: account_reconciliations / latest_reconciliations are admin-only (members 0 rows, anon
// refused); record_reconciliation / account_balance_as_of are admin-only; the admin reads the seed.
// S30: admin_dashboard_metrics / admin_dashboard_series are admin-only (members 42501, anon
// refused); the admin reads exact text figures.
// S31: profit_sharing_periods / profit_period_adjustments are admin-only (members 0 rows, anon
// refused, no API writes); compute_net_profit and every period/adjustment RPC are admin-only; the
// admin reads the D6 breakdown as exact text. D22: late_posted_transactions / _details are
// admin-only and resolve_late_posting_* RPCs refuse members.
// S32: profit_share_runs / profit_share_lines are admin-only (members 0 rows, anon refused, no API
// writes); eligible_contribution / calculate / override / approve RPCs refuse members and anon;
// the admin can read both tables.
// S33: profit_share_credits are own-rows-only and not writable; my_profit_share_credits returns
// only the caller's own credits; post / summary / reverse / supersede RPCs refuse members and
// anon; anon reads no credits; the admin reads the credits table. D25: withdrawal_allocations are
// own-rows-only and not writable; anon reads none.
// S33a: set_config / manila_today_for are not callable over REST; manila_today() is the real
// Manila date for API sessions (the test-only override needs session_user = postgres).
// S33b: schedule items / allocations / plans are own-rows-only and not writable; the schedule
// and preview RPCs refuse another member; overdue counts and plan approval are admin-only.
// S37c: withdrawal_requests are own-rows-only and not writable; each member submits a request and
// the other can neither see, answer nor cancel it; the review / release RPCs and the admin queue
// refuse members; anon can neither read nor submit; the admin queue lists both members' requests.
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

// S37c · withdrawal requests (D32): own rows only, no direct writes, admin RPCs refused.
async function withdrawalRequestIsolation(sessions) {
  console.log('# withdrawal requests')
  for (const s of sessions) {
    const who = s.email.split('@')[0]
    const { data, error } = await s.client.rpc('submit_withdrawal_request', {
      p_amount_centavos: 100,
      p_reason: 'Isolation check',
    })
    check(`${who}: submits an own withdrawal request`, !error && Boolean(data), error?.message)
    s.withdrawalRequestId = data ?? null
  }
  for (const [i, me] of sessions.entries()) {
    const other = sessions[1 - i]
    const who = me.email.split('@')[0]
    const own = await me.client.from('withdrawal_requests').select('id, member_id')
    check(
      `${who}: withdrawal_requests → only own rows (incl. the new one)`,
      !own.error &&
        own.data.length > 0 &&
        own.data.every((r) => r.member_id === me.memberId) &&
        own.data.some((r) => r.id === me.withdrawalRequestId),
      own.error?.message ?? JSON.stringify(own.data?.map((r) => r.member_id)),
    )
    const foreign = await me.client
      .from('withdrawal_requests')
      .select('id')
      .eq('id', other.withdrawalRequestId)
    check(
      `${who}: cannot read the other member's request`,
      !foreign.error && foreign.data.length === 0,
      foreign.error?.message ?? `${foreign.data?.length} rows`,
    )
    for (const [fn, args] of [
      ['respond_withdrawal_request', { p_id: other.withdrawalRequestId, p_response: 'probe' }],
      ['cancel_withdrawal_request', { p_id: other.withdrawalRequestId }],
      [
        'approve_withdrawal_request',
        { p_id: me.withdrawalRequestId, p_approved_amount_centavos: 100 },
      ],
      ['request_withdrawal_info', { p_id: me.withdrawalRequestId, p_message: 'probe' }],
      ['reject_withdrawal_request', { p_id: me.withdrawalRequestId, p_reason: 'probe' }],
      [
        'modify_approved_withdrawal',
        { p_id: me.withdrawalRequestId, p_new_approved_amount_centavos: 50, p_reason: 'probe' },
      ],
      [
        'release_withdrawal_request',
        {
          p_id: me.withdrawalRequestId,
          p_released_amount_centavos: 100,
          p_release_date: '2026-01-01',
          p_payment_method: 'cash',
          p_account_id: me.memberId,
        },
      ],
      ['withdrawal_request_queue', {}],
    ]) {
      const r = await me.client.rpc(fn, args)
      check(`${who}: ${fn} refused (42501)`, r.error?.code === '42501', r.error?.code ?? 'called')
    }
    const insert = await me.client
      .from('withdrawal_requests')
      .insert({ member_id: me.memberId, requested_by: me.userId, requested_amount_centavos: 1 })
    check(`${who}: withdrawal_requests insert refused`, Boolean(insert.error), 'inserted')
    const update = await me.client
      .from('withdrawal_requests')
      .update({ status: 'cancelled' })
      .eq('id', me.withdrawalRequestId)
      .select('id')
    check(
      `${who}: withdrawal_requests update refused`,
      Boolean(update.error) || update.data.length === 0,
      JSON.stringify(update.data),
    )
  }
  const admin = await signIn(ADMIN)
  const queue = await admin.client.rpc('withdrawal_request_queue', { p_status: 'pending' })
  check(
    "admin: withdrawal_request_queue lists both members' requests",
    !queue.error && sessions.every((s) => queue.data.some((r) => r.id === s.withdrawalRequestId)),
    queue.error?.message ?? `${queue.data?.length} rows`,
  )
  await admin.client.auth.signOut()
  for (const s of sessions) {
    const who = s.email.split('@')[0]
    const r = await s.client.rpc('cancel_withdrawal_request', { p_id: s.withdrawalRequestId })
    check(`${who}: cancels own request`, !r.error, r.error?.message)
  }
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

  // S15 · each member uploads one receipt into their own folder (Storage API + RLS).
  const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
  for (const s of sessions) {
    s.receipt = `${s.userId}/${randomUUID()}.png`
    const up = await s.client.storage
      .from('payment-receipts')
      .upload(s.receipt, PNG, { contentType: 'image/png' })
    check(`${s.email.split('@')[0]}: uploads a receipt to own folder`, !up.error, up.error?.message)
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
      .select('member_id, member:members!profiles_member_id_fkey(id, member_code, full_name)')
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
    // S18 · corrections are admin-only, even for the member's own contribution.
    const ownContribution = contribs.data?.[0]?.id ?? randomUUID()
    const reverse = await me.client.rpc('reverse_contribution', {
      p_contribution_id: ownContribution,
      p_reason: 'isolation probe',
    })
    check(
      `${who}: reverse_contribution refused`,
      reverse.error?.code === '42501',
      reverse.error?.code ?? 'no error',
    )
    const adjust = await me.client.rpc('adjust_contribution', {
      p_contribution_id: ownContribution,
      p_new_amount_centavos: 1,
      p_new_account_id: randomUUID(),
      p_new_txn_date: '2026-04-01',
      p_reason: 'isolation probe',
    })
    check(
      `${who}: adjust_contribution refused`,
      adjust.error?.code === '42501',
      adjust.error?.code ?? 'no error',
    )

    // S15 · payment submissions and receipt objects: own only.
    const subs = await me.client
      .from('contribution_payment_submissions')
      .select('id, member_id, status')
    check(
      `${who}: payment submissions → only own rows (and at least one seeded)`,
      !subs.error && subs.data.length > 0 && subs.data.every((r) => r.member_id === me.memberId),
      subs.error?.message ?? JSON.stringify(subs.data?.map((r) => r.member_id)),
    )
    const otherSubs = await me.client
      .from('contribution_payment_submissions')
      .select('id')
      .eq('member_id', other.memberId)
    check(
      `${who}: other member's payment submissions → 0 rows`,
      !otherSubs.error && otherSubs.data.length === 0,
      otherSubs.error?.message ?? `${otherSubs.data?.length} rows`,
    )
    const receipts = me.client.storage.from('payment-receipts')
    const ownDl = await receipts.download(me.receipt)
    check(`${who}: downloads own receipt`, !ownDl.error, ownDl.error?.message)
    const otherDl = await receipts.download(other.receipt)
    check(`${who}: other member's receipt download refused`, Boolean(otherDl.error), 'downloaded')
    const otherSigned = await receipts.createSignedUrl(other.receipt, 60)
    check(
      `${who}: no signed URL for other member's receipt`,
      Boolean(otherSigned.error) || !otherSigned.data?.signedUrl,
      'signed URL issued',
    )
    const otherList = await receipts.list(other.userId)
    check(
      `${who}: listing other member's receipt folder → 0 objects`,
      Boolean(otherList.error) || otherList.data.length === 0,
      `${otherList.data?.length} objects`,
    )
    const intoOther = await receipts.upload(`${other.userId}/${randomUUID()}.png`, PNG, {
      contentType: 'image/png',
    })
    check(`${who}: upload into other member's folder refused`, Boolean(intoOther.error), 'uploaded')
    const overwrite = await receipts.upload(other.receipt, PNG, {
      contentType: 'image/png',
      upsert: true,
    })
    check(
      `${who}: overwrite of other member's receipt refused`,
      Boolean(overwrite.error),
      'overwritten',
    )
    await receipts.remove([other.receipt, me.receipt])
    const submitOther = await me.client.rpc('submit_contribution_payment', {
      p_amount_centavos: 100,
      p_paid_on: '2026-04-01',
      p_payment_method: 'cash',
      p_receipt_path: other.receipt,
    })
    check(
      `${who}: submitting with the other member's receipt refused`,
      submitOther.error?.code === '42501',
      submitOther.error?.code ?? 'no error',
    )

    const code = await me.client.rpc('next_member_code')
    check(
      `${who}: next_member_code refused`,
      code.error?.code === '42501',
      code.error?.code ?? `returned ${JSON.stringify(code.data)}`,
    )

    // S16 · the verification queue is admin-only, even for the member's own submission.
    const own = await me.client.from('contribution_payment_submissions').select('id').limit(1)
    const ownId = own.data?.[0]?.id ?? randomUUID()
    const verify = await me.client.rpc('verify_payment_submission', {
      p_submission_id: ownId,
      p_account_id: randomUUID(),
    })
    check(
      `${who}: verify_payment_submission refused (own submission)`,
      verify.error?.code === '42501',
      verify.error?.code ?? `returned ${JSON.stringify(verify.data)}`,
    )
    const rejectSub = await me.client.rpc('reject_payment_submission', {
      p_submission_id: ownId,
      p_remarks: 'x',
    })
    check(
      `${who}: reject_payment_submission refused`,
      rejectSub.error?.code === '42501',
      rejectSub.error?.code ?? 'no error',
    )
    const pendingCount = await me.client.rpc('pending_payment_confirmations_count')
    check(
      `${who}: pending_payment_confirmations_count refused`,
      pendingCount.error?.code === '42501',
      pendingCount.error?.code ?? `returned ${JSON.stringify(pendingCount.data)}`,
    )

    // S20 · loan applications and loans: own only; the admin path is refused.
    const loans = await me.client.from('loans').select('id, member_id, status')
    check(
      `${who}: loans → only own rows (and at least one seeded)`,
      !loans.error && loans.data.length > 0 && loans.data.every((r) => r.member_id === me.memberId),
      loans.error?.message ?? JSON.stringify(loans.data?.map((r) => r.member_id)),
    )
    const loanApps = await me.client.from('loan_applications').select('id, member_id')
    check(
      `${who}: loan_applications → only own rows (and at least one seeded)`,
      !loanApps.error &&
        loanApps.data.length > 0 &&
        loanApps.data.every((r) => r.member_id === me.memberId),
      loanApps.error?.message ?? JSON.stringify(loanApps.data?.map((r) => r.member_id)),
    )
    for (const table of ['loans', 'loan_applications', 'loan_details']) {
      const r = await me.client.from(table).select('id').eq('member_id', other.memberId)
      check(
        `${who}: other member's ${table} → 0 rows`,
        !r.error && r.data.length === 0,
        r.error?.message ?? `${r.data?.length} rows`,
      )
    }
    const details = await me.client.from('loan_details').select('member_id, interest_method')
    check(
      `${who}: loan_details → only own rows, daily_outstanding`,
      !details.error &&
        details.data.length > 0 &&
        details.data.every(
          (r) => r.member_id === me.memberId && r.interest_method === 'daily_outstanding',
        ),
      details.error?.message ?? JSON.stringify(details.data),
    )
    // S22 · reminder schedule / loan state: own rows only (never another member's).
    const otherLoans = await me.client
      .from('loan_details')
      .select('id')
      .eq('member_id', other.memberId)
    for (const table of ['loan_reminder_schedule', 'loan_state']) {
      const own = await me.client.from(table).select('loan_id')
      check(
        `${who}: ${table} → only rows of own loans`,
        !own.error &&
          own.data.every((r) => loans.data.some((l) => l.id === r.loan_id)) &&
          // member.one has the seeded released loan (S22), so the check is not vacuous for them.
          (me.email !== MEMBERS[0] || own.data.length > 0),
        own.error?.message ?? JSON.stringify(own.data),
      )
      const write = await me.client.from(table).insert({ loan_id: loans.data?.[0]?.id })
      check(`${who}: ${table} insert refused`, Boolean(write.error), 'inserted')
    }
    check(
      `${who}: other member's loan ids hidden`,
      !otherLoans.error && otherLoans.data.length === 0,
    )
    const adminCreate = await me.client.rpc('admin_create_loan_application', {
      p_member_id: other.memberId,
      p_amount_centavos: 100,
      p_term_months: 1,
      p_purpose: 'isolation probe',
    })
    check(
      `${who}: admin_create_loan_application refused`,
      adminCreate.error?.code === '42501',
      adminCreate.error?.code ?? `returned ${JSON.stringify(adminCreate.data)}`,
    )
    // S21 · review RPCs are admin-only (even on the member's own loan).
    const ownLoanId = loans.data?.[0]?.id
    for (const [fn, args] of [
      ['approve_loan', { p_loan_id: ownLoanId, p_principal_centavos: 100 }],
      ['reject_loan', { p_loan_id: ownLoanId, p_remarks: 'isolation probe' }],
      ['set_admin_member_link', { p_admin_profile_id: me.userId, p_member_id: me.memberId }],
      // S22 · release is admin-only too.
      ['release_loan', { p_loan_id: ownLoanId, p_account_id: ownLoanId }],
      // S23 · recording / verifying / rejecting repayments are admin-only.
      [
        'record_loan_repayment',
        {
          p_loan_id: ownLoanId,
          p_amount_centavos: 1,
          p_paid_on: '2026-01-01',
          p_payment_method: 'cash',
          p_account_id: ownLoanId,
        },
      ],
      ['verify_loan_repayment_submission', { p_submission_id: ownLoanId }],
      ['reject_loan_repayment_submission', { p_submission_id: ownLoanId, p_remarks: 'probe' }],
      // S25 · the overdue check is admin-only.
      ['run_overdue_evaluation', {}],
      // S27 · general transactions and the income/expense summary are admin-only.
      [
        'record_general_transaction',
        {
          p_txn_type: 'receipt',
          p_category: 'fee',
          p_amount_centavos: 1,
          p_account_id: ownLoanId,
          p_txn_date: '2026-01-01',
          p_description: 'isolation probe',
        },
      ],
      ['approve_transaction', { p_transaction_id: ownLoanId }],
      ['reject_transaction', { p_transaction_id: ownLoanId, p_reason: 'probe' }],
      ['reverse_transaction', { p_transaction_id: ownLoanId, p_reason: 'probe' }],
      ['income_expense_summary', { p_from: '2026-01-01', p_to: '2026-12-31' }],
      // S28 · fund transfers are admin-only.
      [
        'record_fund_transfer',
        {
          p_from: ownLoanId,
          p_to: me.memberId,
          p_amount_centavos: 1,
          p_date: '2026-01-01',
        },
      ],
      ['approve_fund_transfer', { p_transfer_id: ownLoanId }],
      ['reject_fund_transfer', { p_transfer_id: ownLoanId, p_reason: 'probe' }],
      ['reverse_fund_transfer', { p_transfer_id: ownLoanId, p_reason: 'probe' }],
      // S29 · reconciliation is admin-only.
      [
        'record_reconciliation',
        { p_account_id: ownLoanId, p_as_of: '2026-01-01', p_counted_centavos: 0 },
      ],
      ['account_balance_as_of', { p_account_id: ownLoanId, p_as_of: '2026-01-01' }],
      // S30 · dashboard figures are admin-only.
      ['admin_dashboard_metrics', {}],
      ['admin_dashboard_series', { p_year: 2026 }],
      // S31 · profit periods are admin-only.
      ['compute_net_profit', { p_start: '2026-01-01', p_end: '2026-12-31' }],
      ['create_profit_period', { p_year: 2031 }],
      ['update_profit_period_draft', { p_period_id: ownLoanId, p_name: 'probe' }],
      ['approve_net_profit', { p_period_id: ownLoanId }],
      ['approve_reserve', { p_period_id: ownLoanId, p_mode: 'fixed', p_value: '0' }],
      [
        'request_period_adjustment',
        { p_period_id: ownLoanId, p_kind: 'reopen', p_reason: 'probe' },
      ],
      ['approve_period_adjustment', { p_adjustment_id: ownLoanId }],
      ['reject_period_adjustment', { p_adjustment_id: ownLoanId, p_reason: 'probe' }],
      ['resolve_late_posting_current_period', { p_id: ownLoanId, p_reason: 'probe' }],
      ['resolve_late_posting_restate', { p_id: ownLoanId, p_reason: 'probe' }],
      ['compute_unassigned_late_profit', {}],
      // S32 · profit-share calculation / approval are admin-only.
      ['eligible_contribution', { p_member: me.memberId, p_period: ownLoanId }],
      ['calculate_profit_shares', { p_period: ownLoanId }],
      [
        'set_profit_share_override',
        { p_run: ownLoanId, p_member: me.memberId, p_action: 'include', p_reason: 'probe' },
      ],
      ['approve_profit_share_run', { p_run: ownLoanId }],
      // S33 · posting, summary, reversal and withdrawn approvals are admin-only.
      ['post_profit_share_distribution', { p_run_id: ownLoanId, p_confirm_code: 'PP-2026' }],
      ['profit_share_posting_summary', { p_run_id: ownLoanId }],
      ['reverse_profit_share_credit', { p_credit_id: ownLoanId, p_reason: 'probe' }],
      ['supersede_approved_profit_share_run', { p_run_id: ownLoanId, p_reason: 'probe' }],
    ]) {
      const r = await me.client.rpc(fn, args)
      check(`${who}: ${fn} refused`, r.error?.code === '42501', r.error?.code ?? 'succeeded')
    }
    // S27 · general transactions are admin-only: a member sees none.
    const general = await me.client.from('general_transactions').select('id')
    check(
      `${who}: general_transactions → 0 rows`,
      !general.error && general.data.length === 0,
      general.error?.message ?? `${general.data?.length} rows`,
    )
    // S28 · fund transfers are admin-only: a member sees none and cannot write.
    for (const view of ['fund_transfers', 'fund_transfer_details']) {
      const r = await me.client.from(view).select('id')
      check(
        `${who}: ${view} → 0 rows`,
        !r.error && r.data.length === 0,
        r.error?.message ?? `${r.data?.length} rows`,
      )
    }
    const tfWrite = await me.client.from('fund_transfers').insert({ amount_centavos: 1 })
    check(`${who}: fund_transfers insert refused`, Boolean(tfWrite.error), 'inserted')
    // S29 · reconciliations are admin-only: a member sees none and cannot write.
    for (const view of ['account_reconciliations', 'latest_reconciliations']) {
      const r = await me.client.from(view).select('*')
      check(
        `${who}: ${view} → 0 rows`,
        !r.error && r.data.length === 0,
        r.error?.message ?? `${r.data?.length} rows`,
      )
    }
    const rcWrite = await me.client
      .from('account_reconciliations')
      .insert({ counted_balance_centavos: 0 })
    check(`${who}: account_reconciliations insert refused`, Boolean(rcWrite.error), 'inserted')
    // S31 · profit periods and adjustments are admin-only: a member sees none and cannot write.
    for (const table of [
      'profit_sharing_periods',
      'profit_period_adjustments',
      'late_posted_transactions',
      'late_posted_transaction_details',
    ]) {
      const r = await me.client.from(table).select('id')
      check(
        `${who}: ${table} → 0 rows`,
        !r.error && r.data.length === 0,
        r.error?.message ?? `${r.data?.length} rows`,
      )
    }
    const ppWrite = await me.client.from('profit_sharing_periods').insert({ name: 'probe' })
    check(`${who}: profit_sharing_periods insert refused`, Boolean(ppWrite.error), 'inserted')
    // S32 · profit-share runs and lines are admin-only (a member's own line arrives in S33).
    for (const [table, col] of [
      ['profit_share_runs', 'id'],
      ['profit_share_lines', 'member_id'],
    ]) {
      const r = await me.client.from(table).select(col)
      check(
        `${who}: ${table} → 0 rows`,
        !r.error && r.data.length === 0,
        r.error?.message ?? `${r.data?.length} rows`,
      )
      const w = await me.client.from(table).insert({ notes: 'probe' })
      check(`${who}: ${table} insert refused`, Boolean(w.error), 'inserted')
    }
    // S33 · Profit-Sharing Credits: own rows only (table and RPC), no API writes.
    const ownCredits = await me.client.from('profit_share_credits').select('id, member_id')
    check(
      `${who}: profit_share_credits → only own rows`,
      !ownCredits.error && ownCredits.data.every((r) => r.member_id === me.memberId),
      ownCredits.error?.message ?? JSON.stringify(ownCredits.data),
    )
    const myCredits = await me.client.rpc('my_profit_share_credits')
    check(
      `${who}: my_profit_share_credits → only own credits`,
      !myCredits.error &&
        myCredits.data.every((r) => (ownCredits.data ?? []).some((o) => o.id === r.credit_id)),
      myCredits.error?.message ?? JSON.stringify(myCredits.data),
    )
    const creditWrite = await me.client
      .from('profit_share_credits')
      .insert({ credit_code: 'PSC-999999', amount_centavos: 1 })
    check(`${who}: profit_share_credits insert refused`, Boolean(creditWrite.error), 'inserted')
    const ownAllocs = await me.client.from('withdrawal_allocations').select('member_id')
    check(
      `${who}: withdrawal_allocations → only own rows`,
      !ownAllocs.error && ownAllocs.data.every((r) => r.member_id === me.memberId),
      ownAllocs.error?.message ?? JSON.stringify(ownAllocs.data),
    )
    const allocWrite = await me.client
      .from('withdrawal_allocations')
      .insert({ contribution_id: me.memberId, amount_centavos: 1 })
    check(`${who}: withdrawal_allocations insert refused`, Boolean(allocWrite.error), 'inserted')
    // S33b · D27 schedules: own rows only (seeded members have allocated contributions), no API
    // writes, read RPCs refuse another member, admin-only RPCs refused.
    for (const table of [
      'contribution_schedule_items',
      'contribution_schedule_allocations',
      'member_contribution_plans',
      'contribution_schedule_item_details',
      'contribution_allocation_summary',
    ]) {
      const own = await me.client.from(table).select('member_id')
      check(
        `${who}: ${table} → only own rows`,
        !own.error &&
          own.data.every((r) => r.member_id === me.memberId) &&
          (table === 'member_contribution_plans' || own.data.length > 0),
        own.error?.message ?? JSON.stringify(own.data?.map((r) => r.member_id)),
      )
    }
    for (const table of [
      'contribution_schedule_items',
      'contribution_schedule_allocations',
      'member_contribution_plans',
    ]) {
      const write = await me.client.from(table).insert({ member_id: me.memberId })
      check(`${who}: ${table} insert refused`, Boolean(write.error), 'inserted')
    }
    const ownSchedule = await me.client.rpc('member_contribution_schedule', {})
    check(
      `${who}: member_contribution_schedule (self) → own items`,
      !ownSchedule.error &&
        ownSchedule.data.length > 0 &&
        ownSchedule.data.every((r) => r.member_id === me.memberId),
      ownSchedule.error?.message,
    )
    // S37b · reminders (D29/D30): own rows only — the same source as the daily reminder job.
    const ownReminders = await me.client.rpc('my_reminders')
    check(
      `${who}: my_reminders → only own rows`,
      !ownReminders.error &&
        ownReminders.data.every((r) => r.member_id === me.memberId) &&
        // member.one has unpaid schedule items and an open loan, so the check is not vacuous.
        (me.email !== MEMBERS[0] || ownReminders.data.length > 0),
      ownReminders.error?.message ?? JSON.stringify(ownReminders.data?.map((r) => r.member_id)),
    )
    for (const [fn, args] of [
      ['run_daily_reminders', {}],
      ['reminder_items', { p_today: '2026-01-01' }],
    ]) {
      const r = await me.client.rpc(fn, args)
      check(`${who}: ${fn} not callable via REST`, Boolean(r.error), JSON.stringify(r.data))
    }
    // D35(1): reactivation history is internal (no API privileges at all).
    const reactivations = await me.client.from('member_reactivations').select('id')
    check(
      `${who}: member_reactivations not readable via REST`,
      Boolean(reactivations.error),
      JSON.stringify(reactivations.data),
    )
    for (const [fn, args] of [
      ['member_contribution_schedule', { p_member: other.memberId }],
      [
        'preview_contribution_allocation',
        { p_member: other.memberId, p_amount_centavos: 50000, p_receipt_date: '2026-03-01' },
      ],
      ['contribution_overdue_counts', {}],
      ['member_reminders', { p_member_id: other.memberId }],
      ['ensure_contribution_schedule', { p_member: me.memberId, p_through: '2027-12-31' }],
      [
        'create_member_contribution_plan',
        {
          p_member_id: me.memberId,
          p_amount_centavos: 100,
          p_due_days: [1],
          p_effective_from: '2030-01-01',
          p_reason: 'probe',
        },
      ],
    ]) {
      const r = await me.client.rpc(fn, args)
      check(`${who}: ${fn} refused`, r.error?.code === '42501', r.error?.code ?? 'succeeded')
    }
    // S23 · repayments, allocations and repayment submissions: own rows only, no API writes.
    for (const table of ['loan_repayments', 'loan_repayment_submissions']) {
      const own = await me.client.from(table).select('id, member_id, loan_id')
      check(
        `${who}: ${table} → only own rows`,
        !own.error &&
          own.data.every((r) => r.member_id === me.memberId) &&
          // member.one has the seeded repayment and submission, so the check is not vacuous.
          (me.email !== MEMBERS[0] || own.data.length > 0),
        own.error?.message ?? JSON.stringify(own.data?.map((r) => r.member_id)),
      )
      const write = await me.client.from(table).insert({ loan_id: ownLoanId })
      check(`${who}: ${table} insert refused`, Boolean(write.error), 'inserted')
    }
    const allocs = await me.client.from('repayment_allocations').select('repayment_id, loan_id')
    check(
      `${who}: repayment_allocations → only rows of own loans`,
      !allocs.error &&
        allocs.data.every((r) => loans.data.some((l) => l.id === r.loan_id)) &&
        (me.email !== MEMBERS[0] || allocs.data.length > 0),
      allocs.error?.message ?? JSON.stringify(allocs.data),
    )
    // The portal list query (same FK-hinted embeds as the admin queue) works for a member.
    const portalSubs = await me.client
      .from('loan_repayment_submissions')
      .select(
        'id, member_id, loan:loans!loan_repayment_submissions_loan_id_fkey(loan_code), ' +
          'member:members!loan_repayment_submissions_member_id_fkey(member_code), ' +
          'hint:financial_accounts!loan_repayment_submissions_account_hint_fkey(name)',
      )
    check(
      `${who}: own repayment confirmations load with their loan code`,
      !portalSubs.error &&
        portalSubs.data.every((r) => r.member_id === me.memberId && r.loan?.loan_code),
      portalSubs.error?.message ?? JSON.stringify(portalSubs.data?.[0]),
    )
    const otherRepay = await me.client
      .from('loan_repayments')
      .select('id')
      .eq('member_id', other.memberId)
    check(
      `${who}: other member's repayments hidden`,
      !otherRepay.error && otherRepay.data.length === 0,
      otherRepay.error?.message ?? `${otherRepay.data?.length} rows`,
    )
  }

  // S24 · balances / statement views: own rows only; quotes only of own loans.
  for (const [i, me] of sessions.entries()) {
    const other = sessions[1 - i]
    const who = me.email.split('@')[0]
    me.balances = await me.client
      .from('loan_balances')
      .select('loan_id, member_id, principal_outstanding_centavos::text')
    check(
      `${who}: loan_balances → only own loans`,
      !me.balances.error &&
        me.balances.data.every((r) => r.member_id === me.memberId) &&
        // member.one has the seeded released loan, so the check is not vacuous for them.
        (me.email !== MEMBERS[0] || me.balances.data.length > 0),
      me.balances.error?.message ?? JSON.stringify(me.balances.data),
    )
    const statement = await me.client.from('loan_statement').select('repayment_id, member_id')
    check(
      `${who}: loan_statement → only own rows`,
      !statement.error &&
        statement.data.every((r) => r.member_id === me.memberId) &&
        (me.email !== MEMBERS[0] || statement.data.length > 0),
      statement.error?.message ?? JSON.stringify(statement.data),
    )
    const otherBalances = await me.client
      .from('loan_balances')
      .select('loan_id')
      .eq('member_id', other.memberId)
    check(
      `${who}: other member's balances hidden`,
      !otherBalances.error && otherBalances.data.length === 0,
      otherBalances.error?.message ?? `${otherBalances.data?.length} rows`,
    )
    const write = await me.client.from('loan_balances').insert({ loan_id: me.memberId })
    check(`${who}: loan_balances insert refused`, Boolean(write.error), 'inserted')
  }
  // S25 · overdue evaluations: own rows only, no API writes; internal evaluation not callable.
  for (const [i, me] of sessions.entries()) {
    const other = sessions[1 - i]
    const who = me.email.split('@')[0]
    const own = await me.client.from('loan_overdue_evaluations').select('loan_id, member_id')
    check(
      `${who}: loan_overdue_evaluations → only own rows`,
      !own.error &&
        own.data.every((r) => r.member_id === me.memberId) &&
        // the seeded repayment re-evaluated member.one's loan, so this is not vacuous for them.
        (me.email !== MEMBERS[0] || own.data.length > 0),
      own.error?.message ?? JSON.stringify(own.data),
    )
    const foreign = await me.client
      .from('loan_overdue_evaluations')
      .select('id')
      .eq('member_id', other.memberId)
    check(
      `${who}: other member's overdue evaluations hidden`,
      !foreign.error && foreign.data.length === 0,
      foreign.error?.message ?? `${foreign.data?.length} rows`,
    )
    const write = await me.client
      .from('loan_overdue_evaluations')
      .insert({ loan_id: me.memberId, member_id: me.memberId })
    check(`${who}: loan_overdue_evaluations insert refused`, Boolean(write.error), 'inserted')
    const evaluate = await me.client.rpc('evaluate_loan_overdue', { p_loan_id: me.memberId })
    check(`${who}: evaluate_loan_overdue refused`, Boolean(evaluate.error), 'succeeded')
  }
  const ownLoan = sessions[0].balances.data?.[0]?.loan_id
  const ownQuote = await sessions[0].client
    .rpc('loan_quote', { p_loan_id: ownLoan })
    .select('payoff_centavos::text')
  check(
    'member.one: quotes own released loan',
    !ownQuote.error && ownQuote.data?.length === 1,
    ownQuote.error?.message ?? JSON.stringify(ownQuote.data),
  )
  const foreignQuote = await sessions[1].client.rpc('loan_quote', { p_loan_id: ownLoan })
  check(
    "member.two: cannot quote member.one's loan",
    foreignQuote.error?.code === '42501',
    foreignQuote.error?.code ?? `returned ${JSON.stringify(foreignQuote.data)}`,
  )

  check(
    'the two members have distinct member ids',
    Boolean(sessions[0].memberId) && sessions[0].memberId !== sessions[1].memberId,
  )

  await withdrawalRequestIsolation(sessions)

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
  const adminSubs = await admin.client
    .from('contribution_payment_submissions')
    .select('member_id')
    .in(
      'member_id',
      sessions.map((s) => s.memberId),
    )
  check(
    'admin: reads the seeded payment submissions of both members',
    !adminSubs.error &&
      sessions.every((s) => adminSubs.data.some((r) => r.member_id === s.memberId)),
    adminSubs.error?.message ?? `${adminSubs.data?.length} rows`,
  )
  for (const s of sessions) {
    const dl = await admin.client.storage.from('payment-receipts').download(s.receipt)
    check(
      `admin: reads ${s.email.split('@')[0]}'s receipt (still present after delete attempts)`,
      !dl.error,
      dl.error?.message,
    )
  }
  // S16 · the admin queue query (members + hinted fund location embedded) and the live count.
  const queue = await admin.client
    .from('contribution_payment_submissions')
    .select(
      'id, status, amount_centavos::text, member:members(member_code, full_name), hint:financial_accounts(name)',
    )
  const pendingRows = (queue.data ?? []).filter((r) => r.status === 'pending').length
  check(
    'admin: verification queue embeds member and fund-location names',
    !queue.error && queue.data.length > 0 && queue.data.every((r) => r.member?.member_code),
    queue.error?.message ?? JSON.stringify(queue.data?.[0]),
  )
  const adminCount = await admin.client.rpc('pending_payment_confirmations_count')
  check(
    'admin: pending_payment_confirmations_count equals the pending rows',
    !adminCount.error && adminCount.data === pendingRows,
    adminCount.error?.message ?? `${adminCount.data} vs ${pendingRows}`,
  )
  // S20 · the admin reads every member's loans (so the member checks are not vacuous).
  const adminLoans = await admin.client
    .from('loan_details')
    .select('member_id')
    .in(
      'member_id',
      sessions.map((s) => s.memberId),
    )
  check(
    'admin: reads the seeded loans of both members',
    !adminLoans.error &&
      sessions.every((s) => adminLoans.data.some((r) => r.member_id === s.memberId)),
    adminLoans.error?.message ?? `${adminLoans.data?.length} rows`,
  )
  // S23 · the admin queue query (FK-hinted embeds) reads both members' repayment confirmations.
  const repayQueue = await admin.client
    .from('loan_repayment_submissions')
    .select(
      'id, status, amount_centavos::text, ' +
        'loan:loans!loan_repayment_submissions_loan_id_fkey(loan_code), ' +
        'member:members!loan_repayment_submissions_member_id_fkey(member_code, full_name), ' +
        'hint:financial_accounts!loan_repayment_submissions_account_hint_fkey(name)',
    )
  check(
    'admin: loan repayment queue embeds loan, member and fund-location names',
    !repayQueue.error &&
      repayQueue.data.length > 0 &&
      repayQueue.data.every((r) => r.loan?.loan_code && r.member?.member_code),
    repayQueue.error?.message ?? JSON.stringify(repayQueue.data?.[0]),
  )
  const adminRepayments = await admin.client
    .from('loan_repayments')
    .select(
      'id, amount_centavos::text, allocation:repayment_allocations(interest_paid_centavos::text, principal_paid_centavos::text)',
    )
  check(
    'admin: reads repayments with their allocations',
    !adminRepayments.error &&
      adminRepayments.data.length > 0 &&
      adminRepayments.data.every((r) => r.allocation),
    adminRepayments.error?.message ?? JSON.stringify(adminRepayments.data?.[0]),
  )
  // S27 · the admin reads the seeded general transactions and the income/expense summary.
  const adminGeneral = await admin.client
    .from('general_transactions')
    .select('id, txn_type, amount_centavos::text, account_name')
  check(
    'admin: reads the seeded general transactions with fund-location names',
    !adminGeneral.error &&
      adminGeneral.data.length > 0 &&
      adminGeneral.data.every((r) => r.account_name),
    adminGeneral.error?.message ?? `${adminGeneral.data?.length} rows`,
  )
  const adminSummary = await admin.client.rpc('income_expense_summary', {
    p_from: '2026-01-01',
    p_to: '2026-12-31',
  })
  check(
    'admin: income_expense_summary returns one row per category',
    !adminSummary.error && adminSummary.data.length === 6,
    adminSummary.error?.message ?? JSON.stringify(adminSummary.data),
  )
  // S30 · the admin reads the dashboard figures (money as exact integer text).
  const adminMetrics = await admin.client.rpc('admin_dashboard_metrics')
  check(
    'admin: admin_dashboard_metrics returns one row with integer-text money',
    !adminMetrics.error &&
      adminMetrics.data.length === 1 &&
      /^-?\d+$/.test(adminMetrics.data[0].available_funds_centavos) &&
      adminMetrics.data[0].total_members > 0,
    adminMetrics.error?.message ?? JSON.stringify(adminMetrics.data),
  )
  const adminSeries = await admin.client.rpc('admin_dashboard_series', { p_year: 2026 })
  check(
    'admin: admin_dashboard_series returns 12 months',
    !adminSeries.error && adminSeries.data?.monthly?.length === 12,
    adminSeries.error?.message ?? JSON.stringify(adminSeries.data),
  )
  // S31 · the admin reads the D6 net-profit breakdown (exact integer text) and the periods.
  const adminProfit = await admin.client
    .rpc('compute_net_profit', { p_start: '2026-01-01', p_end: '2026-12-31' })
    .select('category, kind, amount_centavos::text')
  check(
    'admin: compute_net_profit returns 7 categories + the net_profit total as integer text',
    !adminProfit.error &&
      adminProfit.data.length === 8 &&
      adminProfit.data.every((r) => /^-?\d+$/.test(r.amount_centavos)) &&
      adminProfit.data[7].category === 'net_profit',
    adminProfit.error?.message ?? JSON.stringify(adminProfit.data),
  )
  const adminPeriods = await admin.client.from('profit_sharing_periods').select('id')
  check(
    'admin: profit_sharing_periods is readable',
    !adminPeriods.error,
    adminPeriods.error?.message ?? '',
  )
  // S32 · the admin can read profit-share runs and lines.
  for (const [table, col] of [
    ['profit_share_runs', 'id'],
    ['profit_share_lines', 'member_id'],
  ]) {
    const r = await admin.client.from(table).select(col)
    check(`admin: ${table} is readable`, !r.error, r.error?.message ?? '')
  }
  // S33 · the admin can read the Profit-Sharing Credits.
  const adminCredits = await admin.client.from('profit_share_credits').select('id')
  check(
    'admin: profit_share_credits is readable',
    !adminCredits.error,
    adminCredits.error?.message ?? '',
  )
  // S28 · the admin reads the seeded fund transfers with both fund-location names.
  const adminTransfers = await admin.client
    .from('fund_transfer_details')
    .select('id, transfer_code, amount_centavos::text, from_account_name, to_account_name')
  check(
    'admin: reads the seeded fund transfers with fund-location names',
    !adminTransfers.error &&
      adminTransfers.data.length > 0 &&
      adminTransfers.data.every((r) => r.from_account_name && r.to_account_name),
    adminTransfers.error?.message ?? `${adminTransfers.data?.length} rows`,
  )
  // S29 · the admin reads the seeded reconciliations and the per-account latest view.
  const adminRecons = await admin.client
    .from('account_reconciliations')
    .select('id, recon_code, variance_centavos::text, status')
  check(
    'admin: reads the seeded reconciliations',
    !adminRecons.error && adminRecons.data.length >= 2,
    adminRecons.error?.message ?? `${adminRecons.data?.length} rows`,
  )
  const adminLatest = await admin.client
    .from('latest_reconciliations')
    .select('account_id, recon_code, changed_since_reconciliation')
  check(
    'admin: latest_reconciliations lists every fund location',
    !adminLatest.error && adminLatest.data.some((r) => r.recon_code !== null),
    adminLatest.error?.message ?? JSON.stringify(adminLatest.data),
  )
  // S33a · D26 test-only clock: the API can neither set app.manila_today_override (no
  // set_config RPC) nor reach the gate function; manila_today() is the real Manila date.
  const setCfg = await admin.client.rpc('set_config', {
    setting_name: 'app.manila_today_override',
    new_value: '2031-01-01',
    is_local: false,
  })
  check('admin: set_config is not callable through the API', Boolean(setCfg.error), 'called')
  const gate = await admin.client.rpc('manila_today_for', { p_session_user: 'postgres' })
  check('admin: manila_today_for is not callable through the API', Boolean(gate.error), 'called')
  const manilaToday = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  const apiToday = await admin.client.rpc('manila_today')
  check(
    'admin: manila_today() over the API is the real Manila date (override never applies)',
    !apiToday.error && apiToday.data === manilaToday,
    apiToday.error?.message ?? `${apiToday.data} vs ${manilaToday}`,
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
    'contribution_payment_submissions',
    'loan_applications',
    'loans',
    'loan_details',
    'loan_reminder_schedule',
    'loan_state',
    'loan_repayments',
    'repayment_allocations',
    'loan_repayment_submissions',
    'loan_balances',
    'loan_statement',
    'loan_overdue_evaluations',
    'general_transactions',
    'fund_transfers',
    'fund_transfer_details',
    'account_reconciliations',
    'latest_reconciliations',
    'profit_sharing_periods',
    'profit_period_adjustments',
    'late_posted_transactions',
    'late_posted_transaction_details',
    'profit_share_runs',
    'profit_share_lines',
    'profit_share_credits',
    'withdrawal_allocations',
    'contribution_schedule_items',
    'contribution_schedule_allocations',
    'member_contribution_plans',
    'withdrawal_requests',
  ]) {
    const r = await anon.from(table).select('*')
    check(
      `anon: ${table} not readable`,
      Boolean(r.error) || r.data.length === 0,
      `${r.data?.length} rows`,
    )
  }

  const anonQuote = await anon.rpc('loan_quote', { p_loan_id: ownLoan })
  check('anon: cannot call loan_quote', Boolean(anonQuote.error), JSON.stringify(anonQuote.data))
  const anonRun = await anon.rpc('run_overdue_evaluation')
  check('anon: cannot run the overdue check', Boolean(anonRun.error), JSON.stringify(anonRun.data))
  const anonSummary = await anon.rpc('income_expense_summary', {
    p_from: '2026-01-01',
    p_to: '2026-12-31',
  })
  check(
    'anon: cannot call income_expense_summary',
    Boolean(anonSummary.error),
    JSON.stringify(anonSummary.data),
  )

  for (const [fn, args] of [
    ['admin_dashboard_metrics', {}],
    ['admin_dashboard_series', { p_year: 2026 }],
    ['compute_net_profit', { p_start: '2026-01-01', p_end: '2026-12-31' }],
    ['create_profit_period', { p_year: 2031 }],
    ['approve_net_profit', { p_period_id: ownLoan }],
    ['eligible_contribution', { p_member: ownLoan, p_period: ownLoan }],
    ['calculate_profit_shares', { p_period: ownLoan }],
    ['approve_profit_share_run', { p_run: ownLoan }],
    ['post_profit_share_distribution', { p_run_id: ownLoan, p_confirm_code: 'PP-2026' }],
    ['profit_share_posting_summary', { p_run_id: ownLoan }],
    ['reverse_profit_share_credit', { p_credit_id: ownLoan, p_reason: 'probe' }],
    ['supersede_approved_profit_share_run', { p_run_id: ownLoan, p_reason: 'probe' }],
    ['my_profit_share_credits', {}],
    ['member_contribution_schedule', {}],
    ['preview_contribution_allocation', { p_amount_centavos: 100, p_receipt_date: '2026-01-01' }],
    ['contribution_overdue_counts', {}],
    ['my_reminders', {}],
    ['member_reminders', { p_member_id: ownLoan }],
    ['run_daily_reminders', {}],
    ['submit_withdrawal_request', { p_amount_centavos: 100 }],
    ['withdrawal_request_queue', {}],
    ['approve_withdrawal_request', { p_id: ownLoan, p_approved_amount_centavos: 100 }],
  ]) {
    const r = await anon.rpc(fn, args)
    check(`anon: cannot call ${fn}`, Boolean(r.error), JSON.stringify(r.data))
  }

  const anonTransfer = await anon.rpc('record_fund_transfer', {
    p_from: ownLoan,
    p_to: ownLoan,
    p_amount_centavos: 1,
    p_date: '2026-01-01',
  })
  check(
    'anon: cannot call record_fund_transfer',
    Boolean(anonTransfer.error),
    JSON.stringify(anonTransfer.data),
  )

  const anonRecon = await anon.rpc('record_reconciliation', {
    p_account_id: ownLoan,
    p_as_of: '2026-01-01',
    p_counted_centavos: 0,
  })
  check(
    'anon: cannot call record_reconciliation',
    Boolean(anonRecon.error),
    JSON.stringify(anonRecon.data),
  )

  const anonList = await anon.storage.from('payment-receipts').list(sessions[0].userId)
  check(
    'anon: cannot list receipt objects',
    Boolean(anonList.error) || anonList.data.length === 0,
    `${anonList.data?.length} objects`,
  )
  const anonDl = await anon.storage.from('payment-receipts').download(sessions[0].receipt)
  check('anon: cannot download a receipt', Boolean(anonDl.error), 'downloaded')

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
