/**
 * Best-guess Salesforce matches for clients nothing else matched (Scott, 2 December 2026: "Can we use an LLM or agent
 * to do a better search ... Make the match, but have an icon that indicates it's a best guess").
 *
 * For each active client with no hand-set account and no id match (salesforce.ts):
 *   1. candidates, without the model: Salesforce accounts whose names share the client's rare words (its name, its 360
 *      company, its accounts' names), accounts whose website is its users' email domain, and the parent accounts of
 *      those (a station's group, an agency's holding company); up to 10, customers first;
 *   2. the model picks the one that is this client, or none, with high / medium / low confidence and a reason.
 * High and medium picks count as the client's account (marked as a best guess); low ones are only shown as possible.
 * Kept in ce_sf_ai with a hash of what was decided from, so a rerun asks again only when that changed. Read only
 * everywhere: nothing is written to Salesforce.
 */
import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { Database } from '@/db/client'
import { ceAccounts, ceClients, ceSfAccounts, ceSfAi, ceSources } from '@/db/schema'
import { completeJson } from '@/lib/llm'
import { GENERIC_DOMAINS, nameWords } from './match'
import { clearSfCache, sfMatches } from './salesforce'

export const SF_AI_SOURCE = 'salesforce-ai'
const MAX_CANDIDATES = 10
const PER_CALL = 6
const PARALLEL = 3
/** A word in more Salesforce account names than this says nothing about which one. */
const COMMON = 1500

interface Cand {
  id: string
  name: string
  type: string | null
  arr: number | null
  lob: string | null
  website: string | null
  parent: string | null
  parentName: string | null
  /** Why it is a candidate: shared words, a domain, the parent of one. */
  via: string
  score: number
}

interface ClientIn {
  id: string
  name: string
  company: string | null
  accounts: string[]
  domains: string[]
}

