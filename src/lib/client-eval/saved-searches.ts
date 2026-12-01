/**
 * Magnifier's saved searches (Scott, 23 November 2026), from Magnifier's
 * MongoDB: criteriaService.savedSearches. Magnifier's equivalent of a 360
 * user's saved reports, so Client Evaluation counts each person's searches
 * saved or updated in 2026 ("Just 2026") and shows them.
 *
 * The server is MongoDB 3.2, which the current Node driver will not talk to:
 * this uses mongodb@3.7. No login; read only (find and aggregate, on a
 * secondary). Configured by MAGNIFIER_MONGO_URL. The app reaches it.
 *
 * A search names its user (userCode = Magnifier USER.USER_CODE) and account
 * (accountCode), a title, the report it runs (reportId, schemaNamespace) and
 * its filters: fields[] and summaryTags[], each { name: "<schema>/<field>",
 * include, exclude }. The values are the same codes Magnifier's RELs use - US
 * VX2 codes, Canadian numeric ids, media letters - so they are named the same
 * way (rel.ts, rel-names.ts).
 */
import type { MongoClient } from 'mongodb'
import { fieldLabel, readable, schemaCountry, type ReadableRel, type RelSummary, mediaOf, FIELDS, wildcardIndustry, type NameKind } from './rel'
import { relNames } from './rel-names'
import { and, desc, inArray, sql } from 'drizzle-orm'
import type { Database } from '@/db/client'
import { ceMagSearches } from '@/db/schema'
import { MIGRATE_TIERS, type SearchAlert, type Tier } from './tier-labels'

/** Searches saved or updated from this day count (Scott: "Just 2026"). */
export const SEARCHES_SINCE = new Date('2026-01-01T00:00:00Z')

export const mongoUrl = (env: Record<string, string | undefined> = process.env) => env.MAGNIFIER_MONGO_URL?.trim() || null

async function connect(): Promise<MongoClient> {
  const url = mongoUrl()
  if (!url) throw new Error('Magnifier MongoDB is not configured here (MAGNIFIER_MONGO_URL).')
  // mongodb@3 is CommonJS: from an ES import its classes can sit on the default export.
  const mod = (await import('mongodb')) as unknown as typeof import('mongodb') & { default?: typeof import('mongodb') }
  const MongoClient = mod.MongoClient ?? mod.default!.MongoClient
  const c = new MongoClient(url, { useUnifiedTopology: true, serverSelectionTimeoutMS: 15_000, socketTimeoutMS: 120_000 })
  await c.connect()
  return c
}

const since = { $or: [{ updatedAt: { $gte: SEARCHES_SINCE } }, { createdAt: { $gte: SEARCHES_SINCE } }] }

/**
 * The countries each account's saved searches since 2025 run on ("brand-c" US, "brand-n" / "brand-monthly" Canada),
 * by account code in lower case: how an account with no reports of its own is known to be Canadian (Scott, 24 November 2026).
 */
export async function searchCountriesBy(): Promise<Map<string, string[]>> {
  const c = await connect()
  try {
    const rows = await c
      .db('criteriaService')
      .collection('savedSearches')
      .aggregate<{ _id: { a: string; s: string } }>(
        [{ $match: { $or: [{ updatedAt: { $gte: new Date('2025-01-01T00:00:00Z') } }, { createdAt: { $gte: new Date('2025-01-01T00:00:00Z') } }] } }, { $group: { _id: { a: '$accountCode', s: '$schemaNamespace' } } }],
        { allowDiskUse: true },
      )
      .toArray()
    const out = new Map<string, Set<string>>()
    for (const r of rows) {
      const country = schemaCountry(r._id.s)
      const a = String(r._id.a ?? '').trim().toLowerCase()
      if (country && a) (out.get(a) ?? out.set(a, new Set()).get(a)!).add(country)
    }
    return new Map([...out].map(([a, cs]) => [a, [...cs].sort()]))
  } finally {
    await c.close()
  }
}

