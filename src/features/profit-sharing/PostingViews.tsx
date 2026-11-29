/**
 * S33 · "Post Distribution" step on the period page and the admin distribution summary page
 * (D18, D23, D24).
 *
 * D24: approval and posting are separate. The "Post Distribution" button is enabled only while
 * the distribution is "Approved – Ready to Post"; it opens a confirmation showing the summary
 * fields (financial year / period, distributable profit, eligible members, total distribution,
 * reserve, total to credit), the warning that posting cannot be casually undone, and asks the
 * admin to type the period code. Only then is `post_profit_share_distribution` called. A stale
 * approval (books changed) can be withdrawn with a reason and recalculated.
 */
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { useProfitPeriod, useShareRuns } from './hooks'
import { formatAmount, loadClient, type GetClient, type ProfitPeriod } from './periods'
import {
  CREDIT_REVERSAL_LABEL,
  CREDIT_TYPE_LABEL,
  CREDITS_LOAD_FAILED,
  POSTING_WARNING,
  signedCredit,
  SUMMARY_LOAD_FAILED,
  usePeriodCredits,
  usePostDistribution,
  usePostingSummary,
  useReverseCredit,
  useSupersedeRun,
  type Credit,
  type PostingSummary,
} from './posting'
import { RUN_STATUS_LABELS } from './shares'

function Row({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex justify-between gap-4 py-1 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  )
}

/** The D24 summary fields, shared by the confirmation dialog and the summary page. */
function SummaryFields({ s, label }: { s: PostingSummary; label: string }) {
  return (
    <dl aria-label={label}>
      <Row
        label="Financial year / period"
        value={`${s.periodCode} · ${s.periodName} (${s.periodStart} – ${s.periodEnd})`}
        testId="ps-period"
      />
      <Row label="Net profit" value={formatAmount(s.netProfit)} testId="ps-net" />
      <Row label="Reserve allocation" value={formatAmount(s.reserve)} testId="ps-reserve" />
      <Row
        label="Total distributable profit"
        value={formatAmount(s.distributable)}
        testId="ps-distributable"
      />
      <Row
        label="Number of eligible members"
        value={String(s.eligibleMembers)}
        testId="ps-eligible"
      />
      <Row
        label="Total distribution amount"
        value={formatAmount(s.totalDistribution)}
        testId="ps-distribution"
      />
      <Row
        label="Total amount to be credited"
        value={`${formatAmount(s.totalToCredit)} to ${s.creditedMembers} member(s)`}
        testId="ps-to-credit"
      />
    </dl>
  )
}

