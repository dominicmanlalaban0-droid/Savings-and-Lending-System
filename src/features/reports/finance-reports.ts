/**
 * S37 · Financial reports (spec §4 M8 Financial Reports, M6; D6, D12, D21, D22).
 *
 * Every figure is read from the official ledger objects — nothing is re-derived from floats:
 *   - `account_balance_as_of()` (Σ approved IN − Σ approved OUT dated on/before a date) for every
 *     cash position, opening and closing balance;
 *   - `financial_transactions` (approved rows only for any amount that is totalled; pending and
 *     rejected rows are listed but never summed — money rule 2);
 *   - `income_expense_summary()` for the D6 receipt / disbursement categories (transfers
 *     excluded, reversals on their own booking date) and the verified repayment allocations
 *     (`loan_statement`) for loan interest (D6/D21: interest only from allocations);
 *   - verified contributions (`contribution_details`) and verified repayments for collections,
 *     the dashboard's Total Collections definition (contributions net of reversals + repayments).
 * Reconciliation identities are asserted at fetch time (a mismatch is an error, never shown):
 * opening + inflows − outflows = closing per fund location; repayment = interest + principal;
 * net = income − expenses.
 */
import { CATEGORY_LABELS } from '@/features/finance/general'
import {
  parseExactCentavos,
  type AccountType,
  type ApprovalStatus,
  type BigintValue,
  type TxnCategory,
  type TxnDirection,
  type TxnType,
} from '@/features/finance/ledger'
import { fetchBalanceAsOf } from '@/features/finance/reconciliation'
import { addDays, todayInManila, type ISODate } from '@/lib/dates'
import type { TypedSupabaseClient } from '@/lib/supabase'
import {
  choiceValue,
  fetchAllPages,
  manilaDateOf,
  type GetClient,
  type ReportColumn,
  type ReportDefinition,
  type StatusOption,
} from './framework'
import { fetchAdminLabels } from './loan-data'

/* ------------------------------------------------------------------------------------------ */
/* Shared                                                                                      */
/* ------------------------------------------------------------------------------------------ */

export const ACCOUNT_TYPES: readonly AccountType[] = ['cash', 'bank', 'e_wallet', 'other']

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  cash: 'Cash',
  bank: 'Bank',
  e_wallet: 'E-wallet',
  other: 'Other',
}

export const TXN_TYPES: readonly TxnType[] = [
  'receipt',
  'disbursement',
  'deposit',
  'withdrawal',
  'transfer',
  'contribution',
  'loan_release',
  'loan_repayment',
  'adjustment',
  'reversal',
]

export const TXN_TYPE_LABELS: Record<TxnType, string> = {
  receipt: 'Cash receipt',
  disbursement: 'Cash disbursement',
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
  transfer: 'Fund transfer',
  contribution: 'Contribution / savings withdrawal',
  loan_release: 'Loan release',
  loan_repayment: 'Loan repayment',
  adjustment: 'Adjustment',
  reversal: 'Reversal',
}

const APPROVAL_STATUSES: readonly ApprovalStatus[] = ['pending', 'approved', 'rejected']
const TXN_CATEGORIES = Object.keys(CATEGORY_LABELS) as TxnCategory[]

/** `value` if it is one of `allowed` (a typed enum value), else null. */
function oneOf<T extends string>(allowed: readonly T[], value: string | null): T | null {
  return allowed.find((a) => a === value) ?? null
}

const STATUS_LABELS: Record<ApprovalStatus, string> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
}

/** Open-ended report ranges are passed to the date-bounded RPCs as these limits. */
export const EARLIEST_DATE = '1900-01-01'
export const LATEST_DATE = '9999-12-31'

const ID_CHUNK = 100
function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += ID_CHUNK) out.push(list.slice(i, i + ID_CHUNK))
  return out
}

export type FundAccount = {
  id: string
  name: string
  type: AccountType
  institution: string | null
  isActive: boolean
}

type AccountRow = {
  id: string
  name: string
  type: AccountType
  institution: string | null
  is_active: boolean
}

