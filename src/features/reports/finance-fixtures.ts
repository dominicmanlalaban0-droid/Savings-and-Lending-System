/**
 * S37 fixture: ledger, fund locations, collections, loans, savings and profit periods as the
 * database returns them (money as exact centavo text). Every expected figure is hand-computed in
 * the tests from the comments below — the fakes only filter rows, they never compute totals
 * except `account_balance_as_of`, which applies the SQL rule (Σ approved in − out to a date).
 */
import { FX_ANA, FX_BEN, FX_CARLO, FX_DINA } from './test-fixtures'

const txn = (
  n: number,
  date: string,
  type: string,
  direction: 'in' | 'out',
  amount: string,
  account: string,
  extra: Partial<{
    category: string
    status: 'pending' | 'approved' | 'rejected'
    reverses: string
    reference: string
    rejection: string
  }> = {},
) => {
  const status = extra.status ?? 'approved'
  return {
    id: `t${n}`,
    txn_code: `TX-${String(n).padStart(6, '0')}`,
    txn_date: date,
    txn_type: type,
    direction,
    amount_centavos: amount,
    account_id: account,
    reference_no: extra.reference ?? null,
    description: `Fake ${type} ${n}`,
    category: extra.category ?? 'none',
    recorded_by: 'adm-1',
    recorded_at: `${date}T01:00:00Z`,
    approval_status: status,
    approved_by: status === 'approved' ? 'adm-1' : null,
    approved_at: status === 'approved' ? `${date}T02:00:00Z` : null,
    rejection_reason: extra.rejection ?? null,
    reverses_transaction_id: extra.reverses ?? null,
  }
}

/**
 * Ledger (centavos):
 *  t10 2025-12-31 deposit       in  200,000 cash   (late-posted into PP-2025, flagged)
 *  t1  2026-01-05 deposit       in 1,000,000 cash
 *  t2  2026-01-10 receipt fee   in   50,000 cash   (reversed by t8)
 *  t3  2026-01-15 transfer      out 300,000 cash → t4 transfer in 300,000 bank
 *  t5  2026-02-03 disbursement  out  20,000 cash   (operating)
 *  t6  2026-02-04 receipt       in   10,000 bank   PENDING (no effect)
 *  t7  2026-02-05 receipt       in    7,000 cash   REJECTED (no effect)
 *  t8  2026-02-10 reversal      out  50,000 cash   (of t2, category fee)
 *  t9  2026-02-12 loan_repayment in  25,000 bank   (RP-000001)
 *  t11 2026-03-02 receipt fee   in    3,000 bank
 * Cash: 31 Dec 2025 = 2,000.00; 28 Feb 2026 = 8,800.00. Bank: 28 Feb = 3,250.00; 31 Dec 2026 =
 * 3,280.00. Fake GCash: inactive, never used.
 */
export const LEDGER = [
  txn(1, '2026-01-05', 'deposit', 'in', '1000000', 'acc-cash'),
  txn(2, '2026-01-10', 'receipt', 'in', '50000', 'acc-cash', {
    category: 'fee',
    reference: 'OR-1',
  }),
  txn(3, '2026-01-15', 'transfer', 'out', '300000', 'acc-cash'),
  txn(4, '2026-01-15', 'transfer', 'in', '300000', 'acc-bank'),
  txn(5, '2026-02-03', 'disbursement', 'out', '20000', 'acc-cash', { category: 'operating' }),
  txn(6, '2026-02-04', 'receipt', 'in', '10000', 'acc-bank', {
    category: 'penalty',
    status: 'pending',
  }),
  txn(7, '2026-02-05', 'receipt', 'in', '7000', 'acc-cash', {
    category: 'other_income',
    status: 'rejected',
    rejection: 'Fake: duplicate',
  }),
  txn(8, '2026-02-10', 'reversal', 'out', '50000', 'acc-cash', { category: 'fee', reverses: 't2' }),
  txn(9, '2026-02-12', 'loan_repayment', 'in', '25000', 'acc-bank'),
  txn(10, '2025-12-31', 'deposit', 'in', '200000', 'acc-cash'),
  txn(11, '2026-03-02', 'receipt', 'in', '3000', 'acc-bank', { category: 'fee' }),
]

