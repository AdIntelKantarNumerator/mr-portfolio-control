/**
 * Every item a legacy account is restricted to today, read live (Scott, 3 December 2026: the plan lists a few of each
 * restriction it lifts and "XXX more"; "provide a way to list ALL of the items being removed"). The snapshot keeps
 * only the first names of each (360: 40, Magnifier: 200), so this reads the source again.
 *
 *   360        FILTER / FILTERSET for the user set (included items), named from iddb_master as the loader names them;
 *              media, submedia, data tables and time left out, as in the plan.
 *   Magnifier  the RELs of the account's enabled reports, named from Databricks (rel-names.ts).
 *
 * Read only: SELECTs on both.
 */
import { chunks, META_SQL, NAME_FIELDS_SQL, namesSql, q360 } from '@/lib/import360/source'
import { HIDDEN, TYPE_LABEL } from './load-360'
import { connectMagnifier, magnifierConfig } from './load-magnifier'
import { parseRel, readable, type RelSummary } from './rel'
import { relNames } from './rel-names'
import { codesToName } from './saved-searches'
import { parseMember } from './types'

export interface RestrictionList {
  type: string
  items: string[]
}

/** The most names one restriction lists; 360's largest are a few thousand. */
const MAX = 20_000

export async function restrictionsOf(member: string): Promise<{ lists: RestrictionList[]; note: string | null }> {
  const m = parseMember(member)
  if (!m) throw new Error('Unknown account.')
  if (m.platform === '360') return { lists: await restrictions360(Number(m.accountId)), note: null }
  if (m.platform === 'magnifier') return restrictionsMagnifier(m.accountId)
  return { lists: [], note: 'Classic accounts have no advertiser or category restrictions.' }
}

async function restrictions360(set: number): Promise<RestrictionList[]> {
  if (!Number.isInteger(set)) throw new Error('Unknown 360 user set.')
  const rows = await q360<{ e: number; id: number }>(
    `SELECT f.entmaj_id AS e, f.master_id AS id FROM iddb_ar.dbo.FILTER f JOIN iddb_ar.dbo.FILTERSET fs ON fs.filterset_id = f.filterset_id
     WHERE fs.active_f = 1 AND f.include_f = 1 AND fs.usrset_id = ${set} AND f.entmaj_id NOT IN (${[...HIDDEN, 300, 301].join(', ')})`,
  )
  const want = new Map<number, Set<number>>()
  for (const r of rows) (want.get(Number(r.e)) ?? want.set(Number(r.e), new Set()).get(Number(r.e))!).add(Number(r.id))
  const typeName = new Map<number, string>()
  for (const r of await q360<{ id: number; n: string }>(META_SQL.find(([e]) => e === -1)![1])) typeName.set(Number(r.id), String(r.n ?? '').trim())
  const where = new Map((await q360<{ entmaj_id: number; table_n: string; id_field: string; name_field: string }>(NAME_FIELDS_SQL)).map((f) => [Number(f.entmaj_id), f]))
  const out: RestrictionList[] = []
  for (const [e, ids] of want) {
    const names = new Map<number, string>()
    const f = where.get(e)
    if (f)
      for (const part of chunks([...ids], 2000)) {
        const text = namesSql(f, part)
        if (!text) break
        for (const r of await q360<{ id: number; n: string | null }>(text)) if (r.n) names.set(Number(r.id), String(r.n).trim())
      }
    const items = [...ids].map((id) => names.get(id) ?? `#${id}`).sort((a, b) => a.localeCompare(b))
    out.push({ type: TYPE_LABEL[e] ?? (typeName.get(e) || `Entity type ${e}`), items: items.slice(0, MAX) })
  }
  return out.sort((a, b) => a.type.localeCompare(b.type))
}

async function restrictionsMagnifier(account: string): Promise<{ lists: RestrictionList[]; note: string | null }> {
  const cfg = magnifierConfig()
  if (!cfg) throw new Error('Magnifier is not reachable from this server.')
  const conn = await connectMagnifier(cfg)
  let rels: RelSummary[]
  try {
    const [rows] = await conn.query({
      sql: `SELECT DISTINCT c.RULE_RAW raw FROM (SELECT DISTINCT USER_ACCOUNT_CODE, REPORT_ID FROM USER_ACCOUNT_REPORTING) r
       JOIN REPORT_CONFIGURATION rc ON rc.REPORT_ID = r.REPORT_ID AND rc.IS_ENABLED = 1
       JOIN CRITERIA c ON c.ID = rc.CRITERIA_ID
       WHERE r.USER_ACCOUNT_CODE = ?`,
      values: [account],
      timeout: 60_000,
    })
    rels = (rows as Array<{ raw: string | null }>).map((r) => parseRel(String(r.raw ?? '')))
  } finally {
    await conn.end().catch(() => {})
  }
  const { lookup, error } = await relNames(codesToName(rels))
  const by = new Map<string, Set<string>>()
  for (const rel of rels)
    for (const row of readable(rel, lookup, Infinity).rows) {
      if (/countr|media kept out/i.test(row.label)) continue
      const set = by.get(row.label) ?? by.set(row.label, new Set()).get(row.label)!
      row.items.forEach((i) => set.add(i))
    }
  return { lists: [...by].map(([type, s]) => ({ type, items: [...s].sort((a, b) => a.localeCompare(b)).slice(0, MAX) })), note: error }
}
