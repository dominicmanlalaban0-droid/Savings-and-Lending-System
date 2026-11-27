import { useState, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { Input } from '@/components/ui/input'
import {
  ALLOCATION_BUCKETS,
  settingsFormSchema,
  toFormValues,
  type SettingsFormInput,
  type SettingsFormValues,
  type SystemSettings,
} from './settings'
import { loadClient, useSettings, useUpdateSettings, type GetClient } from './useSettings'

export const SAVE_SUCCESS = 'Settings saved.'
export const SAVE_FAILED = 'Could not save settings.'
export const LOAD_FAILED = 'Could not load settings.'

const SELECT_CLASS =
  'flex h-9 w-full rounded-md border border-border bg-transparent px-3 py-1 text-base shadow-xs md:text-sm'

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string
  label: string
  hint?: string
  error?: string
  children: ReactNode
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {hint && !error ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

const invalid = (id: string, error?: string) =>
  error ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {}

function SettingsForm({ settings, getClient }: { settings: SystemSettings; getClient: GetClient }) {
  const save = useUpdateSettings(getClient)
  const [status, setStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<SettingsFormInput, unknown, SettingsFormValues>({
    resolver: zodResolver(settingsFormSchema),
    defaultValues: toFormValues(settings),
  })

  const onSubmit = handleSubmit(async (values) => {
    setStatus(null)
    try {
      const saved = await save.mutateAsync(values)
      reset(toFormValues(saved))
      setStatus({ kind: 'success', text: SAVE_SUCCESS })
    } catch (e) {
      setStatus({
        kind: 'error',
        text: e instanceof Error && e.message ? `${SAVE_FAILED} ${e.message}` : SAVE_FAILED,
      })
    }
  })

  const e = {
    org_name: errors.org_name?.message,
    locale: errors.locale?.message,
    member_code_prefix: errors.member_code_prefix?.message,
    member_code_digits: errors.member_code_digits?.message,
    default_interest_rate_monthly: errors.default_interest_rate_monthly?.message,
    default_interest_method: errors.default_interest_method?.message,
    allocation_order: errors.allocation_order?.message ?? errors.allocation_order?.root?.message,
    grace_period_days: errors.grace_period_days?.message,
    penalty_rate_monthly: errors.penalty_rate_monthly?.message,
    reserve_percent: errors.reserve_percent?.message,
  }

  return (
    <form noValidate onSubmit={onSubmit} className="space-y-6" aria-label="System settings">
      {status ? (
        <p
          role={status.kind === 'success' ? 'status' : 'alert'}
          className={
            status.kind === 'success'
              ? 'rounded-md bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-400'
              : 'rounded-md bg-destructive/10 p-3 text-sm text-destructive'
          }
        >
          {status.text}
        </p>
      ) : null}

      <Card className="grid gap-4 p-6 sm:grid-cols-2">
        <h2 className="text-lg font-semibold sm:col-span-2">Organisation</h2>
        <Field id="org_name" label="Organisation name" error={e.org_name}>
          <Input id="org_name" {...invalid('org_name', e.org_name)} {...register('org_name')} />
        </Field>
        <Field id="currency" label="Currency" hint="Fixed: all amounts are stored in PHP (D1).">
          <Input id="currency" value={settings.currency} readOnly disabled />
        </Field>
        <Field id="locale" label="Locale" error={e.locale}>
          <Input id="locale" {...invalid('locale', e.locale)} {...register('locale')} />
        </Field>
      </Card>

      <Card className="grid gap-4 p-6 sm:grid-cols-2">
        <h2 className="text-lg font-semibold sm:col-span-2">Member ID format</h2>
        <Field
          id="member_code_prefix"
          label="Prefix"
          hint="Applies to new members only; existing IDs never change."
          error={e.member_code_prefix}
        >
          <Input
            id="member_code_prefix"
            {...invalid('member_code_prefix', e.member_code_prefix)}
            {...register('member_code_prefix')}
          />
        </Field>
        <Field id="member_code_digits" label="Digits" error={e.member_code_digits}>
          <Input
            id="member_code_digits"
            inputMode="numeric"
            {...invalid('member_code_digits', e.member_code_digits)}
            {...register('member_code_digits')}
          />
        </Field>
      </Card>

      <Card className="grid gap-4 p-6 sm:grid-cols-2">
        <h2 className="text-lg font-semibold sm:col-span-2">Loans</h2>
        <Field
          id="default_interest_rate_monthly"
          label="Default interest rate (% per month)"
          error={e.default_interest_rate_monthly}
        >
          <Input
            id="default_interest_rate_monthly"
            inputMode="decimal"
            {...invalid('default_interest_rate_monthly', e.default_interest_rate_monthly)}
            {...register('default_interest_rate_monthly')}
          />
        </Field>
        <Field
          id="default_interest_method"
          label="Default interest method"
          error={e.default_interest_method}
        >
          <select
            id="default_interest_method"
            className={SELECT_CLASS}
            {...register('default_interest_method')}
          >
            <option value="flat">Flat (add-on)</option>
            <option value="diminishing">Diminishing balance</option>
          </select>
        </Field>
        <fieldset className="space-y-2 sm:col-span-2">
          <legend className="text-sm font-medium">Repayment allocation order</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <select
                key={i}
                aria-label={`Allocation step ${i + 1}`}
                className={SELECT_CLASS}
                {...register(`allocation_order.${i}` as const)}
              >
                {ALLOCATION_BUCKETS.map((b) => (
                  <option key={b} value={b}>
                    {b[0]?.toUpperCase() + b.slice(1)}
                  </option>
                ))}
              </select>
            ))}
          </div>
          {e.allocation_order ? (
            <p className="text-sm text-destructive">{e.allocation_order}</p>
          ) : null}
        </fieldset>
        <Field id="grace_period_days" label="Grace period (days)" error={e.grace_period_days}>
          <Input
            id="grace_period_days"
            inputMode="numeric"
            {...invalid('grace_period_days', e.grace_period_days)}
            {...register('grace_period_days')}
          />
        </Field>
        <div className="flex items-center gap-2 self-end pb-2">
          <input id="penalty_enabled" type="checkbox" {...register('penalty_enabled')} />
          <label htmlFor="penalty_enabled" className="text-sm font-medium">
            Penalties enabled
          </label>
        </div>
        <Field
          id="penalty_rate_monthly"
          label="Penalty rate (% per month)"
          error={e.penalty_rate_monthly}
        >
          <Input
            id="penalty_rate_monthly"
            inputMode="decimal"
            {...invalid('penalty_rate_monthly', e.penalty_rate_monthly)}
            {...register('penalty_rate_monthly')}
          />
        </Field>
      </Card>

      <Card className="grid gap-4 p-6 sm:grid-cols-2">
        <h2 className="text-lg font-semibold sm:col-span-2">Profit sharing</h2>
        <Field id="reserve_percent" label="Reserve (% of profit)" error={e.reserve_percent}>
          <Input
            id="reserve_percent"
            inputMode="decimal"
            {...invalid('reserve_percent', e.reserve_percent)}
            {...register('reserve_percent')}
          />
        </Field>
      </Card>

      <div className="flex justify-end">
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Saving…' : 'Save settings'}
        </Button>
      </div>
    </form>
  )
}

/** `/admin/settings` — view and change the organisation's rules (admin only). */
export function SettingsPage({ getClient = loadClient }: { getClient?: GetClient }) {
  const { data, error, isPending } = useSettings(getClient)
  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Organisation rules used across members, loans and profit sharing. Changes are audited."
      />
      {isPending ? (
        <p className="text-sm text-muted-foreground">Loading settings…</p>
      ) : error ? (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {LOAD_FAILED} {error.message}
        </p>
      ) : (
        <SettingsForm settings={data} getClient={getClient} />
      )}
    </div>
  )
}