export function fakeBalanceAsOf(args: unknown): number {
  const { p_account_id: id, p_as_of: asOf } = args as { p_account_id: string; p_as_of: string }
  let balance = 0
  for (const t of LEDGER) {
    if (t.account_id !== id || t.approval_status !== 'approved' || t.txn_date > asOf) continue
    balance += (t.direction === 'in' ? 1 : -1) * Number(t.amount_centavos)
  }
  return balance
}

const period = (
  id: string,
  code: string,
  year: number,
  status: string,
  over: Record<string, unknown> = {},
) => ({
  id,
  period_code: code,
  name: `Fake FY ${year}`,
  period_start: `${year}-01-01`,
  period_end: `${year}-12-31`,
  cutoff_date: `${year}-12-31`,
  calculation_date: `${year}-12-31`,
  status,
  basis: 'savings_balance_at_cutoff',
  eligibility_rules: { require_active: true, min_eligible_centavos: 1, joined_before: null },
  computed_net_profit_centavos: null,
  override_net_profit_centavos: null,
  override_reason: null,
  approved_net_profit_centavos: null,
  profit_approved_by: null,
  profit_approved_at: null,
  reserve_mode: null,
  reserve_value: null,
  approved_reserve_centavos: null,
  distributable_profit_centavos: null,
  reserve_approved_by: null,
  reserve_approved_at: null,
  created_by: 'adm-1',
  created_at: `${year}-01-01T00:00:00Z`,
  ...over,
})

const run = (id: string, periodId: string, runNo: number, status: string, over = {}) => ({
  id,
  period_id: periodId,
  run_no: runNo,
  status,
  basis: 'savings_balance_at_cutoff',
  basis_days: 365,
  net_profit_centavos: '450000',
  reserve_centavos: '50000',
  distributable_centavos: '400000',
  total_eligible: '300000',
  total_eligible_units: '300000',
  eligible_count: 2,
  member_count: 2,
  calculated_at: '2025-01-20T01:00:00Z',
  approved_by: null,
  approved_at: null,
  self_approved: false,
  notes: null,
  posted_by: null,
  posted_at: null,
  posting_self_approved: false,
  ...over,
})

const line = (
  runId: string,
  m: { id: string; member_code: string; full_name: string },
  eligible: string,
  weight: string,
  raw: string,
  floor: string,
  adj: string,
  final: string,
  over: Record<string, unknown> = {},
) => ({
  run_id: runId,
  member_id: m.id,
  member_code: m.member_code,
  member_name: m.full_name,
  date_joined: '2020-01-01',
  status_at_cutoff: 'active',
  eligibility_status: 'eligible',
  ineligibility_reason: null,
  eligible_amount: eligible,
  eligible_units: eligible,
  weight,
  raw_share: raw,
  floor_share_centavos: floor,
  share_remainder: '0',
  rounding_adjustment_centavos: adj,
  final_share_centavos: final,
  admin_override: null,
  override_reason: null,
  ...over,
})

const psc = (n: number, member: string, amount: string, date: string, reverses?: string) => ({
  id: `k${n}`,
  credit_code: `PSC-00000${n}`,
  run_id: 'run-25',
  period_id: 'pp-2025',
  member_id: member,
  amount_centavos: amount,
  posted_on: date,
  posted_at: `${date}T02:00:00Z`,
  reverses_credit_id: reverses ?? null,
})

