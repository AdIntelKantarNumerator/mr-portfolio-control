/**
 * Edits to a Migration Plan made in review (Scott, 1 December 2026), applied over the plan as built. The plan stays
 * as the builder made it (ce_plans); each edit is a row (ce_plan_edits), so a rebuild keeps them and "revert" deletes
 * the row. The migration reads the plan with its edits applied, so it does what the reviewer decided.
 *
 *   media      an account's media: the Insights Studio media ids it gets
 *   package    an account's packages and add-ons, history, preliminary data and countries
 *   accounts   which Insights Studio account each legacy account goes into ("new" splits it into its own)
 *   user       whether a user is created
 *   workspace  "don't migrate", items removed, GPC entities added
 *   name       the client's name (target "client") or an account's (target its key)
 *
 * An edit names what it was made on (an account's or workspace's name, a user's): when a rebuild changes what that
 * key means, the edit is not applied and is listed as stale, rather than landing on the wrong thing.
 *
 * No database here: the page applies the same edits to show them.
 */
import { COUNTRIES, MEDIA, packageByKey, PREMIUM_MEDIA, SET_TYPE, type CountryCode, type SetKey } from './catalog'
import type { MigrationPlan, PlanAccount, PlanWorkspaceItem } from './types'

export type EditKind = 'media' | 'package' | 'accounts' | 'user' | 'workspace' | 'name'

export interface MediaEdit {
  ids: number[]
  label: string
}
export interface PackageEdit {
  packages: string[]
  lookbackYears: number
  includePreliminary: boolean
  countries: CountryCode[]
  label: string
}
export interface AccountsEdit {
  /** Legacy account ("platform:id") -> the plan account it goes into, or "new" for an account of its own. */
  assign: Record<string, string>
}
export interface UserEdit {
  create: boolean
  label: string
}
export interface AddedItem {
  set: SetKey
  entityType: number
  id: string
  name: string
  detail?: string
}
export interface WorkspaceEdit {
  skip?: boolean
  /** Item keys (itemKey) taken out. */
  removed?: string[]
  added?: AddedItem[]
  label: string
}

export interface NameEdit {
  name: string
  /** The name as built: other edits keep naming the account by it. */
  label: string
}

/** The client's own name edit has this target. */
export const CLIENT_TARGET = 'client'

export type EditValue = MediaEdit | PackageEdit | AccountsEdit | UserEdit | WorkspaceEdit | NameEdit

export interface PlanEdit {
  kind: EditKind
  target: string
  value: EditValue
  by: string | null
  byName: string | null
  at: string
}

export interface EditMark {
  by: string
  at: string
}

export interface EditedPlan {
  plan: MigrationPlan
  /** "kind:target" -> who edited it and when. */
  marks: Record<string, EditMark>
  /** Edits that no longer fit the plan after a rebuild. */
  stale: Array<{ kind: EditKind; target: string; label: string; by: string }>
}

/** An item's key within a workspace, for removing it. */
export const itemKey = (i: Pick<PlanWorkspaceItem, 'entityType' | 'legacy'>) => `${i.entityType}:${i.legacy.id}`

/** A new account split out of another: its key. */
export const splitKey = (legacy: string) => `N:${legacy}`

const who = (e: PlanEdit) => e.byName || e.by || 'someone'
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T