export async function fetchFundAccounts(client: TypedSupabaseClient): Promise<FundAccount[]> {
  const rows = await fetchAllPages<AccountRow>((from, to) =>
    client
      .from('financial_accounts')
      .select('id, name, type, institution, is_active')
      .order('name', { ascending: true })
      .range(from, to),
  )
  return rows.map((a) => ({
    id: a.id,
    name: a.name,
    type: a.type,
    institution: a.institution,
    isActive: a.is_active,
  }))
}

/** Fund-location drop-down options (value = account id). */
export async function loadAccountOptions(getClient: GetClient): Promise<StatusOption[]> {
  const accounts = await fetchFundAccounts(await getClient())
  return accounts.map((a) => ({ value: a.id, label: a.name }))
}

/** Balances of every account as of `asOf` via `account_balance_as_of` (one call each). */
export async function balancesAsOf(
  client: TypedSupabaseClient,
  accounts: readonly FundAccount[],
  asOf: ISODate,
): Promise<Map<string, bigint>> {
  const values = await Promise.all(accounts.map((a) => fetchBalanceAsOf(client, a.id, asOf)))
  return new Map(accounts.map((a, i) => [a.id, values[i] ?? 0n] as const))
}

/* ------------------------------------------------------------------------------------------ */
/* Cash Position                                                                               */
/* ------------------------------------------------------------------------------------------ */

export type CashPositionRow = { account: FundAccount; balance: bigint }

const byType =
  (type: AccountType) =>
  (r: CashPositionRow): bigint | null =>
    r.account.type === type ? r.balance : null

