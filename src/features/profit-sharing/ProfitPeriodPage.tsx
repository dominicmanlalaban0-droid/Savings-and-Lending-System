/**
 * S31 · /admin/profit-sharing/:id — period page with a three-step workflow (D20/D21):
 *   (1) configure dates, basis and eligibility rules (draft only),
 *   (2) review the computed income / expense / interest breakdown (D6, by booking date) and
 *       approve the net profit — optionally overridden with a documented reason,
 *   (3) approve the reserve (fixed amount or percent, half-up per D7) → distributable profit.
 * Approved stages are read-only (the database refuses changes; corrections go through an
 * authorized adjustment, listed at the bottom). (4)–(5) S32: calculate member shares, review the preliminary report, approve final (ProfitSharePanel).
 * (6) S33: Post Distribution — explicit, confirmed posting of the approved shares (PostingViews).
 */
import { useEffect, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Link, useParams } from 'react-router'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { ConfirmDialog } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { todayInManila } from '@/lib/dates'
import { cn } from '@/lib/utils'
import {
  useApproveNetProfit,
  useApproveReserve,
  useNetProfit,
  usePeriodAdjustments,
  useProfitPeriod,
  useUpdateDraft,
} from './hooks'
import {
  BASIS_LABELS,
  configFromPeriod,
  currentStep,
  formatAmount,
  invalidProps,
  LINE_LABELS,
  loadClient,
  netProfitSchema,
  periodConfigSchema,
  previewReserve,
  toConfigArgs,
  toNetProfitArgs,
  type GetClient,
  type NetProfitBreakdown,
  type PeriodConfigValues,
  type ProfitPeriod,
  type ReserveMode,
  type Step,
} from './periods'
import { LatePostingsPanel } from './LatePostingsPanel'
import { PostDistributionPanel } from './PostingViews'
import { ProfitSharePanel } from './ProfitSharePanel'
import { Field, PeriodConfigFields, PeriodStatusBadge, SELECT_CLASS } from './ProfitPeriodsPage'

export const PERIOD_LOAD_FAILED = 'Could not load this profit-sharing period.'
export const BREAKDOWN_LOAD_FAILED = 'Could not compute the net profit.'

const STEPS = [
  'Configure',
  'Net profit',
  'Reserve',
  'Calculate',
  'Approve final',
  'Post distribution',
] as const

function Stepper({ step }: { step: Step }) {
  return (
    <ol aria-label="Workflow steps" className="flex flex-wrap gap-2">
      {STEPS.map((label, i) => {
        const n = i + 1
        const done = n < step
        return (
          <li
            key={label}
            aria-current={n === step ? 'step' : undefined}
            className={cn(
              'rounded-full border px-3 py-1 text-sm',
              n === step && 'border-primary font-medium',
              done && 'text-muted-foreground',
            )}
          >
            {`${n}. ${label}${done ? ' — done' : ''}`}
          </li>
        )
      })}
    </ol>
  )
}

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

/* ---------------------------------------------------------------------------------------------- */

