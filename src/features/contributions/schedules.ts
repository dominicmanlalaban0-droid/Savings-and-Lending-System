import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { centavos, fromPesos, toPesosString, type Centavos } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'
import { formatExactPHP } from './summaries'
import { formatTxnDate, loadClient, type GetClient } from './contributions'

/**
 * S33b · contribution schedules & advance payments (D26 §1, D27).
 *
 * Schedules are tracking only: they never change savings, balances or profit sharing. The
 * database allocates every verified contribution to schedule items by its actual receipt date;
 * this module only reads schedules, previews an allocation (nothing is recorded) and lets admins
 * approve per-member plans and edit the organisation default.
 *
 * Money stays integer centavos. RPC table results arrive as JSON integers (≤ 1e14, exact in a
 * double) and are validated with `centavos()`; table reads cast money to `::text`.
 */

export { loadClient, type GetClient }

export const SCHEDULE_STATUSES = [
  'paid',
  'partially_paid',
  'paid_in_advance',
  'unpaid',
  'overdue',
] as const
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number]

export const SCHEDULE_STATUS_LABELS: Record<ScheduleStatus, string> = {
  paid: 'Paid',
  partially_paid: 'Partially Paid',
  paid_in_advance: 'Paid in Advance',
  unpaid: 'Unpaid',
  overdue: 'Overdue',
}

export const SCHEDULE_STATUS_TONES: Record<
  ScheduleStatus,
  'success' | 'info' | 'warning' | 'neutral' | 'danger'
> = {
  paid: 'success',
  partially_paid: 'warning',
  paid_in_advance: 'info',
  unpaid: 'neutral',
  overdue: 'danger',
}

export function asScheduleStatus(s: string): ScheduleStatus {
  return (SCHEDULE_STATUSES as readonly string[]).includes(s) ? (s as ScheduleStatus) : 'unpaid'
}

/** Exact JSON integer (or numeric text) → Centavos; throws on anything else. */
export function toCentavos(v: number | string): Centavos {
  if (typeof v === 'number') return centavos(v)
  if (!/^-?\d+$/.test(v.trim())) throw new RangeError(`Not an integer centavo amount: ${v}`)
  const big = BigInt(v.trim())
  if (big > BigInt(Number.MAX_SAFE_INTEGER) || big < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`Centavo amount out of range: ${v}`)
  }
  return centavos(Number(big))
}

export const formatCentavos = (c: Centavos | bigint) =>
  formatExactPHP(typeof c === 'bigint' ? c : BigInt(c))

/* ---------------------------------------------------------------------------------------------- */
/* Schedule items                                                                                   */
/* ---------------------------------------------------------------------------------------------- */

export type ScheduleItem = {
  id: string
  memberId: string
  dueDate: string
  graceUntil: string
  amountDue: Centavos
  allocated: Centavos
  status: ScheduleStatus
  planId: string | null
}

type ScheduleRow = {
  id: string
  member_id: string
  due_date: string
  grace_until: string
  amount_due_centavos: number | string
  amount_allocated_centavos: number | string
  status: string
  plan_id: string | null
}

export function toScheduleItem(r: ScheduleRow): ScheduleItem {
  return {
    id: r.id,
    memberId: r.member_id,
    dueDate: r.due_date,
    graceUntil: r.grace_until,
    amountDue: toCentavos(r.amount_due_centavos),
    allocated: toCentavos(r.amount_allocated_centavos),
    status: asScheduleStatus(r.status),
    planId: r.plan_id,
  }
}

/** `memberId` null = the signed-in member (portal). */
export async function fetchSchedule(
  client: TypedSupabaseClient,
  memberId: string | null,
  range: { from?: string; to?: string } = {},
): Promise<ScheduleItem[]> {
  const args: { p_member?: string; p_from?: string; p_to?: string } = {}
  if (memberId) args.p_member = memberId
  if (range.from) args.p_from = range.from
  if (range.to) args.p_to = range.to
  const { data, error } = await client.rpc('member_contribution_schedule', args)
  if (error) throw new Error(error.message)
  return (Array.isArray(data) ? data : []).map((r) => toScheduleItem(r as ScheduleRow))
}

