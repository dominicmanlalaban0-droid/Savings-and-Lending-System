#!/usr/bin/env node
// S32-FIX · Live REST admin-flow check against the LOCAL Supabase stack.
//
// pgTAP runs as the table owner, so it cannot see privilege bugs that only appear when a
// commit-time (deferred) trigger fires as the API role `authenticated`. This script signs in
// the seeded admin with the public anon key (never the service-role key) and drives the real
// money flows through PostgREST, so every RPC's transaction commits as the API role:
//   profit sharing: create period → approve net profit (override) → approve reserve →
//   calculate → approve → post distribution (confirm code) → verify credits;
//   contribution, withdrawal, contribution reversal, loan apply → approve → release → repay,
//   fund transfer, reconciliation.
// It also checks a member JWT is still refused (42501) by the admin-only RPCs, and (S37a) that
// the D29 notifications of these flows reach the right admin / member inboxes through RLS, that
// only the read RPCs can write, and that a GoTrue password change raises an account notice.
// S37c: member withdrawal request → admin asks for information → member responds → admin
// approves a lower amount → a release above the approved amount is refused (D32) → release of
// the approved amount posts one savings withdrawal; notifications reach admin and member.
// Exits non-zero on any failure.
//
// Re-runnable: each run picks a fresh two-day profit period after every existing one and uses
// unique reference numbers; `npm run db:reset` clears everything.
//
// Usage: npm run test:api-flows   (needs `npm run db:start` and `npm run db:reset`)
// The URL and anon key come from `npx supabase status -o env`; override with
// SUPABASE_URL / SUPABASE_ANON_KEY if needed.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

const PASSWORD = 'password123'
const ADMIN = 'admin@example.test'
const MEMBER = 'member.two@example.test'
const CASH = '00000000-0000-4000-8000-0000000fa001'
const BANK = '00000000-0000-4000-8000-0000000fa002'
const MEMBER_ONE = '00000000-0000-4000-8000-0000000c0001'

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
  return client
}

const errText = (e) => (e ? `${e.code ?? ''} ${e.message}`.trim() : '')

// Calls an RPC, records ok/FAIL, and returns its data (undefined on error).
async function step(client, label, fn, args) {
  const { data, error } = await client.rpc(fn, args)
  check(`${label} via ${fn}()`, !error, errText(error))
  return error ? undefined : data
}

async function selectOne(client, label, table, columns, column, value) {
  const { data, error } = await client.from(table).select(columns).eq(column, value)
  check(`${label}: ${table} row readable`, !error && data?.length === 1, errText(error))
  return data?.[0]
}

const isoDate = (d) => d.toISOString().slice(0, 10)
const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return isoDate(d)
}
const manilaToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date())

