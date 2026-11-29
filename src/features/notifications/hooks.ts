import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/app/auth/auth-context'
import {
  BELL_LIMIT,
  POLL_MS,
  fetchInboxPage,
  fetchLatestNotifications,
  fetchUnreadCount,
  loadClient,
  markAllNotificationsRead,
  markNotificationRead,
  notificationsQueryKey,
  type GetClient,
  type InboxFilter,
  type NotificationCategory,
} from './notifications'

function useUserId(): string {
  const { session } = useAuth()
  return session?.user.id ?? ''
}

/** Unread badge count; polled every 30 s. */
export function useUnreadCount(getClient: GetClient = loadClient) {
  const userId = useUserId()
  return useQuery({
    queryKey: [...notificationsQueryKey(userId), 'unread'],
    queryFn: async () => fetchUnreadCount(await getClient()),
    enabled: userId !== '',
    refetchInterval: POLL_MS,
  })
}

/** Latest notifications for the bell dropdown (only while it is open). */
export function useLatestNotifications(enabled: boolean, getClient: GetClient = loadClient) {
  const userId = useUserId()
  return useQuery({
    queryKey: [...notificationsQueryKey(userId), 'latest', BELL_LIMIT],
    queryFn: async () => fetchLatestNotifications(await getClient()),
    enabled: enabled && userId !== '',
    refetchInterval: POLL_MS,
  })
}

export function useInbox(filter: InboxFilter, getClient: GetClient = loadClient) {
  const userId = useUserId()
  return useQuery({
    queryKey: [...notificationsQueryKey(userId), 'inbox', filter],
    queryFn: async () => fetchInboxPage(await getClient(), filter),
    enabled: userId !== '',
    refetchInterval: POLL_MS,
  })
}

export function useMarkRead(getClient: GetClient = loadClient) {
  const userId = useUserId()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => markNotificationRead(await getClient(), id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: notificationsQueryKey(userId) }),
  })
}

export function useMarkAllRead(getClient: GetClient = loadClient) {
  const userId = useUserId()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (category?: NotificationCategory) =>
      markAllNotificationsRead(await getClient(), category),
    onSettled: () => queryClient.invalidateQueries({ queryKey: notificationsQueryKey(userId) }),
  })
}
