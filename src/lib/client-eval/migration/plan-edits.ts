/**
 * Reading and saving a plan's review edits and approvals (ce_plan_edits, ce_plan_reviews). edits.ts applies them.
 */
import { and, desc, eq } from 'drizzle-orm'
import type { Database } from '@/db/client'
import { cePlanEdits, cePlanReviews } from '@/db/schema'
import { COUNTRIES, MEDIA, packageByKey, SET_TYPE } from './catalog'
import type { AccountsEdit, EditKind, EditValue, MediaEdit, NameEdit, PackageEdit, PlanEdit, UserEdit, WorkspaceEdit } from './edits'

export const EDIT_KINDS: EditKind[] = ['media', 'package', 'accounts', 'user', 'workspace', 'name']
export type Section = 'setup' | 'preconfig'

export async function readEdits(d: Database, clientId: string): Promise<PlanEdit[]> {
  const rows = await d.select().from(cePlanEdits).where(eq(cePlanEdits.clientId, clientId)).orderBy(cePlanEdits.at)
  return rows.map((r) => ({ kind: r.kind as EditKind, target: r.target, value: r.value as EditValue, by: r.by, byName: r.byName, at: r.at.toISOString() }))
}

const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '')

/** The edit as it may be stored: only known values, nothing free-typed beyond the labels the plan gave. */
export function cleanEdit(kind: EditKind, raw: unknown): EditValue {
  const v = (raw ?? {}) as Record<string, unknown>
  if (kind === 'media') {
    const known = new Set(MEDIA.filter((m) => m.active).map((m) => m.id))
    return { ids: (Array.isArray(v.ids) ? v.ids : []).map(Number).filter((n) => known.has(n)), label: str(v.label) } satisfies MediaEdit
  }
  if (kind === 'package') {
    const years = Math.round(Number(v.lookbackYears))
    if (!(years >= 1 && years <= 5)) throw new Error('History is 1 to 5 years.')
    const packages = (Array.isArray(v.packages) ? v.packages : []).map(String).filter((k) => packageByKey.has(k))
    if (!packages.some((k) => packageByKey.get(k)!.kind === 'base')) throw new Error('Pick at least one package.')
    const countries = (Array.isArray(v.countries) ? v.countries : []).map(String).filter((c): c is keyof typeof COUNTRIES => c in COUNTRIES)
    if (!countries.length) throw new Error('Pick at least one country.')
    return { packages: [...new Set(packages)], lookbackYears: years, includePreliminary: v.includePreliminary === true, countries, label: str(v.label) } satisfies PackageEdit
  }
  if (kind === 'accounts') {
    const assign: Record<string, string> = {}
    for (const [k, to] of Object.entries((v.assign ?? {}) as Record<string, unknown>).slice(0, 500)) if (/^(360|magnifier|classic):/.test(k) && typeof to === 'string' && to.length <= 200) assign[k] = to
    return { assign } satisfies AccountsEdit
  }
  if (kind === 'name') {
    const name = str(v.name, 120).replace(/\s+/g, ' ').trim()
    if (!name) throw new Error('A name cannot be empty.')
    return { name, label: str(v.label) } satisfies NameEdit
  }
  if (kind === 'user') return { create: v.create === true, label: str(v.label) } satisfies UserEdit
  const added = (Array.isArray(v.added) ? v.added : [])
    .slice(0, 500)
    .map((x) => x as Record<string, unknown>)
    .filter((x) => typeof x.set === 'string' && x.set in SET_TYPE && x.id != null && typeof x.name === 'string')
    .map((x) => ({ set: x.set as keyof typeof SET_TYPE, entityType: Number(x.entityType) || 0, id: String(x.id).slice(0, 40), name: str(x.name, 200), detail: str(x.detail, 200) || undefined }))
  return { skip: v.skip === true || undefined, removed: (Array.isArray(v.removed) ? v.removed : []).map(String).slice(0, 5000), added, label: str(v.label) } satisfies WorkspaceEdit
}

export async function saveEdit(d: Database, clientId: string, kind: EditKind, target: string, value: EditValue, by: string | null, byName: string | null) {
  await d
    .insert(cePlanEdits)
    .values({ clientId, kind, target, value, by, byName })
    .onConflictDoUpdate({ target: [cePlanEdits.clientId, cePlanEdits.kind, cePlanEdits.target], set: { value, by, byName, at: new Date() } })
}

export async function revertEdit(d: Database, clientId: string, kind: EditKind, target: string) {
  await d.delete(cePlanEdits).where(and(eq(cePlanEdits.clientId, clientId), eq(cePlanEdits.kind, kind), eq(cePlanEdits.target, target)))
}

export interface ReviewView {
  section: Section
  status: string
  by: string
  at: string
  detail: Record<string, unknown>
}

/** The latest approval of each section. */
export async function readReviews(d: Database, clientId: string): Promise<ReviewView[]> {
  const rows = await d.select().from(cePlanReviews).where(eq(cePlanReviews.clientId, clientId)).orderBy(desc(cePlanReviews.at)).limit(50)
  const out = new Map<string, ReviewView>()
  for (const r of rows) if (!out.has(r.section)) out.set(r.section, { section: r.section as Section, status: r.status, by: r.byName || r.by || 'someone', at: r.at.toISOString(), detail: r.detail as Record<string, unknown> })
  return [...out.values()]
}

export async function addReview(d: Database, clientId: string, section: Section, status: string, by: string | null, byName: string | null, detail: Record<string, unknown> = {}) {
  await d.insert(cePlanReviews).values({ clientId, section, status, by, byName, detail })
}