async function profitSharing(admin) {
  console.log('# profit sharing')
  const { data: periods, error } = await admin
    .from('profit_sharing_periods')
    .select('period_end')
    .order('period_end', { ascending: false })
    .limit(1)
  check('existing periods readable', !error, errText(error))
  // A two-day period after every existing one (and before today).
  const day = periods?.length ? addDays(periods[0].period_end, 1) : '2026-06-01'
  const end = addDays(day, 1)
  if (end >= manilaToday()) {
    check('room for a fresh past period (run `npm run db:reset`)', false, day)
    return
  }
  const code = `PP-${day.slice(0, 4)}-${randomUUID().slice(0, 8).toUpperCase()}`
  const periodId = await step(admin, 'create profit period', 'create_profit_period', {
    p_period_start: day,
    p_period_end: end,
    p_cutoff_date: end,
    p_name: `API flow ${day}`,
    p_period_code: code,
  })
  if (!periodId) return
  const period = await selectOne(
    admin,
    'created period',
    'profit_sharing_periods',
    'id, period_code, status',
    'id',
    periodId,
  )
  const confirmCode = period?.period_code ?? code

  if (
    (await step(admin, 'approve net profit (override)', 'approve_net_profit', {
      p_period_id: periodId,
      p_override_centavos: 1000001,
      p_reason: 'API flow check (override)',
    })) === undefined
  )
    return
  if (
    (await step(admin, 'approve reserve', 'approve_reserve', {
      p_period_id: periodId,
      p_mode: 'percent',
      p_value: '10',
    })) === undefined
  )
    return
  const runId = await step(admin, 'calculate profit shares', 'calculate_profit_shares', {
    p_period: periodId,
    p_notes: 'API flow check',
  })
  if (!runId) return
  const run = await selectOne(
    admin,
    'calculated run',
    'profit_share_runs',
    'id, status, distributable_centavos',
    'id',
    runId,
  )
  check('run is preliminary', run?.status === 'preliminary', run?.status)
  const { data: lines, error: linesErr } = await admin
    .from('profit_share_lines')
    .select('member_id, final_share_centavos')
    .eq('run_id', runId)
  check('run lines readable', !linesErr && (lines?.length ?? 0) > 0, errText(linesErr))

  if (
    (await step(admin, 'approve profit-share run', 'approve_profit_share_run', {
      p_run: runId,
    })) === undefined
  )
    return
  const wrong = await admin.rpc('post_profit_share_distribution', {
    p_run_id: runId,
    p_confirm_code: `${confirmCode}-WRONG`,
  })
  check('posting refuses a wrong confirm code', !!wrong.error, 'posted without the code')
  const posted = await step(admin, 'post distribution', 'post_profit_share_distribution', {
    p_run_id: runId,
    p_confirm_code: confirmCode,
  })
  const result = posted?.[0]
  check('posting result is posted', result?.status === 'posted', JSON.stringify(result))

  const { data: credits, error: credErr } = await admin
    .from('profit_share_credits')
    .select('member_id, amount_centavos, reverses_credit_id')
    .eq('run_id', runId)
  check('credits readable', !credErr, errText(credErr))
  const expected = (lines ?? []).filter((l) => BigInt(l.final_share_centavos) > 0n)
  check(
    'one credit per line with a share > 0',
    credits?.length === expected.length && expected.length > 0,
    `${credits?.length} credits / ${expected.length} lines`,
  )
  const total = (credits ?? []).reduce((s, c) => s + BigInt(c.amount_centavos), 0n)
  check(
    'Σ credits = distributable',
    run !== undefined && total === BigInt(run.distributable_centavos),
    `${total} vs ${run?.distributable_centavos}`,
  )
  check(
    'each credit equals its line share',
    expected.every((l) =>
      credits?.some(
        (c) =>
          c.member_id === l.member_id &&
          BigInt(c.amount_centavos) === BigInt(l.final_share_centavos),
      ),
    ),
  )
  const again = await step(admin, 'second post is idempotent', 'post_profit_share_distribution', {
    p_run_id: runId,
    p_confirm_code: confirmCode,
  })
  check('second post reports already_posted', again?.[0]?.already_posted === true)
  return runId
}

async function contributions(admin, today, tag) {
  console.log('# contributions')
  const contributionId = await step(admin, 'record contribution', 'record_contribution', {
    p_member_id: MEMBER_ONE,
    p_txn_date: today,
    p_amount_centavos: 250000,
    p_payment_method: 'cash',
    p_account_id: CASH,
    p_reference_no: `API-C-${tag}`,
    p_remarks: 'API flow check',
  })
  await step(admin, 'record withdrawal', 'record_contribution', {
    p_member_id: MEMBER_ONE,
    p_txn_date: today,
    p_amount_centavos: 10000,
    p_payment_method: 'cash',
    p_account_id: CASH,
    p_reference_no: `API-W-${tag}`,
    p_remarks: 'API flow check',
    p_kind: 'withdrawal',
  })
  const reversible = await step(admin, 'record contribution to reverse', 'record_contribution', {
    p_member_id: MEMBER_ONE,
    p_txn_date: today,
    p_amount_centavos: 5000,
    p_payment_method: 'cash',
    p_account_id: CASH,
    p_reference_no: `API-R-${tag}`,
    p_remarks: 'API flow check',
  })
  if (reversible) {
    await step(admin, 'reverse contribution', 'reverse_contribution', {
      p_contribution_id: reversible,
      p_reason: 'API flow check reversal',
    })
  }
  return { contributionId, reversedId: reversible }
}