function ReasonField({
  id,
  value,
  error,
  onChange,
}: {
  id: string
  value: string
  error: string | null
  onChange: (v: string) => void
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        Reason
      </label>
      <Input
        id={id}
        value={value}
        aria-invalid={error ? true : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/* ---------------------------------------------------------------------------------------------- */
/* Step 6 · Post Distribution (period page)                                                        */
/* ---------------------------------------------------------------------------------------------- */

export function PostDistributionPanel({
  period,
  getClient,
}: {
  period: ProfitPeriod
  getClient: GetClient
}) {
  const relevant = period.status === 'approved' || period.status === 'posted'
  const runs = useShareRuns(period.id, relevant, getClient)
  const run = runs.data?.find((r) => r.status === 'approved' || r.status === 'posted') ?? null
  const summary = usePostingSummary(run?.id ?? null, getClient)
  const post = usePostDistribution(getClient)
  const supersede = useSupersedeRun(getClient)
  const [posting, setPosting] = useState(false)
  const [code, setCode] = useState('')
  const [withdrawing, setWithdrawing] = useState(false)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)

  const readyToPost = period.status === 'approved' && run?.status === 'approved'
  const s = summary.data
  const closePost = () => {
    setPosting(false)
    setCode('')
  }
  const closeWithdraw = () => {
    setWithdrawing(false)
    setReason('')
    setReasonError(null)
  }

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">6. Post Distribution</h2>
      {!relevant ? (
        <p className="text-sm text-muted-foreground">
          Approve the final distribution first. Approval never posts anything.
        </p>
      ) : null}
      {summary.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {SUMMARY_LOAD_FAILED}
        </p>
      ) : null}
      {run && s ? (
        <>
          <p className="text-sm" data-testid="post-status">
            {`Status: ${RUN_STATUS_LABELS[run.status]}`}
          </p>
          <SummaryFields s={s} label="Distribution summary" />
          {readyToPost && s.booksCurrent === false ? (
            <p role="alert" className="text-sm text-destructive" data-testid="books-stale">
              The books changed since the calculation: posting will be refused. Withdraw the
              approval and recalculate.
            </p>
          ) : null}
          {s.alreadyPosted ? (
            <p role="note" className="text-sm text-muted-foreground">
              {`Posted: ${s.postedCreditCount} Profit-Sharing Credit(s) totalling ${formatAmount(s.postedCreditTotal)}${s.postingSelfApproved ? ' · self-posted (D18)' : ''}. `}
              <Link className="underline" to={`/admin/profit-sharing/${period.id}/distribution`}>
                View distribution summary
              </Link>
            </p>
          ) : null}
          {result ? (
            <p role="status" className="text-sm">
              {result}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button disabled={!readyToPost} onClick={() => setPosting(true)}>
              Post Distribution
            </Button>
            <Button variant="outline" disabled={!readyToPost} onClick={() => setWithdrawing(true)}>
              Withdraw approval &amp; recalculate
            </Button>
          </div>
          <FormModal
            open={posting}
            onOpenChange={(open) => (open ? setPosting(true) : closePost())}
            title={`Post the ${s.periodCode} distribution?`}
            description="Creates one Profit-Sharing Credit in each eligible member's savings."
            submitLabel="Post distribution"
            submitDisabled={code.trim() !== s.periodCode}
            onSubmit={async () => {
              const r = await post.mutateAsync({ runId: s.runId, confirmCode: code })
              setResult(
                `${r.alreadyPosted ? 'Already posted' : 'Posted'}: ${r.creditCount} credit(s) totalling ${formatAmount(r.totalCredited)}.`,
              )
              closePost()
            }}
          >
            <SummaryFields s={s} label="Posting confirmation summary" />
            <p role="alert" className="text-sm text-warning" data-testid="posting-warning">
              {POSTING_WARNING}
            </p>
            {s.ownCredit > 0n ? (
              <p className="text-sm text-warning" data-testid="self-posting-warning">
                {`Your own member record receives ${formatAmount(s.ownCredit)}; the posting will be permanently flagged as self-posted (D18).`}
              </p>
            ) : null}
            <div className="flex flex-col gap-1">
              <label htmlFor="post-confirm" className="text-sm font-medium">
                {`Type ${s.periodCode} to confirm`}
              </label>
              <Input id="post-confirm" value={code} onChange={(e) => setCode(e.target.value)} />
            </div>
          </FormModal>
          <FormModal
            open={withdrawing}
            onOpenChange={(open) => (open ? setWithdrawing(true) : closeWithdraw())}
            title="Withdraw the approval and recalculate?"
            description="The approved run is kept as superseded with your reason; the period returns to Reserve approved so the shares can be recalculated and approved again. Nothing has been posted."
            submitLabel="Withdraw approval"
            onSubmit={async () => {
              if (reason.trim() === '') {
                setReasonError('Enter a reason.')
                return
              }
              setReasonError(null)
              await supersede.mutateAsync({ runId: s.runId, reason })
              closeWithdraw()
            }}
          >
            <ReasonField
              id="withdraw-reason"
              value={reason}
              error={reasonError}
              onChange={setReason}
            />
          </FormModal>
        </>
      ) : null}
    </Card>
  )
}

/* ---------------------------------------------------------------------------------------------- */
/* /admin/profit-sharing/:id/distribution — per-period summary: totals, members, credits           */
/* ---------------------------------------------------------------------------------------------- */

export function ProfitShareSummaryPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const { id = '' } = useParams()
  const period = useProfitPeriod(id, getClient)
  const runs = useShareRuns(id, true, getClient)
  const run = runs.data?.find((r) => r.status === 'posted') ?? null
  const summary = usePostingSummary(run?.id ?? null, getClient)
  const credits = usePeriodCredits(id, run !== null, getClient)
  const reverse = useReverseCredit(getClient)
  const [target, setTarget] = useState<Credit | null>(null)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<string | null>(null)

  const rows = credits.data ?? []
  const reversedTotal = rows.filter((c) => c.reversesId).reduce((a, c) => a + c.amount, 0n)
  const netCredited = rows.reduce((a, c) => a + signedCredit(c), 0n)
  const close = () => {
    setTarget(null)
    setReason('')
    setReasonError(null)
  }

  const columns: DataTableColumn<Credit>[] = [
    { id: 'code', header: 'Credit ID', accessor: (c) => c.code, sortable: true },
    { id: 'member', header: 'Member ID', accessor: (c) => c.memberCode, sortable: true },
    { id: 'name', header: 'Name', accessor: (c) => c.memberName },
    {
      id: 'type',
      header: 'Type',
      accessor: (c) => (c.reversesId ? CREDIT_REVERSAL_LABEL : CREDIT_TYPE_LABEL),
      searchable: false,
    },
    {
      id: 'amount',
      header: 'Amount',
      align: 'right',
      searchable: false,
      accessor: (c) => signedCredit(c),
      cell: (c) => <span data-testid={`credit-${c.code}`}>{formatAmount(signedCredit(c))}</span>,
    },
    { id: 'posted', header: 'Posted on', accessor: (c) => c.postedOn, searchable: false },
    {
      id: 'note',
      header: 'Notes',
      searchable: false,
      cell: (c) =>
        [
          c.reason ? `Reason: ${c.reason}` : null,
          c.reversedById ? 'Reversed' : null,
          c.selfPosted ? 'Self-posted (D18)' : null,
        ]
          .filter(Boolean)
          .join(' · '),
    },
    {
      id: 'actions',
      header: 'Actions',
      searchable: false,
      cell: (c) =>
        c.reversesId === null && c.reversedById === null ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Reverse ${c.code}`}
            onClick={() => setTarget(c)}
          >
            Reverse
          </Button>
        ) : null,
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={period.data ? `${period.data.code} · Distribution summary` : 'Distribution summary'}
        description="Profit-Sharing Credits posted to members' savings (D23)."
        actions={
          <Button asChild variant="outline">
            <Link to={`/admin/profit-sharing/${id}`}>Back to period</Link>
          </Button>
        }
      />
      {summary.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {SUMMARY_LOAD_FAILED}
        </p>
      ) : null}
      {runs.data && run === null ? (
        <p className="text-sm text-muted-foreground">This distribution has not been posted.</p>
      ) : null}
      {summary.data ? (
        <Card className="flex flex-col gap-2 p-4 sm:p-6">
          <SummaryFields s={summary.data} label="Distribution totals" />
          <dl aria-label="Credit totals">
            <Row
              label="Credits posted"
              value={`${summary.data.postedCreditCount} · ${formatAmount(summary.data.postedCreditTotal)}`}
              testId="sum-posted"
            />
            <Row label="Reversed" value={formatAmount(reversedTotal)} testId="sum-reversed" />
            <Row label="Net credited" value={formatAmount(netCredited)} testId="sum-net" />
          </dl>
        </Card>
      ) : null}
      {credits.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {CREDITS_LOAD_FAILED}
        </p>
      ) : null}
      {run ? (
        <DataTable
          caption="Profit-Sharing Credits"
          searchPlaceholder="Search member or credit…"
          data={rows}
          columns={columns}
          getRowId={(c) => c.id}
          loading={credits.isLoading}
          initialSort={{ columnId: 'code', direction: 'asc' }}
          emptyMessage="No credits."
        />
      ) : null}
      <FormModal
        open={target !== null}
        onOpenChange={(open) => (open ? undefined : close())}
        title={target ? `Reverse ${target.code} (${target.memberCode})?` : 'Reverse credit'}
        description="A linked reversal is recorded with your reason; the original credit and the posted distribution never change. Refused if the member's savings would go below zero."
        submitLabel="Reverse credit"
        onSubmit={async () => {
          if (!target) return
          if (reason.trim() === '') {
            setReasonError('Enter a reason.')
            return
          }
          setReasonError(null)
          await reverse.mutateAsync({ creditId: target.id, reason })
          close()
        }}
      >
        <ReasonField id="reverse-reason" value={reason} error={reasonError} onChange={setReason} />
      </FormModal>
    </div>
  )
}