const contrib = (
  id: string,
  member: string,
  date: string,
  amount: string,
  kind: 'contribution' | 'withdrawal',
  extra: Partial<{ status: string; reverses: string }> = {},
) => ({
  id,
  contribution_code: `CT-00000${id.slice(1)}`,
  member_id: member,
  txn_date: date,
  amount_centavos: amount,
  kind,
  payment_method: 'cash',
  account_name: 'Fake Cash Box',
  reverses_contribution_id: extra.reverses ?? null,
  status: extra.status ?? 'verified',
  created_at: `${date}T01:00:00Z`,
})

const loan = (id: string, member: typeof FX_ANA, principal: string, loanDate: string) => ({
  id,
  loan_code: `LN-00000${id.slice(3)}`,
  application_code: `LA-00000${id.slice(3)}`,
  member_id: member.id,
  member_code: member.member_code,
  borrower_name: member.full_name,
  status: 'active',
  requested_amount_centavos: principal,
  requested_term_months: 6,
  purpose: 'Fake purpose',
  submitted_by_admin: false,
  submitted_at: `${loanDate}T00:00:00Z`,
  principal_centavos: principal,
  monthly_rate_percent: '2.0000',
  day_count_convention: 'actual_days_in_month',
  term_months: 6,
  loan_date: loanDate,
  due_date: null,
  reviewed_at: null,
  reviewed_by: 'adm-1',
  review_remarks: null,
  released_at: `${loanDate}T01:00:00Z`,
  released_by: 'adm-1',
  self_approved: false,
  self_released: false,
  next_reminder_date: null,
})

const stmt = (n: number, loanId: string, paidOn: string, interest: string, principal: string) => ({
  repayment_id: `rp-${n}`,
  loan_id: loanId,
  loan_code: `LN-00000${loanId.slice(3)}`,
  member_id: 'mem-ana',
  posting_seq: n,
  repayment_code: `RP-00000${n}`,
  paid_on: paidOn,
  payment_method: 'cash',
  reference_no: null,
  amount_centavos: String(BigInt(interest) + BigInt(principal)),
  interest_posted_centavos: interest,
  interest_paid_centavos: interest,
  principal_paid_centavos: principal,
  unpaid_interest_after_centavos: '0',
  principal_after_centavos: '0',
})

/**
 * Periods: PP-2024 approved with an override (5,000.00 → 4,500.00, reserve fixed 500.00,
 * distributable 4,000.00; run 1 superseded, run 2 approved & Self-Approved; restatement PA-000001
 * Δ −500.00 self-approved). PP-2025 posted (net 10,000.01, reserve 10 % = 1,000.00, distributable
 * 9,000.01; run 1 posted; Ana 3,000.01 (rounding +0.01), Ben 3,000.00, Carlo 3,000.00 (credit
 * reversed), Dina ineligible). PP-2026 draft.
 * Loans: ln-a Ana 1,000.00 released 1 Nov 2025; ln-b 500.00 released 1 Feb 2026. Repayments:
 * rp-0 1 Dec 2025 (20.00 interest + 100.00 principal), rp-1 12 Feb 2026 (50.00 + 200.00),
 * rp-2 5 Mar 2026 (10.00 interest only).
 * Savings: c0 Ana +2,000.00 (1 Jun 2025); c1 Ana +1,000.00 (20 Jan 2026) reversed by c3
 * (15 Feb); c2 Ben +500.00 (1 Feb); c4 PENDING 9,999.00; w1 Ana withdrawal 300.00 (20 Feb, all
 * from credits, D25). Credits PSC-1..3 posted 15 Jan 2026, PSC-4 reverses PSC-3 on 1 Feb 2026.
 */