async function loans(admin, member, today, tag) {
  console.log('# loans')
  // submit_loan_application returns the new loan's id.
  const loanId = await step(member, 'member applies for a loan', 'submit_loan_application', {
    p_amount_centavos: 100000,
    p_term_months: 3,
    p_purpose: `API flow check ${tag}`,
  })
  if (!loanId) return
  const applied = await selectOne(admin, 'applied loan', 'loans', 'id, status', 'id', loanId)
  check('new loan is pending', applied?.status === 'pending', applied?.status)
  if (
    (await step(admin, 'approve loan', 'approve_loan', {
      p_loan_id: loanId,
      p_principal_centavos: 100000,
      p_remarks: 'API flow check',
    })) === undefined
  )
    return
  if (
    (await step(admin, 'release loan', 'release_loan', {
      p_loan_id: loanId,
      p_account_id: CASH,
      p_release_date: today,
      p_reference_no: `API-L-${tag}`,
    })) === undefined
  )
    return
  const repaymentId = await step(admin, 'record loan repayment', 'record_loan_repayment', {
    p_loan_id: loanId,
    p_amount_centavos: 20000,
    p_paid_on: today,
    p_payment_method: 'cash',
    p_account_id: CASH,
    p_reference_no: `API-P-${tag}`,
  })
  const loan = await selectOne(admin, 'repaid loan', 'loans', 'id, status', 'id', loanId)
  check('loan is partially paid', loan?.status === 'partially_paid', loan?.status)
  return { loanId, repaymentId }
}

async function treasury(admin, today, tag) {
  console.log('# treasury')
  await step(admin, 'fund transfer', 'record_fund_transfer', {
    p_from: CASH,
    p_to: BANK,
    p_amount_centavos: 3000,
    p_date: today,
    p_reference_no: `API-T-${tag}`,
    p_description: 'API flow check',
    p_approve: true,
  })
  await step(admin, 'reconciliation', 'record_reconciliation', {
    p_account_id: BANK,
    p_as_of: today,
    p_counted_centavos: 123456,
    p_notes: `API flow check ${tag}`,
  })
}

// S37a · D29 notifications, read back through PostgREST with each user's own JWT (RLS).
async function notificationRows(client, eventKey) {
  const { data, error } = await client
    .from('notifications')
    .select(
      'id, audience, category, severity, event_key, link_path, entity_ref, status_label, read_at',
    )
    .eq('event_key', eventKey)
  if (error) return { rows: [], error }
  return { rows: data ?? [], error: null }
}

async function expectNotification(client, who, eventKey, expected) {
  const { rows, error } = await notificationRows(client, eventKey)
  const row = rows[0]
  const ok =
    !error &&
    rows.length === 1 &&
    Object.entries(expected).every(([k, v]) =>
      v instanceof RegExp ? v.test(row[k]) : row[k] === v,
    )
  check(
    `${who} has exactly one "${eventKey.split(':')[0]}" notification`,
    ok,
    error ? errText(error) : JSON.stringify(rows),
  )
  return row
}