/** A saved search's filter fields, as the REL fields they match; the rest by their own label. */
const AS_REL: Record<string, string> = {
  advertiserName: 'advertiser_code',
  advertiserProduct: 'advertiser_code',
  parentAdvertiserName: 'parent_advertiser_code',
  parentAdvertiserProduct: 'parent_advertiser_code',
  productName: 'product_code',
  productCode: 'product_code',
  categoryTier1Name: 'category_code',
  category: 'category_code',
  categoryName: 'category_code',
  categoryTier2Name: 'subcategory_code',
  subcategoryName: 'subcategory_code',
  categoryParentAdvertiserProduct: 'subcategory_code',
  mediaTier1Name: 'media_t1_code',
  mediaTier2Name: 'media_t2_code',
  dmaName: 'dma_code',
  messageElementNames: 'message_element_codes',
}
const OWN_LABEL: Record<string, string> = {
  culturalNames: 'Cultural',
  languageName: 'Languages',
  targetMarketName: 'Target markets',
  regionName: 'Regions',
  adPlacementT2Name: 'Placements',
  unitValue: 'Ad lengths',
  newRecutName: 'New or recut',
}

interface RawField {
  name?: string
  include?: unknown[]
  exclude?: unknown[]
}
interface RawSearch {
  _id: unknown
  title?: string
  userCode?: string
  accountCode?: string
  reportId?: string
  schemaNamespace?: string
  timeFrame?: string
  startDate?: Date
  endDate?: Date
  shared?: boolean
  fields?: RawField[]
  summaryTags?: RawField[]
  search?: { values?: unknown[] } | null
  createdAt?: Date
  updatedAt?: Date
}

/** A saved search's filters as a REL summary, so rel.ts reads it. */
export function searchAsRel(s: Pick<RawSearch, 'fields' | 'summaryTags'>): RelSummary {
  const fields = new Map<string, { field: string; label: string; codes: Set<string>; excluded: Set<string> }>()
  const media = new Set<string>()
  for (const f of [...(s.fields ?? []), ...(s.summaryTags ?? [])]) {
    const raw = String(f.name ?? '').split('/').pop() ?? ''
    const inc = (f.include ?? []).map(String).filter(Boolean)
    const exc = (f.exclude ?? []).map(String).filter(Boolean)
    if (!raw || (!inc.length && !exc.length)) continue
    const field = AS_REL[raw] ?? raw
    const label = AS_REL[raw] ? fieldLabel(field) : (OWN_LABEL[raw] ?? raw.replace(/Names?$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()))
    const x = fields.get(field) ?? fields.set(field, { field, label, codes: new Set(), excluded: new Set() }).get(field)!
    for (const c of inc) x.codes.add(c)
    for (const c of exc) x.excluded.add(c)
    if (field === 'media_t1_code' || field === 'media_t2_code')
      for (const c of inc) {
        const m = mediaOf(field, c)
        if (m) media.add(m)
      }
  }
  return {
    fields: [...fields.values()].map((f) => ({ field: f.field, label: f.label, codes: [...f.codes], excluded: [...f.excluded] })),
    media: [...media].sort(),
    dates: [],
    notes: '',
    rules: fields.size,
  }
}

/** The codes in these summaries, by the kind of name each needs (rel-names.ts). */
export function codesToName(rels: RelSummary[]): Map<NameKind, Set<string>> {
  const want = new Map<NameKind, Set<string>>()
  for (const rel of rels)
    for (const f of rel.fields) {
      const kind = FIELDS[f.field]?.kind
      if (!kind) continue
      for (const c of [...f.codes, ...f.excluded]) {
        const ind = kind === 'advertiser' ? wildcardIndustry(c) : null
        const k: NameKind = ind ? 'industry' : kind
        ;(want.get(k) ?? want.set(k, new Set()).get(k)!).add(ind ?? c)
      }
    }
  return want
}

export interface SavedSearchView {
  id: string
  title: string
  report: string | null
  country: string | null
  /** "Last 2 months", "1 May 2023 to 8 Jan 2024"... */
  period: string | null
  keyword: string | null
  shared: boolean
  saved: string | null
  updated: string | null
  rel: ReadableRel
  /** Migration tier (search-tiers.ts), its reason, last activity and alerts; absent before the first tiered refresh. */
  tier?: Tier
  why?: string
  lastActivity?: string | null
  alerts?: SearchAlert[]
}