export const FINANCE_TABLES = {
  members: [FX_ANA, FX_BEN, FX_CARLO, FX_DINA],
  financial_accounts: [
    { id: 'acc-bank', name: 'Fake Bank', type: 'bank', institution: 'Fake BPI', is_active: true },
    { id: 'acc-cash', name: 'Fake Cash Box', type: 'cash', institution: null, is_active: true },
    { id: 'acc-gcash', name: 'Fake GCash', type: 'e_wallet', institution: null, is_active: false },
  ],
  financial_transactions: LEDGER,
  late_posted_transaction_details: [
    {
      transaction_id: 't10',
      txn_code: 'TX-000010',
      affected_period_id: 'pp-2025',
      affected_period_code: 'PP-2025',
      attributed_period_code: 'PP-2026',
      status: 'flagged',
      self_resolved: false,
    },
  ],
  profiles: [
    { id: 'adm-1', linked_member: { member_code: 'M-000004', full_name: 'Fake Dina Admin' } },
  ],
  contribution_details: [
    contrib('c0', 'mem-ana', '2025-06-01', '200000', 'contribution'),
    contrib('c1', 'mem-ana', '2026-01-20', '100000', 'contribution'),
    contrib('c2', 'mem-ben', '2026-02-01', '50000', 'contribution'),
    contrib('c3', 'mem-ana', '2026-02-15', '100000', 'contribution', { reverses: 'c1' }),
    contrib('c4', 'mem-ben', '2026-02-20', '999900', 'contribution', { status: 'pending' }),
    contrib('w1', 'mem-ana', '2026-02-20', '30000', 'withdrawal'),
  ],
  withdrawal_allocations: [
    {
      contribution_id: 'w1',
      member_id: 'mem-ana',
      from_profit_credits_centavos: '30000',
      from_other_noneligible_centavos: '0',
      from_eligible_centavos: '0',
    },
  ],
  loan_details: [
    loan('ln-a', FX_ANA, '100000', '2025-11-01'),
    loan('ln-b', FX_BEN, '50000', '2026-02-01'),
  ],
  loan_statement: [
    stmt(0, 'ln-a', '2025-12-01', '2000', '10000'),
    stmt(1, 'ln-a', '2026-02-12', '5000', '20000'),
    stmt(2, 'ln-b', '2026-03-05', '1000', '0'),
  ],
  profit_sharing_periods: [
    period('pp-2024', 'PP-2024', 2024, 'approved', {
      computed_net_profit_centavos: '500000',
      override_net_profit_centavos: '450000',
      override_reason: 'Fake: audit adjustment',
      approved_net_profit_centavos: '450000',
      profit_approved_by: 'adm-1',
      profit_approved_at: '2025-01-10T02:00:00Z',
      reserve_mode: 'fixed',
      reserve_value: '50000',
      approved_reserve_centavos: '50000',
      distributable_profit_centavos: '400000',
      reserve_approved_by: 'adm-1',
      reserve_approved_at: '2025-01-11T02:00:00Z',
    }),
    period('pp-2025', 'PP-2025', 2025, 'posted', {
      computed_net_profit_centavos: '1000001',
      approved_net_profit_centavos: '1000001',
      profit_approved_by: 'adm-1',
      profit_approved_at: '2026-01-05T02:00:00Z',
      reserve_mode: 'percent',
      reserve_value: '10',
      approved_reserve_centavos: '100000',
      distributable_profit_centavos: '900001',
      reserve_approved_by: 'adm-1',
      reserve_approved_at: '2026-01-06T02:00:00Z',
    }),
    period('pp-2026', 'PP-2026', 2026, 'draft'),
  ],
  profit_share_runs: [
    run('run-24a', 'pp-2024', 1, 'superseded'),
    run('run-24b', 'pp-2024', 2, 'approved', {
      approved_by: 'adm-1',
      approved_at: '2025-01-21T02:00:00Z',
      self_approved: true,
    }),
    run('run-25', 'pp-2025', 1, 'posted', {
      net_profit_centavos: '1000001',
      reserve_centavos: '100000',
      distributable_centavos: '900001',
      eligible_count: 3,
      member_count: 4,
      approved_by: 'adm-1',
      approved_at: '2026-01-10T02:00:00Z',
      posted_by: 'adm-1',
      posted_at: '2026-01-15T02:00:00Z',
    }),
  ],
  profit_share_lines: [
    line(
      'run-25',
      FX_ANA,
      '100000',
      '0.33333333333333333333',
      '300000.33333333333333',
      '300000',
      '1',
      '300001',
    ),
    line(
      'run-25',
      FX_BEN,
      '100000',
      '0.33333333333333333333',
      '300000.33333333333333',
      '300000',
      '0',
      '300000',
    ),
    line(
      'run-25',
      FX_CARLO,
      '100000',
      '0.33333333333333333333',
      '300000.33333333333333',
      '300000',
      '0',
      '300000',
    ),
    line('run-25', FX_DINA, '0', '0', '0', '0', '0', '0', {
      eligibility_status: 'ineligible',
      ineligibility_reason: 'not active at cutoff',
      admin_override: 'exclude',
      override_reason: 'Fake: admin request',
    }),
  ],
  profit_share_credits: [
    psc(1, 'mem-ana', '300001', '2026-01-15'),
    psc(2, 'mem-ben', '300000', '2026-01-15'),
    psc(3, 'mem-carlo', '300000', '2026-01-15'),
    psc(4, 'mem-carlo', '300000', '2026-02-01', 'k3'),
  ],
  profit_period_adjustments: [
    {
      period_id: 'pp-2024',
      adjustment_code: 'PA-000001',
      kind: 'restatement',
      status: 'approved',
      adjustment_centavos: '-50000',
      approved_by: 'adm-1',
      approved_at: '2025-03-01T02:00:00Z',
      self_approved: true,
    },
  ],
}