const hostOf = (w: string | null) => {
  if (!w) return null
  const h = w
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^www\d?\./, '')
    .split(/[/?#:]/)[0]
  return h && h.includes('.') ? h : null
}

type SfRow = { id: string; name: string; type: string | null; arr: number | null; lob: string | null; website: string | null; parent: string | null }

/** The word and domain index over every Salesforce account. */
function indexSf(rows: SfRow[]) {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const words = new Map<string, string[]>()
  const domains = new Map<string, string[]>()
  for (const r of rows) {
    for (const w of new Set(nameWords(r.name))) (words.get(w) ?? words.set(w, []).get(w)!).push(r.id)
    const h = hostOf(r.website)
    if (h) (domains.get(h) ?? domains.set(h, []).get(h)!).push(r.id)
  }
  const idf = (w: string) => Math.log(rows.length / (1 + (words.get(w)?.length ?? 0)))
  return { byId, words, domains, idf }
}

const TYPE_RANK: Record<string, number> = { Customer: 0, 'Former Customer': 1 }

function candidatesFor(c: ClientIn, ix: ReturnType<typeof indexSf>): Cand[] {
  const score = new Map<string, { s: number; via: Set<string> }>()
  const add = (id: string, s: number, via: string) => {
    const x = score.get(id) ?? score.set(id, { s: 0, via: new Set() }).get(id)!
    x.s = Math.max(x.s, s)
    x.via.add(via)
  }
  for (const label of [c.name, c.company, ...c.accounts].filter((x): x is string => !!x)) {
    const ws = [...new Set(nameWords(label))]
    const total = ws.reduce((t, w) => t + ix.idf(w), 0)
    if (!total) continue
    const shared = new Map<string, number>()
    for (const w of ws) {
      const ids = ix.words.get(w)
      if (!ids || ids.length > COMMON) continue
      for (const id of ids) shared.set(id, (shared.get(id) ?? 0) + ix.idf(w))
    }
    for (const [id, s] of shared) {
      const acct = ix.byId.get(id)!
      const theirs = [...new Set(nameWords(acct.name))].reduce((t, w) => t + ix.idf(w), 0) || 1
      // Both ways: the share of the client's words found, and of the account's.
      const fit = Math.min(s / total, s / theirs) * 0.5 + (s / total) * 0.5
      if (fit >= 0.35) add(id, fit, `name "${label}"`)
    }
  }
  for (const d of c.domains) for (const id of ix.domains.get(d) ?? []) add(id, 1.2, `website ${d}`)
  const ranked = [...score]
    .map(([id, x]) => ({ id, ...x, r: ix.byId.get(id)! }))
    .sort((a, b) => b.s - a.s || (TYPE_RANK[a.r.type ?? ''] ?? 2) - (TYPE_RANK[b.r.type ?? ''] ?? 2) || (b.r.arr ?? 0) - (a.r.arr ?? 0))
    .slice(0, 8)
  // Their parents: a client is often a station, a brand or an office of the account that pays.
  for (const x of [...ranked]) {
    const p = x.r.parent ? ix.byId.get(x.r.parent) : undefined
    if (p && !ranked.some((y) => y.id === p.id)) ranked.push({ id: p.id, s: x.s * 0.9, via: new Set([`parent of ${x.r.name}`]), r: p })
  }
  return ranked.slice(0, MAX_CANDIDATES).map((x) => ({
    id: x.id,
    name: x.r.name,
    type: x.r.type,
    arr: x.r.arr,
    lob: x.r.lob,
    website: x.r.website,
    parent: x.r.parent,
    parentName: x.r.parent ? (ix.byId.get(x.r.parent)?.name ?? null) : null,
    via: [...x.via].join('; '),
    score: Math.round(x.s * 100) / 100,
  }))
}

const SYSTEM = `You match MediaRadar's clients to their Salesforce accounts. MediaRadar sells advertising intelligence to brands, agencies and publishers (TV stations, networks, websites).
For each client you get its name, its accounts' names, its users' email domains, and candidate Salesforce accounts (type, ARR, line of business, website, parent).
Pick the Salesforce account that IS this client, or the account that pays for it: the same company, or its parent when the client is a station, office, brand or division of it. A station client ("CMG Orlando WFTV") belongs to its group's account (Cox Media Group) when that is a candidate.
Prefer a Customer account. Pick a Former Customer or Prospect only when it is clearly the same company and no Customer fits. Pick none when no candidate is the client: a shared common word is not a match.
confidence: high = certainly the same company (or certainly its paying parent); medium = very likely; low = plausible but unsure.
Reply with JSON only: {"answers":[{"i":<client number>,"pick":"<candidate code like c3>" or null,"confidence":"high"|"medium"|"low","why":"one short sentence"}]}`

function describeClient(i: number, c: ClientIn, cands: Cand[]) {
  const lines = [`Client ${i}: "${c.name}"${c.company ? ` (360 company "${c.company}")` : ''}`]
  const others = c.accounts.filter((a) => a !== c.name).slice(0, 6)
  if (others.length) lines.push(`  accounts: ${others.map((a) => `"${a}"`).join(', ')}`)
  if (c.domains.length) lines.push(`  user email domains: ${c.domains.slice(0, 5).join(', ')}`)
  cands.forEach((x, j) =>
    lines.push(
      `  c${j}: "${x.name}" | ${x.type ?? 'no type'}${x.arr ? ` | ARR $${Math.round(x.arr).toLocaleString('en-US')}` : ''}${x.lob ? ` | ${x.lob}` : ''}${x.website ? ` | ${x.website}` : ''}${x.parentName ? ` | parent "${x.parentName}"` : ''} | found by ${x.via}`,
    ),
  )
  return lines.join('\n')
}

const hashOf = (c: ClientIn, cands: Cand[]) => createHash('sha1').update(JSON.stringify([c.name, c.company, c.accounts, c.domains, cands.map((x) => x.id)])).digest('hex')

async function setStatus(d: Database, set: Partial<typeof ceSources.$inferInsert>) {
  await d.update(ceSources).set(set).where(eq(ceSources.platform, SF_AI_SOURCE))
}

/**
 * Match the unmatched clients. Returns at once when started from the app (`background`); `limit` caps how many clients
 * are asked about (for a trial run).
 */
export async function runSfAiMatch(d: Database, by: string | null, opts: { limit?: number } = {}): Promise<{ asked: number; picked: number; none: number; skipped: number }> {
  const row = { platform: SF_AI_SOURCE, status: 'running', step: 'Finding candidates', done: 0, total: 0, startedAt: new Date(), error: null, loadedBy: by }
  await d.insert(ceSources).values(row).onConflictDoUpdate({ target: ceSources.platform, set: row })
  try {
    const clients = await d.select({ id: ceClients.clientId, name: ceClients.name, company: ceClients.company, members: ceClients.members, active: ceClients.active, internal: ceClients.internal }).from(ceClients)
    const matches = await sfMatches(d, clients.map((c) => ({ id: c.id, members: c.members as string[] })))
    // Only clients nothing else matched: no hand-set account, no id match.
    const todo = clients.filter((c) => c.active && !c.internal && !['edited', 'auto'].includes(matches.get(c.id)?.how ?? 'none'))

    const accts = await d.select({ platform: ceAccounts.platform, id: ceAccounts.accountId, name: ceAccounts.name, domains: ceAccounts.domains }).from(ceAccounts)
    const acctOf = new Map(accts.map((a) => [`${a.platform}:${a.id}`, a]))
    const sf = (await d.select({ id: ceSfAccounts.sfdcId, name: ceSfAccounts.name, type: ceSfAccounts.type, arr: ceSfAccounts.arr, lob: ceSfAccounts.lineOfBusiness, website: ceSfAccounts.website, parent: ceSfAccounts.parentId }).from(ceSfAccounts)) as SfRow[]
    if (sf.length < 1000) throw new Error('The Salesforce snapshot is not loaded (refresh Salesforce first).')
    const ix = indexSf(sf)
    const prior = new Map((await d.select().from(ceSfAi)).map((r) => [r.clientId, r]))

    const work: Array<{ c: ClientIn; cands: Cand[]; hash: string }> = []
    let skipped = 0
    let none = 0
    for (const c of todo) {
      const members = c.members as string[]
      const doms = new Map<string, number>()
      for (const k of members) for (const [dm, n] of Object.entries((acctOf.get(k)?.domains ?? {}) as Record<string, number>)) if (!GENERIC_DOMAINS.has(dm)) doms.set(dm, (doms.get(dm) ?? 0) + n)
      const input: ClientIn = {
        id: c.id,
        name: c.name,
        company: c.company,
        accounts: [...new Set(members.map((k) => acctOf.get(k)?.name).filter((x): x is string => !!x))].slice(0, 12),
        domains: [...doms].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([dm]) => dm),
      }
      const cands = candidatesFor(input, ix)
      const hash = hashOf(input, cands)
      const was = prior.get(c.id)
      if (was && (was.hash === hash || was.rejected)) {
        skipped++
        continue
      }
      if (!cands.length) {
        none++
        await d
          .insert(ceSfAi)
          .values({ clientId: c.id, sfdcId: null, confidence: null, why: 'No Salesforce account with a similar name or the same email domain.', candidates: [], hash, model: null })
          .onConflictDoUpdate({ target: ceSfAi.clientId, set: { sfdcId: null, confidence: null, why: 'No Salesforce account with a similar name or the same email domain.', candidates: [], hash, model: null, at: new Date() } })
        continue
      }
      work.push({ c: input, cands, hash })
    }
    const batch = opts.limit ? work.slice(0, opts.limit) : work
    await setStatus(d, { step: 'Asking the model', done: 0, total: batch.length })

    let asked = 0
    let picked = 0
    let failure: Error | null = null
    const parts: Array<typeof batch> = []
    for (let i = 0; i < batch.length; i += PER_CALL) parts.push(batch.slice(i, i + PER_CALL))
    let next = 0
    const worker = async () => {
      while (!failure && next < parts.length) {
        const part = parts[next++]!
        try {
          const { text, model } = await completeJson(SYSTEM, part.map((w, i) => describeClient(i, w.c, w.cands)).join('\n\n'), { maxTokens: 1500 })
          const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as { answers?: Array<{ i: number; pick: string | null; confidence?: string; why?: string }> }
          for (const a of json.answers ?? []) {
            const w = part[a.i]
            if (!w) continue
            const m = typeof a.pick === 'string' ? /^c(\d+)$/.exec(a.pick.trim()) : null
            const cand = m ? w.cands[Number(m[1])] : undefined
            const confidence = cand && ['high', 'medium', 'low'].includes(String(a.confidence)) ? String(a.confidence) : cand ? 'low' : null
            const value = { sfdcId: cand?.id ?? null, confidence, why: String(a.why ?? '').slice(0, 300) || null, candidates: w.cands.map((x) => ({ id: x.id, name: x.name })), hash: w.hash, model, rejected: false, rejectedBy: null }
            await d.insert(ceSfAi).values({ clientId: w.c.id, ...value }).onConflictDoUpdate({ target: ceSfAi.clientId, set: { ...value, at: new Date() } })
            asked++
            if (cand) picked++
            else none++
          }
        } catch (err) {
          // No model, or a reply that is not JSON twice over: stop; what was decided is kept, the rest waits.
          failure = err as Error
        }
        await setStatus(d, { done: Math.min(batch.length, asked), step: `Asking the model (${asked} of ${batch.length})` })
      }
    }
    await Promise.all(Array.from({ length: PARALLEL }, worker))
    clearSfCache()
    const counts = { asked, picked, none, skipped }
    if (failure) {
      await setStatus(d, { status: 'failed', step: null, error: `Stopped after ${asked}: ${(failure as Error).message}`.slice(0, 500), counts })
    } else {
      await setStatus(d, { status: 'ready', step: null, loadedAt: new Date(), counts })
    }
    console.log(`[salesforce] AI matching by ${by ?? 'someone'}: asked ${asked}, picked ${picked}, none ${none}, unchanged ${skipped}`)
    return counts
  } catch (err) {
    await setStatus(d, { status: 'failed', step: null, error: String((err as Error).message).slice(0, 500) }).catch(() => {})
    throw err
  }
}

/** A reviewer says the best guess is wrong: the client goes back to no match, and reruns leave it alone. */
export async function rejectSfAi(d: Database, clientId: string, by: string | null) {
  await d.update(ceSfAi).set({ rejected: true, rejectedBy: by }).where(eq(ceSfAi.clientId, clientId))
  clearSfCache()
}