export const scheduleQueryKey = (memberId: string | null) =>
  ['contribution-schedule', memberId ?? 'me'] as const

export function useSchedule(memberId: string | null, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: scheduleQueryKey(memberId),
    queryFn: async () => fetchSchedule(await getClient(), memberId),
  })
}

export type ScheduleCounts = Record<ScheduleStatus, number>

export function countByStatus(items: readonly ScheduleItem[]): ScheduleCounts {
  const counts: ScheduleCounts = {
    paid: 0,
    partially_paid: 0,
    paid_in_advance: 0,
    unpaid: 0,
    overdue: 0,
  }
  for (const i of items) counts[i.status] += 1
  return counts
}

/* ---------------------------------------------------------------------------------------------- */
/* Allocation preview                                                                               */
/* ---------------------------------------------------------------------------------------------- */

export type AllocationPreviewLine = {
  itemId: string
  dueDate: string
  amountDue: Centavos
  alreadyAllocated: Centavos
  applied: Centavos
  statusAfter: ScheduleStatus
}

type PreviewRow = {
  schedule_item_id: string
  due_date: string
  amount_due_centavos: number | string
  already_allocated_centavos: number | string
  amount_applied_centavos: number | string
  status_after: string
}

export type PreviewArgs = { memberId: string | null; amount: Centavos; receiptDate: string }

/** Injected into the payment / record / verify forms (the router passes `previewAllocation`). */
export type PreviewAllocation = (args: PreviewArgs) => Promise<AllocationPreviewLine[]>

export async function fetchAllocationPreview(
  client: TypedSupabaseClient,
  { memberId, amount, receiptDate }: PreviewArgs,
): Promise<AllocationPreviewLine[]> {
  const { data, error } = await client.rpc('preview_contribution_allocation', {
    // null = the signed-in member; generated types do not model the nullable argument.
    p_member: memberId as string,
    p_amount_centavos: amount,
    p_receipt_date: receiptDate,
  })
  if (error) throw new Error(error.message)
  return (Array.isArray(data) ? data : []).map((raw) => {
    const r = raw as PreviewRow
    return {
      itemId: r.schedule_item_id,
      dueDate: r.due_date,
      amountDue: toCentavos(r.amount_due_centavos),
      alreadyAllocated: toCentavos(r.already_allocated_centavos),
      applied: toCentavos(r.amount_applied_centavos),
      statusAfter: asScheduleStatus(r.status_after),
    }
  })
}

export const makePreviewAllocation =
  (getClient: GetClient = loadClient): PreviewAllocation =>
  async (args) =>
    fetchAllocationPreview(await getClient(), args)

/** The production preview (real client), passed in by the router. */
export const previewContributionAllocation: PreviewAllocation = makePreviewAllocation()

export const PREVIEW_HEADING = 'This payment will be applied to:'
export const PREVIEW_NOTE =
  'Schedules are for tracking only — they never change your savings. Items whose grace period ' +
  'ended before the payment date stay Overdue.'

/** Σ applied in centavos (exact; each line ≤ 1e14 and the total ≤ the payment amount). */
export function previewTotal(lines: readonly AllocationPreviewLine[]): bigint {
  return lines.reduce((s, l) => s + BigInt(l.applied), 0n)
}

/** Money of the payment not covered by any generated item (only beyond the 10-year horizon). */
export function previewUnapplied(
  lines: readonly AllocationPreviewLine[],
  amount: Centavos,
): bigint {
  const rest = BigInt(amount) - previewTotal(lines)
  return rest > 0n ? rest : 0n
}

export function previewLineText(l: AllocationPreviewLine): string {
  const label = SCHEDULE_STATUS_LABELS[l.statusAfter]
  return `${formatTxnDate(l.dueDate)} — ${formatCentavos(l.applied)} (${label})`
}

