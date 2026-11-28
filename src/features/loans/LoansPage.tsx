import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Plus } from 'lucide-react'
import { Link } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { FormModal } from '@/components/ui/dialogs'
import { statusLabel } from '@/components/ui/status-badge'
import { formatPHP, type Centavos } from '@/lib/money'
import { Field, LoanRequestFields } from './ApplyLoanPage'
import {
  useActiveMembers,
  useAdminCreateLoanApplication,
  useAdminLoans,
  useAllLoanBalances,
  useRunOverdueCheck,
} from './hooks'
import { SelfApprovedBadge } from './LoanDetailSections'
import { LoanStatusCell } from './MyLoansPage'
import { SelfReleasedBadge } from './ReleaseLoanSection'
import { formatRate, LIST_BALANCES_LOAD_FAILED } from './views'
import {
  adminLoanRequestSchema,
  EMPTY_LOAN_REQUEST,
  filterLoans,
  formatSubmittedAt,
  LOAN_FILTERS,
  loadClient,
  overdueRunSummary,
  type AdminLoanRequestValues,
  type GetClient,
  type Loan,
  type LoanFilter,
} from './loans'

export const LOANS_LOAD_FAILED = 'Could not load loans.'
export const MEMBERS_LOAD_FAILED = 'Could not load members.'
export const RUN_OVERDUE_LABEL = 'Run overdue check now'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

const invalidProps = (id: string, error: unknown) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

function NewApplicationModal({
  getClient,
  onClose,
}: {
  getClient: GetClient
  onClose: () => void
}) {
  const members = useActiveMembers(getClient)
  const create = useAdminCreateLoanApplication(getClient)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<AdminLoanRequestValues>({
    resolver: zodResolver(adminLoanRequestSchema),
    defaultValues: { member_id: '', ...EMPTY_LOAN_REQUEST },
  })

  return (
    <FormModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title="New loan application for a member"
      description="Creates a Pending application on the member's behalf. It has no effect on any balance until it is approved and released."
      submitLabel="Create application"
      submitDisabled={!members.data}
      onSubmit={handleSubmit(async (values) => {
        await create.mutateAsync(values)
        onClose()
      })}
    >
      {members.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {MEMBERS_LOAD_FAILED}
        </p>
      ) : null}
      <Field id="nla-member" label="Member" error={errors.member_id?.message}>
        <select
          id="nla-member"
          className={SELECT_CLASS}
          {...invalidProps('nla-member', errors.member_id)}
          {...register('member_id')}
        >
          <option value="">Choose an active member…</option>
          {(members.data ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {`${m.member_code} · ${m.full_name}`}
            </option>
          ))}
        </select>
      </Field>
      <LoanRequestFields idPrefix="nla" register={register} errors={errors} />
    </FormModal>
  )
}

/**
 * Admin list of every loan application / loan (S20, S26): principal, rate, status (Overdue
 * reason, D18 self flags), loan date, outstanding principal and posted-unpaid interest (from
 * `loan_balances`, verified repayments only) and next reminder. Detail at /admin/loans/:id.
 */
