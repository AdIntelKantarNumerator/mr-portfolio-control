/**
 * Client Evaluation's reads and actions (app/client-evaluation).
 *
 *   GET  ?op=sources                          each platform's snapshot and any refresh in progress
 *   GET  ?op=clients&q&platform&sort&active&internal&offset
 *   GET  ?op=account&key=<platform:account>   one account's entitlements (the popup)
 *   GET  ?op=people&client=<id>               a client's people across platforms
 *   GET  ?op=ratings&from=YYYY-MM&to=YYYY-MM  360 reports run with VideoAmp ratings, by client and user, live
 *   GET  ?op=inactive&since=YYYY-MM-DD        active accounts with no login on or after that day
 *   GET  ?op=plan&client=<id>                 a client's Migration Plan, or where it is in the queue (and, for admins, the planner's progress)
 *   GET  ?op=plan-doc&client=<id>             the Migration Plan as a Word document
 *   GET  ?op=reports&user=<360 usr id>        a 360 user's reports used in 2026, live
 *   GET  ?op=report&key=<mnemonic:id>         one 360 report's spec, live, described
 *   GET  ?op=profiles&user=<360 usr id>       a 360 user's reporting profiles, live
 *   GET  ?op=searches&user=<code>&accounts=<codes>  a Magnifier user's 2026 saved searches, live
 *   POST { op: 'refresh', platform }          start a refresh (360, Magnifier)
 *   GET  ?op=gpc-search&set=&q=               Insights Studio entities by name, for a workspace (Prod ClickHouse)
 *   POST { op: 'merge', member, withMember }  put an account with another's client
 *   POST { op: 'split', member }              make an account its own client
 *   POST { op: 'move', member, withMember }   move one account to another client
 *   POST { op: 'group', clients, under }      put every account of these clients under another client
 *   POST { op: 'sf-merge', clients, name, sfdcId }  merge clients sharing a Salesforce account into one, named
 *   GET  ?op=team                             everyone on a Salesforce account team, for the client list's filter
 *   GET  ?op=restrictions&member=<platform:account>  every item an account is restricted to today, live
 *   GET  ?op=clients&export=csv&…                         Salesforce Export: the filtered clients and their accounts
 *   GET  ?op=sf-migrations&from&to                        Salesforce Export: approved migrations (CSV)
 *   GET  ?op=sf-search&q / ?op=sf-clients&id               Salesforce accounts by name or id; the clients sharing one
 *   POST { op: 'sf-link', client, sfdcId } / sf-unlink     set a client's Salesforce account by hand (verified) / revert
 *   POST { op: 'sf-refresh' }                              reload the Salesforce snapshot (also nightly, sf-refresh.ts)
 *   POST { op: 'sf-ai-run' } / { op: 'sf-ai-reject', client }  the model's best-guess matches: run them / reject one
 *   POST { op: 'plan-edit', client, kind, target, value }   an edit to a Migration Plan in review
 *   POST { op: 'plan-revert', client, kind, target }        back to the recommendation
 *   POST { op: 'plan-review', client, section }             "Reviewed & Approved" (setup | preconfig)
 *   POST { op: 'setup-step', client, step }                 one step of building the client in Insights Studio
 *   POST { op: 'export', clients: [ids] }     the ticked clients and their users, as an Excel workbook
 *   POST { op: 'plan', client }               build (or rebuild) a client's Migration Plan now, in full
 *   POST { op: 'plans-refresh', client? }     admins: rebuild every plan, or one client's
 *
 * Under /client-evaluation, so the request gate already requires "Sees Client
 * Evaluation"; checked again here because the gate does not enforce roles on
 * the embedded local database.
 */