/** Pesos input → Centavos > 0, or null (no preview for incomplete input). */
export function previewAmount(input: string | undefined): Centavos | null {
  if (!input || !input.trim()) return null
  try {
    const c = fromPesos(input)
    return c > 0 ? c : null
  } catch {
    return null
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * The live preview query. Disabled until amount, date (and member, for admins) are valid.
 * `memberId` undefined = no member chosen yet; null = the signed-in member.
 */
export function useAllocationPreview(
  preview: PreviewAllocation | undefined,
  memberId: string | null | undefined,
  amountInput: string | undefined,
  receiptDate: string | undefined,
) {
  const amount = previewAmount(amountInput)
  const enabled =
    Boolean(preview) &&
    memberId !== undefined &&
    memberId !== '' &&
    amount !== null &&
    Boolean(receiptDate && ISO_DATE.test(receiptDate))
  return {
    amount,
    enabled,
    query: useQuery({
      queryKey: ['contribution-preview', memberId ?? 'me', amount, receiptDate] as const,
      queryFn: () =>
        (preview as PreviewAllocation)({
          memberId: memberId ?? null,
          amount: amount as Centavos,
          receiptDate: receiptDate as string,
        }),
      enabled,
      retry: false,
      staleTime: 10_000,
    }),
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* Overdue counts (admin)                                                                           */
/* ---------------------------------------------------------------------------------------------- */

export type OverdueCount = { memberId: string; count: number; amount: Centavos }

type OverdueRow = {
  member_id: string
  overdue_count: number
  overdue_amount_centavos: number | string
}

export async function fetchOverdueCounts(client: TypedSupabaseClient): Promise<OverdueCount[]> {
  const { data, error } = await client.rpc('contribution_overdue_counts')
  if (error) throw new Error(error.message)
  return (Array.isArray(data) ? data : []).map((raw) => {
    const r = raw as OverdueRow
    return {
      memberId: r.member_id,
      count: r.overdue_count,
      amount: toCentavos(r.overdue_amount_centavos),
    }
  })
}

export const overdueCountsQueryKey = ['contribution-schedule', 'overdue-counts'] as const

export function useOverdueCounts(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: overdueCountsQueryKey,
    queryFn: async () => fetchOverdueCounts(await getClient()),
    retry: false,
  })
}

export function overdueTotals(rows: readonly OverdueCount[]) {
  return {
    items: rows.reduce((s, r) => s + r.count, 0),
    members: rows.filter((r) => r.count > 0).length,
    amount: rows.reduce((s, r) => s + BigInt(r.amount), 0n),
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* Due days                                                                                         */
/* ---------------------------------------------------------------------------------------------- */

/** "15, 31" → [15, 31]; null when invalid (1–6 distinct days in 1..31). */
export function parseDueDays(input: string): number[] | null {
  const parts = input
    .split(/[\s,]+/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length < 1 || parts.length > 6) return null
  const days: number[] = []
  for (const p of parts) {
    if (!/^\d{1,2}$/.test(p)) return null
    const d = Number.parseInt(p, 10)
    if (d < 1 || d > 31 || days.includes(d)) return null
    days.push(d)
  }
  return days.sort((a, b) => a - b)
}

export function dueDaysText(days: readonly number[]): string {
  return days.map((d) => (d >= 29 ? `${d} (or last day)` : String(d))).join(', ')
}

const dueDaysField = z
  .string()
  .trim()
  .refine(
    (v) => parseDueDays(v) !== null,
    'Enter 1–6 different days of the month (1–31), e.g. 15, 31.',
  )

const amountField = z
  .string()
  .trim()
  .min(1, 'Enter the amount.')
  .refine((v) => previewAmount(v) !== null, 'Enter an amount in pesos greater than zero.')

/* ---------------------------------------------------------------------------------------------- */
/* Member plans (admin)                                                                             */
/* ---------------------------------------------------------------------------------------------- */

export type ContributionPlan = {
  id: string
  memberId: string
  amount: Centavos
  dueDays: number[]
  effectiveFrom: string
  effectiveTo: string | null
  reason: string
  approvedAt: string
  endReason: string | null
}

export const PLAN_COLUMNS =
  'id, member_id, amount_centavos::text, due_days, effective_from, effective_to, reason, ' +
  'approved_at, end_reason'

type PlanRow = {
  id: string
  member_id: string
  amount_centavos: string
  due_days: number[]
  effective_from: string
  effective_to: string | null
  reason: string
  approved_at: string
  end_reason: string | null
}

export async function fetchPlans(
  client: TypedSupabaseClient,
  memberId: string,
): Promise<ContributionPlan[]> {
  const { data, error } = await client
    .from('member_contribution_plans')
    .select(PLAN_COLUMNS)
    .eq('member_id', memberId)
    .order('effective_from', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as PlanRow[]).map((r) => ({
    id: r.id,
    memberId: r.member_id,
    amount: toCentavos(r.amount_centavos),
    dueDays: [...r.due_days],
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    reason: r.reason,
    approvedAt: r.approved_at,
    endReason: r.end_reason,
  }))
}

export const plansQueryKey = (memberId: string) => ['contribution-plans', memberId] as const

export function usePlans(memberId: string | undefined, getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: plansQueryKey(memberId ?? ''),
    queryFn: async () => fetchPlans(await getClient(), memberId ?? ''),
    enabled: Boolean(memberId),
  })
}

export const REASON_MAX = 500

export function makePlanSchema(today: string) {
  return z
    .object({
      amount: amountField,
      due_days: dueDaysField,
      effective_from: z
        .string()
        .regex(ISO_DATE, 'Enter the start date.')
        .refine((v) => v >= today, 'A plan cannot start in the past.'),
      effective_to: z.string(),
      reason: z
        .string()
        .trim()
        .min(1, 'Enter the reason for this arrangement.')
        .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`),
    })
    .refine((v) => v.effective_to === '' || v.effective_to >= v.effective_from, {
      path: ['effective_to'],
      message: 'The end date must be on or after the start date.',
    })
}
export type PlanValues = z.infer<ReturnType<typeof makePlanSchema>>

export type CreatePlanArgs = {
  p_member_id: string
  p_amount_centavos: number
  p_due_days: number[]
  p_effective_from: string
  p_reason: string
  p_effective_to?: string
}

export function toCreatePlanArgs(memberId: string, v: PlanValues): CreatePlanArgs {
  const args: CreatePlanArgs = {
    p_member_id: memberId,
    p_amount_centavos: fromPesos(v.amount),
    p_due_days: parseDueDays(v.due_days) ?? [],
    p_effective_from: v.effective_from,
    p_reason: v.reason,
  }
  if (v.effective_to) args.p_effective_to = v.effective_to
  return args
}

export function makeEndPlanSchema(today: string) {
  const yesterday = shiftISO(today, -1)
  return z.object({
    effective_to: z
      .string()
      .regex(ISO_DATE, 'Enter the last day of the plan.')
      .refine((v) => v >= yesterday, 'A plan cannot be ended before yesterday.'),
    reason: z
      .string()
      .trim()
      .min(1, 'Enter the reason.')
      .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`),
  })
}
export type EndPlanValues = z.infer<ReturnType<typeof makeEndPlanSchema>>

/** ISO date + n days (UTC calendar arithmetic, no time zone involved). */
export function shiftISO(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function useCreatePlan(memberId: string, getClient: GetClient = loadClient) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (args: CreatePlanArgs) => {
      const client = await getClient()
      const { error } = await client.rpc('create_member_contribution_plan', args)
      if (error) throw new Error(error.message)
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: plansQueryKey(memberId) })
      await qc.invalidateQueries({ queryKey: ['contribution-schedule'] })
    },
  })
}

