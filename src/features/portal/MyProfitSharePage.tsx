/**
 * S33 · /portal/profit-share — the member's own annual profit share (spec §5, D20, D23).
 *
 * Rows come from `my_profit_share_credits()`, which returns only the caller's own
 * Profit-Sharing Credits (and their reversals) — no member id is sent from the browser. Each
 * credit shows its period, amount, weight and the D20 breakdown line of the member's share.
 * Money is integer text → BigInt; weights are exact decimal text. No floats.
 */
import { useMemo } from 'react'
import { PageHeader } from '@/app/pages'
import { Card } from '@/components/ui/cards'
import { formatTxnDate } from '@/features/contributions/contributions'
import { loadClient, type GetClient } from '@/features/members/members'
import { formatAmount } from '@/features/profit-sharing/periods'
import {
  breakdownLine,
  MY_CREDITS_LOAD_FAILED,
  useMyProfitShareCredits,
  weightPercent,
  type MyCredit,
} from '@/features/profit-sharing/posting'

const signed = (c: MyCredit) => (c.reversesId ? -c.amount : c.amount)

export function MyProfitSharePage({ getClient = loadClient }: { getClient?: GetClient }) {
  const credits = useMyProfitShareCredits(getClient)
  const years = useMemo(() => {
    const byYear = new Map<number, MyCredit[]>()
    for (const c of credits.data ?? []) byYear.set(c.year, [...(byYear.get(c.year) ?? []), c])
    return [...byYear.entries()].sort((a, b) => b[0] - a[0])
  }, [credits.data])

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="My profit share"
        description="Profit-Sharing Credits posted to your savings, by financial year, with how each share was calculated."
      />
      {credits.isError ? (
        <p role="alert" className="text-sm text-danger">
          {MY_CREDITS_LOAD_FAILED}
        </p>
      ) : null}
      {credits.data && years.length === 0 ? (
        <p className="text-sm text-muted-foreground">No profit share has been posted to you yet.</p>
      ) : null}
      {years.map(([year, rows]) => (
        <Card key={year} className="flex flex-col gap-3 p-4 sm:p-6" aria-labelledby={`ps-${year}`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id={`ps-${year}`} className="text-base font-semibold">
              {`Financial year ${year}`}
            </h2>
            <span className="text-sm tabular-nums" data-testid={`year-total-${year}`}>
              {`Total ${formatAmount(rows.reduce((a, c) => a + signed(c), 0n))}`}
            </span>
          </div>
          <ul className="divide-y" aria-label={`Profit share ${year}`}>
            {rows.map((c) => (
              <li key={c.id} className="flex flex-col gap-1 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="font-medium">
                    {`${c.periodCode} · ${c.periodName} · ${c.code}`}
                  </span>
                  <span className="tabular-nums" data-testid={`amount-${c.code}`}>
                    {formatAmount(signed(c))}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {c.reversesId
                    ? `Reversal posted ${formatTxnDate(c.postedOn)}${c.reason ? ` — ${c.reason}` : ''}`
                    : `Profit-Sharing Credit posted ${formatTxnDate(c.postedOn)} · weight ${weightPercent(c.weight)}`}
                </p>
                {c.reversesId ? null : (
                  <p className="text-xs" data-testid={`breakdown-${c.code}`}>
                    {breakdownLine(c)}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  )
}
