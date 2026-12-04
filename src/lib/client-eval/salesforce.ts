/**
 * Client Evaluation's clients aligned with Salesforce accounts (Scott, 1-2 December 2026).
 *
 * The snapshot (ce_sf_accounts) holds every Salesforce account, loaded read only from a laptop
 * (scripts/load-salesforce.ts). A client's account is, in order:
 *   1. the one set by hand (ce_sf_links), verified as a real Salesforce account when saved, with who and when;
 *   2. its automatic match: the Salesforce accounts matched to its legacy accounts (Migration Account List, Magnifier
 *      code, 360 license group), the largest ARR first;
 *   3. the model's best guess (sf-ai-match.ts), when high or medium confidence and not rejected; a low one is only
 *      shown as possible.
 * A migration can be approved only once the client has a production Salesforce account.
 *
 * Sandbox data is for local work only (Scott, 30 November 2026): the loader refuses to write it anywhere but the
 * embedded local database, and a sandbox account never counts as real.
 */
import { and, eq, ilike, inArray, or, sql } from 'drizzle-orm'
import type { Database } from '@/db/client'
import { ceAccounts, ceClients, cePlanEdits, ceSfAccounts, ceSfAi, ceSfLinks } from '@/db/schema'
import { accountRow, ACCOUNT_SELECT, looksLikeAccountId, sfConfigFromEnv, soql } from './sf-api'

export interface SfRep {
  role: string
  name: string
}

export interface SfAccount {
  sfdcId: string
  name: string
  owner: string | null
  csm: string | null
  reps: SfRep[]
  segment: string | null
  lineOfBusiness: string | null
  arr: number | null
  tier: string | null
  type: string | null
  /** When the current contract ends (Salesforce's Next Renewal Date). */
  contractEnd: string | null
  how: string | null
  source: string
  /** Client Evaluation accounts it is matched to automatically, "platform:id". */
  members: string[]
}

/** A client's Salesforce account. */
export interface SfMatch {
  account: SfAccount | null
  /** "edited": set by hand (link); "auto": matched by id; "ai": the model's best guess; "none". */
  how: 'edited' | 'auto' | 'ai' | 'none'
  /** The best guess: how sure, and why. On "ai", it is the account; on "none", a low-confidence possible one. */
  ai: { confidence: string; why: string | null; at: string; possible: SfAccount | null } | null
  link: { by: string; at: string; autoSfdcId: string | null } | null
  /** Other Salesforce accounts matched automatically besides the one shown. */
  others: SfAccount[]
  /** Other clients with the same Salesforce account. */
  shared: number
  /** A production Salesforce account: what approving a migration needs. */
  real: boolean
}

type Row = typeof ceSfAccounts.$inferSelect
const toAccount = (r: Row): SfAccount => ({
  sfdcId: r.sfdcId,
  name: r.name,
  owner: r.owner,
  csm: r.csm,
  reps: (r.reps ?? []) as SfRep[],
  segment: r.segment,
  lineOfBusiness: r.lineOfBusiness,
  arr: r.arr,
  tier: r.tier,
  type: r.type,
  contractEnd: r.contractEnd,
  how: r.how,
  source: r.source,
  members: (r.members ?? []) as string[],
})

interface Index {
  at: number
  byMember: Map<string, SfAccount[]>
  byId: Map<string, SfAccount>
  links: Map<string, typeof ceSfLinks.$inferSelect>
  ai: Map<string, typeof ceSfAi.$inferSelect>
}
let cache: Index | null = null

/** The matched accounts and the hand-set links, kept a minute. Unmatched accounts are read by id when needed. */
async function index(d: Database): Promise<Index> {
  if (cache && Date.now() - cache.at < 60_000) return cache
  let rows: Row[] = []
  let links: Array<typeof ceSfLinks.$inferSelect> = []
  let ai: Array<typeof ceSfAi.$inferSelect> = []
  let winmo: string[] = []
  try {
    // Winmo accounts are Salesforce accounts (load-winmo.ts): their own records are read too.
    winmo = (await d.select({ id: ceAccounts.accountId }).from(ceAccounts).where(eq(ceAccounts.platform, 'winmo'))).map((r) => r.id)
    rows = await d.select().from(ceSfAccounts).where(sql`jsonb_array_length(${ceSfAccounts.members}) > 0`)
    links = await d.select().from(ceSfLinks)
    ai = await d.select().from(ceSfAi).where(and(sql`${ceSfAi.sfdcId} IS NOT NULL`, eq(ceSfAi.rejected, false)))
  } catch {
    // Not migrated yet, or nothing loaded.
  }
  const byMember = new Map<string, SfAccount[]>()
  const byId = new Map<string, SfAccount>()
  for (const r of rows) {
    const a = toAccount(r)
    byId.set(a.sfdcId, a)
    for (const m of a.members) (byMember.get(m) ?? byMember.set(m, []).get(m)!).push(a)
  }
  const missing = [...new Set([...links.map((l) => l.sfdcId), ...ai.map((a) => a.sfdcId!), ...winmo])].filter((id) => !byId.has(id))
  for (let i = 0; i < missing.length; i += 1000) for (const r of await d.select().from(ceSfAccounts).where(inArray(ceSfAccounts.sfdcId, missing.slice(i, i + 1000)))) byId.set(r.sfdcId, toAccount(r))
  cache = { at: Date.now(), byMember, byId, links: new Map(links.map((l) => [l.clientId, l])), ai: new Map(ai.map((a) => [a.clientId, a])) }
  return cache
}