export const cashPositionReport: ReportDefinition<CashPositionRow> = {
  id: 'cash-position',
  title: 'Cash Position',
  description:
    'Balance of every fund location as of a date (approved ledger rows only, via ' +
    'account_balance_as_of), by type, the total of all accounts and the available funds ' +
    '(active accounts, as on the dashboard).',
  columns: [
    { id: 'name', header: 'Fund location', type: 'text', value: (r) => r.account.name },
    {
      id: 'type',
      header: 'Type',
      type: 'text',
      value: (r) => ACCOUNT_TYPE_LABELS[r.account.type],
    },
    { id: 'institution', header: 'Institution', type: 'text', value: (r) => r.account.institution },
    {
      id: 'status',
      header: 'Status',
      type: 'text',
      value: (r) => (r.account.isActive ? 'Active' : 'Inactive'),
    },
    ...ACCOUNT_TYPES.map((t): ReportColumn<CashPositionRow> => ({
      id: t,
      header: ACCOUNT_TYPE_LABELS[t],
      type: 'money',
      value: byType(t),
      total: true,
    })),
    { id: 'balance', header: 'Balance', type: 'money', value: (r) => r.balance, total: true },
    {
      // Same definition as the dashboard's Available Funds: active fund locations only.
      id: 'available',
      header: 'Available funds (active accounts)',
      type: 'money',
      value: (r) => (r.account.isActive ? r.balance : null),
      total: true,
    },
  ],
  filters: { asOf: { label: 'As of' } },
  notice:
    'Approved transactions only; pending and rejected entries have no effect. Inactive fund ' +
    'locations are listed only while they still hold a balance.',
  getRowId: (r) => r.account.id,
  totals: { label: 'Total (all accounts)' },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const asOf = filters.asOf ?? todayInManila()
    const accounts = await fetchFundAccounts(client)
    const balances = await balancesAsOf(client, accounts, asOf)
    return accounts
      .map((account) => ({ account, balance: balances.get(account.id) ?? 0n }))
      .filter((r) => r.account.isActive || r.balance !== 0n)
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Fund Location Summary                                                                       */
/* ------------------------------------------------------------------------------------------ */

export type LedgerMovement = {
  accountId: string
  txnType: TxnType
  direction: TxnDirection
  amount: bigint
}

export type FundSummaryRow = {
  id: string
  account: string
  line: string
  inflow: bigint | null
  outflow: bigint | null
  balance: bigint | null
}

/**
 * Opening row, one row per transaction type with movement (inflows / outflows), closing row —
 * per fund location. Throws unless opening + Σ in − Σ out = closing exactly for each location.
 */
export function fundSummaryRows(
  accounts: readonly FundAccount[],
  opening: ReadonlyMap<string, bigint>,
  closing: ReadonlyMap<string, bigint>,
  movements: readonly LedgerMovement[],
): FundSummaryRow[] {
  const rows: FundSummaryRow[] = []
  for (const account of accounts) {
    const own = movements.filter((m) => m.accountId === account.id)
    const open = opening.get(account.id) ?? 0n
    const close = closing.get(account.id) ?? 0n
    if (!account.isActive && own.length === 0 && open === 0n && close === 0n) continue
    rows.push({
      id: `${account.id}:opening`,
      account: account.name,
      line: 'Opening balance',
      inflow: null,
      outflow: null,
      balance: open,
    })
    let totalIn = 0n
    let totalOut = 0n
    for (const type of TXN_TYPES) {
      const ofType = own.filter((m) => m.txnType === type)
      if (ofType.length === 0) continue
      const inflow = ofType.filter((m) => m.direction === 'in').reduce((s, m) => s + m.amount, 0n)
      const outflow = ofType.filter((m) => m.direction === 'out').reduce((s, m) => s + m.amount, 0n)
      totalIn += inflow
      totalOut += outflow
      rows.push({
        id: `${account.id}:${type}`,
        account: account.name,
        line: TXN_TYPE_LABELS[type],
        inflow,
        outflow,
        balance: null,
      })
    }
    if (open + totalIn - totalOut !== close) {
      throw new Error(
        `${account.name}: opening + inflows − outflows does not equal the closing balance`,
      )
    }
    rows.push({
      id: `${account.id}:closing`,
      account: account.name,
      line: 'Closing balance',
      inflow: null,
      outflow: null,
      balance: close,
    })
  }
  return rows
}

type MovementRow = {
  account_id: string
  txn_type: TxnType
  direction: TxnDirection
  amount_centavos: BigintValue
}

export const fundLocationSummaryReport: ReportDefinition<FundSummaryRow> = {
  id: 'fund-location-summary',
  title: 'Fund Location Summary',
  description:
    'Per fund location: opening balance, approved inflows and outflows by transaction type, ' +
    'and closing balance for a date range (opening + inflows − outflows = closing).',
  columns: [
    { id: 'account', header: 'Fund location', type: 'text', value: (r) => r.account },
    { id: 'line', header: 'Line', type: 'text', value: (r) => r.line },
    { id: 'inflow', header: 'Inflows', type: 'money', value: (r) => r.inflow, total: true },
    { id: 'outflow', header: 'Outflows', type: 'money', value: (r) => r.outflow, total: true },
    { id: 'balance', header: 'Balance', type: 'money', value: (r) => r.balance },
  ],
  filters: { dateRange: { label: 'Transaction date' } },
  notice:
    'Approved transactions only. Transfers move money between fund locations (an outflow ' +
    'from one, an inflow to the other) and are never income or expense.',
  getRowId: (r) => r.id,
  totals: { label: 'Total movements' },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const accounts = await fetchFundAccounts(client)
    const [opening, closing, movements] = await Promise.all([
      filters.from
        ? balancesAsOf(client, accounts, addDays(filters.from, -1))
        : Promise.resolve(new Map<string, bigint>()),
      balancesAsOf(client, accounts, filters.to ?? LATEST_DATE),
      fetchAllPages<MovementRow>((from, to) => {
        let q = client
          .from('financial_transactions')
          .select('id, account_id, txn_type, direction, amount_centavos::text')
          .eq('approval_status', 'approved')
        if (filters.from) q = q.gte('txn_date', filters.from)
        if (filters.to) q = q.lte('txn_date', filters.to)
        return q.order('id', { ascending: true }).range(from, to)
      }),
    ])
    return fundSummaryRows(
      accounts,
      opening,
      closing,
      movements.map((m) => ({
        accountId: m.account_id,
        txnType: m.txn_type,
        direction: m.direction,
        amount: parseExactCentavos(m.amount_centavos),
      })),
    )
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Financial Transactions                                                                      */
/* ------------------------------------------------------------------------------------------ */

export type FinancialTxnRow = {
  id: string
  code: string
  date: ISODate
  type: TxnType
  direction: TxnDirection
  amount: bigint
  status: ApprovalStatus
  account: string
  category: TxnCategory
  referenceNo: string | null
  description: string
  recordedBy: string
  recordedOn: ISODate
  approvedBy: string | null
  approvedOn: ISODate | null
  rejectionReason: string | null
  reversesCode: string | null
  reversedByCode: string | null
  latePosted: string | null
}

const LATE_LABELS: Record<string, string> = {
  flagged: 'flagged for review',
  resolved_current_period: 'kept in current period',
  resolved_restated: 'restated into original period',
}

/** "Late-Posted Transaction (PP-2025, flagged for review)" or null (D22). */
export function latePostedLabel(
  late: { affected_period_code: string; status: string } | undefined,
): string | null {
  if (!late) return null
  return `Late-Posted Transaction (${late.affected_period_code}, ${LATE_LABELS[late.status] ?? late.status})`
}

const TXN_COLUMNS =
  'id, txn_code, txn_date, txn_type, direction, amount_centavos::text, account_id, ' +
  'reference_no, description, category, recorded_by, recorded_at, approval_status, ' +
  'approved_by, approved_at, rejection_reason, reverses_transaction_id'

type TxnRow = {
  id: string
  txn_code: string
  txn_date: string
  txn_type: TxnType
  direction: TxnDirection
  amount_centavos: BigintValue
  account_id: string
  reference_no: string | null
  description: string
  category: TxnCategory
  recorded_by: string
  recorded_at: string
  approval_status: ApprovalStatus
  approved_by: string | null
  approved_at: string | null
  rejection_reason: string | null
  reverses_transaction_id: string | null
}

const approvedIn = (r: FinancialTxnRow) =>
  r.status === 'approved' && r.direction === 'in' ? r.amount : null
const approvedOut = (r: FinancialTxnRow) =>
  r.status === 'approved' && r.direction === 'out' ? r.amount : null

export const financialTransactionsReport: ReportDefinition<FinancialTxnRow> = {
  id: 'financial-transactions',
  title: 'Financial Transactions',
  description:
    'Every ledger transaction with the M6 fields (ID, date, type, amount, fund location, ' +
    'reference, description, recorded by, approval status), reversal links and the D22 ' +
    'Late-Posted flag.',
  columns: [
    { id: 'code', header: 'Transaction ID', type: 'text', value: (r) => r.code },
    { id: 'date', header: 'Date', type: 'date', value: (r) => r.date },
    { id: 'type', header: 'Type', type: 'text', value: (r) => TXN_TYPE_LABELS[r.type] },
    {
      id: 'direction',
      header: 'Direction',
      type: 'text',
      value: (r) => (r.direction === 'in' ? 'In' : 'Out'),
    },
    { id: 'amount', header: 'Amount', type: 'money', value: (r) => r.amount },
    { id: 'in', header: 'Approved in', type: 'money', value: approvedIn, total: true },
    { id: 'out', header: 'Approved out', type: 'money', value: approvedOut, total: true },
    { id: 'account', header: 'Fund location', type: 'text', value: (r) => r.account },
    {
      id: 'category',
      header: 'Category',
      type: 'text',
      value: (r) => (r.category === 'none' ? null : CATEGORY_LABELS[r.category]),
    },
    { id: 'reference', header: 'Reference No.', type: 'text', value: (r) => r.referenceNo },
    { id: 'description', header: 'Description', type: 'text', value: (r) => r.description },
    { id: 'recorded_by', header: 'Recorded by', type: 'text', value: (r) => r.recordedBy },
    { id: 'recorded_on', header: 'Recorded on', type: 'date', value: (r) => r.recordedOn },
    {
      id: 'status',
      header: 'Approval status',
      type: 'text',
      value: (r) => STATUS_LABELS[r.status],
    },
    { id: 'approved_by', header: 'Approved by', type: 'text', value: (r) => r.approvedBy },
    { id: 'approved_on', header: 'Approved on', type: 'date', value: (r) => r.approvedOn },
    {
      id: 'rejection',
      header: 'Rejection reason',
      type: 'text',
      value: (r) => r.rejectionReason,
    },
    { id: 'reverses', header: 'Reverses', type: 'text', value: (r) => r.reversesCode },
    { id: 'reversed_by', header: 'Reversed by', type: 'text', value: (r) => r.reversedByCode },
    { id: 'late', header: 'Late-posted', type: 'text', value: (r) => r.latePosted },
  ],
  filters: {
    dateRange: { label: 'Transaction date' },
    status: {
      label: 'Approval status',
      options: [
        { value: 'pending', label: 'Pending' },
        { value: 'approved', label: 'Approved' },
        { value: 'rejected', label: 'Rejected' },
      ],
    },
    choices: [
      {
        id: 'type',
        label: 'Type',
        allLabel: 'All types',
        options: TXN_TYPES.map((t) => ({ value: t, label: TXN_TYPE_LABELS[t] })),
      },
      {
        id: 'account',
        label: 'Fund location',
        allLabel: 'All fund locations',
        loadOptions: loadAccountOptions,
      },
      {
        id: 'category',
        label: 'Category',
        allLabel: 'All categories',
        options: TXN_CATEGORIES.map((c) => ({
          value: c,
          label: CATEGORY_LABELS[c],
        })),
      },
    ],
  },
  notice:
    'The approved in / out totals count approved rows only; pending and rejected rows are ' +
    'listed for monitoring but never totalled.',
  getRowId: (r) => r.id,
  totals: { label: (rows) => `Transactions: ${rows.length}` },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const type = oneOf(TXN_TYPES, choiceValue(filters, 'type'))
    const account = choiceValue(filters, 'account')
    const category = oneOf(TXN_CATEGORIES, choiceValue(filters, 'category'))
    const statuses = filters.statuses.flatMap((s) => {
      const v = oneOf(APPROVAL_STATUSES, s)
      return v ? [v] : []
    })
    const [rows, accounts, late] = await Promise.all([
      fetchAllPages<TxnRow>((from, to) => {
        let q = client.from('financial_transactions').select(TXN_COLUMNS)
        if (filters.from) q = q.gte('txn_date', filters.from)
        if (filters.to) q = q.lte('txn_date', filters.to)
        if (statuses.length > 0) q = q.in('approval_status', statuses)
        if (type) q = q.eq('txn_type', type)
        if (account) q = q.eq('account_id', account)
        if (category) q = q.eq('category', category)
        return q
          .order('txn_date', { ascending: true })
          .order('txn_code', { ascending: true })
          .range(from, to)
      }),
      fetchFundAccounts(client),
      fetchAllPages<{ transaction_id: string; affected_period_code: string; status: string }>(
        (from, to) =>
          client
            .from('late_posted_transaction_details')
            .select('transaction_id, affected_period_code, status')
            .order('transaction_id', { ascending: true })
            .range(from, to),
      ),
    ])
    const ids = rows.map((r) => r.id)
    const codes = new Map(rows.map((r) => [r.id, r.txn_code] as const))
    // Reversal links: the rows reversing a listed row, and originals outside the result.
    const reversedBy = new Map<string, string>()
    for (const part of chunks(ids)) {
      const reversals = await fetchAllPages<{ txn_code: string; reverses_transaction_id: string }>(
        (from, to) =>
          client
            .from('financial_transactions')
            .select('txn_code, reverses_transaction_id')
            .in('reverses_transaction_id', part)
            .order('txn_code', { ascending: true })
            .range(from, to),
      )
      for (const r of reversals) reversedBy.set(r.reverses_transaction_id, r.txn_code)
    }
    const missing = [
      ...new Set(
        rows.flatMap((r) =>
          r.reverses_transaction_id && !codes.has(r.reverses_transaction_id)
            ? [r.reverses_transaction_id]
            : [],
        ),
      ),
    ]
    for (const part of chunks(missing)) {
      const originals = await fetchAllPages<{ id: string; txn_code: string }>((from, to) =>
        client
          .from('financial_transactions')
          .select('id, txn_code')
          .in('id', part)
          .order('id', { ascending: true })
          .range(from, to),
      )
      for (const o of originals) codes.set(o.id, o.txn_code)
    }
    const labels = await fetchAdminLabels(
      client,
      rows.flatMap((r) => [r.recorded_by, r.approved_by]),
    )
    const accountNames = new Map(accounts.map((a) => [a.id, a.name] as const))
    const lateById = new Map(late.map((l) => [l.transaction_id, l] as const))
    return rows.map((r) => ({
      id: r.id,
      code: r.txn_code,
      date: r.txn_date,
      type: r.txn_type,
      direction: r.direction,
      amount: parseExactCentavos(r.amount_centavos),
      status: r.approval_status,
      account: accountNames.get(r.account_id) ?? '—',
      category: r.category,
      referenceNo: r.reference_no,
      description: r.description,
      recordedBy: labels.get(r.recorded_by) ?? r.recorded_by,
      recordedOn: manilaDateOf(r.recorded_at),
      approvedBy: r.approved_by ? (labels.get(r.approved_by) ?? r.approved_by) : null,
      approvedOn: r.approved_at ? manilaDateOf(r.approved_at) : null,
      rejectionReason: r.rejection_reason,
      reversesCode: r.reverses_transaction_id
        ? (codes.get(r.reverses_transaction_id) ?? '—')
        : null,
      reversedByCode: reversedBy.get(r.id) ?? null,
      latePosted: latePostedLabel(lateById.get(r.id)),
    }))
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Income and Expenses                                                                         */
/* ------------------------------------------------------------------------------------------ */

export type IncomeExpenseRow = {
  id: string
  kind: 'Income' | 'Expense' | 'Total'
  line: string
  approved: bigint | null
  reversed: bigint | null
  net: bigint
  count: number | null
  reversedCount: number | null
}

export type CategoryLine = {
  kind: 'income' | 'expense'
  category: TxnCategory
  approved: bigint
  reversed: bigint
  net: bigint
  approvedCount: number
  reversedCount: number
}

type SummaryRow = {
  kind: string
  category: TxnCategory
  approved_centavos: BigintValue
  reversed_centavos: BigintValue
  net_centavos: BigintValue
  approved_count: number
  reversed_count: number
}

export function toCategoryLine(r: SummaryRow): CategoryLine {
  const approved = parseExactCentavos(r.approved_centavos)
  const reversed = parseExactCentavos(r.reversed_centavos)
  const net = parseExactCentavos(r.net_centavos)
  if (approved - reversed !== net) throw new Error(`${r.category}: approved − reversed ≠ net`)
  if (r.kind !== 'income' && r.kind !== 'expense') throw new Error(`Unknown kind ${r.kind}`)
  return {
    kind: r.kind,
    category: r.category,
    approved,
    reversed,
    net,
    approvedCount: r.approved_count,
    reversedCount: r.reversed_count,
  }
}

/**
 * Income lines (loan interest first), total income, expense lines, total expenses and the net
 * (income − expenses, asserted). `interest` = Σ verified allocation interest in the range.
 */
export function incomeExpenseRows(
  lines: readonly CategoryLine[],
  interest: { amount: bigint; count: number },
): IncomeExpenseRow[] {
  const income: IncomeExpenseRow[] = [
    {
      id: 'loan_interest',
      kind: 'Income',
      line: 'Loan interest (from repayment allocations)',
      approved: interest.amount,
      reversed: 0n,
      net: interest.amount,
      count: interest.count,
      reversedCount: 0,
    },
  ]
  const expense: IncomeExpenseRow[] = []
  for (const l of lines) {
    const row: IncomeExpenseRow = {
      id: l.category,
      kind: l.kind === 'income' ? 'Income' : 'Expense',
      line: CATEGORY_LABELS[l.category],
      approved: l.approved,
      reversed: l.reversed,
      net: l.net,
      count: l.approvedCount,
      reversedCount: l.reversedCount,
    }
    ;(l.kind === 'income' ? income : expense).push(row)
  }
  const sum = (rows: readonly IncomeExpenseRow[]) => rows.reduce((s, r) => s + r.net, 0n)
  const totalIncome = sum(income)
  const totalExpense = sum(expense)
  const net = totalIncome - totalExpense
  const total = (id: string, line: string, value: bigint): IncomeExpenseRow => ({
    id,
    kind: 'Total',
    line,
    approved: null,
    reversed: null,
    net: value,
    count: null,
    reversedCount: null,
  })
  return [
    ...income,
    total('total_income', 'Total income', totalIncome),
    ...expense,
    total('total_expense', 'Total expenses', totalExpense),
    total('net', 'Net income (income − expenses)', net),
  ]
}

type InterestRow = { paid_on: string; interest_paid_centavos: BigintValue }

/** Σ interest paid by verified repayments dated in [from, to] (allocation, D6/D21). */
export async function fetchInterestIncome(
  client: TypedSupabaseClient,
  from: ISODate | null,
  to: ISODate | null,
): Promise<{ amount: bigint; count: number }> {
  const rows = await fetchAllPages<InterestRow>((f, t) => {
    let q = client
      .from('loan_statement')
      .select('repayment_id, paid_on, interest_paid_centavos::text')
    if (from) q = q.gte('paid_on', from)
    if (to) q = q.lte('paid_on', to)
    return q.order('repayment_id', { ascending: true }).range(f, t)
  })
  const paying = rows.map((r) => parseExactCentavos(r.interest_paid_centavos)).filter((v) => v > 0n)
  return { amount: paying.reduce((s, v) => s + v, 0n), count: paying.length }
}

export async function fetchCategoryLines(
  client: TypedSupabaseClient,
  from: ISODate,
  to: ISODate,
): Promise<CategoryLine[]> {
  const { data, error } = await client
    .rpc('income_expense_summary', { p_from: from, p_to: to })
    .select(
      'kind, category, approved_centavos::text, reversed_centavos::text, net_centavos::text, ' +
        'approved_count, reversed_count',
    )
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as SummaryRow[]).map(toCategoryLine)
}

export const incomeExpensesReport: ReportDefinition<IncomeExpenseRow> = {
  id: 'income-and-expenses',
  title: 'Income and Expenses',
  description:
    'D6 income and expenses by category for a date range: loan interest from verified ' +
    'repayment allocations, receipts and disbursements via income_expense_summary (reversals on ' +
    'their booking date), totals and net income. Transfers are excluded.',
  columns: [
    { id: 'kind', header: 'Kind', type: 'text', value: (r) => r.kind },
    { id: 'line', header: 'Category', type: 'text', value: (r) => r.line },
    { id: 'approved', header: 'Approved', type: 'money', value: (r) => r.approved },
    { id: 'reversed', header: 'Reversed', type: 'money', value: (r) => r.reversed },
    { id: 'net', header: 'Net', type: 'money', value: (r) => r.net },
    { id: 'count', header: 'Entries', type: 'count', value: (r) => r.count },
    { id: 'reversed_count', header: 'Reversals', type: 'count', value: (r) => r.reversedCount },
  ],
  filters: { dateRange: { label: 'Transaction date' } },
  notice:
    'By booking (transaction) date. Transfers, deposits, withdrawals, contributions and loan ' +
    'principal are not income or expense. Profit-period net profit (with D22 late-posted ' +
    'items) is in the Annual Profit Summary.',
  getRowId: (r) => r.id,
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const [lines, interest] = await Promise.all([
      fetchCategoryLines(client, filters.from ?? EARLIEST_DATE, filters.to ?? LATEST_DATE),
      fetchInterestIncome(client, filters.from, filters.to),
    ])
    return incomeExpenseRows(lines, interest)
  },
}

/* ------------------------------------------------------------------------------------------ */
/* Collection Summary                                                                          */
/* ------------------------------------------------------------------------------------------ */

export type CollectionRow = {
  month: string
  contributions: bigint
  contributionCount: number
  interest: bigint
  principal: bigint
  repayments: bigint
  repaymentCount: number
  total: bigint
}

export type ContributionMovement = { date: ISODate; amount: bigint; reversal: boolean }
export type RepaymentMovement = {
  date: ISODate
  amount: bigint
  interest: bigint
  principal: bigint
}

/**
 * One row per month with activity: verified contributions (a reversal counts negatively in its
 * own month), verified repayments split interest / principal (asserted to add up) and the total
 * collections = contributions + repayments (the dashboard definition).
 */
export function collectionRows(
  contributions: readonly ContributionMovement[],
  repayments: readonly RepaymentMovement[],
): CollectionRow[] {
  const rows = new Map<string, CollectionRow>()
  const rowOf = (date: ISODate) => {
    const month = date.slice(0, 7)
    let row = rows.get(month)
    if (!row) {
      row = {
        month,
        contributions: 0n,
        contributionCount: 0,
        interest: 0n,
        principal: 0n,
        repayments: 0n,
        repaymentCount: 0,
        total: 0n,
      }
      rows.set(month, row)
    }
    return row
  }
  for (const c of contributions) {
    const row = rowOf(c.date)
    row.contributions += c.reversal ? -c.amount : c.amount
    row.contributionCount += 1
    row.total = row.contributions + row.repayments
  }
  for (const r of repayments) {
    if (r.interest + r.principal !== r.amount) {
      throw new Error(`Repayment on ${r.date}: amount ≠ interest + principal`)
    }
    const row = rowOf(r.date)
    row.interest += r.interest
    row.principal += r.principal
    row.repayments += r.amount
    row.repaymentCount += 1
    row.total = row.contributions + row.repayments
  }
  return [...rows.values()].sort((a, b) => (a.month < b.month ? -1 : 1))
}

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]
const monthLabel = (month: string) =>
  `${MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month.slice(5, 7)} ${month.slice(0, 4)}`

