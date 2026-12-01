/**
 * The Competitive Intel Migration Account List (Google Sheet, exported as .xlsx): reading it, and finding each
 * Salesforce account's legacy accounts in Client Evaluation. Used by scripts/load-migration-list.ts; pure, so the
 * tests run it on a workbook they make.
 *
 * Matching (1 December 2026 copy: 470 of 518 accounts found):
 *  - the sheet's "Src Userset Key" names each 360 user set's Salesforce account: a 360 account with that name;
 *  - otherwise the account's name against Client Evaluation's clients, accounts and 360 license groups, after
 *    dropping case, punctuation and company suffixes (Inc, LLC, Corp). A client found by name brings all its accounts.
 * Accounts found neither way are listed by the loader; their clients' plans say they are not on the list.
 */
import type ExcelJS from 'exceljs'
import type { Holding, ListAccount } from './rules'

type Row = Record<string, unknown>

/** A date as YYYY-MM-DD; a computed date the sheet could not work out ("Invalid Date") is empty. */
const isoDay = (d: Date) => (Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10))

function cellValue(c: ExcelJS.Cell): unknown {
  const x = c.value as unknown
  if (x && typeof x === 'object') {
    if (x instanceof Date) return isoDay(x)
    const o = x as Record<string, unknown>
    if ('result' in o) return o.result instanceof Date ? isoDay(o.result) : o.result
    if ('richText' in o) return (o.richText as Array<{ text: string }>).map((r) => r.text).join('')
    if ('text' in o) return o.text
    if ('error' in o) return null
  }
  return x
}

/** A tab as rows keyed by its header row's labels. */
export function readTab(wb: ExcelJS.Workbook, name: string): Row[] {
  const ws = wb.getWorksheet(name)
  if (!ws) throw new Error(`The workbook has no "${name}" tab.`)
  const head: string[] = []
  ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => (head[i] = String(cellValue(c) ?? '').trim()))
  const out: Row[] = []
  ws.eachRow((r, n) => {
    if (n === 1) return
    const o: Row = {}
    head.forEach((h, i) => {
      if (h) o[h] = cellValue(r.getCell(i))
    })
    out.push(o)
  })
  return out
}

const text = (v: unknown): string | null => {
  const s = v === null || v === undefined ? '' : String(v).trim()
  return s && s !== 'Invalid Date' ? s : null
}
const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const n = Number(String(v ?? '').replace(/[$,\s]/g, ''))
  return String(v ?? '').trim() && Number.isFinite(n) ? n : null
}
const yes = (v: unknown) => /^(y|yes|true)$/i.test(String(v ?? '').trim())
const holding = (v: unknown): Holding => (/add-?on/i.test(String(v ?? '')) ? 'Media Add-On' : yes(v) ? 'Y' : 'N')
/** A date cell: a real date, a "Apr 1, 2027", or Excel's serial day number (the sheet's computed dates). */
function day(v: unknown): string | null {
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + v * 86_400_000).toISOString().slice(0, 10)
  const s = text(v)
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  const d = new Date(`${s} UTC`)
  return Number.isNaN(d.getTime()) ? s : d.toISOString().slice(0, 10)
}

const REQUIRED = ['Account', 'SFDC Account ID', 'Total ARR', '360', 'Classic', 'Winmo', 'Magnifier', 'Data Feed']

export interface ListUserset {
  name: string
  sfdcId: string
  ultimateParent: string | null
}