export const clearSfCache = () => (cache = null)

/** A legacy account's Salesforce accounts: matched by the loader, or, for Winmo, the Salesforce account it is (load-winmo.ts). */
function accountsOf(ix: Index, member: string): SfAccount[] {
  const list = ix.byMember.get(member) ?? []
  if (!member.startsWith('winmo:')) return list
  const own = ix.byId.get(member.slice(6))
  return own && !list.some((a) => a.sfdcId === own.sfdcId) ? [own, ...list] : list
}

const byArr = (a: SfAccount, b: SfAccount) => (b.arr ?? 0) - (a.arr ?? 0) || a.name.localeCompare(b.name)

/** The Salesforce accounts matched automatically to any of these accounts ("platform:id"), largest ARR first. */
export async function sfForMembers(d: Database, members: string[]): Promise<SfAccount[]> {
  const ix = await index(d)
  const seen = new Map<string, SfAccount>()
  for (const m of members) for (const a of accountsOf(ix, m)) seen.set(a.sfdcId, a)
  return [...seen.values()].sort(byArr)
}

function matchOf(ix: Index, clientId: string, members: string[]): Omit<SfMatch, 'shared'> {
  const auto = new Map<string, SfAccount>()
  for (const m of members) for (const a of accountsOf(ix, m)) auto.set(a.sfdcId, a)
  const autos = [...auto.values()].sort(byArr)
  const link = ix.links.get(clientId)
  if (link) {
    const account = ix.byId.get(link.sfdcId) ?? null
    return {
      account,
      how: 'edited',
      link: { by: link.byName || link.by || 'someone', at: link.at.toISOString(), autoSfdcId: link.autoSfdcId },
      ai: null,
      others: autos.filter((a) => a.sfdcId !== link.sfdcId),
      real: account?.source === 'production',
    }
  }
  if (autos[0]) return { account: autos[0], how: 'auto', link: null, ai: null, others: autos.slice(1), real: autos[0].source === 'production' }
  // The model's best guess: high or medium counts, low is only shown.
  const g = ix.ai.get(clientId)
  const guess = g?.sfdcId ? (ix.byId.get(g.sfdcId) ?? null) : null
  if (g && guess) {
    const info = { confidence: g.confidence ?? 'low', why: g.why, at: g.at.toISOString(), possible: null }
    if (g.confidence === 'high' || g.confidence === 'medium') return { account: guess, how: 'ai', link: null, ai: info, others: [], real: guess.source === 'production' }
    return { account: null, how: 'none', link: null, ai: { ...info, possible: guess }, others: [], real: false }
  }
  return { account: null, how: 'none', link: null, ai: null, others: [], real: false }
}

/** Every client's Salesforce account, and how many clients share each. */
export async function sfMatches(d: Database, clients: Array<{ id: string; members: string[] }>): Promise<Map<string, SfMatch>> {
  const ix = await index(d)
  const out = new Map<string, SfMatch>()
  const count = new Map<string, number>()
  for (const c of clients) {
    const m = matchOf(ix, c.id, c.members)
    out.set(c.id, { ...m, shared: 0 })
    if (m.account) count.set(m.account.sfdcId, (count.get(m.account.sfdcId) ?? 0) + 1)
  }
  for (const m of out.values()) if (m.account) m.shared = (count.get(m.account.sfdcId) ?? 1) - 1
  return out
}

/** One client's (or a holding company account plan's) Salesforce account, with the share count across all clients. */
export async function sfMatchFor(d: Database, clientId: string, member: string | null): Promise<SfMatch> {
  const all = await allClients(d)
  const matches = await sfMatches(d, all)
  if (!member) return matches.get(clientId) ?? { account: null, how: 'none', link: null, ai: null, others: [], shared: 0, real: false }
  // A holding company's account plan: its own link or match, else its client's.
  const ix = await index(d)
  const own = matchOf(ix, clientId, [member])
  if (own.account) return { ...own, shared: all.filter((c) => matches.get(c.id)?.account?.sfdcId === own.account!.sfdcId).length }
  const parent = all.find((c) => c.members.includes(member))
  return (parent && matches.get(parent.id)) || { account: null, how: 'none', link: null, ai: null, others: [], shared: 0, real: false }
}

