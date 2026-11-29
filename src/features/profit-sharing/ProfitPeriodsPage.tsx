/**
 * S31 · /admin/profit-sharing (spec M7, D20, D21): the list of financial / profit-sharing
 * periods and "New period" (defaults to the current calendar year, Jan 1 – Dec 31). Each row
 * opens the period page (configure → approve net profit → approve reserve).
 */
import { useState } from 'react'
import { useForm, type FieldErrors, type UseFormRegister } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useNavigate } from 'react-router'
import { Plus } from 'lucide-react'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { FormModal } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { useCreatePeriod, useProfitPeriods } from './hooks'
import {
  BASES,
  BASIS_LABELS,
  calendarYearDefaults,
  configDefaults,
  currentYear,
  formatAmount,
  invalidProps,
  loadClient,
  periodConfigSchema,
  STATUS_LABELS,
  toConfigArgs,
  type GetClient,
  type PeriodConfigValues,
  type PeriodStatus,
  type ProfitPeriod,
} from './periods'

export const PERIODS_LOAD_FAILED = 'Could not load the profit-sharing periods.'

export const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm aria-invalid:border-destructive'

const STATUS_TONES: Record<PeriodStatus, 'neutral' | 'info' | 'success' | 'warning'> = {
  draft: 'neutral',
  profit_approved: 'info',
  reserve_approved: 'success',
  calculated: 'info',
  approved: 'success',
  posted: 'success',
  closed: 'neutral',
}

export function PeriodStatusBadge({ status }: { status: PeriodStatus }) {
  return <StatusBadge status={status} tone={STATUS_TONES[status]} label={STATUS_LABELS[status]} />
}

export function Field({
  id,
  label,
  error,
  children,
}: {
  id: string
  label: string
  error?: string | undefined
  children: React.ReactNode
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/** Dates, basis and eligibility rules (shared by "New period" and the draft step). */
export function PeriodConfigFields({
  prefix,
  register,
  errors,
  disabled = false,
}: {
  prefix: string
  register: UseFormRegister<PeriodConfigValues>
  errors: FieldErrors<PeriodConfigValues>
  disabled?: boolean
}) {
  const id = (k: string) => `${prefix}-${k}`
  const date = (
    k: 'period_start' | 'period_end' | 'cutoff_date' | 'calculation_date',
    label: string,
  ) => (
    <Field id={id(k)} label={label} error={errors[k]?.message}>
      <Input
        id={id(k)}
        type="date"
        disabled={disabled}
        {...invalidProps(id(k), errors[k])}
        {...register(k)}
      />
    </Field>
  )
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Field id={id('name')} label="Name" error={errors.name?.message}>
          <Input
            id={id('name')}
            disabled={disabled}
            {...invalidProps(id('name'), errors.name)}
            {...register('name')}
          />
        </Field>
      </div>
      {date('period_start', 'Period start')}
      {date('period_end', 'Period end')}
      {date('cutoff_date', 'Contribution cutoff date')}
      {date('calculation_date', 'Calculation date')}
      <div className="sm:col-span-2">
        <Field id={id('basis')} label="Eligible amount basis" error={errors.basis?.message}>
          <select
            id={id('basis')}
            className={SELECT_CLASS}
            disabled={disabled}
            {...register('basis')}
          >
            {BASES.map((b) => (
              <option key={b} value={b}>
                {BASIS_LABELS[b]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field
        id={id('min_eligible')}
        label="Minimum eligible amount (PHP)"
        error={errors.min_eligible?.message}
      >
        <Input
          id={id('min_eligible')}
          inputMode="decimal"
          disabled={disabled}
          {...invalidProps(id('min_eligible'), errors.min_eligible)}
          {...register('min_eligible')}
        />
      </Field>
      <Field
        id={id('joined_before')}
        label="Joined before (optional)"
        error={errors.joined_before?.message}
      >
        <Input
          id={id('joined_before')}
          type="date"
          disabled={disabled}
          {...register('joined_before')}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" disabled={disabled} {...register('require_active')} />
        Only members active at the cutoff date are eligible
      </label>
    </div>
  )
}

function NewPeriodModal({
  open,
  onClose,
  getClient,
}: {
  open: boolean
  onClose: () => void
  getClient: GetClient
}) {
  const navigate = useNavigate()
  const create = useCreatePeriod(getClient)
  const [year, setYear] = useState(String(currentYear()))
  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors },
  } = useForm<PeriodConfigValues>({
    resolver: zodResolver(periodConfigSchema),
    defaultValues: configDefaults(currentYear()),
  })

  const changeYear = (value: string) => {
    setYear(value)
    const y = Number(value)
    if (!/^\d{4}$/.test(value) || y < 2000) return
    const d = calendarYearDefaults(y)
    setValue('name', `Financial year ${y}`)
    setValue('period_start', d.period_start)
    setValue('period_end', d.period_end)
    setValue('cutoff_date', d.cutoff_date)
    setValue('calculation_date', d.calculation_date)
  }

  return (
    <FormModal
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          reset(configDefaults(currentYear()))
          setYear(String(currentYear()))
          onClose()
        }
      }}
      title="New profit-sharing period"
      description="Defaults to the calendar year. Periods may not overlap. Dates and rules stay editable until the net profit is approved."
      submitLabel="Create period"
      onSubmit={handleSubmit(async (values) => {
        const id = await create.mutateAsync(toConfigArgs(values))
        onClose()
        void navigate(`/admin/profit-sharing/${id}`)
      })}
    >
      <Field id="np-year" label="Financial year">
        <Input
          id="np-year"
          inputMode="numeric"
          value={year}
          onChange={(e) => changeYear(e.target.value)}
        />
      </Field>
      <PeriodConfigFields prefix="np" register={register} errors={errors} />
    </FormModal>
  )
}