const DAY = (d: Date | undefined) => (d instanceof Date ? d.toISOString().slice(0, 10) : null)
const long = (d: Date) => d.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

function period(s: RawSearch): string | null {
  if (s.timeFrame === 'custom' && s.startDate instanceof Date && s.endDate instanceof Date) return `${long(s.startDate)} to ${long(s.endDate)}`
  // Magnifier's time frames, as stored: 7d, 1m, 2q, yesterday, ytd, ly, today...
  const named: Record<string, string> = { yesterday: 'Yesterday', today: 'Today', ytd: 'Year to date', ly: 'Last year' }
  if (s.timeFrame && named[s.timeFrame]) return named[s.timeFrame]!
  const m = /^(\d+)([dwmqy])$/.exec(s.timeFrame ?? '')
  if (m) return `Last ${m[1]} ${{ d: 'day', w: 'week', m: 'month', q: 'quarter', y: 'year' }[m[2] as 'd' | 'w' | 'm' | 'q' | 'y']}${m[1] === '1' ? '' : 's'}`
  return s.timeFrame || null
}

type TierRow = typeof ceMagSearches.$inferSelect

/** The MongoDB documents for these tier rows, as views: filters by name, the tier's reason and alerts alongside. */
async function viewsFor(rows: TierRow[]): Promise<{ views: Array<SavedSearchView & { owner: string }>; namesNote: string | null }> {
  if (!rows.length) return { views: [], namesNote: null }
  const c = await connect()
  let docs: RawSearch[]
  try {
    const mod = (await import('mongodb')) as unknown as typeof import('mongodb') & { default?: typeof import('mongodb') }
    const ObjectId = mod.ObjectId ?? mod.default!.ObjectId
    const ids = rows.map((r) => (/^[0-9a-f]{24}$/i.test(r.searchId) ? new ObjectId(r.searchId) : r.searchId))
    docs = await c.db('criteriaService').collection<RawSearch>('savedSearches').find({ _id: { $in: ids } } as never).toArray()
  } finally {
    await c.close()
  }
  const byId = new Map(docs.map((x) => [String(x._id), x]))
  const kept = rows.filter((r) => byId.has(r.searchId))
  const rels = kept.map((r) => searchAsRel(byId.get(r.searchId)!))
  const { lookup, error } = await relNames(codesToName(rels))
  return {
    namesNote: error,
    views: kept.map((r, i) => {
      const x = byId.get(r.searchId)!
      return {
        id: r.searchId,
        owner: `${r.accountId.trim()}|${r.userId.trim()}`.toLowerCase(),
        title: x.title?.trim() || r.title,
        report: x.reportId ?? null,
        country: schemaCountry(x.schemaNamespace ?? ''),
        period: period(x),
        keyword: Array.isArray(x.search?.values) && x.search!.values.length ? x.search!.values.map(String).join(', ') : null,
        shared: x.shared === true,
        saved: DAY(x.createdAt),
        updated: DAY(x.updatedAt),
        rel: readable(rels[i]!, lookup),
        tier: r.tier as Tier,
        why: r.why,
        lastActivity: r.lastActivity,
        alerts: r.alerts as SearchAlert[],
      }
    }),
  }
}

export type TierCounts = Partial<Record<Tier, number>>

/**
 * One person's saved searches on these accounts, every tier, the ones to migrate first, with their alerts and how
 * many there are in each tier. The person is their Magnifier user code, in any case.
 */
export async function liveSearches(d: Database, userCode: string, accountCodes: string[], limit = 300): Promise<{ searches: SavedSearchView[]; counts: TierCounts; namesNote: string | null }> {
  const who = and(sql`lower(trim(${ceMagSearches.userId})) = ${userCode.trim().toLowerCase()}`, accountCodes.length ? inArray(ceMagSearches.accountId, accountCodes) : undefined)
  const counts: TierCounts = {}
  for (const r of await d.select({ tier: ceMagSearches.tier, n: sql<number>`count(*)::int` }).from(ceMagSearches).where(who).groupBy(ceMagSearches.tier)) counts[r.tier as Tier] = r.n
  const rows = await d.select().from(ceMagSearches).where(who).orderBy(ceMagSearches.tier, desc(ceMagSearches.lastActivity)).limit(limit)
  const { views, namesNote } = await viewsFor(rows)
  return { searches: views, counts, namesNote }
}