async function allClients(d: Database) {
  return (await d.select({ id: ceClients.clientId, name: ceClients.name, members: ceClients.members }).from(ceClients)).map((c) => ({ id: c.id, name: c.name, members: c.members as string[] }))
}

/** The clients whose Salesforce account is this one. */
export async function clientsOfSf(d: Database, sfdcId: string): Promise<Array<{ id: string; name: string; how: SfMatch['how'] }>> {
  const all = await allClients(d)
  const matches = await sfMatches(d, all)
  // A client renamed in review (or when merged) shows its new name, as the client list does.
  const renamed = new Map<string, string>()
  for (const r of await d.select().from(cePlanEdits).where(and(eq(cePlanEdits.kind, 'name'), eq(cePlanEdits.target, 'client')))) {
    const v = r.value as { name?: string; label?: string }
    if (v.name && v.label) renamed.set(`${r.clientId}|${v.label}`, v.name)
  }
  return all
    .filter((c) => matches.get(c.id)?.account?.sfdcId === sfdcId)
    .map((c) => ({ id: c.id, name: renamed.get(`${c.id}|${c.name}`) ?? c.name, how: matches.get(c.id)!.how }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * A real Salesforce account by id (15 or 18 characters): live from Salesforce when this deployment has credentials
 * (and kept in the snapshot), else from the snapshot. Null when there is no such account.
 */
export async function verifySf(d: Database, raw: string): Promise<SfAccount | null> {
  const id = raw.trim()
  if (!looksLikeAccountId(id)) return null
  const cfg = sfConfigFromEnv()
  if (cfg) {
    const rec = (await soql(cfg, `${ACCOUNT_SELECT} WHERE Id = '${id}' LIMIT 1`, 20_000))[0]
    if (!rec) return null
    const row = accountRow(rec, 'production')
    await d
      .insert(ceSfAccounts)
      .values({ ...row, members: [], how: null })
      .onConflictDoUpdate({ target: ceSfAccounts.sfdcId, set: { ...row, loadedAt: new Date() } })
    const [r] = await d.select().from(ceSfAccounts).where(eq(ceSfAccounts.sfdcId, row.sfdcId)).limit(1)
    return r ? toAccount(r) : null
  }
  const [r] = await d
    .select()
    .from(ceSfAccounts)
    .where(id.length === 18 ? eq(ceSfAccounts.sfdcId, id) : sql`left(${ceSfAccounts.sfdcId}, 15) = ${id}`)
    .limit(1)
  return r ? toAccount(r) : null
}

/** Salesforce accounts by name or id, for picking one by hand: customers and the largest ARR first. */
export async function searchSf(d: Database, q: string): Promise<SfAccount[]> {
  const term = q.trim().slice(0, 80)
  if (term.length < 2) return []
  const rows = await d
    .select()
    .from(ceSfAccounts)
    .where(or(ilike(ceSfAccounts.name, `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`), looksLikeAccountId(term) ? sql`left(${ceSfAccounts.sfdcId}, 15) = ${term.slice(0, 15)}` : sql`false`))
    .orderBy(sql`(${ceSfAccounts.type} = 'Customer') DESC`, sql`${ceSfAccounts.arr} DESC NULLS LAST`, ceSfAccounts.name)
    .limit(15)
  return rows.map(toAccount)
}

/** Set a client's Salesforce account by hand, after verifying it. */
export async function linkSf(d: Database, clientId: string, members: string[], raw: string, by: string | null, byName: string | null): Promise<SfAccount> {
  const a = await verifySf(d, raw)
  if (!a) throw new Error(`${raw.trim() || 'That'} is not a Salesforce account${sfConfigFromEnv() ? '' : ' in the loaded Salesforce snapshot'}.`)
  if (a.source !== 'production') throw new Error(`${a.name} is a sandbox account, not a real Salesforce account.`)
  const ix = await index(d)
  const auto = matchOf({ ...ix, links: new Map() }, clientId, members).account?.sfdcId ?? null
  await d
    .insert(ceSfLinks)
    .values({ clientId, sfdcId: a.sfdcId, autoSfdcId: auto, by, byName })
    .onConflictDoUpdate({ target: ceSfLinks.clientId, set: { sfdcId: a.sfdcId, autoSfdcId: auto, by, byName, at: new Date() } })
  clearSfCache()
  return a
}

/** Back to the automatic match. */
export async function unlinkSf(d: Database, clientId: string) {
  await d.delete(ceSfLinks).where(and(eq(ceSfLinks.clientId, clientId)))
  clearSfCache()
}
