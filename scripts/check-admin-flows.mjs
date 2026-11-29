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
// It also checks a member JWT is still refused (42501) by the admin-only RPCs.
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
  return contributionId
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
  await step(admin, 'record loan repayment', 'record_loan_repayment', {
    p_loan_id: loanId,
    p_amount_centavos: 20000,
    p_paid_on: today,
    p_payment_method: 'cash',
    p_account_id: CASH,
    p_reference_no: `API-P-${tag}`,
  })
  const loan = await selectOne(admin, 'repaid loan', 'loans', 'id, status', 'id', loanId)
  check('loan is partially paid', loan?.status === 'partially_paid', loan?.status)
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

async function main() {
  const admin = await signIn(ADMIN)
  const member = await signIn(MEMBER)
  const today = manilaToday()
  const tag = randomUUID().slice(0, 8).toUpperCase()

  await profitSharing(admin)
  await contributions(admin, today, tag)
  await loans(admin, member, today, tag)
  await treasury(admin, today, tag)
  await memberRefused(member)

  console.log(failures === 0 ? '\nAll admin API flows passed.' : `\n${failures} check(s) FAILED`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
