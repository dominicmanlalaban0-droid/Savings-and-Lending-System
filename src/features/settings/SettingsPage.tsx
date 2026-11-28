import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { PageHeader } from '@/app/pages'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/cards'
import { Input } from '@/components/ui/input'
import {
  ALLOCATION_BUCKETS,
  D18_EXPLANATION,
  OVERDUE_MATURITY_EXPLANATION,
  DAY_COUNT_CONVENTIONS,
  DAY_COUNT_LABELS,
  fetchAdminProfiles,
  fetchLinkableMembers,
  setAdminMemberLink,
  settingsFormSchema,
  toFormValues,
  type SettingsFormInput,
  type AdminProfile,
  type LinkableMember,
  type SettingsFormValues,
  type SystemSettings,
} from './settings'
import { loadClient, useSettings, useUpdateSettings, type GetClient } from './useSettings'

export const SAVE_SUCCESS = 'Settings saved.'
export const SAVE_FAILED = 'Could not save settings.'
export const LOAD_FAILED = 'Could not load settings.'
export const LINK_SAVED = 'Member link saved.'
export const LINK_FAILED = 'Could not save the member link.'
export const LINKS_LOAD_FAILED = 'Could not load administrator accounts.'
export const ADMIN_LINK_EXPLANATION =
  'Required: every administrator must link their account to their own personal member record ' +
  '(their separate member login stays a normal member account) before they can approve or ' +
  'reject loans. Loans of that member reviewed by this administrator are flagged Self-Approved ' +
  'Loan. Set-once: you can set your own link only while it is empty; afterwards only a ' +
  'different administrator can replace it, and a link can never be cleared. A member with an ' +
  'open loan, or with a loan this administrator reviewed, cannot be linked. Changes are audited.'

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
    member_interest_rate_monthly: errors.member_interest_rate_monthly?.message,
    nonmember_interest_rate_monthly: errors.nonmember_interest_rate_monthly?.message,
    day_count_convention: errors.day_count_convention?.message,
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
          id="member_interest_rate_monthly"
          label="Member interest rate (% per month)"
          error={e.member_interest_rate_monthly}
        >
          <Input
            id="member_interest_rate_monthly"
            inputMode="decimal"
            {...invalid('member_interest_rate_monthly', e.member_interest_rate_monthly)}
            {...register('member_interest_rate_monthly')}
          />
        </Field>
        <Field
          id="nonmember_interest_rate_monthly"
          label="Non-member interest rate (% per month)"
          hint="Stored for later; loans are for members only for now."
          error={e.nonmember_interest_rate_monthly}
        >
          <Input
            id="nonmember_interest_rate_monthly"
            inputMode="decimal"
            {...invalid('nonmember_interest_rate_monthly', e.nonmember_interest_rate_monthly)}
            {...register('nonmember_interest_rate_monthly')}
          />
        </Field>
        <Field
          id="day_count_convention"
          label="Daily rate convention"
          hint="How the monthly rate becomes a daily rate."
          error={e.day_count_convention}
        >
          <select
            id="day_count_convention"
            className={SELECT_CLASS}
            {...invalid('day_count_convention', e.day_count_convention)}
            {...register('day_count_convention')}
          >
            {DAY_COUNT_CONVENTIONS.map((c) => (
              <option key={c} value={c}>
                {DAY_COUNT_LABELS[c]}
              </option>
            ))}
          </select>
        </Field>
        <Field
          id="interest_method"
          label="Interest method"
          hint="Fixed: simple interest accrued daily on the outstanding principal, no compounding."
        >
          <Input id="interest_method" value="Daily on outstanding principal" readOnly disabled />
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

      <Card className="grid gap-4 p-6">
        <h2 className="text-lg font-semibold">Administrator loans</h2>
        <div className="flex items-start gap-2">
          <input
            id="require_second_admin_for_admin_loans"
            type="checkbox"
            className="mt-1"
            aria-describedby="require_second_admin_for_admin_loans-hint"
            {...register('require_second_admin_for_admin_loans')}
          />
          <div className="space-y-1">
            <label htmlFor="require_second_admin_for_admin_loans" className="text-sm font-medium">
              Require a different administrator for loans of an administrator
            </label>
            <p
              id="require_second_admin_for_admin_loans-hint"
              className="text-xs text-muted-foreground"
            >
              {D18_EXPLANATION} Off by default.
            </p>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <input
            id="overdue_on_maturity_balance"
            type="checkbox"
            className="mt-1"
            aria-describedby="overdue_on_maturity_balance-hint"
            {...register('overdue_on_maturity_balance')}
          />
          <div className="space-y-1">
            <label htmlFor="overdue_on_maturity_balance" className="text-sm font-medium">
              Overdue when a balance remains after the final reminder date + grace period
            </label>
            <p id="overdue_on_maturity_balance-hint" className="text-xs text-muted-foreground">
              {OVERDUE_MATURITY_EXPLANATION} On by default.
            </p>
          </div>
        </div>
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