export function applyEdits(built: MigrationPlan, edits: PlanEdit[]): EditedPlan {
  const plan = clone(built)
  const marks: Record<string, EditMark> = {}
  const stale: EditedPlan['stale'] = []
  const mark = (e: PlanEdit) => (marks[`${e.kind}:${e.target}`] = { by: who(e), at: e.at })
  const of = (k: EditKind) => edits.filter((e) => e.kind === k)

  // 1. Accounts: merges and splits first, so media and package edits can name a split-out account.
  for (const e of of('accounts')) {
    const { assign } = e.value as AccountsEdit
    const replaced = new Map<string, string>()
    let any = false
    for (const [legacy, to] of Object.entries(assign)) {
      const src = plan.accounts.find((a) => a.from.some((f) => f.key === legacy))
      if (!src) continue
      const f = src.from.find((x) => x.key === legacy)!
      let dest: PlanAccount | undefined
      if (to === 'new') {
        if (src.from.length === 1) continue
        dest = { ...clone(src), key: splitKey(legacy), name: f.name, from: [], why: `Split out of ${src.name} by ${who(e)}.`, seats: 0 }
        plan.accounts.push(dest)
      } else dest = plan.accounts.find((a) => a.key === to)
      if (!dest || dest === src) continue
      src.from = src.from.filter((x) => x.key !== legacy)
      dest.from.push(f)
      if (!src.from.length) replaced.set(src.key, dest.key)
      any = true
    }
    if (!any) continue
    mark(e)
    plan.accounts = plan.accounts.filter((a) => a.from.length)
    const holder = new Map<string, string>()
    for (const a of plan.accounts) for (const f of a.from) holder.set(`${f.platform}|${f.name.toLowerCase()}`, a.key)
    const live = new Set(plan.accounts.map((a) => a.key))
    const remap = (k: string | null) => {
      let x = k
      for (let i = 0; x && !live.has(x) && i < 10; i++) x = replaced.get(x) ?? null
      return x && live.has(x) ? x : (plan.accounts[0]?.key ?? null)
    }
    for (const u of plan.users) {
      // A user follows the legacy account they use most: their latest active login's.
      const best = [...u.logins].sort((x, y) => Number(y.active) - Number(x.active) || (y.lastSeen ?? '').localeCompare(x.lastSeen ?? ''))[0]
      const followed = best ? holder.get(`${best.platform}|${best.account.toLowerCase()}`) : undefined
      u.account = followed ?? remap(u.account)
    }
    const accountOfUser = new Map(plan.users.map((u) => [u.key, u.account]))
    for (const w of plan.workspaces) {
      const owners = new Set(w.users.map((k) => accountOfUser.get(k)).filter(Boolean))
      w.account = owners.size === 1 ? [...owners][0]! : remap(w.account)!
    }
    for (const v of plan.savedViews ?? []) v.account = accountOfUser.get(v.user) ?? remap(v.account)
    for (const r of plan.reports ?? []) r.account = accountOfUser.get(r.user) ?? remap(r.account)
  }

  // 2. Each account's media and package.
  for (const e of of('media')) {
    const a = plan.accounts.find((x) => x.key === e.target)
    const v = e.value as MediaEdit
    if (!a || a.name !== v.label) {
      stale.push({ kind: e.kind, target: e.target, label: v.label, by: who(e) })
      continue
    }
    const had = new Map(a.coverage.media.map((m) => [m.id, m]))
    a.coverage.media = MEDIA.filter((m) => m.active && v.ids.includes(m.id)).map((m) => had.get(m.id) ?? { id: m.id, name: m.name, type: m.type, status: 'added' as const })
    const named = new Set(a.coverage.media.map((m) => m.name))
    a.coverage.withheld = MEDIA.filter((m) => m.active && PREMIUM_MEDIA.has(m.id) && !named.has(m.name)).map((m) => ({ name: m.name, why: `Premium, not included (edited by ${who(e)}).` }))
    mark(e)
  }
  for (const e of of('package')) {
    const a = plan.accounts.find((x) => x.key === e.target)
    const v = e.value as PackageEdit
    if (!a || a.name !== v.label) {
      stale.push({ kind: e.kind, target: e.target, label: v.label, by: who(e) })
      continue
    }
    const had = new Map(a.packages.map((p) => [p.key, p]))
    a.packages = v.packages
      .map((k) => packageByKey.get(k))
      .filter((p): p is NonNullable<typeof p> => !!p)
      .map((p) => had.get(p.key) ?? { key: p.key, name: p.name, kind: p.kind, why: `Added by ${who(e)}.` })
    const why = `Set by ${who(e)}.`
    a.contract = {
      lookbackYears: { value: v.lookbackYears, why },
      includePreliminary: { value: v.includePreliminary, why },
    }
    a.coverage.countries = v.countries.filter((c) => c in COUNTRIES).map((c) => a.coverage.countries.find((x) => x.code === c) ?? { code: c, name: COUNTRIES[c], why })
    mark(e)
  }

  // 3. Users.
  for (const e of of('user')) {
    const u = plan.users.find((x) => x.key === e.target)
    const v = e.value as UserEdit
    if (!u || u.name !== v.label) {
      stale.push({ kind: e.kind, target: e.target, label: v.label, by: who(e) })
      continue
    }
    u.create = { value: v.create, why: `${v.create ? 'Created' : 'Not created now'}: set by ${who(e)}. Recommended: ${u.create.value ? 'create' : 'not now'} (${u.create.why})` }
    mark(e)
  }

  // 4. Workspaces.
  for (const e of of('workspace')) {
    const w = plan.workspaces.find((x) => x.key === e.target)
    const v = e.value as WorkspaceEdit
    if (!w || w.name !== v.label) {
      stale.push({ kind: e.kind, target: e.target, label: v.label, by: who(e) })
      continue
    }
    if (v.skip) w.skip = true
    const gone = new Set(v.removed ?? [])
    for (const s of w.sets) s.items = s.items.filter((i) => !gone.has(itemKey(i)))
    for (const x of v.added ?? []) {
      if (!(x.set in SET_TYPE)) continue
      let s = w.sets.find((y) => y.set === x.set)
      if (!s) w.sets.push((s = { set: x.set, items: [], more: 0 }))
      if (s.items.some((i) => i.gpc?.id === x.id && i.entityType === x.entityType)) continue
      s.items.unshift({ entityType: x.entityType, name: x.name, legacy: { platform: 'edit', list: `Added by ${who(e)}`, id: `gpc:${x.id}` }, gpc: { id: x.id, name: x.name, how: `Added by ${who(e)}${x.detail ? ` (${x.detail})` : ''}` }, added: true })
    }
    w.sets = w.sets.filter((s) => s.items.length || s.more)
    mark(e)
  }

  // 5. Names, last: the other edits name an account by the name it was built with.
  for (const e of of('name')) {
    const v = e.value as NameEdit
    if (e.target === CLIENT_TARGET) {
      if (plan.client !== v.label) {
        stale.push({ kind: e.kind, target: e.target, label: v.label, by: who(e) })
        continue
      }
      if (plan.organization.name === plan.client) plan.organization = { name: v.name, why: `Renamed by ${who(e)} (was ${v.label}).` }
      plan.clientRenamedFrom = plan.client
      plan.client = v.name
      mark(e)
      continue
    }
    const a = plan.accounts.find((x) => x.key === e.target)
    if (!a || a.name !== v.label) {
      stale.push({ kind: e.kind, target: e.target, label: v.label, by: who(e) })
      continue
    }
    a.renamedFrom = a.name
    a.name = v.name
    mark(e)
  }

  // Seats follow the users created on each account.
  for (const a of plan.accounts) a.seats = plan.users.filter((u) => u.create.value && u.account === a.key).length
  return { plan, marks, stale }
}