export function useEndPlan(memberId: string, getClient: GetClient = loadClient) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (args: { p_plan_id: string; p_effective_to: string; p_reason: string }) => {
      const client = await getClient()
      const { error } = await client.rpc('end_member_contribution_plan', args)
      if (error) throw new Error(error.message)
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: plansQueryKey(memberId) })
      await qc.invalidateQueries({ queryKey: ['contribution-schedule'] })
    },
  })
}

/* ---------------------------------------------------------------------------------------------- */
/* Organisation default (admin; system_settings columns)                                            */
/* ---------------------------------------------------------------------------------------------- */

export type ScheduleDefault = {
  amount: Centavos
  dueDays: number[]
  graceDays: number
  start: string | null
}

export const SCHEDULE_DEFAULT_COLUMNS =
  'contribution_schedule_amount_centavos::text, contribution_schedule_due_days, ' +
  'contribution_schedule_grace_days, contribution_schedule_start'

type ScheduleDefaultRow = {
  contribution_schedule_amount_centavos: string
  contribution_schedule_due_days: number[]
  contribution_schedule_grace_days: number
  contribution_schedule_start: string | null
}

function toScheduleDefault(r: ScheduleDefaultRow): ScheduleDefault {
  return {
    amount: toCentavos(r.contribution_schedule_amount_centavos),
    dueDays: [...r.contribution_schedule_due_days],
    graceDays: r.contribution_schedule_grace_days,
    start: r.contribution_schedule_start,
  }
}