export function LoansPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const [filter, setFilter] = useState<LoanFilter>('all')
  const [creating, setCreating] = useState(false)
  const loans = useAdminLoans(getClient)
  const balances = useAllLoanBalances(getClient)
  const rows = useMemo(() => filterLoans(loans.data ?? [], filter), [loans.data, filter])
  const overdueCount = useMemo(
    () => (loans.data ?? []).filter((l) => l.status === 'overdue').length,
    [loans.data],
  )
  const runOverdue = useRunOverdueCheck(getClient)

  const balanceOf = (l: Loan) => balances.data?.get(l.id) ?? null
  const money = (c: Centavos | null | undefined) =>
    c === null || c === undefined ? '—' : formatPHP(c)

  const columns: DataTableColumn<Loan>[] = [
    { id: 'code', header: 'Loan ID', accessor: (l) => l.code, sortable: true },
    { id: 'member_code', header: 'Member ID', accessor: (l) => l.memberCode, sortable: true },
    { id: 'borrower', header: 'Borrower', accessor: (l) => l.borrowerName, sortable: true },
    {
      id: 'principal',
      header: 'Principal',
      accessor: (l) => l.principal ?? l.requestedAmount,
      cell: (l) =>
        l.principal !== null ? (
          formatPHP(l.principal)
        ) : (
          <span>
            {formatPHP(l.requestedAmount)}
            <span className="block text-xs text-muted-foreground">requested</span>
          </span>
        ),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    {
      id: 'rate',
      header: 'Rate / month',
      accessor: (l) => l.monthlyRatePercent,
      cell: (l) => (l.monthlyRatePercent === null ? '—' : `${formatRate(l.monthlyRatePercent)}%`),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (l) => l.status,
      cell: (l) => (
        <div className="flex flex-col items-start gap-1">
          <LoanStatusCell loan={l} />
          {l.selfApproved ? <SelfApprovedBadge status={l.status} /> : null}
          {l.selfReleased ? <SelfReleasedBadge /> : null}
        </div>
      ),
      sortable: true,
      searchable: false,
    },
    {
      id: 'loan_date',
      header: 'Loan date',
      accessor: (l) => l.loanDate,
      cell: (l) => l.loanDate ?? '—',
      sortable: true,
      searchable: false,
    },
    {
      id: 'outstanding',
      header: 'Outstanding principal',
      accessor: (l) => balanceOf(l)?.principalOutstanding,
      cell: (l) => money(balanceOf(l)?.principalOutstanding),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    {
      id: 'unpaid_interest',
      header: 'Unpaid interest (posted)',
      accessor: (l) => balanceOf(l)?.unpaidInterestPosted,
      cell: (l) => money(balanceOf(l)?.unpaidInterestPosted),
      sortable: true,
      searchable: false,
      align: 'right',
    },
    {
      id: 'next_reminder',
      header: 'Next reminder',
      accessor: (l) => l.nextReminderDate,
      cell: (l) => l.nextReminderDate ?? '—',
      sortable: true,
      searchable: false,
    },
    {
      id: 'submitted',
      header: 'Applied on',
      accessor: (l) => l.submittedAt,
      cell: (l) => formatSubmittedAt(l.submittedAt),
      sortable: true,
      searchable: false,
    },
    { id: 'purpose', header: 'Purpose', accessor: (l) => l.purpose },
    {
      id: 'actions',
      header: 'Actions',
      accessor: (l) => l.status,
      cell: (l) =>
        l.status === 'pending' ? (
          <Button variant="outline" size="sm" asChild>
            <Link to={`/admin/loans/${l.id}`} aria-label={`Review ${l.code}`}>
              Review
            </Link>
          </Button>
        ) : (
          <Link
            to={`/admin/loans/${l.id}`}
            className="text-sm underline underline-offset-2"
            aria-label={`View ${l.code}`}
          >
            View
          </Link>
        ),
      searchable: false,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Loans"
        description="Loan applications and loans. Pending applications have no effect on any balance."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={runOverdue.isPending}
              onClick={() => runOverdue.mutate()}
            >
              {runOverdue.isPending ? 'Checking…' : RUN_OVERDUE_LABEL}
            </Button>
            <Button type="button" onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" />
              New application for member
            </Button>
          </div>
        }
      />
      {runOverdue.isSuccess ? (
        <p role="status" className="text-sm">
          {overdueRunSummary(runOverdue.data)}
        </p>
      ) : null}
      {runOverdue.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {`The overdue check failed: ${runOverdue.error.message}`}
        </p>
      ) : null}
      <Card className="p-4 sm:p-6">
        {loans.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {LOANS_LOAD_FAILED}
          </p>
        ) : null}
        {balances.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {LIST_BALANCES_LOAD_FAILED}
          </p>
        ) : null}
        <DataTable
          caption="Loans"
          searchPlaceholder="Search loan ID, member, purpose…"
          data={rows}
          columns={columns}
          getRowId={(l) => l.id}
          loading={loans.isLoading}
          initialSort={{ columnId: 'submitted', direction: 'desc' }}
          emptyMessage={filter === 'all' ? 'No loan applications yet.' : 'No loans in this status.'}
          toolbar={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={filter === 'overdue' ? 'default' : 'outline'}
                aria-pressed={filter === 'overdue'}
                onClick={() => setFilter(filter === 'overdue' ? 'all' : 'overdue')}
              >
                {`Overdue only (${overdueCount})`}
              </Button>
              <label className="flex items-center gap-2 text-sm">
                <span className="font-medium">Status</span>
                <select
                  aria-label="Filter by status"
                  className="flex h-9 rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value as LoanFilter)}
                >
                  {LOAN_FILTERS.map((s) => (
                    <option key={s} value={s}>
                      {s === 'all' ? 'All' : statusLabel(s)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          }
        />
      </Card>
      {creating ? (
        <NewApplicationModal getClient={getClient} onClose={() => setCreating(false)} />
      ) : null}
    </div>
  )
}