export function ProfitPeriodsPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const periods = useProfitPeriods(getClient)
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)

  const columns: DataTableColumn<ProfitPeriod>[] = [
    { id: 'code', header: 'Period', accessor: (p) => p.code, sortable: true },
    { id: 'name', header: 'Name', accessor: (p) => p.name },
    {
      id: 'dates',
      header: 'Dates',
      accessor: (p) => p.periodStart,
      cell: (p) => `${p.periodStart} – ${p.periodEnd}`,
      sortable: true,
      searchable: false,
    },
    { id: 'cutoff', header: 'Cutoff', accessor: (p) => p.cutoffDate, searchable: false },
    {
      id: 'status',
      header: 'Status',
      accessor: (p) => STATUS_LABELS[p.status],
      cell: (p) => <PeriodStatusBadge status={p.status} />,
    },
    {
      id: 'net',
      header: 'Approved net profit',
      accessor: (p) => p.approvedNetProfit,
      cell: (p) => (p.approvedNetProfit === null ? '—' : formatAmount(p.approvedNetProfit)),
      searchable: false,
      align: 'right',
    },
    {
      id: 'distributable',
      header: 'Distributable',
      accessor: (p) => p.distributableProfit,
      cell: (p) => (p.distributableProfit === null ? '—' : formatAmount(p.distributableProfit)),
      searchable: false,
      align: 'right',
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Profit Sharing"
        description="Financial periods: configure, approve the net profit, then the reserve. Member shares are calculated in the next step."
        actions={
          <Button type="button" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            New period
          </Button>
        }
      />
      {periods.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {PERIODS_LOAD_FAILED}
        </p>
      ) : null}
      <Card className="p-4 sm:p-6">
        <DataTable
          caption="Profit-sharing periods"
          searchPlaceholder="Search period or name…"
          data={periods.data ?? []}
          columns={columns}
          getRowId={(p) => p.id}
          loading={periods.isLoading}
          initialSort={{ columnId: 'dates', direction: 'desc' }}
          emptyMessage="No periods yet. Create one to start."
          onRowClick={(p) => void navigate(`/admin/profit-sharing/${p.id}`)}
          rowLabel={(p) => `Open ${p.code}`}
        />
      </Card>
      <NewPeriodModal open={creating} onClose={() => setCreating(false)} getClient={getClient} />
    </div>
  )
}