async function notifications(admin, member, ids, today, tag) {
  console.log('# notifications')
  const { runId, loanId, repaymentId, contributionId, reversedId } = ids
  if (runId) {
    await expectNotification(admin, 'admin', `profit_run_calculated:${runId}`, {
      audience: 'admin',
      category: 'profit_sharing',
      severity: 'action',
    })
    await expectNotification(admin, 'admin', `profit_run_approved:${runId}`, {
      severity: 'action',
      link_path: /\/distribution$/,
    })
    await expectNotification(admin, 'admin', `profit_run_posted:${runId}`, { severity: 'info' })
  }
  if (loanId) {
    await expectNotification(admin, 'admin', `loan_application_submitted:${loanId}`, {
      category: 'loans',
      severity: 'action',
      link_path: `/admin/loans/${loanId}/review`,
    })
    await expectNotification(admin, 'admin', `loan_approved:${loanId}`, { severity: 'action' })
    for (const key of ['loan_application_submitted', 'loan_approved', 'loan_released']) {
      await expectNotification(member, 'member', `${key}:${loanId}`, {
        audience: 'member',
        link_path: `/portal/loans/${loanId}`,
      })
    }
  }
  if (repaymentId) {
    await expectNotification(member, 'member', `repayment_posted:${repaymentId}`, {
      category: 'loans',
      entity_ref: /^RP-/,
    })
  }
  if (contributionId) {
    const memberOne = await signIn('member.one@example.test')
    if (reversedId) {
      // D33: the reversal in the contributions flow → "Contribution corrected / reversed".
      await expectNotification(memberOne, 'member one', `contribution_corrected:${reversedId}`, {
        category: 'contributions',
        status_label: 'Reversed',
        entity_ref: /^CT-/,
      })
    }
    await expectNotification(memberOne, 'member one', `contribution_posted:${contributionId}`, {
      category: 'contributions',
      entity_ref: /^CT-/,
    })
    const other = await memberOne
      .from('notifications')
      .select('id')
      .eq('event_key', `loan_released:${loanId}`)
    check("member one cannot read member two's notifications", (other.data ?? []).length === 0)
  }

  // Payment confirmation: member submits → admin queue alert + member receipt → admin rejects.
  const subId = await step(
    member,
    'member submits a payment confirmation',
    'submit_contribution_payment',
    {
      p_amount_centavos: 12300,
      p_paid_on: today,
      p_payment_method: 'cash',
      p_reference_no: `API-N-${tag}`,
      p_account_hint: CASH,
    },
  )
  if (subId) {
    await expectNotification(admin, 'admin', `payment_submitted:${subId}`, {
      category: 'contributions',
      severity: 'action',
      link_path: '/admin/payments',
      entity_ref: /^PS-/,
    })
    await expectNotification(member, 'member', `payment_received:${subId}`, { severity: 'info' })
    await step(admin, 'admin rejects the confirmation', 'reject_payment_submission', {
      p_submission_id: subId,
      p_remarks: 'API flow check: notification test',
    })
    await expectNotification(member, 'member', `payment_rejected:${subId}`, { severity: 'action' })
    const dup = await notificationRows(admin, `payment_submitted:${subId}`)
    check('no duplicate admin notification for one event', dup.rows.length === 1)
  }

  // RLS: the member sees only their own member notifications; the admin only admin ones.
  const mine = await member.from('notifications').select('audience').eq('audience', 'admin')
  check(
    'member sees no admin notifications',
    !mine.error && mine.data.length === 0,
    errText(mine.error),
  )
  const adm = await admin.from('notifications').select('audience').eq('audience', 'member')
  check(
    'admin sees no member notifications',
    !adm.error && adm.data.length === 0,
    errText(adm.error),
  )

  // Writes: only the read RPCs.
  const forged = await member.from('notifications').insert({
    recipient_profile_id: (await member.auth.getUser()).data.user?.id,
    audience: 'member',
    category: 'account',
    severity: 'info',
    event_key: `forged:${tag}`,
    title: 'Forged',
  })
  check('member cannot insert a notification', !!forged.error, 'insert succeeded')
  const firstUnread = await member.from('notifications').select('id').is('read_at', null).limit(1)
  const target = firstUnread.data?.[0]?.id
  if (target) {
    const direct = await member
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', target)
      .select('id')
    check(
      'direct update is refused',
      !!direct.error || (direct.data ?? []).length === 0,
      'update succeeded',
    )
    const marked = await step(member, 'mark one notification read', 'mark_notification_read', {
      p_notification_id: target,
    })
    check('mark_notification_read returns true', marked === true, String(marked))
    const foreign = await admin.rpc('mark_notification_read', { p_notification_id: target })
    check(
      "admin cannot mark the member's notification (P0002)",
      foreign.error?.code === 'P0002',
      errText(foreign.error),
    )
  }
  await step(member, 'mark all loan notifications read', 'mark_all_notifications_read', {
    p_category: 'loans',
  })
  const unreadLoans = await member
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('category', 'loans')
    .is('read_at', null)
  check('no unread loan notifications remain', unreadLoans.count === 0, errText(unreadLoans.error))
  const marked = await step(admin, 'admin marks all read', 'mark_all_notifications_read', {})
  check('mark_all_notifications_read returns a count', typeof marked === 'number', String(marked))

  // Password change through GoTrue (supabase_auth_admin) → account notification; restored after.
  const memberOne = await signIn('member.one@example.test')
  const userId = (await memberOne.auth.getUser()).data.user?.id
  const before = await memberOne
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .like('event_key', `password_changed:${userId}:%`)
  const temp = `tmp-${tag}-password`
  const changed = await memberOne.auth.updateUser({ password: temp })
  try {
    check('member changes the password (GoTrue)', !changed.error, changed.error?.message)
  } finally {
    if (!changed.error) {
      const restored = await memberOne.auth.updateUser({ password: PASSWORD })
      check('password restored', !restored.error, restored.error?.message)
    }
  }
  const after = await memberOne
    .from('notifications')
    .select('id, audience, category', { count: 'exact' })
    .like('event_key', `password_changed:${userId}:%`)
  check(
    'each password change raised one account notification',
    !changed.error &&
      after.count === (before.count ?? 0) + 2 &&
      after.data.every((r) => r.category === 'account'),
    `${before.count} → ${after.count}`,
  )
}