import { NextResponse } from 'next/server'
import { db } from '@/db/client'
import { currentAccess } from '@/lib/auth/access'
import { describe } from '@/lib/import360/decode'
import { live360Configured, liveLookup, liveReport, liveReports } from '@/lib/import360/source'
import { buildExport, EXPORT_MAX } from '@/lib/client-eval/export'
import { inactiveAccounts, LOGIN_FROM, validSince } from '@/lib/client-eval/inactive'
import { planDocx } from '@/lib/client-eval/migration/plan-docx'
import { ensurePlanner, plannerStats, readPlan, refreshPlans, requestPlan } from '@/lib/client-eval/migration/planner'
import { liveProfiles } from '@/lib/client-eval/profiles'
import { USAGE_FROM, usageMonths, videoAmpUsage } from '@/lib/client-eval/ratings-usage'
import { liveSearches, mongoUrl } from '@/lib/client-eval/saved-searches'
import { canRefreshHere, startRefresh } from '@/lib/client-eval/refresh'
import { CLIENT_SORTS, type ClientSort, accountDetail, accountTeams, addOverride, addOverrides, clientMembers, clientOfMember, clientPeople, listClients, sources } from '@/lib/client-eval/store'
import { restrictionsOf } from '@/lib/client-eval/restrictions'
import { carryClientState } from '@/lib/client-eval/regroup'
import { entTarget, rollbackRun, runsFor } from '@/lib/client-eval/migration/entitlement-writer'
import { applyEdits, type EditKind } from '@/lib/client-eval/migration/edits'
import { addReview, cleanEdit, EDIT_KINDS, readEdits, readReviews, revertEdit, saveEdit, type Section } from '@/lib/client-eval/migration/plan-edits'
import { searchGpc } from '@/lib/client-eval/migration/gpc-search'
import { SET_TYPE, type SetKey } from '@/lib/client-eval/migration/catalog'
import { runSetupStep, SETUP_STEPS } from '@/lib/client-eval/migration/setup-steps'
import { clearSfCache, clientsOfSf, linkSf, searchSf, sfForMembers, sfMatchFor, unlinkSf } from '@/lib/client-eval/salesforce'
import { clientsCsv, migrationsCsv } from '@/lib/client-eval/sf-exports'
import { sfAiSource, sfSource, startSfAiMatch, startSfRefresh } from '@/lib/client-eval/sf-refresh'
import { rejectSfAi } from '@/lib/client-eval/sf-ai-match'
import { accountOfPlan } from '@/lib/client-eval/migration/mode'
import { isPlatform, parseMember } from '@/lib/client-eval/types'

const csvResponse = (body: string, name: string) =>
  new Response(body, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9 ._-]+/g, '')}"`,
      'cache-control': 'no-store',
    },
  })

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })

async function allowed() {
  const a = await currentAccess()
  return a.canSeeClientEvaluation ? a : null
}