export async function fetchScheduleDefault(client: TypedSupabaseClient): Promise<ScheduleDefault> {
  const { data, error } = await client
    .from('system_settings')
    .select(SCHEDULE_DEFAULT_COLUMNS)
    .single()
  if (error) throw new Error(error.message)
  return toScheduleDefault(data as unknown as ScheduleDefaultRow)
}

export const scheduleDefaultSchema = z.object({
  amount: amountField,
  due_days: dueDaysField,
  grace_days: z
    .string()
    .trim()
    .regex(/^\d{1,2}$/, 'Grace days must be a whole number.')
    .refine((v) => Number.parseInt(v, 10) <= 30, 'Grace days must be between 0 and 30.'),
  start: z.string().refine((v) => v === '' || ISO_DATE.test(v), 'Enter a valid date.'),
})
export type ScheduleDefaultValues = z.infer<typeof scheduleDefaultSchema>

export const toScheduleDefaultValues = (d: ScheduleDefault): ScheduleDefaultValues => ({
  amount: toPesosString(d.amount),
  due_days: d.dueDays.join(', '),
  grace_days: String(d.graceDays),
  start: d.start ?? '',
})

export type ScheduleDefaultPayload = {
  contribution_schedule_amount_centavos: number
  contribution_schedule_due_days: number[]
  contribution_schedule_grace_days: number
  contribution_schedule_start: string | null
}

export function toScheduleDefaultPayload(v: ScheduleDefaultValues): ScheduleDefaultPayload {
  return {
    contribution_schedule_amount_centavos: fromPesos(v.amount),
    contribution_schedule_due_days: parseDueDays(v.due_days) ?? [],
    contribution_schedule_grace_days: Number.parseInt(v.grace_days, 10),
    contribution_schedule_start: v.start || null,
  }
}

export const scheduleDefaultQueryKey = ['system-settings', 'contribution-schedule'] as const

export function useScheduleDefault(getClient: GetClient = loadClient) {
  return useQuery({
    queryKey: scheduleDefaultQueryKey,
    queryFn: async () => fetchScheduleDefault(await getClient()),
  })
}

export function useUpdateScheduleDefault(getClient: GetClient = loadClient) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: ScheduleDefaultValues) => {
      const client = await getClient()
      const { data, error } = await client
        .from('system_settings')
        .update(toScheduleDefaultPayload(v))
        .eq('id', true)
        .select(SCHEDULE_DEFAULT_COLUMNS)
        .single()
      if (error) throw new Error(error.message)
      return toScheduleDefault(data as unknown as ScheduleDefaultRow)
    },
    onSuccess: async (saved) => {
      qc.setQueryData(scheduleDefaultQueryKey, saved)
      await qc.invalidateQueries({ queryKey: ['contribution-schedule'] })
    },
  })
}
