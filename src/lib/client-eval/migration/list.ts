/**
 * The Migration Account List rows behind a plan (ce_migration_list, loaded by `npm run load:migration-list`).
 */
import { sql } from 'drizzle-orm'
import type { Database } from '@/db/client'
import { ceMigrationList } from '@/db/schema'
import { isHoldco, type ListAccount } from './rules'

export interface ListRow {
  sfdcId: string
  account: ListAccount
  members: string[]
  how: string | null
}

/** The list's accounts matched to any of these Client Evaluation accounts ("platform:id"). */
export async function listRowsFor(d: Database, members: string[]): Promise<ListRow[]> {
  if (!members.length) return []
  const rows = await d
    .select({ sfdcId: ceMigrationList.sfdcId, account: ceMigrationList.account, members: ceMigrationList.members, how: ceMigrationList.how })
    .from(ceMigrationList)
    .where(sql`${ceMigrationList.members} ?| ${sql.raw(`ARRAY[${members.map((m) => `'${m.replace(/'/g, "''")}'`).join(',')}]::text[]`)}`)
  return rows.map((r) => ({ sfdcId: r.sfdcId, account: r.account as ListAccount, members: r.members as string[], how: r.how })).sort((a, b) => b.account.arr - a.account.arr || a.account.name.localeCompare(b.account.name))
}

/** Every list row, keyed by the Client Evaluation accounts it was matched to (the planner reads them all at once). */
export async function listByMember(d: Database): Promise<Map<string, ListRow[]>> {
  const out = new Map<string, ListRow[]>()
  for (const r of await d.select().from(ceMigrationList)) {
    const row: ListRow = { sfdcId: r.sfdcId, account: r.account as ListAccount, members: r.members as string[], how: r.how }
    for (const m of row.members) (out.get(m) ?? out.set(m, []).get(m)!).push(row)
  }
  return out
}

/**
 * A client is a holding company, planned account by account, when the list puts it in the Holdcos cohort: at
 * least half of its accounts the list knows are on Salesforce accounts that roll up to a holdco (or an Include
 * override). Half, not any: a brand's client can hold its agency team's user set (Client Evaluation groups agency
 * teams with their brands), which alone does not make the brand a holding company.
 */
export function isHoldingFromList(members: string[], byMember: Map<string, ListRow[]>): boolean {
  const known = members.filter((m) => byMember.get(m)?.length)
  if (!known.length) return false
  const holdco = known.filter((m) => byMember.get(m)!.some((r) => isHoldco(r.account)))
  return holdco.length * 2 >= known.length
}
