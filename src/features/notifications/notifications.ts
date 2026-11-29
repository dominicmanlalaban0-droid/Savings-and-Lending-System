/**
 * S37a · In-app notifications (D28/D29). The database is the source of truth: notifications are
 * created by triggers on business events, RLS returns only the caller's own rows, and the only
 * write a client can make is the read flag via `mark_notification_read` /
 * `mark_all_notifications_read`. Notifications are informational only — nothing here approves,
 * posts or changes money.
 *
 * Ordering everywhere: unread first, then severity (critical → action → info; the enum order),
 * then newest first.
 */
import type { AppRole } from '@/app/auth/auth-context'
import type { StatusTone } from '@/components/ui/status-badge'
import type { Database } from '@/lib/database.types'
import { MANILA_TIME_ZONE } from '@/lib/dates'
import type { TypedSupabaseClient } from '@/lib/supabase'

export type GetClient = () => Promise<TypedSupabaseClient>

/** The supabase client is loaded lazily so importing this module never requires env vars. */
export const loadClient: GetClient = () => import('@/lib/supabase').then((m) => m.supabase)

type PublicEnums = Database['public']['Enums']
export type NotificationCategory = PublicEnums['notification_category']
export type NotificationSeverity = PublicEnums['notification_severity']

export const NOTIFICATION_COLUMNS =
  'id, audience, category, severity, event_key, title, body, entity_type, entity_id, entity_ref, link_path, status_label, created_at, read_at'

export type NotificationRow = {
  id: string
  audience: AppRole
  category: NotificationCategory
  severity: NotificationSeverity
  event_key: string
  title: string
  body: string
  entity_type: string | null
  entity_id: string | null
  entity_ref: string | null
  link_path: string | null
  status_label: string | null
  created_at: string
  read_at: string | null
}

export const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  membership: 'Membership',
  contributions: 'Contributions',
  loans: 'Loans',
  withdrawals: 'Withdrawals',
  profit_sharing: 'Profit sharing',
  schedules: 'Contribution schedules',
  financial: 'Financial',
  system: 'System',
  account: 'Account & security',
}
export const CATEGORIES = Object.keys(CATEGORY_LABELS) as NotificationCategory[]

export const SEVERITY_LABELS: Record<NotificationSeverity, string> = {
  critical: 'Critical',
  action: 'Action needed',
  info: 'Information',
}
const SEVERITY_RANK: Record<NotificationSeverity, number> = { critical: 0, action: 1, info: 2 }

/** Bell polling interval (TanStack Query refetchInterval). */
export const POLL_MS = 30_000
/** Items in the bell dropdown. */
export const BELL_LIMIT = 10
/** Items per inbox page. */
export const PAGE_SIZE = 20

export const notificationsQueryKey = (userId: string) => ['notifications', userId] as const

/** Unread first, then critical → action → info, then newest first. */
export function compareNotifications(a: NotificationRow, b: NotificationRow): number {
  const unread = Number(b.read_at === null) - Number(a.read_at === null)
  if (unread !== 0) return unread
  const severity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
  if (severity !== 0) return severity
  return b.created_at.localeCompare(a.created_at)
}

/** Area root of a role: links never leave the caller's own area. */
export function areaRoot(area: AppRole): '/admin' | '/portal' {
  return area === 'admin' ? '/admin' : '/portal'
}

/** The link if it is an internal path inside the caller's area; otherwise null. */
export function safeLinkPath(path: string | null, area: AppRole): string | null {
  if (!path) return null
  const root = areaRoot(area)
  if (!/^\/[A-Za-z0-9/_-]*$/.test(path)) return null
  return path === root || path.startsWith(`${root}/`) ? path : null
}

const TIME_FORMAT = new Intl.DateTimeFormat('en-PH', {
  timeZone: MANILA_TIME_ZONE,
  dateStyle: 'medium',
  timeStyle: 'short',
})

/** Date and time of a notification (Asia/Manila, D29). */
export function formatNotificationTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : TIME_FORMAT.format(d)
}

/** Tone of a free-text status label (pending is never shown as completed). */
export function statusLabelTone(label: string): StatusTone {
  const l = label.toLowerCase()
  if (/reject|suspend|overdue|unpaid/.test(l)) return 'danger'
  if (/pending|awaiting|review|ready to post|inactive/.test(l)) return 'warning'
  if (/posted|verified|approved|paid|active|changed/.test(l)) return 'success'
  return 'info'
}

/** Badge text: 1–99, then "99+". */
export function badgeText(count: number): string {
  return count > 99 ? '99+' : String(count)
}

/* ---------------------------------------------------------------------------------------------- */
/* Queries                                                                                         */
/* ---------------------------------------------------------------------------------------------- */

function sorted(client: TypedSupabaseClient) {
  return client
    .from('notifications')
    .select(NOTIFICATION_COLUMNS, { count: 'exact' })
    .order('is_unread', { ascending: false })
    .order('severity', { ascending: true })
    .order('created_at', { ascending: false })
}

export async function fetchUnreadCount(client: TypedSupabaseClient): Promise<number> {
  const { count, error } = await client
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .is('read_at', null)
  if (error) throw new Error(error.message)
  return count ?? 0
}

export async function fetchLatestNotifications(
  client: TypedSupabaseClient,
  limit = BELL_LIMIT,
): Promise<NotificationRow[]> {
  const { data, error } = await sorted(client).limit(limit)
  if (error) throw new Error(error.message)
  return [...((data ?? []) as NotificationRow[])].sort(compareNotifications)
}

export type ReadFilter = 'all' | 'unread' | 'read'
export type InboxFilter = {
  category: NotificationCategory | 'all'
  read: ReadFilter
  /** Zero-based page index. */
  page: number
}
export type InboxPage = { rows: NotificationRow[]; total: number }

export async function fetchInboxPage(
  client: TypedSupabaseClient,
  filter: InboxFilter,
  pageSize = PAGE_SIZE,
): Promise<InboxPage> {
  let query = sorted(client)
  if (filter.category !== 'all') query = query.eq('category', filter.category)
  if (filter.read === 'unread') query = query.is('read_at', null)
  if (filter.read === 'read') query = query.not('read_at', 'is', null)
  const from = filter.page * pageSize
  const { data, error, count } = await query.range(from, from + pageSize - 1)
  if (error) throw new Error(error.message)
  return {
    rows: [...((data ?? []) as NotificationRow[])].sort(compareNotifications),
    total: count ?? 0,
  }
}

export async function markNotificationRead(
  client: TypedSupabaseClient,
  id: string,
): Promise<boolean> {
  const { data, error } = await client.rpc('mark_notification_read', { p_notification_id: id })
  if (error) throw new Error(error.message)
  return data === true
}

export async function markAllNotificationsRead(
  client: TypedSupabaseClient,
  category?: NotificationCategory,
): Promise<number> {
  const { data, error } = await client.rpc(
    'mark_all_notifications_read',
    category ? { p_category: category } : {},
  )
  if (error) throw new Error(error.message)
  return typeof data === 'number' ? data : 0
}