/**
 * The searches on these accounts that migrate (tiers 1 and 2), whose each is ("<account>|<user>", lower case), filters
 * by name and alerts: what a Migration Plan carries over as Insights Studio saved views, one per owner. With the
 * other tiers counted per owner, for the plan to say what stays behind.
 */
export async function accountSearches(d: Database, accountCodes: string[], limit = 3000): Promise<{ searches: Array<SavedSearchView & { owner: string }>; left: Array<{ owner: string; tier: Tier; n: number; alerts: number }>; namesNote: string | null }> {
  if (!accountCodes.length) return { searches: [], left: [], namesNote: null }
  const rows = await d
    .select()
    .from(ceMagSearches)
    .where(and(inArray(ceMagSearches.accountId, accountCodes), inArray(ceMagSearches.tier, [...MIGRATE_TIERS])))
    .orderBy(ceMagSearches.tier, desc(ceMagSearches.lastActivity))
    .limit(limit)
  const left = (
    await d
      .select({ accountId: ceMagSearches.accountId, userId: ceMagSearches.userId, tier: ceMagSearches.tier, n: sql<number>`count(*)::int`, alerts: sql<number>`coalesce(sum(jsonb_array_length(${ceMagSearches.alerts})), 0)::int` })
      .from(ceMagSearches)
      .where(and(inArray(ceMagSearches.accountId, accountCodes), sql`${ceMagSearches.tier} > ${Math.max(...MIGRATE_TIERS)}`))
      .groupBy(ceMagSearches.accountId, ceMagSearches.userId, ceMagSearches.tier)
  ).map((r) => ({ owner: `${r.accountId.trim()}|${r.userId.trim()}`.toLowerCase(), tier: r.tier as Tier, n: r.n, alerts: r.alerts }))
  const { views, namesNote } = await viewsFor(rows)
  return { searches: views, left, namesNote }
}

/** Whether saved searches have been tiered here yet (a Magnifier refresh since 1 December 2026). */
export async function searchesTiered(d: Database): Promise<boolean> {
  return (await d.select({ id: ceMagSearches.searchId }).from(ceMagSearches).limit(1)).length > 0
}

/**
 * The advertisers and categories in these accounts' 2026 searches (or one
 * person's), with how many searches name each: the Impact Deck's fallback when
 * an account's RELs name none.
 */
export async function searchFocus(accountCodes: string[], userCodes: string[] | null): Promise<{ adv: Map<string, number>; cats: Map<string, number> }> {
  const adv = new Map<string, number>()
  const cats = new Map<string, number>()
  if (!mongoUrl() || !accountCodes.length) return { adv, cats }
  const c = await connect()
  let rows: RawSearch[]
  try {
    rows = await c
      .db('criteriaService')
      .collection<RawSearch>('savedSearches')
      .find({ accountCode: { $in: accountCodes }, ...(userCodes?.length ? { userCode: { $in: userCodes } } : {}), ...since }, { projection: { fields: 1, summaryTags: 1 } })
      .limit(5000)
      .toArray()
  } finally {
    await c.close()
  }
  for (const s of rows)
    for (const f of searchAsRel(s).fields)
      for (const code of f.codes) {
        if (/^\d+$/.test(code)) continue // Canadian ids: not in this comparison
        if (f.field === 'advertiser_code' || f.field === 'parent_advertiser_code') adv.set(code, (adv.get(code) ?? 0) + 1)
        else if (f.field === 'category_code') cats.set(`C${code}`, (cats.get(`C${code}`) ?? 0) + 1)
        else if (f.field === 'subcategory_code') cats.set(`S${code}`, (cats.get(`S${code}`) ?? 0) + 1)
      }
  return { adv, cats }
}
