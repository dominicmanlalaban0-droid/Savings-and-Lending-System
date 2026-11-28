/**
 * Loan release (S22, spec M4 workflow 4–5; D2 revised, D12, D14, D15, D17, D18).
 *
 * The database does everything in one transaction (`release_loan()`, admins only): it locks the
 * loan, requires APPROVED, posts ONE approved `loan_release` ledger outflow of the principal from
 * the chosen fund location (D12: refused when the balance is insufficient), sets the loan date
 * (default today, Asia/Manila) and due date, writes the reminder schedule and the initial
 * interest state, and moves the loan approved → released → active. A loan is released once.
 * D18: a self release is flagged `self_released`; with the second-admin setting on, it is refused.
 *
 * The reminder schedule is for reminders / monitoring ONLY (D2 revised): it has no amounts.
 * Interest accrues daily on the outstanding principal from the release date.
 *
 * The balance shown next to each fund location is informational; the database re-checks it.
 */
import { z } from 'zod'
import {
  ACCOUNT_BALANCE_COLUMNS,
  toAccountBalance,
  toSafeCentavos,
  type AccountBalance,
  type AccountBalanceRow,
} from '@/features/finance/ledger'
import type { Database } from '@/lib/database.types'
import { parseISODate, type ISODate } from '@/lib/dates'
import { formatPHP } from '@/lib/money'
import type { TypedSupabaseClient } from '@/lib/supabase'

export const REFERENCE_MAX = 100
export const RELEASE_REMARKS_MAX = 300

export const SELF_RELEASED_LABEL = 'Self-Released Loan'
export const SELF_RELEASE_WARNING =
  'This loan belongs to your own member record. Releasing it flags it as a Self-Released Loan, ' +
  'permanently recorded in the audit log with your account, the date and time.'
export const SECOND_ADMIN_RELEASE_REQUIRED =
  'This loan belongs to your own member record and the organisation requires a different ' +
  'administrator to release loans of administrators (Settings).'
export const REMINDER_NOTE =
  'Reminder dates only: interest accrues daily on the outstanding principal from the loan date ' +
  'until paid. There are no fixed installment amounts.'

function isISODate(value: string): boolean {
  try {
    parseISODate(value)
    return true
  } catch {
    return false
  }
}

/** The release form. `today` bounds the date (no future releases; the DB re-checks). */
export function releaseSchema(today: ISODate) {
  return z.object({
    account_id: z.string().min(1, 'Choose the fund location.'),
    release_date: z
      .string()
      .trim()
      .refine(isISODate, 'Enter the release date.')
      .refine((v) => !isISODate(v) || v <= today, 'The release date cannot be in the future.'),
    reference_no: z.string().trim().max(REFERENCE_MAX, `Use at most ${REFERENCE_MAX} characters.`),
    remarks: z
      .string()
      .trim()
      .max(RELEASE_REMARKS_MAX, `Use at most ${RELEASE_REMARKS_MAX} characters.`),
  })
}
export type ReleaseValues = z.infer<ReturnType<typeof releaseSchema>>

export type ReleaseLoanArgs = Database['public']['Functions']['release_loan']['Args']

export function toReleaseArgs(loanId: string, values: ReleaseValues): ReleaseLoanArgs {
  const reference = values.reference_no.trim()
  const remarks = values.remarks.trim()
  return {
    p_loan_id: loanId,
    p_account_id: values.account_id,
    p_release_date: values.release_date.trim(),
    ...(reference === '' ? {} : { p_reference_no: reference }),
    ...(remarks === '' ? {} : { p_remarks: remarks }),
  }
}

export async function releaseLoan(
  client: TypedSupabaseClient,
  args: ReleaseLoanArgs,
): Promise<string> {
  const { data, error } = await client.rpc('release_loan', args)
  if (error) throw new Error(error.message)
  return data
}

/** Active fund locations with their approved balance (admin RLS). */
export async function fetchFundLocations(client: TypedSupabaseClient): Promise<AccountBalance[]> {
  const { data, error } = await client
    .from('account_balances')
    .select(ACCOUNT_BALANCE_COLUMNS)
    .eq('is_active', true)
    .order('name')
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as AccountBalanceRow[]).map(toAccountBalance)
}

/** Exact balance text; values beyond 2^53 centavos are shown as "over PHP 90 trillion". */
export function formatBalance(balance: bigint): string {
  const safe = toSafeCentavos(balance)
  return safe === null ? 'over PHP 90 trillion' : formatPHP(safe)
}

export type ReminderRow = { installment_no: number; due_date: string }

/** The loan's reminder dates (RLS: admins, or the borrower), in order. */
export async function fetchReminderSchedule(
  client: TypedSupabaseClient,
  loanId: string,
): Promise<ReminderRow[]> {
  const { data, error } = await client
    .from('loan_reminder_schedule')
    .select('installment_no, due_date')
    .eq('loan_id', loanId)
    .order('installment_no')
  if (error) throw new Error(error.message)
  return data ?? []
}

export const fundLocationsQueryKey = ['admin', 'loan-release-fund-locations'] as const
export const reminderScheduleQueryKey = (loanId: string) => ['loans', loanId, 'reminders'] as const

/** Statuses that exist only after release (the reminder schedule is shown for these). */
export function isReleasedStatus(status: string): boolean {
  return !['pending', 'approved', 'rejected'].includes(status)
}
