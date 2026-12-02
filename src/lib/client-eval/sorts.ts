/** The client list's sortable columns, and the way each sorts first (Scott, 2 December 2026). Browser-safe. */
export const CLIENT_SORTS = ['name', 'sf', 'arr', 'lob', 'team', 'contract', 'platforms', 'users', 'logins', 'reports'] as const
export type ClientSort = (typeof CLIENT_SORTS)[number]
export const SORT_DEFAULT_DIR: Record<ClientSort, 'asc' | 'desc'> = { name: 'asc', sf: 'asc', arr: 'desc', lob: 'asc', team: 'asc', contract: 'asc', platforms: 'desc', users: 'desc', logins: 'desc', reports: 'desc' }