export function parseList(wb: ExcelJS.Workbook): { accounts: ListAccount[]; usersets: ListUserset[] } {
  const rows = readTab(wb, 'Account List').filter((r) => text(r['Account']) && text(r['SFDC Account ID']))
  const missing = REQUIRED.filter((k) => rows.length && !(k in rows[0]!))
  if (missing.length) throw new Error(`The Account List tab has no ${missing.map((m) => `"${m}"`).join(', ')} column.`)

  // Ultimate parents: the Userset Key, then the DQ reference and the publisher accounts, as the sheet's holdco rule reads them.
  const parent = new Map<string, string>()
  const usersets: ListUserset[] = []
  for (const r of readTab(wb, 'Src Userset Key')) {
    const id = text(r['SFDC Account ID'])
    const name = text(r['Userset (Account)'])
    const up = text(r['Ultimate Parent'])
    if (!id) continue
    if (up && !parent.has(id)) parent.set(id, up)
    if (name) usersets.push({ name, sfdcId: id, ultimateParent: up })
  }
  for (const [tab, idCol, upCol] of [['Src DQ Reference', 'SFDC ID', 'Ult Parent'], ['Src Publisher Accounts', 'SFDC Account ID', 'Ultimate Parent']] as const) {
    let t: Row[] = []
    try {
      t = readTab(wb, tab)
    } catch {
      continue
    }
    for (const r of t) {
      const id = text(r[idCol])
      const up = text(r[upCol])
      if (id && up && !parent.has(id)) parent.set(id, up)
    }
  }

  const accounts: ListAccount[] = rows.map((r) => ({
    sfdcId: text(r['SFDC Account ID'])!,
    name: text(r['Account'])!,
    type: text(r['Type']),
    tier: text(r['Tier']),
    arr: num(r['Total ARR']) ?? 0,
    ultimateParent: parent.get(text(r['SFDC Account ID'])!) ?? null,
    p360: holding(r['360']),
    classic: holding(r['Classic']),
    winmo: holding(r['Winmo']),
    magnifier: holding(r['Magnifier']),
    dataFeed: yes(r['Data Feed']),
    dataConcern: yes(r['Data Concern']),
    accountSwitching: yes(r['Account Switching']),
    readyDate: day(r['Earliest Ready Date']),
    gatedBy: text(r['Gated By']),
    usersToMigrate: num(r['Users to Migrate']),
    weeks: num(r['Est. Migration Weeks']),
    complete: day(r['Est. Migration Complete']),
    migrationTier: text(r['Migration Tier']),
    approach: text(r['Migration Approach']),
    csm: text(r['CSM (SFDC)']),
    notes: text(r['Notes']),
    sheet: { commercial: yes(r['Commercial']), competitive: yes(r['Competitive']), creative: yes(r['Creative']), cohort: text(r['Cohort']) },
  }))
  return { accounts, usersets }
}

/** Names compared without case, punctuation or company suffixes. */
export function listKey(s: string | null | undefined): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(inc|llc|l l c|ltd|corp|corporation|co|company|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface MatchAccount {
  platform: string
  accountId: string
  name: string
  company: string | null
}
export interface MatchClient {
  clientId: string
  name: string
  members: string[]
}
export interface ListMatch {
  members: string[]
  how: string
}

/** Each Salesforce account's Client Evaluation accounts ("platform:id"), and how they were found. */
export function matchList(accounts: ListAccount[], usersets: ListUserset[], ce: MatchAccount[], clients: MatchClient[]): Map<string, ListMatch> {
  // 360 renamed Interpublic's user sets "Omnicom ..." after the takeover, and the Userset Key still has many under
  // their old names ("IPG Initiative Media/TMobile - AI" is now "Omnicom IPG Initiative Media/TMobile - AI"), so a
  // name that misses is tried again without a leading "Omnicom".
  const bare = (k: string) => k.replace(/^omnicom /, '')
  const by360 = new Map<string, string[]>()
  const byBare = new Map<string, string[]>()
  for (const a of ce)
    if (a.platform === '360') {
      const k = listKey(a.name)
      ;(by360.get(k) ?? by360.set(k, []).get(k)!).push(`360:${a.accountId}`)
      ;(byBare.get(bare(k)) ?? byBare.set(bare(k), []).get(bare(k))!).push(`360:${a.accountId}`)
    }
  const viaSets = new Map<string, Set<string>>()
  for (const u of usersets) {
    const k = listKey(u.name)
    for (const m of by360.get(k) ?? byBare.get(bare(k)) ?? []) (viaSets.get(u.sfdcId) ?? viaSets.set(u.sfdcId, new Set()).get(u.sfdcId)!).add(m)
  }

  // By name: a client (all its accounts), else an account, else a 360 license group (all its user sets).
  const byClient = new Map<string, string[]>()
  for (const c of clients) if (!byClient.has(listKey(c.name))) byClient.set(listKey(c.name), c.members)
  const byAccount = new Map<string, string[]>()
  const byCompany = new Map<string, string[]>()
  for (const a of ce) {
    const k = listKey(a.name)
    ;(byAccount.get(k) ?? byAccount.set(k, []).get(k)!).push(`${a.platform}:${a.accountId}`)
    if (a.company) (byCompany.get(listKey(a.company)) ?? byCompany.set(listKey(a.company), []).get(listKey(a.company))!).push(`${a.platform}:${a.accountId}`)
  }

  const out = new Map<string, ListMatch>()
  for (const a of accounts) {
    const sets = viaSets.get(a.sfdcId)
    if (sets?.size) {
      out.set(a.sfdcId, { members: [...sets].sort(), how: `${sets.size} 360 user ${sets.size === 1 ? 'set' : 'sets'} named on the sheet's Userset Key` })
      continue
    }
    const k = listKey(a.name)
    const found = byClient.get(k) ? { m: byClient.get(k)!, how: 'its name is a client’s' } : byAccount.get(k) ? { m: byAccount.get(k)!, how: 'its name is an account’s' } : byCompany.get(k) ? { m: byCompany.get(k)!, how: 'its name is a 360 license group’s' } : null
    if (found && k) out.set(a.sfdcId, { members: [...new Set(found.m)].sort(), how: found.how })
  }
  return out
}