/** `income_expense_summary` rows for 1 Jan – 28 Feb 2026 (t2 reversed by t8; t5 operating). */
export function fakeIncomeExpenseSummary(args: unknown) {
  const { p_from, p_to } = args as { p_from: string; p_to: string }
  if (p_from !== '2026-01-01' || p_to !== '2026-02-28') throw new Error('unexpected range')
  const r = (kind: string, category: string, ap: string, rv: string, n: number, m: number) => ({
    kind,
    category,
    approved_centavos: ap,
    reversed_centavos: rv,
    net_centavos: String(BigInt(ap) - BigInt(rv)),
    approved_count: n,
    reversed_count: m,
  })
  return [
    r('income', 'fee', '50000', '50000', 1, 1),
    r('income', 'penalty', '0', '0', 0, 0),
    r('income', 'other_income', '0', '0', 0, 0),
    r('expense', 'operating', '20000', '0', 1, 0),
    r('expense', 'bank_charge', '0', '0', 0, 0),
    r('expense', 'other_expense', '0', '0', 0, 0),
  ]
}

/**
 * `compute_net_profit` lines: 2026 = interest 60.00 (rp-1 + rp-2) + fee 30.00 (t11; t2 reversed)
 * − operating 200.00 = −110.00; 2025 = interest 20.00 (rp-0).
 */
export function fakeComputeNetProfit(args: unknown) {
  const { p_start } = args as { p_start: string }
  const y2026 = p_start === '2026-01-01'
  const l = (category: string, kind: string, amount: string) => ({
    category,
    kind,
    amount_centavos: amount,
  })
  return [
    l('loan_interest', 'income', y2026 ? '6000' : '2000'),
    l('fee', 'income', y2026 ? '3000' : '0'),
    l('penalty', 'income', '0'),
    l('other_income', 'income', '0'),
    l('operating', 'expense', y2026 ? '20000' : '0'),
    l('bank_charge', 'expense', '0'),
    l('other_expense', 'expense', '0'),
    l('net_profit', 'total', y2026 ? '-11000' : '2000'),
  ]
}

export const FINANCE_RPCS = {
  account_balance_as_of: fakeBalanceAsOf,
  income_expense_summary: fakeIncomeExpenseSummary,
  compute_net_profit: fakeComputeNetProfit,
}