const adminProfilesKey = ['settings', 'admin-profiles'] as const
const linkableMembersKey = ['settings', 'linkable-members'] as const

function AdminLinkRow({
  admin,
  members,
  getClient,
}: {
  admin: AdminProfile
  members: LinkableMember[]
  getClient: GetClient
}) {
  const queryClient = useQueryClient()
  const [value, setValue] = useState(admin.linked_member_id ?? '')
  const [status, setStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const save = useMutation({
    mutationFn: async (memberId: string | null) =>
      setAdminMemberLink(await getClient(), admin.id, memberId),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: adminProfilesKey })
    },
  })
  const id = `admin-link-${admin.id}`
  const label = `Personal member record of admin account ${admin.id.slice(0, 8)}`
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <select
          id={id}
          className={SELECT_CLASS}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        >
          {admin.linked_member_id === null ? <option value="">Not linked</option> : null}
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {`${m.member_code} · ${m.full_name}`}
            </option>
          ))}
        </select>
        <Button
          type="button"
          variant="outline"
          disabled={save.isPending || value === (admin.linked_member_id ?? '')}
          onClick={async () => {
            setStatus(null)
            try {
              await save.mutateAsync(value === '' ? null : value)
              setStatus({ kind: 'success', text: LINK_SAVED })
            } catch (e) {
              setStatus({
                kind: 'error',
                text: e instanceof Error && e.message ? `${LINK_FAILED} ${e.message}` : LINK_FAILED,
              })
            }
          }}
        >
          Save link
        </Button>
      </div>
      {status ? (
        <p
          role={status.kind === 'success' ? 'status' : 'alert'}
          className={
            status.kind === 'success' ? 'text-sm text-emerald-700' : 'text-sm text-destructive'
          }
        >
          {status.text}
        </p>
      ) : null}
    </div>
  )
}

/** D18: link each administrator account to the administrator's personal member record. */
function AdminMemberLinks({ getClient }: { getClient: GetClient }) {
  const admins = useQuery({
    queryKey: adminProfilesKey,
    queryFn: async () => fetchAdminProfiles(await getClient()),
  })
  const members = useQuery({
    queryKey: linkableMembersKey,
    queryFn: async () => fetchLinkableMembers(await getClient()),
  })
  return (
    <Card className="grid gap-4 p-6" aria-label="Administrator member links">
      <h2 className="text-lg font-semibold">Administrator member links</h2>
      <p className="text-sm text-muted-foreground">{ADMIN_LINK_EXPLANATION}</p>
      {admins.isError || members.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {LINKS_LOAD_FAILED}
        </p>
      ) : admins.data && members.data ? (
        admins.data.map((a) => (
          <AdminLinkRow
            key={`${a.id}:${a.linked_member_id ?? ''}`}
            admin={a}
            members={members.data}
            getClient={getClient}
          />
        ))
      ) : (
        <p className="text-sm text-muted-foreground">Loading…</p>
      )}
    </Card>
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
      <AdminMemberLinks getClient={getClient} />
    </div>
  )
}
