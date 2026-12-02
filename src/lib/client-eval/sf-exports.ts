/**
 * Salesforce Exports (Scott, 2 December 2026): CSV files that are used to update Salesforce, instead of the tool
 * writing to Salesforce itself.
 *
 *   clients     the client list as filtered on the page, one row per legacy account under each client, with the
 *               client's Salesforce account
 *   migrations  clients whose Client Setup was approved in a date range: their Salesforce account, the Insights Studio
 *               accounts the plan (with its review edits) creates, and their entitlements
 */
import { and, desc, eq, gte, inArray, lt } from 'drizzle-orm'
import type { Database } from '@/db/client'
import { ceClients, cePlanReviews } from '@/db/schema'
import { applyEdits } from './migration/edits'
import { readEdits } from './migration/plan-edits'
import { readPlan } from './migration/planner'
import { accountOfPlan } from './migration/mode'
import { ACCOUNT_TYPE_LABEL } from './migration/catalog'
import { sfMatchFor } from './salesforce'
import { listClients } from './store'
import { PLATFORM_LABEL } from './types'

const field = (v: unknown) => {
  const s = v == null ? '' : String(v)
  return /[",\r\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s
}
const csv = (head: string[], rows: unknown[][]) => '﻿' + [head, ...rows].map((r) => r.map(field).join(',')).join('\r\n') + '\r\n'

export type ClientFilter = Parameters<typeof listClients>[1]

export async function clientsCsv(d: Database, filter: ClientFilter): Promise<{ csv: string; rows: number }> {
  const { rows } = await listClients(d, { ...filter, offset: 0, limit: 100_000 })
  const out: unknown[][] = []
  for (const c of rows) {
    const sf = c.salesforce
    const a = sf.account
    for (const m of c.members)
      out.push([
        c.name,
        c.id,
        a?.sfdcId ?? '',
        a?.name ?? '',
        sf.how === 'edited' ? `Set by ${sf.link?.by}` : sf.how === 'auto' ? 'Matched' : sf.how === 'ai' ? `Best guess (${sf.ai?.confidence}): ${sf.ai?.why ?? ''}` : 'No match',
        sf.shared ? sf.shared + 1 : '',
        a?.arr ?? '',
        a?.lineOfBusiness ?? '',
        a?.contractEnd ?? '',
        PLATFORM_LABEL[m.platform],
        m.accountId,
        m.name,
        m.active ? 'Active' : 'Inactive',
        m.users,
        m.activeUsers,
      ])
  }
  return {
    csv: csv(['Client', 'Client ID', 'Salesforce Account ID', 'Salesforce Account Name', 'Salesforce Match', 'Clients sharing the Salesforce account', 'ARR', 'Line of Business', 'Contract End', 'Platform', 'Account ID', 'Account Name', 'Status', 'Users', 'Active Users'], out),
    rows: out.length,
  }
}

/** Client Setup approvals between from and to (dates, to inclusive), the latest per client. */
export async function migrationsCsv(d: Database, from: string, to: string): Promise<{ csv: string; rows: number }> {
  const end = new Date(`${to}T00:00:00Z`)
  end.setUTCDate(end.getUTCDate() + 1)
  const reviews = await d
    .select()
    .from(cePlanReviews)
    .where(and(eq(cePlanReviews.section, 'setup'), eq(cePlanReviews.status, 'approved'), gte(cePlanReviews.at, new Date(`${from}T00:00:00Z`)), lt(cePlanReviews.at, end)))
    .orderBy(desc(cePlanReviews.at))
  const latest = new Map<string, (typeof reviews)[number]>()
  for (const r of reviews) if (!latest.has(r.clientId)) latest.set(r.clientId, r)
  const ids = [...latest.keys()]
  const names = new Map(ids.length ? (await d.select({ id: ceClients.clientId, name: ceClients.name }).from(ceClients).where(inArray(ceClients.clientId, ids))).map((c) => [c.id, c.name]) : [])
  const out: unknown[][] = []
  for (const [clientId, r] of latest) {
    const view = await readPlan(clientId)
    const sf = await sfMatchFor(d, clientId, accountOfPlan(clientId))
    const base = [r.at.toISOString().slice(0, 10), r.byName || r.by || '', view.plan?.client ?? names.get(clientId) ?? clientId, clientId, sf.account?.sfdcId ?? '', sf.account?.name ?? '']
    if (!view.plan) {
      out.push([...base, '', '', '', '', '', '', '', '', '', '', '', '', 'The plan is not built'])
      continue
    }
    const plan = applyEdits(view.plan, await readEdits(d, clientId)).plan
    for (const a of plan.accounts)
      out.push([
        ...base,
        plan.organization.name,
        a.name,
        ACCOUNT_TYPE_LABEL[a.type.value],
        a.packages.filter((p) => p.kind === 'base').map((p) => p.name).join('; '),
        a.packages.filter((p) => p.kind !== 'base').map((p) => p.name).join('; '),
        a.contract.lookbackYears.value,
        a.contract.includePreliminary.value ? 'Yes' : 'No',
        a.coverage.countries.map((c) => c.code).join('; '),
        a.coverage.media.map((m) => m.name).join('; '),
        a.seats,
        plan.workspaces.filter((w) => w.account === a.key && !w.skip).length,
        a.from.map((f) => `${PLATFORM_LABEL[f.platform]} ${f.name}`).join('; '),
        '',
      ])
  }
  return {
    csv: csv(
      ['Approved', 'Approved By', 'Client', 'Client ID', 'Salesforce Account ID', 'Salesforce Account Name', 'Insights Studio Organization', 'Insights Studio Account', 'Account Type', 'Packages', 'Add-ons', 'History (years)', 'Preliminary Data', 'Countries', 'Media', 'Users Created', 'Workspaces', 'Replaces', 'Note'],
      out,
    ),
    rows: out.length,
  }
}
