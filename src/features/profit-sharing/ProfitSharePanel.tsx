/**
 * S32 · steps (4) Calculate and (5) Approve final on the period page (D7, D18, D20, D24).
 *
 * The database calculates (`calculate_profit_shares`): eligibility per the period rules, exact
 * eligible contributions per basis, exact weights, largest-remainder shares (ties → lowest
 * member code). This panel shows the preliminary report with every owner column, a totals row
 * that must reconcile to the distributable profit, a browser cross-check (`calc.ts`, same
 * `allocate()` rule), a per-member breakdown, include/exclude overrides with a reason (each one
 * recalculates), and the final approval. D24: approving marks the distribution "Approved – Ready
 * to Post"; nothing is posted or credited here (posting is S33, "Post Distribution").
 */
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  FormModal,
} from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import {
  useApproveRun,
  useCalculateShares,
  useOwnMemberIds,
  useSetOverride,
  useShareLines,
  useShareRuns,
} from './hooks'
import { crossCheckRun, formatPercent } from './calc'
import { BASIS_LABELS, formatAmount, type GetClient, type ProfitPeriod } from './periods'
import {
  formatDecimalAmount,
  formatRawShare,
  RUN_STATUS_LABELS,
  RUNS_LOAD_FAILED,
  type ShareLine,
  type ShareRun,
} from './shares'

const CALCULABLE = new Set(['reserve_approved', 'calculated', 'approved', 'posted', 'closed'])

const weightOf = (l: ShareLine, run: ShareRun) =>
  l.eligible ? formatPercent(l.units, run.totalUnits) : '0.0000%'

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