function ConfigureStep({ period, getClient }: { period: ProfitPeriod; getClient: GetClient }) {
  const update = useUpdateDraft(getClient)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const editable = period.status === 'draft'
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<PeriodConfigValues>({
    resolver: zodResolver(periodConfigSchema),
    defaultValues: configFromPeriod(period),
  })
  useEffect(() => {
    reset(configFromPeriod(period))
  }, [period, reset])

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">1. Configure</h2>
      {editable ? (
        <form
          aria-label="Period configuration"
          className="flex flex-col gap-4"
          onSubmit={handleSubmit(async (values) => {
            setError(null)
            setSaved(false)
            try {
              await update.mutateAsync({ id: period.id, args: toConfigArgs(values) })
              setSaved(true)
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err))
            }
          })}
        >
          <PeriodConfigFields prefix="cfg" register={register} errors={errors} />
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {saved ? <p className="text-sm text-muted-foreground">Saved.</p> : null}
          <div>
            <Button type="submit" variant="outline" disabled={update.isPending}>
              Save configuration
            </Button>
          </div>
        </form>
      ) : (
        <dl aria-label="Period configuration">
          <Row label="Period" value={`${period.periodStart} – ${period.periodEnd}`} />
          <Row label="Contribution cutoff" value={period.cutoffDate} />
          <Row label="Calculation date" value={period.calculationDate} />
          <Row label="Basis" value={BASIS_LABELS[period.basis]} />
          <Row
            label="Eligibility"
            value={[
              period.rules.requireActive ? 'active at cutoff' : 'any status',
              `minimum ${formatAmount(period.rules.minEligibleCentavos)}`,
              period.rules.joinedBefore ? `joined before ${period.rules.joinedBefore}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        </dl>
      )}
    </Card>
  )
}

function Breakdown({ data }: { data: NetProfitBreakdown }) {
  const line = (l: { category: string; amount: bigint }) => (
    <tr key={l.category}>
      <td className="py-1">{LINE_LABELS[l.category] ?? l.category}</td>
      <td className="py-1 text-right tabular-nums" data-testid={`np-${l.category}`}>
        {formatAmount(l.amount)}
      </td>
    </tr>
  )
  return (
    <table aria-label="Net profit breakdown" className="w-full text-sm">
      <tbody>
        <tr>
          <th colSpan={2} className="pt-2 text-left font-semibold">
            Income
          </th>
        </tr>
        {data.income.map(line)}
        <tr>
          <th colSpan={2} className="pt-2 text-left font-semibold">
            Expenses
          </th>
        </tr>
        {data.expense.map(line)}
        <tr className="border-t">
          <th className="pt-2 text-left font-semibold">Net profit</th>
          <td className="pt-2 text-right font-semibold tabular-nums" data-testid="np-net_profit">
            {formatAmount(data.netProfit)}
          </td>
        </tr>
      </tbody>
    </table>
  )
}

function NetProfitStep({ period, getClient }: { period: ProfitPeriod; getClient: GetClient }) {
  const breakdown = useNetProfit({ start: period.periodStart, end: period.periodEnd }, getClient)
  const approve = useApproveNetProfit(getClient)
  const [confirming, setConfirming] = useState(false)
  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
  } = useForm<{ override: string; reason: string }>({
    resolver: zodResolver(netProfitSchema),
    defaultValues: { override: '', reason: '' },
  })
  const override = useWatch({ control, name: 'override' })
  const ended = period.periodEnd < todayInManila()
  const live = breakdown.data?.netProfit

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">2. Net profit</h2>
      <p className="text-sm text-muted-foreground">
        Interest from repayment allocations plus fees, penalties and other income, minus expenses —
        approved entries only, by booking date (reversals count in the period they are booked).
        Transfers, deposits, withdrawals, contributions and loan principal are excluded.
      </p>
      {breakdown.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {BREAKDOWN_LOAD_FAILED}
        </p>
      ) : null}
      {breakdown.data ? <Breakdown data={breakdown.data} /> : null}
      {period.status === 'draft' ? (
        <form
          aria-label="Approve net profit"
          className="flex flex-col gap-4"
          onSubmit={handleSubmit(() => setConfirming(true))}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id="np-override"
              label="Override net profit (PHP, optional)"
              error={errors.override?.message}
            >
              <Input
                id="np-override"
                inputMode="decimal"
                {...invalidProps('np-override', errors.override)}
                {...register('override')}
              />
            </Field>
            <Field id="np-reason" label="Override reason" error={errors.reason?.message}>
              <Input
                id="np-reason"
                {...invalidProps('np-reason', errors.reason)}
                {...register('reason')}
              />
            </Field>
          </div>
          {!ended ? (
            <p className="text-sm text-muted-foreground">
              {`The period ends on ${period.periodEnd}; its net profit can be approved from the next day.`}
            </p>
          ) : null}
          <div>
            <Button type="submit" disabled={!ended || !breakdown.data}>
              Approve net profit
            </Button>
          </div>
          <ConfirmDialog
            open={confirming}
            onOpenChange={setConfirming}
            title="Approve the net profit?"
            description={
              override.trim() === ''
                ? `The computed net profit${live === undefined ? '' : ` of ${formatAmount(live)}`} is snapshotted and approved. This cannot be changed except by an authorized adjustment.`
                : 'The override amount is approved together with its reason and the computed snapshot. This cannot be changed except by an authorized adjustment.'
            }
            confirmLabel="Approve"
            onConfirm={handleSubmit(async (values) => {
              await approve.mutateAsync(toNetProfitArgs(period.id, values))
            })}
          />
        </form>
      ) : (
        <dl aria-label="Approved net profit">
          <Row
            label="Computed at approval"
            value={formatAmount(period.computedNetProfit ?? 0n)}
            testId="np-computed"
          />
          {period.overrideNetProfit !== null ? (
            <>
              <Row label="Override" value={formatAmount(period.overrideNetProfit)} />
              <Row label="Reason" value={period.overrideReason ?? ''} />
            </>
          ) : null}
          <Row
            label="Approved net profit"
            value={formatAmount(period.approvedNetProfit ?? 0n)}
            testId="np-approved"
          />
          {live !== undefined &&
          period.computedNetProfit !== null &&
          live !== period.computedNetProfit ? (
            <p role="status" className="text-sm text-warning">
              {`The books for this period changed after approval (now ${formatAmount(live)}). The approved figure stays; restate it only through an authorized adjustment.`}
            </p>
          ) : null}
        </dl>
      )}
    </Card>
  )
}

function ReserveStep({ period, getClient }: { period: ProfitPeriod; getClient: GetClient }) {
  const approve = useApproveReserve(getClient)
  const [mode, setMode] = useState<ReserveMode>('percent')
  const [value, setValue] = useState('')
  const [confirming, setConfirming] = useState(false)
  const net = period.approvedNetProfit

  if (period.status === 'draft' || net === null) {
    return (
      <Card className="flex flex-col gap-2 p-4 sm:p-6">
        <h2 className="text-lg font-semibold">3. Reserve</h2>
        <p className="text-sm text-muted-foreground">Approve the net profit first.</p>
      </Card>
    )
  }

  if (period.status !== 'profit_approved') {
    return (
      <Card className="flex flex-col gap-2 p-4 sm:p-6">
        <h2 className="text-lg font-semibold">3. Reserve</h2>
        <dl aria-label="Approved reserve">
          <Row label="Approved net profit" value={formatAmount(net)} />
          <Row
            label="Reserve"
            value={`${formatAmount(period.approvedReserve ?? 0n)} (${
              period.reserveMode === 'percent' ? `${period.reserveValue ?? ''}%` : 'fixed amount'
            })`}
            testId="rs-reserve"
          />
          <Row
            label="Distributable profit"
            value={formatAmount(period.distributableProfit ?? 0n)}
            testId="rs-distributable"
          />
        </dl>
      </Card>
    )
  }

  const preview = value.trim() === '' ? null : previewReserve(net, mode, value)

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">3. Reserve</h2>
      <form
        aria-label="Approve reserve"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (preview?.ok) setConfirming(true)
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="rs-mode" label="Reserve type">
            <select
              id="rs-mode"
              className={SELECT_CLASS}
              value={mode}
              onChange={(e) => setMode(e.target.value as ReserveMode)}
            >
              <option value="percent">Percent of net profit</option>
              <option value="fixed">Fixed amount</option>
            </select>
          </Field>
          <Field
            id="rs-value"
            label={mode === 'percent' ? 'Reserve (%)' : 'Reserve (PHP)'}
            error={preview && !preview.ok ? preview.error : undefined}
          >
            <Input
              id="rs-value"
              inputMode="decimal"
              value={value}
              {...invalidProps('rs-value', preview && !preview.ok)}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>
        </div>
        <dl>
          <Row label="Approved net profit" value={formatAmount(net)} />
          <Row
            label="Reserve"
            value={preview?.ok ? formatAmount(preview.reserve) : '—'}
            testId="rs-preview-reserve"
          />
          <Row
            label="Distributable profit"
            value={preview?.ok ? formatAmount(preview.distributable) : '—'}
            testId="rs-preview-distributable"
          />
        </dl>
        <div>
          <Button type="submit" disabled={!preview?.ok}>
            Approve reserve
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Approve the reserve?"
        description={
          preview?.ok
            ? `Reserve ${formatAmount(preview.reserve)}; distributable profit ${formatAmount(preview.distributable)}. This cannot be changed except by an authorized adjustment.`
            : undefined
        }
        confirmLabel="Approve"
        onConfirm={async () => {
          if (!preview?.ok) return
          await approve.mutateAsync({
            p_period_id: period.id,
            p_mode: mode,
            p_value: preview.value,
          })
        }}
      />
    </Card>
  )
}

function Adjustments({ periodId, getClient }: { periodId: string; getClient: GetClient }) {
  const adjustments = usePeriodAdjustments(periodId, getClient)
  const rows = adjustments.data ?? []
  if (rows.length === 0) return null
  return (
    <Card className="flex flex-col gap-2 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">Adjustments</h2>
      <ul aria-label="Adjustment history" className="flex flex-col gap-1 text-sm">
        {rows.map((a) => (
          <li key={a.id}>
            {[
              a.adjustment_code,
              a.kind,
              a.status,
              a.adjustment_centavos === null
                ? null
                : `Δ ${formatAmount(BigInt(a.adjustment_centavos))}`,
              a.self_approved ? 'self-approved' : null,
              a.reason,
            ]
              .filter(Boolean)
              .join(' · ')}
          </li>
        ))}
      </ul>
    </Card>
  )
}

export function ProfitPeriodPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const { id = '' } = useParams()
  const period = useProfitPeriod(id, getClient)
  const p = period.data

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={p ? `${p.code} · ${p.name}` : 'Profit-sharing period'}
        description={p ? `${p.periodStart} – ${p.periodEnd}` : undefined}
        actions={
          <Button asChild variant="outline">
            <Link to="/admin/profit-sharing">All periods</Link>
          </Button>
        }
      />
      {period.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {PERIOD_LOAD_FAILED}
        </p>
      ) : null}
      {p ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <PeriodStatusBadge status={p.status} />
            <Stepper step={currentStep(p.status)} />
          </div>
          {p.status !== 'draft' ? (
            <p role="note" className="text-sm text-muted-foreground">
              {`Approved figures are locked. Postings dated ${p.periodStart} – ${p.periodEnd} entered from now on are flagged as late and counted in the period they are entered, unless restated after a reopen.`}
            </p>
          ) : null}
          <ConfigureStep period={p} getClient={getClient} />
          <NetProfitStep period={p} getClient={getClient} />
          <ReserveStep period={p} getClient={getClient} />
          <Adjustments periodId={p.id} getClient={getClient} />
          <ProfitSharePanel period={p} getClient={getClient} />
          <PostDistributionPanel period={p} getClient={getClient} />
          <LatePostingsPanel periodId={p.id} getClient={getClient} />
        </>
      ) : null}
    </div>
  )
}