type ContribRow = {
  txn_date: string
  amount_centavos: BigintValue
  reverses_contribution_id: string | null
}
type RepayRow = {
  paid_on: string
  amount_centavos: BigintValue
  interest_paid_centavos: BigintValue
  principal_paid_centavos: BigintValue
}

export const collectionSummaryReport: ReportDefinition<CollectionRow> = {
  id: 'collection-summary',
  title: 'Collection Summary',
  description:
    'Verified collections by month: member contributions (net of reversals) and loan ' +
    'repayments split into interest and principal. Total = contributions + repayments, the ' +
    'dashboard’s Total Collections definition.',
  columns: [
    { id: 'month', header: 'Month', type: 'text', value: (r) => monthLabel(r.month) },
    {
      id: 'contributions',
      header: 'Contributions',
      type: 'money',
      value: (r) => r.contributions,
      total: true,
    },
    {
      id: 'contribution_count',
      header: 'Contribution entries',
      type: 'count',
      value: (r) => r.contributionCount,
      total: true,
    },
    {
      id: 'interest',
      header: 'Repayments – interest',
      type: 'money',
      value: (r) => r.interest,
      total: true,
    },
    {
      id: 'principal',
      header: 'Repayments – principal',
      type: 'money',
      value: (r) => r.principal,
      total: true,
    },
    {
      id: 'repayments',
      header: 'Repayments',
      type: 'money',
      value: (r) => r.repayments,
      total: true,
    },
    {
      id: 'repayment_count',
      header: 'Repayment entries',
      type: 'count',
      value: (r) => r.repaymentCount,
      total: true,
    },
    { id: 'total', header: 'Total collections', type: 'money', value: (r) => r.total, total: true },
  ],
  filters: { dateRange: { label: 'Collection date' } },
  notice:
    'Verified entries only (pending submissions never count). Profit-Sharing Credits are not ' +
    'collections and are excluded; savings withdrawals are not deducted.',
  getRowId: (r) => r.month,
  totals: { label: 'Total' },
  fetch: async (filters, getClient) => {
    const client = await getClient()
    const [contribs, repays] = await Promise.all([
      fetchAllPages<ContribRow>((from, to) => {
        let q = client
          .from('contribution_details')
          .select('id, txn_date, amount_centavos::text, reverses_contribution_id')
          .eq('status', 'verified')
          .eq('kind', 'contribution')
        if (filters.from) q = q.gte('txn_date', filters.from)
        if (filters.to) q = q.lte('txn_date', filters.to)
        return q.order('id', { ascending: true }).range(from, to)
      }),
      fetchAllPages<RepayRow>((from, to) => {
        let q = client
          .from('loan_statement')
          .select(
            'repayment_id, paid_on, amount_centavos::text, interest_paid_centavos::text, ' +
              'principal_paid_centavos::text',
          )
        if (filters.from) q = q.gte('paid_on', filters.from)
        if (filters.to) q = q.lte('paid_on', filters.to)
        return q.order('repayment_id', { ascending: true }).range(from, to)
      }),
    ])
    return collectionRows(
      contribs.map((c) => ({
        date: c.txn_date,
        amount: parseExactCentavos(c.amount_centavos),
        reversal: c.reverses_contribution_id !== null,
      })),
      repays.map((r) => ({
        date: r.paid_on,
        amount: parseExactCentavos(r.amount_centavos),
        interest: parseExactCentavos(r.interest_paid_centavos),
        principal: parseExactCentavos(r.principal_paid_centavos),
      })),
    )
  },
}
