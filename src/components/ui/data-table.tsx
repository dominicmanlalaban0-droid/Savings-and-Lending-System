import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Search } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export type SortValue = string | number | bigint | Date | null | undefined

export type DataTableColumn<T> = {
  /** Stable column id (also used as the sort key). */
  id: string
  header: ReactNode
  /** Raw value used for sorting and (when `searchable`) for search. */
  accessor?: (row: T) => SortValue
  /** Custom cell renderer; defaults to the accessor value. */
  cell?: (row: T) => ReactNode
  sortable?: boolean
  /** Include this column in client-side search (default: true when it has an accessor). */
  searchable?: boolean
  align?: 'left' | 'right' | 'center'
  className?: string
}

export type SortState = { columnId: string; direction: 'asc' | 'desc' } | null

export type DataTableProps<T> = {
  data: readonly T[]
  columns: readonly DataTableColumn<T>[]
  getRowId: (row: T) => string
  /** Accessible name for the table. */
  caption: string
  searchable?: boolean
  searchPlaceholder?: string
  initialSort?: SortState
  initialPageSize?: number
  pageSizeOptions?: readonly number[]
  emptyMessage?: ReactNode
  loading?: boolean
  toolbar?: ReactNode
  className?: string
  /** Makes rows clickable (and keyboard-activatable with Enter) — e.g. open a detail page. */
  onRowClick?: (row: T) => void
  /** Accessible label for a clickable row (defaults to none). */
  rowLabel?: (row: T) => string
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

function compareValues(a: SortValue, b: SortValue): number {
  const aNil = a === null || a === undefined
  const bNil = b === null || b === undefined
  if (aNil || bNil) return aNil === bNil ? 0 : aNil ? 1 : -1 // empties last
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime()
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0
  if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : a > b ? 1 : 0
  return collator.compare(String(a), String(b))
}

function toSearchText(value: SortValue): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString()
  return String(value).toLowerCase()
}

const ALIGN = { left: 'text-left', right: 'text-right', center: 'text-center' } as const

/** Typed client-side table: search, sortable columns, pagination with page size, empty state. */
export function DataTable<T>({
  data,
  columns,
  getRowId,
  caption,
  searchable = true,
  searchPlaceholder = 'Search…',
  initialSort = null,
  initialPageSize = 10,
  pageSizeOptions = [10, 25, 50],
  emptyMessage = 'No records found.',
  loading = false,
  toolbar,
  className,
  onRowClick,
  rowLabel,
}: DataTableProps<T>) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortState>(initialSort)
  const [pageSize, setPageSize] = useState(initialPageSize)
  const [page, setPage] = useState(0)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return data
    const searchCols = columns.filter((c) => c.accessor && c.searchable !== false)
    return data.filter((row) => searchCols.some((c) => toSearchText(c.accessor?.(row)).includes(q)))
  }, [data, columns, query])

  const sorted = useMemo(() => {
    if (!sort) return filtered
    const col = columns.find((c) => c.id === sort.columnId)
    const accessor = col?.accessor
    if (!accessor) return filtered
    const dir = sort.direction === 'asc' ? 1 : -1
    // Stable sort over a copy.
    return filtered
      .map((row, index) => ({ row, index }))
      .sort((a, b) => compareValues(accessor(a.row), accessor(b.row)) * dir || a.index - b.index)
      .map((x) => x.row)
  }, [filtered, columns, sort])

  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const start = currentPage * pageSize
  const rows = sorted.slice(start, start + pageSize)

  const toggleSort = (columnId: string) => {
    setSort((prev) => {
      if (!prev || prev.columnId !== columnId) return { columnId, direction: 'asc' }
      if (prev.direction === 'asc') return { columnId, direction: 'desc' }
      return null
    })
    setPage(0)
  }

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {searchable || toolbar ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          {searchable ? (
            <div className="relative w-full sm:max-w-xs">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                type="search"
                aria-label={`Search ${caption}`}
                placeholder={searchPlaceholder}
                value={query}
                className="pl-8"
                onChange={(e) => {
                  setQuery(e.target.value)
                  setPage(0)
                }}
              />
            </div>
          ) : null}
          {toolbar ? <div className="flex items-center gap-2">{toolbar}</div> : null}
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full caption-bottom text-sm" aria-busy={loading || undefined}>
          <caption className="sr-only">{caption}</caption>
          <thead className="border-b bg-muted/50">
            <tr>
              {columns.map((col) => {
                const active = sort?.columnId === col.id ? sort.direction : null
                const sortable = col.sortable && col.accessor
                const SortIcon =
                  active === 'asc' ? ArrowUp : active === 'desc' ? ArrowDown : ChevronsUpDown
                return (
                  <th
                    key={col.id}
                    scope="col"
                    aria-sort={
                      sortable
                        ? active === 'asc'
                          ? 'ascending'
                          : active === 'desc'
                            ? 'descending'
                            : 'none'
                        : undefined
                    }
                    className={cn(
                      'h-10 px-3 font-medium whitespace-nowrap text-muted-foreground',
                      ALIGN[col.align ?? 'left'],
                      col.className,
                    )}
                  >
                    {sortable ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(col.id)}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
                          active && 'text-foreground',
                        )}
                      >
                        {col.header}
                        <SortIcon className="size-3.5" aria-hidden="true" />
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td
                  colSpan={columns.length}
                  className="h-24 px-3 text-center text-muted-foreground"
                >
                  <span role="status">Loading…</span>
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length}
                  className="h-24 px-3 text-center text-muted-foreground"
                >
                  {query ? `No results for “${query.trim()}”.` : emptyMessage}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={getRowId(row)}
                  className={cn(
                    'border-b last:border-0 hover:bg-muted/40',
                    onRowClick &&
                      'cursor-pointer focus-visible:bg-muted/40 focus-visible:outline-none',
                  )}
                  {...(onRowClick
                    ? {
                        tabIndex: 0,
                        'aria-label': rowLabel?.(row),
                        onClick: () => onRowClick(row),
                        onKeyDown: (e: KeyboardEvent<HTMLTableRowElement>) => {
                          if (e.key === 'Enter' && e.target === e.currentTarget) {
                            e.preventDefault()
                            onRowClick(row)
                          }
                        },
                      }
                    : {})}
                >
                  {columns.map((col) => (
                    <td
                      key={col.id}
                      className={cn('px-3 py-2.5', ALIGN[col.align ?? 'left'], col.className)}
                    >
                      {col.cell ? col.cell(row) : toDisplay(col.accessor?.(row))}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <p aria-live="polite">
          {sorted.length === 0
            ? '0 records'
            : `Showing ${start + 1}–${start + rows.length} of ${sorted.length}`}
        </p>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2">
            Rows per page
            <select
              className="h-8 rounded-md border bg-background px-2 text-foreground"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value))
                setPage(0)
              }}
            >
              {pageSizeOptions.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <span>
            Page {currentPage + 1} of {pageCount}
          </span>
          <div className="flex gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8"
              aria-label="Previous page"
              disabled={currentPage === 0}
              onClick={() => setPage(currentPage - 1)}
            >
              <ChevronLeft />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8"
              aria-label="Next page"
              disabled={currentPage >= pageCount - 1}
              onClick={() => setPage(currentPage + 1)}
            >
              <ChevronRight />
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function toDisplay(value: SortValue): ReactNode {
  if (value === null || value === undefined) return '—'
  if (value instanceof Date) return value.toLocaleDateString()
  return String(value)
}
