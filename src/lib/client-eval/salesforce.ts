/**
 * The Salesforce accounts behind Client Evaluation's clients (Scott, 1 December 2026): commercial owner, CSM,
 * segment, line of business and ARR, from ce_sf_accounts (loaded from a laptop, scripts/load-salesforce.ts).
 *
 * Sandbox data is for local work only (Scott, 30 November 2026): the loader refuses to write it anywhere but the
 * embedded local database, and the source is shown beside the figures.
 */
import type { Database } from '@/db/client'
import { ceSfAccounts } from '@/db/schema'

export interface SfAccount {
  sfdcId: string
  name: string
  owner: string | null
  csm: string | null
  segment: string | null
  lineOfBusiness: string | null
  arr: number | null
  tier: string | null
  how: string | null
  source: string
}

/** One line for a client: its owners, segments and lines of business, and the ARR summed. */
export interface SfSummary {
  owners: string[]
  segments: string[]
  lines: string[]
  arr: number
  accounts: number
  source: string
}

let cache: { at: number; byMember: Map<string, SfAccount[]> } | null = null

async function byMember(d: Database): Promise<Map<string, SfAccount[]>> {
  if (cache && Date.now() - cache.at < 60_000) return cache.byMember
  const out = new Map<string, SfAccount[]>()
  let rows: Array<typeof ceSfAccounts.$inferSelect> = []
  try {
    rows = await d.select().from(ceSfAccounts)
  } catch {
    rows = []
  }
  for (const r of rows) {
    const a: SfAccount = { sfdcId: r.sfdcId, name: r.name, owner: r.owner, csm: r.csm, segment: r.segment, lineOfBusiness: r.lineOfBusiness, arr: r.arr, tier: r.tier, how: r.how, source: r.source }
    for (const m of r.members as string[]) (out.get(m) ?? out.set(m, []).get(m)!).push(a)
  }
  cache = { at: Date.now(), byMember: out }
  return out
}

/** The Salesforce accounts matched to any of these accounts ("platform:id"), largest ARR first. */
export async function sfForMembers(d: Database, members: string[]): Promise<SfAccount[]> {
  const map = await byMember(d)
  const seen = new Map<string, SfAccount>()
  for (const m of members) for (const a of map.get(m) ?? []) seen.set(a.sfdcId, a)
  return [...seen.values()].sort((a, b) => (b.arr ?? 0) - (a.arr ?? 0) || a.name.localeCompare(b.name))
}

export function summarize(list: SfAccount[]): SfSummary | null {
  if (!list.length) return null
  const uniq = (xs: Array<string | null>) => [...new Set(xs.filter((x): x is string => !!x))]
  return {
    owners: uniq(list.map((a) => a.owner)),
    segments: uniq(list.map((a) => a.segment)),
    lines: uniq(list.map((a) => a.lineOfBusiness)),
    arr: list.reduce((s, a) => s + (a.arr ?? 0), 0),
    accounts: list.length,
    source: list[0]!.source,
  }
}

/** Every client's summary, for the list. */
export async function sfSummaries(d: Database, clients: Array<{ id: string; members: string[] }>): Promise<Map<string, SfSummary>> {
  const map = await byMember(d)
  const out = new Map<string, SfSummary>()
  for (const c of clients) {
    const seen = new Map<string, SfAccount>()
    for (const m of c.members) for (const a of map.get(m) ?? []) seen.set(a.sfdcId, a)
    const s = summarize([...seen.values()])
    if (s) out.set(c.id, s)
  }
  return out
}

export const clearSfCache = () => (cache = null)