function Breakdown({
  line,
  run,
  onClose,
}: {
  line: ShareLine | null
  run: ShareRun
  onClose: () => void
}) {
  return (
    <Dialog open={line !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:left-auto sm:right-0 sm:top-0 sm:h-full sm:max-h-none sm:translate-x-0 sm:translate-y-0 sm:rounded-none">
        {line ? (
          <>
            <DialogTitle className="text-lg font-semibold">
              {`${line.memberCode} · ${line.memberName}`}
            </DialogTitle>
            <DialogDescription>{`Run #${run.runNo} · ${BASIS_LABELS[run.basis]}`}</DialogDescription>
            <dl aria-label="Share breakdown">
              <Row label="Status at cutoff" value={line.statusAtCutoff} />
              <Row label="Joined" value={line.dateJoined} />
              <Row label="Eligibility" value={line.eligible ? 'Eligible' : 'Ineligible'} />
              {line.reason ? <Row label="Reason" value={line.reason} /> : null}
              {line.override ? (
                <Row
                  label="Admin override"
                  value={`${line.override} — ${line.overrideReason ?? ''}`}
                />
              ) : null}
              <Row label="Eligible amount" value={formatDecimalAmount(line.eligibleAmount)} />
              <Row
                label={run.basisDays > 1 ? 'Units (centavo-days)' : 'Units (centavos)'}
                value={line.units.toString()}
              />
              <Row label="Total eligible units (U)" value={run.totalUnits.toString()} />
              <Row label="Weight (units ÷ U)" value={`${weightOf(line, run)} · ${line.weight}`} />
              <Row
                label="Calculated share (distributable × weight)"
                value={formatRawShare(line.rawShare)}
              />
              <Row label="Floor share" value={formatAmount(line.floor)} />
              <Row label="Remainder (of U)" value={line.remainder.toString()} />
              <Row label="Rounding adjustment" value={formatAmount(line.adjustment)} />
              <Row label="Final share" value={formatAmount(line.final)} testId="bd-final" />
            </dl>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

type OverrideTarget = { line: ShareLine; action: 'include' | 'exclude' | 'clear' }

function overrideAction(line: ShareLine): OverrideTarget['action'] {
  if (line.override) return 'clear'
  return line.eligible ? 'exclude' : 'include'
}

const ACTION_LABELS = { include: 'Include', exclude: 'Exclude', clear: 'Clear override' } as const

function OverrideModal({
  target,
  run,
  onClose,
  getClient,
}: {
  target: OverrideTarget | null
  run: ShareRun
  onClose: () => void
  getClient: GetClient
}) {
  const save = useSetOverride(getClient)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const close = () => {
    setReason('')
    setError(null)
    onClose()
  }
  return (
    <FormModal
      open={target !== null}
      onOpenChange={(open) => (open ? undefined : close())}
      title={
        target
          ? `${ACTION_LABELS[target.action]} ${target.line.memberCode}?`
          : 'Override eligibility'
      }
      description="The shares are recalculated at once; the current preliminary run is kept as superseded."
      submitLabel="Save and recalculate"
      onSubmit={async () => {
        if (!target) return
        if (reason.trim() === '') {
          setError('Enter a reason.')
          return
        }
        setError(null)
        await save.mutateAsync({
          p_run: run.id,
          p_member: target.line.memberId,
          p_action: target.action,
          p_reason: reason,
        })
        close()
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor="ov-reason" className="text-sm font-medium">
          Reason
        </label>
        <Input
          id="ov-reason"
          value={reason}
          aria-invalid={error ? true : undefined}
          onChange={(e) => setReason(e.target.value)}
        />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </FormModal>
  )
}

function Report({
  run,
  lines,
  getClient,
  ownMemberIds,
}: {
  run: ShareRun
  lines: ShareLine[]
  getClient: GetClient
  ownMemberIds: readonly string[]
}) {
  const recalc = useCalculateShares(getClient)
  const approve = useApproveRun(getClient)
  const [detail, setDetail] = useState<ShareLine | null>(null)
  const [override, setOverride] = useState<OverrideTarget | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const preliminary = run.status === 'preliminary'
  const problems = crossCheckRun(run, lines)
  const sumFinal = lines.reduce((acc, l) => acc + l.final, 0n)
  const sumFloor = lines.reduce((acc, l) => acc + l.floor, 0n)
  const sumAdj = lines.reduce((acc, l) => acc + l.adjustment, 0n)
  const eligibleUnits = lines.filter((l) => l.eligible).reduce((acc, l) => acc + l.units, 0n)
  const reconciles = sumFinal === run.distributable && sumAdj === run.distributable - sumFloor
  const ownShares = lines.filter((l) => ownMemberIds.includes(l.memberId) && l.final > 0n)

  const columns: DataTableColumn<ShareLine>[] = [
    { id: 'code', header: 'Member ID', accessor: (l) => l.memberCode, sortable: true },
    { id: 'name', header: 'Name', accessor: (l) => l.memberName, sortable: true },
    {
      id: 'eligible',
      header: 'Eligible amount',
      align: 'right',
      accessor: (l) => l.units,
      sortable: true,
      cell: (l) => formatDecimalAmount(l.eligibleAmount),
    },
    {
      id: 'total',
      header: 'Total eligible',
      align: 'right',
      searchable: false,
      cell: () => formatDecimalAmount(run.totalEligible),
    },
    {
      id: 'weight',
      header: 'Weight %',
      align: 'right',
      searchable: false,
      cell: (l) => weightOf(l, run),
    },
    {
      id: 'net',
      header: 'Net profit',
      align: 'right',
      searchable: false,
      cell: () => formatAmount(run.netProfit),
    },
    {
      id: 'reserve',
      header: 'Reserve',
      align: 'right',
      searchable: false,
      cell: () => formatAmount(run.reserve),
    },
    {
      id: 'distributable',
      header: 'Distributable',
      align: 'right',
      searchable: false,
      cell: () => formatAmount(run.distributable),
    },
    {
      id: 'raw',
      header: 'Calculated share',
      align: 'right',
      searchable: false,
      cell: (l) => formatRawShare(l.rawShare),
    },
    {
      id: 'adj',
      header: 'Rounding adjustment',
      align: 'right',
      searchable: false,
      cell: (l) => formatAmount(l.adjustment),
    },
    {
      id: 'final',
      header: 'Final share',
      align: 'right',
      accessor: (l) => l.final,
      sortable: true,
      cell: (l) => <span data-testid={`final-${l.memberCode}`}>{formatAmount(l.final)}</span>,
    },
    {
      id: 'status',
      header: 'Eligibility',
      accessor: (l) => `${l.eligible ? 'Eligible' : 'Ineligible'} ${l.reason ?? ''}`,
      cell: (l) => (
        <span>
          {l.eligible ? 'Eligible' : 'Ineligible'}
          {l.reason ? ` — ${l.reason}` : ''}
          {l.override ? ` (override: ${l.override} — ${l.overrideReason ?? ''})` : ''}
        </span>
      ),
    },
    {
      id: 'actions',
      header: 'Actions',
      searchable: false,
      cell: (l) => (
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            aria-label={`Breakdown for ${l.memberCode}`}
            onClick={() => setDetail(l)}
          >
            Details
          </Button>
          {preliminary ? (
            <Button
              size="sm"
              variant="outline"
              aria-label={`${ACTION_LABELS[overrideAction(l)]} ${l.memberCode}`}
              disabled={overrideAction(l) === 'include' && l.units <= 0n}
              onClick={() => setOverride({ line: l, action: overrideAction(l) })}
            >
              {ACTION_LABELS[overrideAction(l)]}
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <dl aria-label="Run summary">
        <Row
          label="Run"
          value={`#${run.runNo} · ${RUN_STATUS_LABELS[run.status]}`}
          testId="run-status"
        />
        <Row label="Basis" value={BASIS_LABELS[run.basis]} />
        <Row label="Eligible members" value={`${run.eligibleCount} of ${run.memberCount}`} />
        {run.selfApproved ? (
          <Row label="Approval" value="Self-approved (D18)" testId="run-self-approved" />
        ) : null}
      </dl>
      <DataTable
        caption={
          preliminary ? 'Preliminary profit-sharing report' : 'Approved profit-sharing report'
        }
        data={lines}
        columns={columns}
        getRowId={(l) => l.memberId}
        initialPageSize={50}
        pageSizeOptions={[50, 100, 250]}
      />
      <table aria-label="Report totals" className="w-full text-sm">
        <tbody>
          <tr className="border-t font-semibold">
            <th className="py-1 text-left">Totals</th>
            <td className="py-1 text-right tabular-nums" data-testid="tot-eligible">
              {formatDecimalAmount(run.totalEligible)}
            </td>
            <td className="py-1 text-right tabular-nums" data-testid="tot-weight">
              {eligibleUnits === run.totalUnits
                ? '100.0000%'
                : formatPercent(eligibleUnits, run.totalUnits)}
            </td>
            <td className="py-1 text-right tabular-nums" data-testid="tot-floor">
              {`floors ${formatAmount(sumFloor)}`}
            </td>
            <td className="py-1 text-right tabular-nums" data-testid="tot-adjustment">
              {`adjustments ${formatAmount(sumAdj)}`}
            </td>
            <td className="py-1 text-right tabular-nums" data-testid="tot-final">
              {formatAmount(sumFinal)}
            </td>
          </tr>
        </tbody>
      </table>
      <p
        role="status"
        className={reconciles ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}
      >
        {reconciles
          ? `Reconciles: Σ final shares ${formatAmount(sumFinal)} = distributable ${formatAmount(run.distributable)}.`
          : `Does not reconcile: Σ final shares ${formatAmount(sumFinal)} ≠ distributable ${formatAmount(run.distributable)}.`}
      </p>
      <p className="text-sm text-muted-foreground" data-testid="cross-check">
        {problems.length === 0
          ? 'Cross-check: recomputed in the browser with the same largest-remainder rule — identical.'
          : `Cross-check found ${problems.length} difference(s): ${problems.join('; ')}`}
      </p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {preliminary ? (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={recalc.isPending}
            onClick={async () => {
              setError(null)
              try {
                await recalc.mutateAsync({ p_period: run.periodId })
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err))
              }
            }}
          >
            Re-calculate
          </Button>
          <Button disabled={!reconciles || problems.length > 0} onClick={() => setConfirming(true)}>
            Approve final distribution
          </Button>
        </div>
      ) : (
        <p role="note" className="text-sm text-muted-foreground">
          {run.status === 'posted'
            ? `Posted${run.approvedAt ? ` (approved ${run.approvedAt})` : ''}. The Profit-Sharing Credits are in the members' savings; see "Post Distribution" below.`
            : `Approved – Ready to Post${run.approvedAt ? ` (approved ${run.approvedAt})` : ''}. Nothing has been posted to members' savings; posting happens only through "Post Distribution".`}
        </p>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Approve the final distribution?"
        description={`Run #${run.runNo}: ${formatAmount(sumFinal)} to ${run.eligibleCount} member(s). The figures become permanent and the distribution is marked Approved – Ready to Post. Nothing is posted or credited now.`}
        confirmLabel="Approve final"
        onConfirm={async () => {
          await approve.mutateAsync(run.id)
        }}
      >
        {ownShares.length > 0 ? (
          <p role="alert" className="text-sm text-warning" data-testid="self-approval-warning">
            {`Self-approval: your own member record ${ownShares
              .map((l) => `${l.memberCode} receives ${formatAmount(l.final)}`)
              .join(', ')}. The approval will be permanently flagged as self-approved (D18).`}
          </p>
        ) : null}
      </ConfirmDialog>
      <Breakdown line={detail} run={run} onClose={() => setDetail(null)} />
      <OverrideModal
        target={override}
        run={run}
        onClose={() => setOverride(null)}
        getClient={getClient}
      />
    </div>
  )
}

export function ProfitSharePanel({
  period,
  getClient,
}: {
  period: ProfitPeriod
  getClient: GetClient
}) {
  const calculable = CALCULABLE.has(period.status)
  const runs = useShareRuns(period.id, calculable, getClient)
  const current = runs.data?.find((r) => r.status !== 'superseded') ?? null
  const lines = useShareLines(current?.id ?? null, getClient)
  const own = useOwnMemberIds(current?.status === 'preliminary', getClient)
  const calculate = useCalculateShares(getClient)
  const [error, setError] = useState<string | null>(null)
  const history = (runs.data ?? []).filter((r) => r.status === 'superseded')

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">4. Calculate shares · 5. Approve final</h2>
      {!calculable ? (
        <p className="text-sm text-muted-foreground">Approve the reserve first.</p>
      ) : null}
      {runs.isError || lines.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {RUNS_LOAD_FAILED}
        </p>
      ) : null}
      {calculable && runs.data && current === null ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            {`Shares are weighted by each eligible member's ${BASIS_LABELS[period.basis].toLowerCase()} (never split equally) and rounded with the largest-remainder rule so they add up exactly to ${formatAmount(period.distributableProfit ?? 0n)}.`}
          </p>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <div>
            <Button
              disabled={calculate.isPending || period.status !== 'reserve_approved'}
              onClick={async () => {
                setError(null)
                try {
                  await calculate.mutateAsync({ p_period: period.id })
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err))
                }
              }}
            >
              Calculate shares
            </Button>
          </div>
        </div>
      ) : null}
      {current && lines.data ? (
        <Report
          run={current}
          lines={lines.data}
          getClient={getClient}
          ownMemberIds={own.data ?? []}
        />
      ) : null}
      {history.length > 0 ? (
        <ul
          aria-label="Superseded runs"
          className="flex flex-col gap-1 text-sm text-muted-foreground"
        >
          {history.map((r) => (
            <li key={r.id}>
              {[`Run #${r.runNo}`, RUN_STATUS_LABELS[r.status], r.calculatedAt, r.notes]
                .filter(Boolean)
                .join(' · ')}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  )
}