export async function GET(req: Request) {
  const who = await allowed()
  if (!who) return bad('Client Evaluation is not switched on for you.', 403)
  const u = new URL(req.url).searchParams
  const op = u.get('op')
  try {
    if (op === 'sources') {
      const s = await sources(db)
      return NextResponse.json({ sources: s.map((x) => ({ ...x, refreshable: canRefreshHere(x.platform) })), salesforce: await sfSource(db), salesforceAi: await sfAiSource(db) })
    }
    if (op === 'clients') {
      const platform = u.get('platform') ?? 'all'
      const sort = u.get('sort') ?? 'reports'
      const q = (u.get('q') ?? '').slice(0, 200)
      const filter = {
        q,
        platform: platform === 'multi' || platform === 'all' || isPlatform(platform) ? platform : 'all',
        sort: (CLIENT_SORTS as readonly string[]).includes(sort) ? (sort as ClientSort) : 'reports',
        dir: u.get('dir') === 'asc' || u.get('dir') === 'desc' ? (u.get('dir') as 'asc' | 'desc') : undefined,
        active: u.get('active') === '1',
        internal: u.get('internal') === '1',
        // Canada is left out unless asked for (Scott, 24 November 2026: "Exclude Canada", on by default).
        canada: u.get('canada') === '1',
        // Salesforce: clients with an account, or without (Scott, 2 December 2026).
        sf: u.get('sf') === 'matched' || u.get('sf') === 'unmatched' || u.get('sf') === 'ai' ? (u.get('sf') as 'matched' | 'unmatched' | 'ai') : undefined,
        // Someone on the Salesforce account team (Scott, 3 December 2026).
        team: (u.get('team') ?? '').slice(0, 200) || undefined,
      } as const
      // Salesforce Exports: the client list as filtered, every account under each client (CSV).
      if (u.get('export') === 'csv') {
        const { csv } = await clientsCsv(db, filter)
        return csvResponse(csv, `Client Evaluation - clients and accounts ${new Date().toISOString().slice(0, 10)}.csv`)
      }
      // Select all: every client the search matches, ids and names only. Only for a search (Scott, 20 November 2026).
      if (u.get('ids') === '1') {
        if (!q.trim()) return bad('Search first: select all works on a searched list.')
        const r = await listClients(db, { ...filter, offset: 0, limit: EXPORT_MAX + 1 })
        return NextResponse.json({ total: r.total, clients: r.rows.slice(0, EXPORT_MAX).map((c) => ({ id: c.id, name: c.name })) })
      }
      return NextResponse.json(await listClients(db, { ...filter, offset: Math.max(0, Number(u.get('offset')) || 0), limit: 100 }))
    }
    if (op === 'team') return NextResponse.json({ team: await accountTeams(db) })
    // What was written to the entitlement database for a client (entitlement-writer.ts), and where writes go here.
    if (op === 'ent-runs') {
      const client = u.get('client') ?? ''
      return NextResponse.json({ target: entTarget(), runs: client ? await runsFor(db, client) : [] })
    }
    // Every item a legacy account is restricted to today, read live (the plan lists only the first few).
    if (op === 'restrictions') {
      const member = u.get('member') ?? ''
      if (!parseMember(member)) return bad('Unknown account.')
      return NextResponse.json(await restrictionsOf(member))
    }
    if (op === 'account') {
      const key = u.get('key') ?? ''
      if (!parseMember(key)) return bad('Unknown account.')
      const a = await accountDetail(db, key)
      return a ? NextResponse.json(a) : bad('That account is not in the snapshot.', 404)
    }
    if (op === 'people') {
      const p = await clientPeople(db, u.get('client') ?? '')
      return p ? NextResponse.json(p) : bad('That client is not in the list. It may have changed with a refresh.', 404)
    }
    if (op === 'ratings') {
      if (!live360Configured()) return bad('360 is not reachable from this server.')
      const months = usageMonths()
      const from = u.get('from') ?? USAGE_FROM
      const to = u.get('to') ?? months[months.length - 1]!
      return NextResponse.json({ months, ...(await videoAmpUsage(db, from, to)) })
    }
    if (op === 'inactive') {
      let since: string
      try {
        since = validSince(u.get('since'))
      } catch (e) {
        return bad((e as Error).message)
      }
      return NextResponse.json({ since, loginFrom: LOGIN_FROM, accounts: await inactiveAccounts(db, since) })
    }
    if (op === 'plan') {
      ensurePlanner()
      const client = (u.get('client') ?? '').slice(0, 300)
      const view = await readPlan(client)
      // Review edits are applied over the plan as built (migration/edits.ts).
      const edits = view.plan ? await readEdits(db, client) : []
      const edited = view.plan ? applyEdits(view.plan, edits) : null
      // A holding company's account plan is one legacy account's.
      const one = accountOfPlan(client)
      const members = one ? [one] : await clientMembers(db, client)
      return NextResponse.json({
        ...view,
        plan: edited?.plan ?? view.plan,
        marks: edited?.marks ?? {},
        edits,
        stale: edited?.stale ?? [],
        reviews: await readReviews(db, client),
        salesforce: members ? await sfForMembers(db, members) : [],
        sf: await sfMatchFor(db, client, one),
        me: who.name || who.email || null,
        admin: who.isAdmin,
        planner: who.isAdmin ? await plannerStats() : null,
      })
    }
    if (op === 'sf-search') return NextResponse.json({ accounts: await searchSf(db, u.get('q') ?? '') })
    if (op === 'sf-clients') return NextResponse.json({ clients: await clientsOfSf(db, (u.get('id') ?? '').slice(0, 20)) })
    if (op === 'sf-migrations') {
      const day = /^\d{4}-\d{2}-\d{2}$/
      const from = u.get('from') ?? ''
      const to = u.get('to') ?? ''
      if (!day.test(from) || !day.test(to) || from > to) return bad('Pick a date range.')
      const { csv } = await migrationsCsv(db, from, to)
      return csvResponse(csv, `Approved migrations ${from} to ${to}.csv`)
    }
    if (op === 'plan-doc') {
      const client = (u.get('client') ?? '').slice(0, 300)
      const view = await readPlan(client)
      if (!view.plan) return bad('That plan is not built yet.', 404)
      const file = await planDocx(applyEdits(view.plan, await readEdits(db, client)).plan)
      const name = `${view.plan.client.replace(/[^A-Za-z0-9 ._-]+/g, '').trim().slice(0, 80) || 'Client'} - Migration Plan ${view.plan.built.slice(0, 10)}.docx`
      return new Response(new Uint8Array(file), {
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'content-disposition': `attachment; filename="${name}"`,
          'cache-control': 'no-store',
        },
      })
    }
    if (op === 'gpc-search') {
      const set = u.get('set') ?? ''
      if (!(set in SET_TYPE)) return bad('Unknown list.')
      return NextResponse.json({ hits: await searchGpc(set as SetKey, u.get('q') ?? '') })
    }
    if (op === 'reports') {
      const usr = Number(u.get('user'))
      if (!Number.isInteger(usr) || usr <= 0) return bad('Unknown 360 user.')
      if (!live360Configured()) return bad('360 is not reachable from this server.')
      return NextResponse.json({ reports: await liveReports(usr) })
    }
    if (op === 'searches') {
      const user = (u.get('user') ?? '').trim()
      const accounts = (u.get('accounts') ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 20)
      if (!user || user.length > 100) return bad('Unknown Magnifier user.')
      if (!mongoUrl()) return bad("Magnifier's saved searches are not configured on this server.")
      return NextResponse.json(await liveSearches(db, user, accounts))
    }
    if (op === 'profiles') {
      const usr = Number(u.get('user'))
      if (!Number.isInteger(usr) || usr <= 0) return bad('Unknown 360 user.')
      if (!live360Configured()) return bad('360 is not reachable from this server.')
      return NextResponse.json({ profiles: await liveProfiles(usr) })
    }
    if (op === 'report') {
      const key = u.get('key') ?? ''
      if (!live360Configured()) return bad('360 is not reachable from this server.')
      const r = await liveReport(key)
      const described = describe(r.spec, await liveLookup(r.spec))
      return NextResponse.json({ key, name: r.name, client: r.client, user: r.user, lastUsed: r.lastUsed ? r.lastUsed.toISOString().slice(0, 10) : null, described })
    }
    return bad('Unknown request.')
  } catch (err) {
    console.error('[client-eval] GET', op, err)
    return bad((err as Error).message || 'That could not be read.', 500)
  }
}