async function memberRefused(member) {
  console.log('# member JWT')
  const res = await member.rpc('calculate_profit_shares', { p_period: randomUUID() })
  check(
    'member is refused calculate_profit_shares (42501)',
    res.error?.code === '42501',
    errText(res.error),
  )
  const helper = await member.rpc('profit_ratio', { p_num: 1, p_den: 3 })
  check('internal helper profit_ratio is not callable', !!helper.error, 'helper callable')
}

// S37b · reminders: the admin reads a member's reminders (same source as my_reminders); the
// daily runner and its source are internal (pg_cron only) — not even an admin can call them.
async function reminders(admin, member) {
  console.log('# reminders')
  const mine = await member.rpc('my_reminders')
  check('member reads own reminders', !mine.error, errText(mine.error))
  const memberId = mine.data?.[0]?.member_id
  if (memberId) {
    const viaAdmin = await admin.rpc('member_reminders', { p_member_id: memberId })
    check(
      "admin member_reminders = the member's my_reminders",
      !viaAdmin.error &&
        JSON.stringify(viaAdmin.data.map((r) => [r.kind, r.entity_id, r.due_date])) ===
          JSON.stringify(mine.data.map((r) => [r.kind, r.entity_id, r.due_date])),
      errText(viaAdmin.error),
    )
  }
  for (const [fn, args] of [
    ['run_daily_reminders', {}],
    ['reminder_items', { p_today: manilaToday() }],
  ]) {
    const r = await admin.rpc(fn, args)
    check(`admin cannot call ${fn} via REST`, !!r.error, 'callable')
  }
}