export async function POST(req: Request) {
  const who = await allowed()
  if (!who) return bad('Client Evaluation is not switched on for you.', 403)
  const body = (await req.json().catch(() => ({}))) as {
    op?: string
    platform?: string
    member?: string
    withMember?: string
    clients?: unknown
    client?: unknown
    under?: unknown
    kind?: unknown
    target?: unknown
    value?: unknown
    section?: unknown
    step?: unknown
    run?: unknown
    sfdcId?: unknown
    limit?: unknown
    name?: unknown
  }
  const by = who.email || who.name || null
  const byName = who.name || who.email || null
  const clientOf = () => (typeof body.client === 'string' ? body.client.slice(0, 300) : '')
  try {
    if (body.op === 'export') {
      const ids = Array.isArray(body.clients) ? body.clients.filter((x): x is string => typeof x === 'string' && x.length <= 300) : []
      if (!ids.length) return bad('Tick the clients to export.')
      if (ids.length > EXPORT_MAX) return bad(`Export up to ${EXPORT_MAX} clients at a time.`)
      const file = await buildExport(db, ids)
      const name = `Client Evaluation - ${ids.length} client${ids.length === 1 ? '' : 's'} ${new Date().toISOString().slice(0, 10)}.xlsx`
      return new Response(new Uint8Array(file), {
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': `attachment; filename="${name}"`,
          'cache-control': 'no-store',
        },
      })
    }
    if (body.op === 'plan') {
      const client = typeof body.client === 'string' ? body.client.slice(0, 300) : ''
      await requestPlan(client, by)
      return NextResponse.json({ ok: true })
    }
    if (body.op === 'plans-refresh') {
      if (!who.isAdmin) return bad('Only Portfolio admins can refresh the plans.', 403)
      const client = typeof body.client === 'string' && body.client ? body.client.slice(0, 300) : undefined
      return NextResponse.json({ ok: true, queued: await refreshPlans(by, client) })
    }
    if (body.op === 'sf-ai-run') {
      // A trial run on the first N clients (admins).
      const limit = who.isAdmin && Number.isInteger(body.limit) && (body.limit as number) > 0 ? (body.limit as number) : undefined
      const r = await startSfAiMatch(db, byName || by, { limit })
      return 'error' in r ? bad(r.error, 409) : NextResponse.json({ ok: true })
    }
    if (body.op === 'sf-ai-reject') {
      const client = clientOf()
      if (!client) return bad('Unknown client.')
      await rejectSfAi(db, client, byName || by)
      return NextResponse.json({ ok: true })
    }
    if (body.op === 'sf-refresh') {
      const r = await startSfRefresh(db, byName || by)
      return 'error' in r ? bad(r.error, 409) : NextResponse.json({ ok: true })
    }
    if (body.op === 'refresh') {
      if (!isPlatform(body.platform)) return bad('Unknown platform.')
      const r = await startRefresh(body.platform, by)
      return 'error' in r ? bad(r.error, 409) : NextResponse.json({ ok: true })
    }
    if (body.op === 'plan-edit' || body.op === 'plan-revert') {
      const client = clientOf()
      const kind = String(body.kind ?? '') as EditKind
      const target = typeof body.target === 'string' ? body.target.slice(0, 300) : ''
      if (!client || !EDIT_KINDS.includes(kind) || !target) return bad('Unknown edit.')
      if (body.op === 'plan-revert') await revertEdit(db, client, kind, target)
      else await saveEdit(db, client, kind, target, cleanEdit(kind, body.value), by, byName)
      return NextResponse.json({ ok: true })
    }
    if (body.op === 'sf-link' || body.op === 'sf-unlink') {
      const client = clientOf()
      const one = accountOfPlan(client)
      const members = one ? [one] : await clientMembers(db, client)
      if (!client || !members) return bad('That client is not in the list. It may have changed with a refresh.', 404)
      if (body.op === 'sf-unlink') {
        await unlinkSf(db, client)
        return NextResponse.json({ ok: true })
      }
      const id = typeof body.sfdcId === 'string' ? body.sfdcId.trim().slice(0, 20) : ''
      if (!id) return bad('Type a Salesforce account id.')
      try {
        return NextResponse.json({ ok: true, account: await linkSf(db, client, members, id, by, byName) })
      } catch (e) {
        // Not a (production) Salesforce account: the user's to fix, not a server failure.
        return bad((e as Error).message, 400)
      }
    }
    if (body.op === 'plan-review') {
      const client = clientOf()
      const section = body.section === 'setup' || body.section === 'preconfig' ? (body.section as Section) : null
      if (!client || !section) return bad('Unknown review.')
      // A migration goes ahead only for a client matched to a real Salesforce account (Scott, 2 December 2026).
      const sf = await sfMatchFor(db, client, accountOfPlan(client))
      if (!sf.real) return bad(sf.account ? `${sf.account.name} is not a production Salesforce account.` : 'Match this client to its Salesforce account first.', 409)
      await addReview(db, client, section, 'approved', by, byName)
      return NextResponse.json({ ok: true, steps: section === 'setup' ? SETUP_STEPS : [] })
    }
    if (body.op === 'setup-step') {
      const client = clientOf()
      const step = SETUP_STEPS.find((s) => s.key === body.step)
      if (!client || !step) return bad('Unknown step.')
      const r = await runSetupStep(db, client, step.key, by, byName)
      if (r.ok && step.key === SETUP_STEPS.at(-1)!.key) await addReview(db, client, 'setup', 'built', by, byName, { steps: SETUP_STEPS.map((s) => s.key), simulated: r.simulated, env: r.env ?? null, runId: r.runId ?? null })
      return NextResponse.json(r)
    }
    // Remove everything a run created in the entitlement database (admins). A migration is never updated, only undone.
    if (body.op === 'ent-rollback') {
      if (!who.isAdmin) return bad('Only Portfolio admins can roll back a migration.', 403)
      const run = Number(body.run)
      if (!Number.isInteger(run) || run <= 0) return bad('Unknown run.')
      try {
        return NextResponse.json({ ok: true, ...(await rollbackRun(db, run, byName || by)) })
      } catch (e) {
        return bad((e as Error).message, 409)
      }
    }
    if (body.op === 'move') {
      const member = String(body.member ?? '')
      const withMember = String(body.withMember ?? '')
      if (!parseMember(member) || !parseMember(withMember)) return bad('Unknown account.')
      if (member === withMember) return bad('That is the same account.')
      await addOverride(db, { kind: 'move', member, withMember, by })
      return NextResponse.json({ ok: true })
    }
    if (body.op === 'group') {
      const under = typeof body.under === 'string' ? body.under.slice(0, 300) : ''
      const ids = Array.isArray(body.clients) ? body.clients.filter((x): x is string => typeof x === 'string' && x.length <= 300 && x !== under).slice(0, 300) : []
      const target = await clientMembers(db, under)
      if (!target?.length) return bad('Pick the client to group them under.')
      if (!ids.length) return bad('Tick the clients to group.')
      const list: Array<{ kind: 'merge'; member: string; withMember: string; by: string | null }> = []
      for (const id of ids) for (const m of (await clientMembers(db, id)) ?? []) if (!target.includes(m)) list.push({ kind: 'merge', member: m, withMember: target[0]!, by })
      // The chosen client's Salesforce account before the grouping: the merged client keeps it (Scott, 3 December
      // 2026), even when it was only matched automatically and an absorbed client's account has more ARR.
      const keptSf = await sfMatchFor(db, under, null)
      const keptName = (await clientOfMember(db, target[0]!))?.name ?? null
      await addOverrides(db, list)
      // The merged client keeps the chosen client's Salesforce link, rename, edits and approvals, whatever its id
      // becomes; the absorbed clients' go. Its plan is rebuilt now (regroup.ts).
      const merged = await clientOfMember(db, target[0]!)
      if (merged) {
        await carryClientState(db, under, ids, merged)
        clearSfCache()
        if (keptSf.account && keptSf.how !== 'edited') await linkSf(db, merged.id, merged.members, keptSf.account.sfdcId, by, byName).catch(() => {})
        // And its name: the merged client may be built under an absorbed client's name. A rename it had was carried.
        const renamed = (await readEdits(db, merged.id)).some((e) => e.kind === 'name' && e.target === 'client')
        if (!renamed && keptName && merged.name !== keptName) await saveEdit(db, merged.id, 'name', 'client', { name: keptName, label: merged.name }, by, byName)
        await requestPlan(merged.id, by).catch(() => {})
      }
      return NextResponse.json({ ok: true, moved: list.length, client: merged?.id ?? null })
    }
    // Clients sharing a Salesforce account, merged into one client named as typed (Scott, 3 December 2026).
    if (body.op === 'sf-merge') {
      const ids = [...new Set(Array.isArray(body.clients) ? body.clients.filter((x): x is string => typeof x === 'string' && x.length <= 300) : [])].slice(0, 300)
      const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim().slice(0, 120) : ''
      const sfdcId = typeof body.sfdcId === 'string' ? body.sfdcId.slice(0, 18) : ''
      if (ids.length < 2) return bad('Tick at least two clients to merge.')
      if (!name) return bad('Give the merged client a name.')
      const members = new Map<string, string[]>()
      for (const id of ids) {
        const m = await clientMembers(db, id)
        if (!m?.length) return bad('One of those clients is no longer in the list. Reload and try again.')
        members.set(id, m)
      }
      // Under the client with the most accounts; the others' accounts join it.
      const [under, target] = [...members].sort((a, b) => b[1].length - a[1].length)[0]!
      const list: Array<{ kind: 'merge'; member: string; withMember: string; by: string | null }> = []
      for (const [id, ms] of members) if (id !== under) for (const m of ms) if (!target.includes(m)) list.push({ kind: 'merge', member: m, withMember: target[0]!, by })
      await addOverrides(db, list)
      // The merged client's id is its smallest account key, so it is found again by an account it holds.
      const merged = await clientOfMember(db, target[0]!)
      if (!merged) return bad('The clients were merged, but the merged client could not be found to name it.', 500)
      await carryClientState(db, under, [...members.keys()], merged)
      if (merged.name !== name) await saveEdit(db, merged.id, 'name', 'client', { name, label: merged.name }, by, byName)
      // Merging confirms the Salesforce account they shared (Scott, 3 December 2026): set by hand, in the merger's name.
      clearSfCache()
      if (sfdcId) await linkSf(db, merged.id, merged.members, sfdcId, by, byName).catch(() => {})
      await requestPlan(merged.id, by).catch(() => {})
      return NextResponse.json({ ok: true, client: merged.id, moved: list.length })
    }
    if (body.op === 'merge' || body.op === 'split') {
      const member = String(body.member ?? '')
      const withMember = body.op === 'merge' ? String(body.withMember ?? '') : null
      if (!parseMember(member) || (withMember !== null && !parseMember(withMember))) return bad('Unknown account.')
      if (member === withMember) return bad('That is the same account.')
      await addOverride(db, { kind: body.op, member, withMember, by })
      return NextResponse.json({ ok: true })
    }
    return bad('Unknown request.')
  } catch (err) {
    console.error('[client-eval] POST', body.op, err)
    return bad((err as Error).message || 'That could not be saved.', 500)
  }
}