// S37c · D32 withdrawal request workflow through PostgREST (member and admin JWTs).
async function withdrawalRequests(admin, member, today, tag) {
  console.log('# withdrawal requests')
  // Any amount may be requested (D32) — far above the member's savings.
  const id = await step(member, 'member requests a withdrawal', 'submit_withdrawal_request', {
    p_amount_centavos: 99999999,
    p_reason: `API flow check ${tag}`,
  })
  if (!id) return
  const own = await selectOne(
    member,
    'own request',
    'withdrawal_requests',
    'id, status, requested_amount_centavos::text',
    'id',
    id,
  )
  check('new request is pending', own?.status === 'pending', own?.status)
  const tooMuch = await admin.rpc('approve_withdrawal_request', {
    p_id: id,
    p_approved_amount_centavos: 99999999,
    p_reason: 'full',
  })
  check('approval above available savings refused', !!tooMuch.error, 'approved')
  await step(admin, 'admin requests more information', 'request_withdrawal_info', {
    p_id: id,
    p_message: 'What is the withdrawal for?',
  })
  await step(member, 'member responds', 'respond_withdrawal_request', {
    p_id: id,
    p_response: 'Emergency repairs',
  })
  await step(admin, 'admin approves a lower amount', 'approve_withdrawal_request', {
    p_id: id,
    p_approved_amount_centavos: 3000,
    p_reason: 'Approved part of the request',
  })
  const over = await admin.rpc('release_withdrawal_request', {
    p_id: id,
    p_released_amount_centavos: 3001,
    p_release_date: today,
    p_payment_method: 'cash',
    p_account_id: CASH,
    p_reference_no: `API-WR-X-${tag}`,
  })
  check(
    'release above the approved amount refused (23514)',
    over.error?.code === '23514',
    over.error ? errText(over.error) : 'released',
  )
  const direct = await admin
    .from('withdrawal_requests')
    .update({ approved_amount_centavos: 99999999 })
    .eq('id', id)
    .select('id')
  check(
    'direct UPDATE of a request refused for the admin',
    !!direct.error || (direct.data ?? []).length === 0,
    JSON.stringify(direct.data),
  )
  const contributionId = await step(
    admin,
    'release the approved amount',
    'release_withdrawal_request',
    {
      p_id: id,
      p_released_amount_centavos: 3000,
      p_release_date: today,
      p_payment_method: 'cash',
      p_account_id: CASH,
      p_reference_no: `API-WR-${tag}`,
    },
  )
  const released = await selectOne(
    member,
    'released request',
    'withdrawal_requests',
    'status, requested_amount_centavos::text, approved_amount_centavos::text, released_amount_centavos::text, released_contribution_id',
    'id',
    id,
  )
  check(
    'request released with requested / approved / released amounts',
    released?.status === 'released' &&
      released.requested_amount_centavos === '99999999' &&
      released.approved_amount_centavos === '3000' &&
      released.released_amount_centavos === '3000' &&
      released.released_contribution_id === contributionId,
    JSON.stringify(released),
  )
  const posted = await selectOne(
    admin,
    'posted withdrawal',
    'contributions',
    'kind, status, amount_centavos::text',
    'id',
    contributionId,
  )
  check(
    'one verified savings withdrawal of the released amount',
    posted?.kind === 'withdrawal' &&
      posted.status === 'verified' &&
      posted.amount_centavos === '3000',
    JSON.stringify(posted),
  )
  await expectNotification(admin, 'admin', `withdrawal_request_submitted:${id}`, {
    category: 'withdrawals',
    severity: 'action',
    link_path: '/admin/withdrawal-requests',
  })
  await expectNotification(admin, 'admin', `withdrawal_request_responded:${id}.1`, {
    severity: 'action',
  })
  await expectNotification(admin, 'admin', `withdrawal_approved:${id}.1`, { severity: 'action' })
  for (const key of [
    `withdrawal_request_submitted:${id}`,
    `withdrawal_info_requested:${id}.1`,
    `withdrawal_approved:${id}.1`,
    `withdrawal_released:${id}`,
  ]) {
    await expectNotification(member, 'member', key, {
      audience: 'member',
      category: 'withdrawals',
      link_path: '/portal/withdrawals',
    })
  }
}

async function main() {
  const admin = await signIn(ADMIN)
  const member = await signIn(MEMBER)
  const today = manilaToday()
  const tag = randomUUID().slice(0, 8).toUpperCase()

  const runId = await profitSharing(admin)
  const { contributionId, reversedId } = await contributions(admin, today, tag)
  const loan = await loans(admin, member, today, tag)
  await treasury(admin, today, tag)
  await notifications(admin, member, { runId, contributionId, reversedId, ...loan }, today, tag)
  await memberRefused(member)
  await reminders(admin, member)
  await withdrawalRequests(admin, member, today, tag)

  console.log(failures === 0 ? '\nAll admin API flows passed.' : `\n${failures} check(s) FAILED`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
