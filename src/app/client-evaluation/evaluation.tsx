'use client'

/**
 * Client Evaluation's page: the snapshots and their refresh, the client list,
 * and the popups for a client's people, a 360 user's reports, a report's spec,
 * and an account's entitlements. Everything is read from ./api.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '@/components/items/parts'
import type { Described } from '@/lib/import360/decode'
import type { ReadableRel } from '@/lib/client-eval/rel'
import type { ProfileSummary } from '@/lib/client-eval/profiles'
import type { UsageClient } from '@/lib/client-eval/ratings-usage'
import type { InactiveAccount } from '@/lib/client-eval/inactive'
import { ACCOUNT_TYPE_LABEL, COUNTRIES, ENTITY_TYPE, MEDIA, mediaGroupOf, PACKAGES, rollupMedia, rollupNames, SET_LABEL, type CountryCode, type SetKey } from '@/lib/client-eval/migration/catalog'
import { CLIENT_TARGET, itemKey, type AccountsEdit, type AddedItem, type EditKind, type EditMark, type PlanEdit, type WorkspaceEdit } from '@/lib/client-eval/migration/edits'
import type { GpcHit } from '@/lib/client-eval/migration/gpc-search'
import { impactLists } from '@/lib/client-eval/migration/impact'
import type { SfAccount, SfMatch } from '@/lib/client-eval/salesforce'
import type { SfSourceInfo } from '@/lib/client-eval/sf-refresh'
import { accountPlanId } from '@/lib/client-eval/migration/mode'
import { PHASE_INFO, type Phase } from '@/lib/client-eval/migration/report-phases'
import type { MigrationPlan, PlanAccount, PlanSavedView, PlanUser, PlanWorkspace } from '@/lib/client-eval/migration/types'
import { migratesAsAlert, TIER_LABEL, TIER_SHORT, type SearchAlert, type Tier } from '@/lib/client-eval/tier-labels'
import { csvField } from '@/lib/client-eval/csv'
import type { ClientRow, PersonRow, SourceInfo } from '@/lib/client-eval/store'
import { SORT_DEFAULT_DIR, type ClientSort } from '@/lib/client-eval/sorts'
import { memberKey, PLATFORM_LABEL, PLATFORMS, SNAPSHOT_ONLY, type Ent360, type EntClassic, type EntMagnifier, type EntWinmo, type Entitlements, type Platform } from '@/lib/client-eval/types'

type Source = SourceInfo & { refreshable: boolean }
const API = '/client-evaluation/api'

async function get<T>(params: Record<string, string>): Promise<T> {
  const res = await fetch(`${API}?${new URLSearchParams(params)}`, { cache: 'no-store' })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`)
  return body as T
}
async function post(body: Record<string, unknown>) {
  const res = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(out.error ?? `Request failed (${res.status})`)
  return out
}

const n = (x: number) => x.toLocaleString('en-US')

type DeckScope = { kind: 'client'; clientId: string } | { kind: 'account'; key: string } | { kind: 'person'; clientId: string; person: string }

/** Open the Impact Deck's own window, which builds the deck and downloads it. */
function openDeck(scope: DeckScope, title: string) {
  const url = `/client-evaluation/deck?scope=${encodeURIComponent(JSON.stringify(scope))}&title=${encodeURIComponent(title)}`
  window.open(url, '_blank', 'popup,width=760,height=600')
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—')

function Badge({ p, onClick, title }: { p: Platform; onClick?: () => void; title?: string }) {
  const cls = `ce-badge ce-${p}`
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} title={title ?? `${PLATFORM_LABEL[p]} entitlements`}>
      {PLATFORM_LABEL[p]}
    </button>
  ) : (
    <span className={cls} title={title}>
      {PLATFORM_LABEL[p]}
    </span>
  )
}

// ------------------------------------------------------------------ the snapshots

function Sources({ contact, onReady }: { contact: string; onReady: () => void }) {
  const [list, setList] = useState<Source[] | null>(null)
  const [sf, setSf] = useState<SfSourceInfo | null>(null)
  const [ai, setAi] = useState<SfSourceInfo | null>(null)
  const [confirm, setConfirm] = useState<Platform | 'salesforce' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const running = (list?.some((s) => s.status === 'running') ?? false) || sf?.status === 'running' || ai?.status === 'running'
  const was = useRef(false)

  const load = useCallback(async () => {
    try {
      const r = await get<{ sources: Source[]; salesforce: SfSourceInfo; salesforceAi: SfSourceInfo }>({ op: 'sources' })
      setList(r.sources)
      setSf(r.salesforce)
      setAi(r.salesforceAi)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => {
    get<{ sources: Source[]; salesforce: SfSourceInfo; salesforceAi: SfSourceInfo }>({ op: 'sources' }).then(
      (r) => {
        setList(r.sources)
        setSf(r.salesforce)
        setAi(r.salesforceAi)
      },
      (e) => setError((e as Error).message),
    )
  }, [])
  useEffect(() => {
    if (!running) {
      if (was.current) onReady()
      was.current = false
      return
    }
    was.current = true
    const t = setInterval(load, 2000)
    return () => clearInterval(t)
  }, [running, load, onReady])

  async function runAi() {
    setError(null)
    try {
      await post({ op: 'sf-ai-run' })
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  async function refresh(p: Platform | 'salesforce') {
    setConfirm(null)
    setError(null)
    try {
      await post(p === 'salesforce' ? { op: 'sf-refresh' } : { op: 'refresh', platform: p })
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  /** One platform's head, progress or counts, and links: a tile, or one part of a shared one. */
  const sourceBody = (s: Source) => {
    const pct = s.total ? Math.round((100 * s.done) / s.total) : null
    return (
      <>
        <div className="ce-source-head">
          <Badge p={s.platform} />
          {SNAPSHOT_ONLY[s.platform] ? <span className="ce-snaponly" title={`Refreshed from a laptop. Ask ${contact} if you need it refreshed.`}>Snapshot only</span> : null}
          {s.refreshable && s.status !== 'running' ? (
            <button type="button" className="btn ce-refresh" onClick={() => setConfirm(s.platform)}>
              Refresh
            </button>
          ) : null}
        </div>
        {s.status === 'running' ? (
          <div className="ce-progress">
            <div className="ce-progress-step">{s.step ?? 'Working'}…</div>
            <div className="ce-track">
              <div className={`ce-bar${pct === null ? ' ce-indet' : ''}`} style={pct === null ? undefined : { width: `${Math.max(4, pct)}%` }} />
            </div>
          </div>
        ) : s.status === 'empty' ? (
          <div className="ce-source-meta">Not loaded yet.</div>
        ) : (
          <div className="ce-source-meta">
            {s.counts ? (
              <b>
                {n(s.counts.accounts ?? 0)} accounts · {n(s.counts.users ?? 0)} users
              </b>
            ) : null}
            <span>As of {when(s.loadedAt)}</span>
            {s.status === 'failed' ? <span className="ce-bad">Last refresh failed: {s.error}</span> : null}
            <a className="ce-csv" href={`/client-evaluation/users?platform=${s.platform}`} download title={`Every active ${PLATFORM_LABEL[s.platform]} user: name, email, account, username, created, last login (CSV)`}>
              Active users ↓ CSV
            </a>
            {s.platform === '360' ? (
              <a className="ce-csv" href="/client-evaluation/recent-logins" download title="360 users who logged in within 90 days, with the reporting profiles and reports they used in that time and their last report (Excel). Takes a minute.">
                Recent Login Usage ↓
              </a>
            ) : null}
          </div>
        )}
        {SNAPSHOT_ONLY[s.platform] ? <div className="ce-source-note">Ping {contact} to refresh.</div> : null}
      </>
    )
  }

  return (
    <>
      <div className="ce-sources">
        {/* Classic and Winmo share a tile, Classic on top (Scott, 3 December 2026), so the row is four tiles. */}
        {(list ?? [])
          .filter((s) => s.platform !== 'winmo' || !(list ?? []).some((x) => x.platform === 'classic'))
          .map((s) => (s.platform === 'classic' ? [s, ...(list ?? []).filter((x) => x.platform === 'winmo')] : [s]))
          .map((group) => (
            <div key={group[0]!.platform} className={`ce-source${group.length > 1 ? ' ce-source-pair' : ''} ce-st-${group.some((x) => x.status === 'failed') ? 'failed' : group[0]!.status}`}>
              {group.map((s) => (
                <div key={s.platform} className="ce-source-part">
                  {sourceBody(s)}
                </div>
              ))}
            </div>
          ))}
        {sf ? (
          <div className={`ce-source ce-st-${sf.status}`}>
            <div className="ce-source-head">
              <span className="ce-badge ce-sf-badge">Salesforce</span>
              {sf.refreshable ? null : (
                <span className="ce-snaponly" title={`This server has no Salesforce credentials yet: refreshed from a laptop. Ask ${contact}.`}>
                  Snapshot only
                </span>
              )}
              {sf.refreshable && sf.status !== 'running' ? (
                <button type="button" className="btn ce-refresh" onClick={() => setConfirm('salesforce')}>
                  Refresh
                </button>
              ) : null}
            </div>
            {sf.status === 'running' ? (
              <div className="ce-progress">
                <div className="ce-progress-step">{sf.step ?? 'Working'}…</div>
                <div className="ce-track">
                  <div className="ce-bar ce-indet" />
                </div>
              </div>
            ) : sf.status === 'empty' ? (
              <div className="ce-source-meta">Not loaded yet.</div>
            ) : (
              <div className="ce-source-meta">
                {sf.counts ? (
                  <b>
                    {n(sf.counts.accounts ?? 0)} accounts · {n(sf.counts.matched ?? 0)} matched
                  </b>
                ) : null}
                <span>
                  As of {when(sf.loadedAt)}
                  {sf.loadedBy === 'nightly' ? ' (nightly)' : ''}
                </span>
                {sf.status === 'failed' ? <span className="ce-bad">Last refresh failed: {sf.error}</span> : null}
              </div>
            )}
            {ai ? (
              <div className="ce-source-meta">
                {ai.status === 'running' ? (
                  <span>AI matching: {ai.step ?? 'working'}…</span>
                ) : (
                  <>
                    {ai.counts ? (
                      <span title="The model's best guesses for clients nothing else matched, after each refresh">
                        AI matching: {n(ai.counts.picked ?? 0)} guessed of {n(ai.counts.asked ?? 0)} asked{ai.loadedAt ? ` · ${when(ai.loadedAt)}` : ''}
                      </span>
                    ) : (
                      <span>AI matching: not run yet</span>
                    )}
                    {ai.status === 'failed' ? <span className="ce-bad">{ai.error}</span> : null}
                    <button type="button" className="ce-link" onClick={() => void runAi()} title="Ask the model about every client with no Salesforce match whose details changed since it last looked">
                      Run AI matching
                    </button>
                  </>
                )}
              </div>
            ) : null}
            <div className="ce-source-note">{sf.refreshable ? 'Refreshes nightly at 2 a.m. ET, then AI matching. Read only.' : `Ping ${contact} to refresh.`}</div>
          </div>
        ) : null}
      </div>
      {error ? <p className="mr-said mr-bad">{error}</p> : null}
      {confirm ? (
        <Modal title={`Refresh ${confirm === 'salesforce' ? 'Salesforce' : PLATFORM_LABEL[confirm]}?`} onClose={() => setConfirm(null)}>
          <p>
            {confirm === 'salesforce'
              ? 'This reads every Salesforce account again (read only) and re-matches them to the clients, then asks the model about clients still unmatched. It takes a few minutes. Accounts set by hand stay as they are.'
              : `This reads every ${PLATFORM_LABEL[confirm]} client, user and entitlement again and rebuilds the client list. It takes a few minutes. The current snapshot stays on screen until it finishes.`}
          </p>
          <div className="pd-actions">
            <button type="button" className="btn" onClick={() => setConfirm(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void refresh(confirm)}>
              Refresh
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  )
}

// ------------------------------------------------------------------ the export

const EXPORT_MAX = 300

/**
 * Export the ticked clients and their users (Scott, 20 November 2026: the
 * whole list was too big). Built on request and downloaded straight away;
 * nothing is kept on the server.
 */
function ExportPicked({ picked, onClear }: { picked: Map<string, string>; onClear: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!picked.size) return <span className="ce-muted ce-sm">Tick clients to export them</span>
  async function exportPicked() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'export', clients: [...picked.keys()] }) })
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `The export failed (${res.status}).`)
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'Client Evaluation export.xlsx'
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const over = picked.size > EXPORT_MAX
  return (
    <span className="ce-tick">
      <b>{n(picked.size)} selected</b>
      <button type="button" className="btn btn-primary ce-sm" disabled={busy || over} onClick={() => void exportPicked()} title="The ticked clients, every user in each of their accounts, and each user's last login, as an Excel workbook">
        {busy ? 'Exporting…' : 'Export selected'}
      </button>
      <button type="button" className="btn ce-sm" disabled={busy} onClick={onClear}>
        Clear
      </button>
      {over ? <span className="ce-bad">Up to {EXPORT_MAX} at a time</span> : null}
      {error ? <span className="ce-bad">{error}</span> : null}
    </span>
  )
}

// ------------------------------------------------------------------ the list

type Popup =
  | { kind: 'account'; key: string }
  | { kind: 'people'; client: ClientRow; platform?: Platform }
  | { kind: 'reports'; usrId: number; who: string }
  | { kind: 'mreports'; accountKey: string; who: string }
  | { kind: 'searches'; user: string; account: string; who: string }
  | { kind: 'profiles'; usrId: number; who: string }
  | { kind: 'report'; key: string }
  | { kind: 'merge'; client: ClientRow }
  | { kind: 'group'; ids: string[]; names: string[] }
  | { kind: 'move'; member: { key: string; name: string }; from: ClientRow }
  | { kind: 'ratings' }
  | { kind: 'inactive' }
  | { kind: 'plan'; subject: PlanSubject }
  | { kind: 'sf-shared'; sfdcId: string; name: string }
  | { kind: 'sf-exports' }

const SORT_LABEL: Record<ClientSort, string> = {
  reports: '360 reports',
  users: 'Users',
  logins: 'Recent logins',
  arr: 'ARR',
  contract: 'Contract end',
  name: 'Client name',
  sf: 'Salesforce account',
  lob: 'Line of business',
  team: 'Account owner',
  platforms: 'Platforms',
}

/** A column heading that sorts the list; the arrow shows the way. */
function SortTh({ k, sort, dir, onSort, num, title, children }: { k: ClientSort; sort: ClientSort; dir: 'asc' | 'desc'; onSort: (k: ClientSort) => void; num?: boolean; title?: string; children: React.ReactNode }) {
  const on = sort === k
  return (
    <th className={num ? 'ce-num' : undefined} aria-sort={on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'} title={title}>
      <button type="button" className={`ce-sort-th${on ? ' ce-on' : ''}`} onClick={() => onSort(k)}>
        {children}
        <span className="ce-sort-arrow" aria-hidden>
          {on ? (dir === 'asc' ? '▲' : '▼') : '↕'}
        </span>
      </button>
    </th>
  )
}

export function ClientEvaluation({ contact }: { contact: string }) {
  const [q, setQ] = useState('')
  const [platform, setPlatform] = useState('all')
  const [sort, setSortKey] = useState<ClientSort>('reports')
  // Either way on any column (Scott, 2 December 2026): a column's first click sorts its natural way, the next flips it.
  const [dir, setDir] = useState<'asc' | 'desc'>(SORT_DEFAULT_DIR.reports)
  const setSort = (k: ClientSort) => {
    setSortKey(k)
    setDir(SORT_DEFAULT_DIR[k])
  }
  const sortBy = (k: ClientSort) => (k === sort ? setDir((d) => (d === 'asc' ? 'desc' : 'asc')) : setSort(k))
  const [active, setActive] = useState(true)
  const [internal, setInternal] = useState(false)
  // Canada is left out of the analysis unless asked for (Scott, 24 November 2026).
  const [noCanada, setNoCanada] = useState(true)
  // Salesforce: with or without a matched account (Scott, 2 December 2026).
  const [sfFilter, setSfFilter] = useState('all')
  // Anyone on the Salesforce account team (Scott, 3 December 2026: "see just what impacts them").
  const [team, setTeam] = useState('')
  const [rows, setRows] = useState<ClientRow[]>([])
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** What the last grouping did, shown above the list until dismissed. */
  const [notice, setNotice] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  /** Clients ticked for export, by id, with their names; kept across searches and pages. */
  const [picked, setPicked] = useState<Map<string, string>>(new Map())
  const pick = (c: ClientRow, on: boolean) =>
    setPicked((m) => {
      const next = new Map(m)
      if (on) next.set(c.id, c.name)
      else next.delete(c.id)
      return next
    })
  const [stack, setStack] = useState<Popup[]>([])
  const [tick, setTick] = useState(0)
  const push = (p: Popup) => setStack((s) => [...s, p])
  const pop = () => setStack((s) => s.slice(0, -1))

  const params = useMemo(() => ({ op: 'clients', q, platform, sort, dir, active: active ? '1' : '0', internal: internal ? '1' : '0', canada: noCanada ? '0' : '1', sf: sfFilter, team }), [q, platform, sort, dir, active, internal, noCanada, sfFilter, team])
  useEffect(() => {
    let live = true
    const t = setTimeout(async () => {
      setBusy(true)
      try {
        const r = await get<{ rows: ClientRow[]; total: number }>(params)
        if (live) {
          setRows(r.rows)
          setTotal(r.total)
          setError(null)
        }
      } catch (e) {
        if (live) setError((e as Error).message)
      } finally {
        if (live) setBusy(false)
      }
    }, 200)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [params, tick])

  async function more() {
    const r = await get<{ rows: ClientRow[]; total: number }>({ ...params, offset: String(rows.length) })
    setRows((x) => [...x, ...r.rows])
  }
  const reload = useCallback(() => setTick((t) => t + 1), [])

  async function split(member: string) {
    try {
      await post({ op: 'split', member })
      reload()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const top = stack[stack.length - 1]
  return (
    <div className="ce">
      <Sources contact={contact} onReady={reload} />

      <div className="ce-topbar">
        <button type="button" className="btn btn-primary ce-sm" onClick={() => push({ kind: 'sf-exports' })} title="CSV files to update Salesforce with: the client list and its accounts, and the migrations approved in a date range">
          Salesforce Exports
        </button>
      </div>

      <div className="ce-controls">
        <input id="ce-q" className="ce-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clients" aria-label="Search clients" />
        <select id="ce-platform" value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="Platform">
          <option value="all">All platforms</option>
          <option value="360">360</option>
          <option value="classic">Classic</option>
          <option value="magnifier">Magnifier</option>
          <option value="multi">On 2+ platforms</option>
        </select>
        <select id="ce-sort" value={sort} onChange={(e) => setSort(e.target.value as ClientSort)} aria-label="Sort by">
          {(Object.keys(SORT_LABEL) as ClientSort[]).map((k) => (
            <option key={k} value={k}>
              Sort: {SORT_LABEL[k]}
            </option>
          ))}
        </select>
        <button type="button" className="btn ce-sm" onClick={() => setDir((d) => (d === 'asc' ? 'desc' : 'asc'))} title={dir === 'asc' ? 'Ascending: click for descending' : 'Descending: click for ascending'} aria-label={`Sort ${dir === 'asc' ? 'ascending' : 'descending'}`}>
          {dir === 'asc' ? '↑ Asc' : '↓ Desc'}
        </button>
        <select id="ce-sf" value={sfFilter} onChange={(e) => setSfFilter(e.target.value)} aria-label="Salesforce match">
          <option value="all">Salesforce: all</option>
          <option value="matched">Matched to Salesforce</option>
          <option value="unmatched">No Salesforce match</option>
          <option value="ai">Best guesses (AI) to check</option>
        </select>
        <TeamFilter value={team} onChange={setTeam} />
        <label className="ce-tick">
          <input id="ce-active" type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active only
        </label>
        <label className="ce-tick" title="Leave out clients whose accounts are all Canadian (Magnifier's Canadian data, 360 limited to Canadian media)">
          <input id="ce-no-canada" type="checkbox" checked={noCanada} onChange={(e) => setNoCanada(e.target.checked)} /> Exclude Canada
        </label>
        <label className="ce-tick">
          <input id="ce-internal" type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Show internal
        </label>
        <button type="button" className="btn ce-sm" onClick={() => push({ kind: 'ratings' })} title="360 reports run with VideoAmp ratings, by client and user, for the months you pick">
          Ratings Usage
        </button>
        <button type="button" className="btn ce-sm" onClick={() => push({ kind: 'inactive' })} title="Active accounts where nobody has logged in since the date you pick">
          No Recent Logins
        </button>
        <span className="ce-count">{busy ? 'Loading…' : `${n(total)} clients`}</span>
        {q.trim() && total > 0 ? (
          <button
            type="button"
            className="btn ce-sm"
            disabled={total > EXPORT_MAX}
            title={total > EXPORT_MAX ? `Narrow the search: select all takes up to ${EXPORT_MAX} clients` : 'Tick every client this search finds'}
            onClick={async () => {
              try {
                const r = await get<{ clients: Array<{ id: string; name: string }> }>({ ...params, ids: '1' })
                setPicked((m) => {
                  const next = new Map(m)
                  for (const c of r.clients) next.set(c.id, c.name)
                  return next
                })
              } catch (e) {
                setError((e as Error).message)
              }
            }}
          >
            Select all {n(total)}
          </button>
        ) : null}
        <ExportPicked picked={picked} onClear={() => setPicked(new Map())} />
        {picked.size ? (
          <button type="button" className="btn ce-sm" onClick={() => push({ kind: 'group', ids: [...picked.keys()], names: [...picked.values()] })} title="Put every account of the ticked clients under one client (e.g. every Sinclair client under the main Sinclair). Kept through refreshes.">
            Group under…
          </button>
        ) : null}
      </div>
      {error ? <p className="mr-said mr-bad">{error}</p> : null}
      {notice ? (
        <p className="mr-said mr-good ce-notice">
          {notice}{' '}
          <button type="button" className="btn ce-sm" onClick={() => setNotice(null)}>
            OK
          </button>
        </p>
      ) : null}

      <div className="ce-table">
        <table className="dtable">
          <thead>
            <tr>
              <th className="ce-pick" />
              <SortTh k="name" sort={sort} dir={dir} onSort={sortBy}>
                Client
              </SortTh>
              <SortTh k="sf" sort={sort} dir={dir} onSort={sortBy} title="The client's Salesforce account: matched from its accounts, or set by hand">
                Salesforce
              </SortTh>
              <SortTh k="arr" sort={sort} dir={dir} onSort={sortBy} num title="Salesforce: ARR this year">
                ARR
              </SortTh>
              <SortTh k="lob" sort={sort} dir={dir} onSort={sortBy} title="Salesforce: line of business and segment">
                Line of business
              </SortTh>
              <SortTh k="team" sort={sort} dir={dir} onSort={sortBy} title="Salesforce: the account owner, client partners, CSMs and reps. Sorts by the owner.">
                Account team
              </SortTh>
              <SortTh k="platforms" sort={sort} dir={dir} onSort={sortBy} title="Sorts by how many platforms">
                Platforms
              </SortTh>
              <SortTh k="users" sort={sort} dir={dir} onSort={sortBy} num title="Distinct people across the platforms, by email. Active / all.">
                Users
              </SortTh>
              <SortTh k="reports" sort={sort} dir={dir} onSort={sortBy} num title="360: reports used in 2026. Magnifier: distinct reports set up across the client's Magnifier accounts.">
                Reports
              </SortTh>
              <th>Entitlements</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => {
              const isOpen = open === c.id
              const byPlatform = (p: Platform) => c.members.filter((m) => m.platform === p)
              return [
                <tr key={c.id} className={isOpen ? 'ce-open' : undefined}>
                  <td className="ce-pick">
                    <input id={`ce-pick-${c.id}`} type="checkbox" checked={picked.has(c.id)} onChange={(e) => pick(c, e.target.checked)} aria-label={`Tick ${c.name} for export`} />
                  </td>
                  <td>
                    <button type="button" className="ce-name" onClick={() => setOpen(isOpen ? null : c.id)} aria-expanded={isOpen}>
                      <span className="ce-caret">{isOpen ? '▾' : '▸'}</span>
                      <b title={c.renamed ? `Renamed by ${c.renamed.by} (was ${c.renamed.from})` : undefined}>{c.name}</b>
                      {c.renamed ? <span className="ce-edited-dot" aria-label="Renamed in review" /> : null}
                    </button>
                    <div className="ce-sub">
                      {c.members.length > 1 ? `${c.members.length} accounts` : '1 account'}
                      {c.company ? ` · 360 company: ${c.company}` : ''}
                      {!c.active ? ' · inactive' : ''}
                      {c.internal ? ' · internal' : ''}
                    </div>
                    {c.holding ? (
                      <span className="ce-muted ce-sm" title="A holding company: each account has its own Migration Plan, under the client's accounts">
                        Plans per account
                      </span>
                    ) : (
                      <button type="button" className="btn ce-sm ce-deck-btn" onClick={() => push({ kind: 'plan', subject: { id: c.id, name: c.name, account: null } })} title="What this client becomes in Insights Studio: accounts, entitlements, users, workspaces and impact">
                        Migration Plan
                      </button>
                    )}
                  </td>
                  <td className="ce-sf-col">
                    <SfCell clientId={c.id} sf={c.salesforce} onChanged={reload} onShared={(a) => push({ kind: 'sf-shared', sfdcId: a.sfdcId, name: a.name })} />
                  </td>
                  <td className="ce-num">{c.salesforce.account?.arr ? <b>{money(c.salesforce.account.arr)}</b> : <span className="ce-muted">—</span>}</td>
                  <td className="ce-sm">
                    {c.salesforce.account?.lineOfBusiness ?? <span className="ce-muted">—</span>}
                    {c.salesforce.account?.segment ? <div className="ce-muted">{c.salesforce.account.segment}</div> : null}
                  </td>
                  <td className="ce-sm">
                    <SfTeam account={c.salesforce.account} max={3} />
                  </td>
                  <td>
                    <div className="ce-badges">
                      {c.platforms.map((p) => (
                        <Badge key={p} p={p} onClick={() => push({ kind: 'account', key: byPlatform(p)[0]!.key })} />
                      ))}
                    </div>
                  </td>
                  <td className="ce-num">
                    <button type="button" className="ce-pill" onClick={() => push({ kind: 'people', client: c })} title="People, and each person's reports">
                      {n(c.activeUsers)}
                      <span className="ce-of"> / {n(c.users)}</span> ›
                    </button>
                    {c.logins30 ? <div className="ce-sub" title="Logins in the last 30 days: 360 sessions, Classic logins, Magnifier SSO sign-ins">{n(c.logins30)} logins · 30 days</div> : null}
                  </td>
                  <td className="ce-num">
                    <div className="ce-reps">
                      {c.reports ? (
                        <button type="button" className="ce-pill" onClick={() => push({ kind: 'people', client: c, platform: '360' })} title="360 reports used in 2026: open a person's reports, then a report's spec">
                          <Badge p="360" /> {n(c.reports)} ›
                        </button>
                      ) : null}
                      {c.magnifierSearches ? (
                        <button type="button" className="ce-pill" onClick={() => push({ kind: 'people', client: c, platform: 'magnifier' })} title="Magnifier saved searches to migrate (an alert running, or activity in 90 days): open a person's searches">
                          <Badge p="magnifier" /> {n(c.magnifierSearches)} searches ›
                        </button>
                      ) : null}
                      {c.magnifierReports ? (
                        <button type="button" className="ce-pill" onClick={() => push({ kind: 'people', client: c, platform: 'magnifier' })} title="Magnifier reports set up for the client's accounts">
                          <Badge p="magnifier" /> {n(c.magnifierReports)} reports ›
                        </button>
                      ) : null}
                      {!c.reports && !c.magnifierReports && !c.magnifierSearches ? <span className="ce-muted">—</span> : null}
                    </div>
                  </td>
                  <td className="ce-ents">
                    {c.platforms.map((p) => {
                      const ms = byPlatform(p)
                      return (
                        <button key={p} type="button" className="ce-ent" onClick={() => push({ kind: 'account', key: ms[0]!.key })}>
                          <Badge p={p} />
                          <span>{ms[0]!.summary ?? '—'}</span>
                          {ms.length > 1 ? <span className="ce-muted"> +{ms.length - 1} more</span> : null}
                        </button>
                      )
                    })}
                  </td>
                </tr>,
                isOpen ? (
                  <tr key={`${c.id}-m`} className="ce-members-row">
                    <td colSpan={10}>
                      <div className="ce-members">
                        {c.members.map((m) => (
                          <div key={m.key} className="ce-member">
                            <Badge p={m.platform} />
                            <span className="ce-member-name">
                              {m.name} <span className="ce-muted">{m.accountId}</span>
                              {!m.active ? <span className="ce-muted"> · inactive</span> : null}
                            </span>
                            <span className="ce-muted">
                              {n(m.activeUsers)}/{n(m.users)} users{m.platform === '360' && m.reports ? ` · ${n(m.reports)} reports` : ''}
                              {m.platform === 'magnifier' && m.reports ? ` · ${n(m.reports)} reports` : ''}
                            </span>
                            <span className="ce-member-acts">
                              {c.holding && m.active ? (
                                <button type="button" className="btn btn-primary ce-sm" onClick={() => push({ kind: 'plan', subject: { id: accountPlanId(m.key), name: m.name, account: m.key } })} title="What this account becomes in Insights Studio, on its own, keeping what it may see today">
                                  Migration Plan
                                </button>
                              ) : null}
                              <button type="button" className="btn ce-sm" onClick={() => openDeck({ kind: 'account', key: m.key }, m.name)} title="Build a PowerPoint of what changes for this account in Insights Studio">
                                Impact deck
                              </button>
                              <button type="button" className="btn ce-sm" onClick={() => push({ kind: 'account', key: m.key })}>
                                Entitlements
                              </button>
                              <button type="button" className="btn ce-sm" onClick={() => push({ kind: 'move', member: { key: m.key, name: m.name }, from: c })} title="Move this account to another client. Kept through refreshes.">
                                Move to…
                              </button>
                              {c.members.length > 1 ? (
                                <button type="button" className="btn ce-sm" onClick={() => void split(m.key)} title="Take this account out of this client. Kept through refreshes.">
                                  Split out
                                </button>
                              ) : null}
                            </span>
                          </div>
                        ))}
                        <div className="ce-how">
                          {c.how.length ? (
                            <>
                              <b>Why together:</b> {[...new Set(c.how.map((h) => h.why))].slice(0, 6).join(' · ')}
                              {new Set(c.how.map((h) => h.why)).size > 6 ? ' …' : ''}
                            </>
                          ) : (
                            <span className="ce-muted">Matched to nothing on another platform.</span>
                          )}
                          <button type="button" className="btn ce-sm" onClick={() => push({ kind: 'merge', client: c })}>
                            Merge with another client…
                          </button>
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : null,
              ]
            })}
          </tbody>
        </table>
        {!rows.length && !busy ? <p className="tile-empty">No clients match.</p> : null}
      </div>
      {rows.length < total ? (
        <button type="button" className="btn ce-more" onClick={() => void more()}>
          Show more ({n(total - rows.length)} left)
        </button>
      ) : null}

      {top?.kind === 'account' ? <AccountPopup k={top.key} onClose={pop} /> : null}
      {top?.kind === 'ratings' ? <RatingsUsagePopup onClose={pop} /> : null}
      {top?.kind === 'plan' ? <MigrationPlanPopup subject={top.subject} onClose={pop} onRenamed={() => setTick((t) => t + 1)} /> : null}
      {top?.kind === 'inactive' ? <InactivePopup onClose={pop} onAccount={(key) => push({ kind: 'account', key })} /> : null}
      {top?.kind === 'people' ? (
        <PeoplePopup client={top.client} initialPlatform={top.platform} onClose={pop} onReports={(usrId, who) => push({ kind: 'reports', usrId, who })} onMagnifierReports={(accountKey, who) => push({ kind: 'mreports', accountKey, who })} onSearches={(user, account, who) => push({ kind: 'searches', user, account, who })} onProfiles={(usrId, who) => push({ kind: 'profiles', usrId, who })} />
      ) : null}
      {top?.kind === 'profiles' ? <ProfilesPopup usrId={top.usrId} who={top.who} onClose={pop} /> : null}
      {top?.kind === 'searches' ? <SearchesPopup user={top.user} account={top.account} who={top.who} onClose={pop} /> : null}
      {top?.kind === 'mreports' ? <MagnifierReportsPopup k={top.accountKey} who={top.who} onClose={pop} /> : null}
      {top?.kind === 'reports' ? <ReportsPopup usrId={top.usrId} who={top.who} onClose={pop} onReport={(key) => push({ kind: 'report', key })} /> : null}
      {top?.kind === 'report' ? <ReportPopup k={top.key} onClose={pop} /> : null}
      {top?.kind === 'sf-shared' ? <SfSharedPopup sfdcId={top.sfdcId} name={top.name} onClose={pop} onMerged={reload} /> : null}
      {top?.kind === 'sf-exports' ? <SfExportsPopup params={params} total={total} onClose={pop} /> : null}
      {top?.kind === 'merge' ? (
        <ClientPickPopup
          title={`Merge ${top.client.name} with…`}
          note="The merge is kept through refreshes. Split an account out again from the client's row."
          exclude={[top.client.id]}
          onPick={async (target) => {
            await post({ op: 'merge', member: top.client.members[0]!.key, withMember: target.members[0]!.key })
            pop()
            setOpen(null)
            reload()
          }}
          onClose={pop}
        />
      ) : null}
      {top?.kind === 'group' ? (
        <ClientPickPopup
          title={`Group ${n(top.ids.length)} client${top.ids.length === 1 ? '' : 's'} under…`}
          note={`Every account of ${top.names.slice(0, 4).join(', ')}${top.names.length > 4 ? ` and ${n(top.names.length - 4)} more` : ''} joins the client you pick, and is planned with it. Kept through refreshes; split an account out again from the client's row.`}
          exclude={top.ids}
          working={(target) => `Grouping ${n(top.ids.length)} client${top.ids.length === 1 ? '' : 's'} under ${target.name}`}
          onPick={async (target) => {
            const r = (await post({ op: 'group', clients: top.ids, under: target.id })) as { moved?: number }
            const moved = r.moved ?? 0
            setNotice(`Grouped ${n(top.ids.length)} client${top.ids.length === 1 ? '' : 's'} (${n(moved)} account${moved === 1 ? '' : 's'}) under ${target.name}. It keeps its own Salesforce account and name; its migration plan is being rebuilt.`)
            pop()
            setPicked(new Map())
            setOpen(null)
            reload()
          }}
          onClose={pop}
        />
      ) : null}
      {top?.kind === 'move' ? (
        <ClientPickPopup
          title={`Move ${top.member.name} to…`}
          note={`The account leaves ${top.from.name} and joins the client you pick. Kept through refreshes.`}
          exclude={[top.from.id]}
          onPick={async (target) => {
            await post({ op: 'move', member: top.member.key, withMember: target.members[0]!.key })
            pop()
            setOpen(null)
            reload()
          }}
          onClose={pop}
        />
      ) : null}
    </div>
  )
}

// ------------------------------------------------------------------ people

/** A person's report volume: their 360 reports, and the reports on their Magnifier accounts. */
const volume = (p: PersonRow) => p.accounts.reduce((t, a) => t + (a.platform !== 'classic' ? a.reports : 0), 0) + Math.max(0, ...p.accounts.map((a) => (a.platform === 'magnifier' ? a.accountReports : 0)))

function PeoplePopup({
  client,
  initialPlatform,
  onClose,
  onReports,
  onMagnifierReports,
  onSearches,
  onProfiles,
}: {
  client: ClientRow
  initialPlatform?: Platform
  onClose: () => void
  onReports: (usrId: number, who: string) => void
  onMagnifierReports: (accountKey: string, who: string) => void
  onSearches: (user: string, account: string, who: string) => void
  onProfiles: (usrId: number, who: string) => void
}) {
  const [data, setData] = useState<{ name: string; people: PersonRow[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState('reports')
  const [activeOnly, setActiveOnly] = useState(false)
  const [platform, setPlatform] = useState<Platform | 'all'>(initialPlatform ?? 'all')
  useEffect(() => {
    get<{ name: string; people: PersonRow[] }>({ op: 'people', client: client.id }).then(setData, (e) => setError((e as Error).message))
  }, [client.id])

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return (data?.people ?? [])
      .map((p) => (platform === 'all' ? p : { ...p, accounts: p.accounts.filter((a) => a.platform === platform) }))
      .map((p) => (platform === 'all' ? p : { ...p, active: p.accounts.some((a) => a.active), reports: platform === '360' ? p.accounts.reduce((t, a) => t + a.reports, 0) : platform === 'magnifier' ? Math.max(0, ...p.accounts.map((a) => a.accountReports)) : 0 }))
      .filter((p) => p.accounts.length && (!activeOnly || p.active) && (!needle || `${p.name} ${p.email ?? ''} ${p.accounts.map((a) => a.login ?? '').join(' ')}`.toLowerCase().includes(needle)))
      .sort((a, b) =>
        sort === 'name'
          ? a.name.localeCompare(b.name)
          : sort === 'logins'
            ? b.logins30 - a.logins30 || (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '') || a.name.localeCompare(b.name)
            : volume(b) - volume(a) || Number(b.active) - Number(a.active) || a.name.localeCompare(b.name),
      )
  }, [data, q, sort, activeOnly, platform])

  return (
    <Modal title={`People at ${client.name}`} onClose={onClose}>
      <div className="ce-pop">
        <div className="ce-seg" role="tablist" aria-label="Application">
          {(['all', '360', 'magnifier', 'classic'] as const).map((x) => (
            <button key={x} type="button" role="tab" aria-selected={platform === x} className={platform === x ? 'ce-on' : undefined} onClick={() => setPlatform(x)}>
              {x === 'all' ? 'All' : PLATFORM_LABEL[x]}
              <span className="ce-muted"> {n(x === 'all' ? (data?.people.length ?? 0) : (data?.people.filter((p) => p.accounts.some((a) => a.platform === x)).length ?? 0))}</span>
            </button>
          ))}
        </div>
        <div className="ce-controls">
          <input id="ce-people-q" className="ce-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" aria-label="Search people" autoFocus />
          <select id="ce-people-sort" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort people">
            <option value="reports">Most reports</option>
            <option value="logins">Most recent logins</option>
            <option value="name">A–Z</option>
          </select>
          <label className="ce-tick">
            <input id="ce-people-active" type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} /> Active only
          </label>
          <span className="ce-count">{data ? `${n(shown.length)} of ${n(data.people.length)}` : 'Loading…'}</span>
        </div>
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        <div className="ce-table ce-scroll">
          <table className="dtable">
            <thead>
              <tr>
                <th>Person</th>
                <th>Platforms</th>
                <th title="From each application's own records: 360 and Magnifier user creation dates. Classic records none, so its first login. The earliest across a person's applications.">Created</th>
                <th title="360: latest login session. Classic: latest login. Magnifier: latest sign-in through the SSO pool, which all MediaRadar apps share.">Last seen</th>
                <th title="360: reports this person used in 2026. Magnifier: the reports set up for their account.">Reports</th>
                {platform !== 'magnifier' && platform !== 'classic' ? <th title="360 reporting profiles: the measures, media, markets and demographics a person reports with">Reporting profiles</th> : null}
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, 500).map((p) => (
                <tr key={p.key} className={p.active ? undefined : 'ce-inactive'}>
                  <td>
                    <b>{p.name}</b>
                    {!p.active ? <span className="ce-muted"> · inactive</span> : null}
                    <div className="ce-sub">{p.email ?? p.accounts[0]?.login ?? ''}</div>
                  </td>
                  <td>
                    <div className="ce-accts">
                      {p.accounts.map((a) => (
                        <span key={`${a.platform}:${a.accountId}:${a.userId}`} className={`ce-acct${a.active ? '' : ' ce-off'}`} title={`${a.accountName}${a.login ? ` · login ${a.login}` : ''}${a.active ? '' : ' · inactive'}`}>
                          <Badge p={a.platform} />
                          <span>{a.accountName}</span>
                        </span>
                      ))}
                    </div>
                  </td>
                  <td title={p.accounts.filter((a) => a.created).map((a) => `${a.platform === 'classic' ? 'Classic (first login)' : a.platform === '360' ? '360' : 'Magnifier'}: ${a.created}`).join('\n')} className="ce-date">
                    {p.created ?? <span className="ce-muted">—</span>}
                  </td>
                  <td className="ce-date">
                    {p.lastSeen ?? <span className="ce-muted">—</span>}
                    {p.logins30 ? <div className="ce-sub" title="Logins in the last 30 days: 360 sessions, Classic logins, Magnifier SSO sign-ins">{n(p.logins30)} logins · 30 days</div> : null}
                  </td>
                  <td>
                    <div className="ce-accts">
                      {p.accounts
                        .filter((a) => a.platform === '360' && a.reports > 0)
                        .map((a) => (
                          <button key={`360:${a.userId}`} type="button" className="ce-pill" onClick={() => onReports(Number(a.userId), p.name)}>
                            <Badge p="360" /> {n(a.reports)} report{a.reports === 1 ? '' : 's'} ›
                          </button>
                        ))}
                      {p.accounts
                        .filter((a) => a.platform === 'magnifier' && a.accountReports > 0)
                        .map((a) => (
                          <button key={`m:${a.accountId}`} type="button" className="ce-pill" onClick={() => onMagnifierReports(`magnifier:${a.accountId}`, a.accountName)} title={`The reports set up for ${a.accountName}`}>
                            <Badge p="magnifier" /> {n(a.accountReports)} report{a.accountReports === 1 ? '' : 's'} ›
                          </button>
                        ))}
                      {p.accounts
                        .filter((a) => a.platform === 'magnifier' && a.reports > 0)
                        .map((a) => (
                          <button key={`ms:${a.accountId}:${a.userId}`} type="button" className="ce-pill" onClick={() => onSearches(a.userId, a.accountId, p.name)} title={`${p.name}'s saved searches on ${a.accountName}: ${n(a.reports)} to migrate. Open to see every tier and the alerts.`}>
                            <Badge p="magnifier" /> {n(a.reports)} to migrate ›
                          </button>
                        ))}
                      {!p.accounts.some((a) => (a.platform !== 'classic' && a.reports > 0) || (a.platform === 'magnifier' && a.accountReports > 0)) ? <span className="ce-muted">—</span> : null}
                    </div>
                  </td>
                  {platform !== 'magnifier' && platform !== 'classic' ? (
                    <td>
                      <div className="ce-accts">
                        {p.accounts
                          .filter((a) => a.platform === '360' && a.profiles > 0)
                          .map((a) => (
                            <button key={`rp:${a.userId}`} type="button" className="ce-pill" onClick={() => onProfiles(Number(a.userId), p.name)}>
                              {n(a.profiles)} profile{a.profiles === 1 ? '' : 's'} ›
                            </button>
                          ))}
                        {!p.accounts.some((a) => a.platform === '360' && a.profiles > 0) ? <span className="ce-muted">—</span> : null}
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
          {shown.length > 500 ? <p className="ce-muted">Showing the first 500. Search to narrow.</p> : null}
        </div>
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ Ratings Usage

interface UsageData {
  months: string[]
  reports: number
  users: number
  clients: UsageClient[]
}

const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })

/** 360 reports run with VideoAmp ratings in a span of months, by client, then user (Scott, 23 November 2026). Read live. */
function RatingsUsagePopup({ onClose }: { onClose: () => void }) {
  const [months, setMonths] = useState<string[]>([])
  const [from, setFrom] = useState<string | null>(null)
  const [to, setTo] = useState<string | null>(null)
  const [data, setData] = useState<UsageData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [internal, setInternal] = useState(false)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const pick = (set: (m: string) => void, m: string) => {
    setBusy(true)
    setError(null)
    set(m)
  }
  useEffect(() => {
    get<UsageData>({ op: 'ratings', ...(from ? { from } : {}), ...(to ? { to } : {}) }).then(
      (r) => {
        setData(r)
        setMonths(r.months)
        if (!from) setFrom(r.months[0] ?? null)
        if (!to) setTo(r.months[r.months.length - 1] ?? null)
        setBusy(false)
      },
      (e) => {
        setError((e as Error).message)
        setBusy(false)
      },
    )
    // from and to start empty: the first read fills them in, and then is not repeated for that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from && to ? `${from}|${to}` : ''])
  const shown = (data?.clients ?? []).filter((c) => internal || !c.internal)
  const total = shown.reduce((s, c) => s + c.reports, 0)
  const people = new Set(shown.flatMap((c) => c.users.map((u) => u.usrId))).size
  const key = (c: UsageClient) => c.id ?? c.name
  function exportCsv() {
    const head = ['Client', 'Account', 'Application', 'User', 'Email', 'Username', 'VideoAmp reports', 'Last run']
    const lines = [head.join(',')]
    for (const c of shown) for (const u of c.users) lines.push([c.name, u.account, u.app, u.name, u.email, u.login, String(u.reports), u.last].map(csvField).join(','))
    const blob = new Blob(['﻿' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `VideoAmp ratings usage ${from}${to !== from ? ` to ${to}` : ''}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  return (
    <Modal title="Ratings Usage: VideoAmp" onClose={onClose}>
      <div className="ce-pop">
        <div className="ce-controls">
          <label className="ce-tick">
            From
            <select id="ce-ru-from" value={from ?? ''} onChange={(e) => pick(setFrom, e.target.value)} disabled={!months.length}>
              {months.map((m) => (
                <option key={m} value={m} disabled={!!to && m > to}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </label>
          <label className="ce-tick">
            To
            <select id="ce-ru-to" value={to ?? ''} onChange={(e) => pick(setTo, e.target.value)} disabled={!months.length}>
              {months.map((m) => (
                <option key={m} value={m} disabled={!!from && m < from}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </label>
          <label className="ce-tick">
            <input id="ce-ru-internal" type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Show internal
          </label>
          <span className="ce-count">{busy ? 'Reading 360…' : `${n(total)} reports · ${n(shown.length)} clients · ${n(people)} users`}</span>
          <button type="button" className="btn btn-primary ce-sm" disabled={busy || !shown.length} onClick={exportCsv}>
            Export
          </button>
        </div>
        <p className="ce-muted ce-sm">360 reports run with VideoAmp ratings. 360 records the ratings provider from October 2026.</p>
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        <div className="ce-table ce-scroll">
          <table className="dtable">
            <thead>
              <tr>
                <th>Client</th>
                <th>Users</th>
                <th>VideoAmp reports</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => {
                const isOpen = open.has(key(c))
                return (
                  <Fragment key={key(c)}>
                    <tr className={isOpen ? 'ce-open' : undefined}>
                      <td>
                        <button
                          type="button"
                          className="ce-name"
                          aria-expanded={isOpen}
                          onClick={() =>
                            setOpen((s) => {
                              const next = new Set(s)
                              if (next.has(key(c))) next.delete(key(c))
                              else next.add(key(c))
                              return next
                            })
                          }
                        >
                          <span className="ce-caret">{isOpen ? '▾' : '▸'}</span>
                          <b>{c.name}</b>
                        </button>
                        {c.internal ? <span className="ce-muted"> · internal</span> : null}
                      </td>
                      <td>{n(c.users.length)}</td>
                      <td>
                        <b>{n(c.reports)}</b>
                      </td>
                    </tr>
                    {isOpen
                      ? c.users.map((u) => (
                          <tr key={`${u.app}:${u.usrId}`} className="ce-subrow">
                            <td>
                              <div className="ce-indent">
                                {u.name}
                                <div className="ce-sub">
                                  {u.email ?? u.login ?? ''} · {u.account} · {u.app}
                                </div>
                              </div>
                            </td>
                            <td className="ce-date">Last {u.last}</td>
                            <td>{n(u.reports)}</td>
                          </tr>
                        ))
                      : null}
                  </Fragment>
                )
              })}
              {!busy && !shown.length && !error ? (
                <tr>
                  <td colSpan={3} className="ce-muted">
                    No VideoAmp reports in these months.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ Migration Plan

interface PlanResponse {
  status: 'none' | 'queued' | 'building' | 'ready' | 'failed'
  depth: 'full' | 'light' | null
  plan: MigrationPlan | null
  builtAt: string | null
  step: string | null
  error: string | null
  ahead: number | null
  admin: boolean
  planner: { running: boolean; total: number; ready: number; full: number; queued: number; building: string | null; failed: number } | null
  marks: Record<string, EditMark>
  edits: PlanEdit[]
  stale: Array<{ kind: EditKind; target: string; label: string; by: string }>
  reviews: ReviewView[]
  salesforce: SfAccount[]
  /** The client's Salesforce account: approving needs a real one (Scott, 2 December 2026). */
  sf: SfMatch
  me: string | null
}

/** Client Setup builds the client; Pre-configuration recreates what they made (Scott, 1 December 2026). */
const SETUP_TABS = ['Summary', 'Accounts', 'Users', 'Impact', 'Checklist', 'Workspaces'] as const
const PRECONFIG_TABS = ['Saved views', 'Reports'] as const
type PlanTab = (typeof SETUP_TABS)[number] | (typeof PRECONFIG_TABS)[number]
const VERDICT: Record<MigrationPlan['review']['verdict'], { label: string; cls: string }> = {
  ok: { label: 'Looks right', cls: 'ce-ok' },
  check: { label: 'Points to check', cls: 'ce-warn' },
  problem: { label: 'Problems to resolve', cls: 'ce-bad' },
}

/** A client's Migration Plan to Insights Studio (Scott, 23 November 2026). */
/** Small line icons for the plan's tiles, in the text colour. */
function TileIcon({ kind }: { kind: 'account' | 'media' | 'package' | 'advertiser' | 'category' | 'market' | 'property' }) {
  const paths: Record<typeof kind, React.ReactNode> = {
    account: (
      <>
        <rect x="3" y="7" width="18" height="13" rx="2" />
        <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18" />
      </>
    ),
    media: (
      <>
        <rect x="2" y="5" width="20" height="13" rx="2" />
        <path d="M8 21h8M12 18v3M10 9l5 2.5-5 2.5z" />
      </>
    ),
    package: (
      <>
        <path d="M21 8 12 3 3 8v8l9 5 9-5z" />
        <path d="M3 8l9 5 9-5M12 13v8" />
      </>
    ),
    advertiser: (
      <>
        <path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z" />
        <path d="M15 9a4 4 0 0 1 0 6M18 6a8 8 0 0 1 0 12" />
      </>
    ),
    category: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </>
    ),
    market: (
      <>
        <path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" />
        <circle cx="12" cy="10" r="2.5" />
      </>
    ),
    property: (
      <>
        <rect x="4" y="3" width="16" height="18" rx="2" />
        <path d="M8 7h8M8 11h8M8 15h5" />
      </>
    ),
  }
  return (
    <svg className="ce-tile-ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[kind]}
    </svg>
  )
}

// ------------------------------------------------------------------ Migration Plan: the tabs

/** A plan's tabs, drawn to be read at a glance: boxes, pills and icons, the reasons on hover (Scott, 24 November 2026). */
/** The commercial team's Migration Account List behind the plan: cohort, approach, schedule (rules.ts). */
function ListTile({ plan }: { plan: MigrationPlan }) {
  const l = plan.migrationList
  if (!l) return null
  if (!l.accounts.length)
    return (
      <div className="ce-box ce-box-amber" title="No Salesforce account on the Competitive Intel Migration Account List was matched to this client. Packages come from its platforms alone.">
        <span className="ce-big">Not on the Migration Account List</span>
      </div>
    )
  const day = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : 'TBD')
  return (
    <div className="ce-tile">
      <h5>
        <TileIcon kind="account" /> Migration Account List <span className="ce-muted ce-sm">rules of {day(l.rulesAsOf)}</span>
      </h5>
      <ul className="ce-tile-list">
        {l.accounts.map((a) => (
          <li key={a.sfdcId} title={[a.how ? `Matched: ${a.how}` : '', a.csm ? `CSM: ${a.csm}` : '', a.notes ?? ''].filter(Boolean).join(' · ')}>
            <b>{a.name}</b> <span className="ce-badge ce-360">{a.cohort}</span>
            {a.approach ? <span className="ce-badge ce-magnifier">{a.approach}</span> : null}
            {a.dataConcern ? <span className="ce-badge ce-warn">Data concern</span> : null}
            {a.accountSwitching ? <span className="ce-badge ce-classic">Account switching</span> : null}
            <div className="ce-muted ce-sm">
              {a.platforms} · ready {day(a.readyDate)}
              {a.gatedBy && a.readyDate ? ` (${a.gatedBy})` : ''}
              {a.weeks ? ` · ${n(a.weeks)} weeks` : ''}
              {a.complete ? ` · done ${day(a.complete)}` : ''}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

function PlanBody({ plan, tab, ctx, salesforce, sf }: { plan: MigrationPlan; tab: PlanTab; ctx: EditCtx; salesforce: SfAccount[]; sf: SfMatch | null }) {
  const accountName = new Map(plan.accounts.map((a) => [a.key, a.name]))
  const userName = new Map(plan.users.map((u) => [u.key, u.name]))
  const created = plan.users.filter((u) => u.create.value)
  const addedMedia = rollupMedia(plan.accounts.flatMap((a) => a.coverage.media)).filter((m) => m.status === 'added')
  // Workspaces: why each was made, for the filter and the order (Magnifier's first: Scott, 25 November 2026).
  const [wsReason, setWsReason] = useState('all')
  const [wsAccount, setWsAccount] = useState('all')
  const reasonOf = (source: string) => (/^magnifier access/i.test(source) ? 'Magnifier access today' : /^360 access/i.test(source) ? '360 access today' : /^market/i.test(source) ? 'Market' : /profile/i.test(source) ? '360 profile' : /^classic account list/i.test(source) ? 'Classic account list' : 'Other')
  const REASON_ORDER = ['Magnifier access today', '360 access today', 'Market', '360 profile', 'Classic account list', 'Other']
  // Workspaces made because access widens (today's restrictions kept as a view), by account.
  const keepView = new Map<string, number>()
  for (const w of plan.workspaces) if (reasonOf(w.source) !== '360 profile') keepView.set(w.account, (keepView.get(w.account) ?? 0) + 1)
  const restrictionLabel = (lines: string[]) => {
    const kinds = new Set(lines.map((l) => (/categor|industr|subcat/i.test(l) ? 'Category' : /market/i.test(l) ? 'Market' : /advertiser|brand|product|parent/i.test(l) ? 'Advertiser' : /propert|publisher|media owner/i.test(l) ? 'Property' : 'Other')))
    return kinds.size === 1 && !kinds.has('Other') ? `${[...kinds][0]} restrictions removed` : 'Restrictions removed'
  }

  if (tab === 'Summary')
    return (
      <>
        <div className="ce-acct-head">
          <NameField ctx={ctx} target={CLIENT_TARGET} name={plan.client} built={plan.clientRenamedFrom ?? plan.client} what="client name" />
        </div>
        <div className="ce-plan-stats">
          <div className="ce-tile-blue" title="Insights Studio client accounts under one organization">
            <b>{n(plan.accounts.length)}</b>
            <span>{plan.accounts.length === 1 ? 'account' : 'accounts'}</span>
          </div>
          <div className="ce-tile-green" title="Active, and logged in within 6 months">
            <b>{n(created.length)}</b>
            <span>users to create</span>
          </div>
          <div className="ce-tile-violet" title="Each keeps a user's focus: their 360 profiles and today's restrictions">
            <b>{n(plan.workspaces.length)}</b>
            <span>workspaces</span>
          </div>
          <div className="ce-tile-green" title={addedMedia.map((m) => m.name).join(', ') || 'None'}>
            <b>{n(addedMedia.length)}</b>
            <span>media added</span>
          </div>
        </div>
        {plan.mode && plan.mode.kind !== 'standard' ? (
          <div className="ce-box ce-box-blue" title={plan.mode.why}>
            <span className="ce-big">{plan.mode.kind === 'holding' ? '🏢 Holdco: an account per agency, access kept' : '📍 One account, a workspace per market'}</span>
          </div>
        ) : null}
        <ul className="ce-plan-list">
          {plan.summary.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
        <SalesforceTile list={salesforce} sf={sf} />
        <ListTile plan={plan} />
        {plan.review.issues.length ? (
          <div className="ce-box ce-box-amber">
            <span className="ce-big">⚠ Review</span>
            <ul className="ce-plan-list">
              {plan.review.issues.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {plan.grouping?.length ? (
          <div className="ce-tile">
            <h5>
              <TileIcon kind="account" /> Why these accounts are one client <span className="ce-muted">{n(plan.grouping.length)}</span>
            </h5>
            <ul className="ce-tile-list">
              {plan.grouping.slice(0, 40).map((g, i) => (
                <li key={i}>
                  <b>{g.a}</b> and <b>{g.b}</b>: <span className="ce-muted">{g.why}</span>
                </li>
              ))}
            </ul>
            {plan.grouping.length > 40 ? <div className="ce-muted ce-sm">and {n(plan.grouping.length - 40)} more</div> : null}
          </div>
        ) : null}
        {plan.notMigrated?.length ? (
          <div className="ce-tile">
            <h5>
              <TileIcon kind="account" /> Not migrated <span className="ce-muted">{n(plan.notMigrated.length)}</span>
            </h5>
            <ul className="ce-tile-list">
              {plan.notMigrated.map((x) => (
                <li key={`${x.platform}:${x.name}`} title={x.why}>
                  <span className={`ce-badge ce-${x.platform}`}>{PLATFORM_LABEL[x.platform]}</span> {x.name} <span className="ce-muted ce-sm">{/^Inactive/.test(x.why) ? 'inactive' : 'dormant'}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="ce-muted ce-sm" title={plan.organization.why}>
          Organization: <b>{plan.organization.name}</b>
        </p>
      </>
    )

  if (tab === 'Accounts')
    return (
      <>
        <EditedNote ctx={ctx} kind="accounts" target="*" />
        {plan.accounts.map((a) => {
          return (
            <div key={a.key} className="ce-acct">
              <div className="ce-acct-head" title={a.why}>
                <NameField ctx={ctx} target={a.key} name={a.name} built={a.renamedFrom ?? a.name} what="account name" />
                <ContractEnd a={a} salesforce={salesforce} sf={sf} />
                <span className="ce-badge ce-360" title={a.type.why}>
                  {ACCOUNT_TYPE_LABEL[a.type.value]}
                </span>
                <span className="ce-pill" title="Users created on this account">
                  👤 {n(a.seats)}
                </span>
              </div>
              <div className="ce-tiles">
                <ReplacesTile a={a} plan={plan} ctx={ctx} />
                <MediaTile a={a} ctx={ctx} />
                <PackageTile a={a} ctx={ctx} keepView={keepView.get(a.key)} />
                {(a.coverage.limits ?? []).map((l) => (
                  <div key={l.label} className="ce-tile">
                    <h5 title={a.coverage.limitsWhy ?? undefined}>
                      <TileIcon kind={/advertiser|brand|product|parent/i.test(l.label) ? 'advertiser' : /market/i.test(l.label) ? 'market' : /propert|publisher/i.test(l.label) ? 'property' : 'category'} /> {l.label} <span className="ce-muted">{n(l.total)}</span>
                    </h5>
                    {a.coverage.limitsWhy && /GPC/.test(l.label) ? <div className="ce-muted ce-sm">{a.coverage.limitsWhy}</div> : null}
                    <ul className="ce-tile-list">
                      {l.items.map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                    </ul>
                    {l.total > l.items.length ? (
                      <div className="ce-muted ce-sm">
                        and {n(l.total - l.items.length)} more{' '}
                        {a.from.length === 1 ? <AllItems member={a.from[0]!.key} account={a.from[0]!.name} label="See all" /> : null}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
              {a.coverage.widened.length ? (
                <details className="ce-box ce-box-amber">
                  <summary className="ce-big" title={a.coverage.widened.join('\n')}>
                    {restrictionLabel(a.coverage.widened)}
                  </summary>
                  <div className="ce-sm ce-muted">The account sees everything; workspaces keep each user&apos;s focus. What they had:</div>
                  {a.coverage.removed?.length ? (
                    <ul className="ce-tile-list">
                      {a.coverage.removed.map((r, i) => (
                        <li key={i}>
                          {r.account} ({PLATFORM_LABEL[r.platform]}): {r.type} limited to {r.items.join(', ')}
                          {r.total > r.items.length ? ` and ${n(r.total - r.items.length)} more` : ''}{' '}
                          <AllItems member={r.key} account={r.account} label={r.total > r.items.length ? `See all ${n(r.total)}` : 'See all'} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <>
                      <ul className="ce-tile-list">
                        {a.coverage.widened.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                      <div className="ce-sm">
                        Every item:{' '}
                        {a.from
                          .filter((f) => f.platform !== 'classic')
                          .map((f, i) => (
                            <span key={f.key}>
                              {i ? ' · ' : ''}
                              <AllItems member={f.key} account={f.name} label={f.name} />
                            </span>
                          ))}
                      </div>
                    </>
                  )}
                </details>
              ) : null}
            </div>
          )
        })}
      </>
    )

  if (tab === 'Users')
    return (
      <div className="ce-table">
        <table className="dtable">
          <thead>
            <tr>
              <th>Person</th>
              <th>Account</th>
              <th>Last login</th>
              <th>Create</th>
            </tr>
          </thead>
          <tbody>
            {plan.users.slice(0, 500).map((u) => (
              <tr key={u.key} className={u.create.value ? undefined : 'ce-inactive'}>
                <td title={u.email ?? ''}>
                  <b>{u.name}</b>{' '}
                  {[...new Set(u.logins.map((l) => l.platform))].map((p) => (
                    <span key={p} className={`ce-badge ce-${p}`}>
                      {PLATFORM_LABEL[p]}
                    </span>
                  ))}
                </td>
                <td>{accountName.get(u.account ?? '') ?? '—'}</td>
                <td className="ce-date">{u.lastSeen ?? <span className="ce-muted">None</span>}</td>
                <td>
                  <UserCreatePill u={u} ctx={ctx} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {plan.users.length > 500 ? <p className="ce-muted ce-sm">Showing 500 of {n(plan.users.length)}. The Word document has them all.</p> : null}
      </div>
    )

  if (tab === 'Workspaces') {
    const reasons = REASON_ORDER.filter((r) => plan.workspaces.some((w) => reasonOf(w.source) === r))
    const shown = plan.workspaces
      .filter((w) => (wsReason === 'all' || reasonOf(w.source) === wsReason) && (wsAccount === 'all' || w.account === wsAccount))
      .sort((a, b) => REASON_ORDER.indexOf(reasonOf(a.source)) - REASON_ORDER.indexOf(reasonOf(b.source)))
    return plan.workspaces.length ? (
      <>
        <div className="ce-controls">
          <select value={wsReason} onChange={(e) => setWsReason(e.target.value)} aria-label="Why the workspace is made">
            <option value="all">Every reason ({n(plan.workspaces.length)})</option>
            {reasons.map((r) => (
              <option key={r} value={r}>
                {r} ({n(plan.workspaces.filter((w) => reasonOf(w.source) === r).length)})
              </option>
            ))}
          </select>
          {plan.accounts.length > 1 ? (
            <select value={wsAccount} onChange={(e) => setWsAccount(e.target.value)} aria-label="Account">
              <option value="all">Every account</option>
              {plan.accounts.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.name} ({n(plan.workspaces.filter((w) => w.account === a.key).length)})
                </option>
              ))}
            </select>
          ) : null}
          <span className="ce-count">
            {n(shown.length)} shown{plan.workspaces.some((w) => w.skip) ? ` · ${n(plan.workspaces.filter((w) => w.skip).length)} not migrated` : ''}
          </span>
        </div>
      <div className="ce-ws-grid">
        {shown.map((w) => (
          <WorkspaceCard key={w.key} w={w} ctx={ctx} accountName={accountName.get(w.account) ?? '—'} userName={userName} reason={reasonOf(w.source)} />
        ))}
      </div>
      </>
    ) : (
      <p className="ce-muted">No workspaces: none of the users have lists or restrictions to keep.</p>
    )
  }

  if (tab === 'Saved views') return <SavedViewsTab plan={plan} userName={userName} />

  if (tab === 'Reports')
    return plan.reports?.length ? (
      <div className="ce-table">
        <div className="ce-box ce-box-grey ce-sm">⏳ 360 reports used in 2026. Each moves in the report-builder phase that has every field it uses.</div>
        <PhaseCounts reports={plan.reports} />
        <table className="dtable">
          <thead>
            <tr>
              <th>Report</th>
              <th>Type</th>
              <th>Phase</th>
              <th>Person</th>
              <th>Last used</th>
            </tr>
          </thead>
          <tbody>
            {plan.reports.slice(0, 500).map((r) => (
              <tr key={r.key}>
                <td>{r.name}</td>
                <td className="ce-muted">{r.type}</td>
                <td>
                  <PhaseBadge r={r} />
                </td>
                <td>{userName.get(r.user) ?? r.user}</td>
                <td className="ce-date">{r.lastUsed ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {plan.reports.length > 500 ? <p className="ce-muted ce-sm">Showing 500 of {n(plan.reports.length)}. The Word document has them all.</p> : null}
      </div>
    ) : (
      <p className="ce-muted">{plan.reports ? 'No 360 reports used in 2026 by the users created.' : 'Rebuild the plan to see 360 reports.'}</p>
    )

  if (tab === 'Impact') {
    // Gains for the whole plan, not per account (Scott, 24 November 2026): media grouped as on Accounts, each
    // package added once, then anything else gained. Drawn from the plan's data, so older plans read the same way.
    const packages = new Map<string, string>()
    for (const a of plan.accounts) for (const p of a.packages) if (!(p.starting ?? p.key === 'competitive') && !packages.has(p.name)) packages.set(p.name, p.why)
    const accountNames = plan.accounts.map((a) => `${a.name}: `)
    const other = plan.impact.gains.filter((g) => !/new to them:|^Packages? added:/.test(g) && !accountNames.some((x) => g.startsWith(x)))
    const { losses, comingSoon } = impactLists(plan.impact)
    return (
      <>
        <div className="ce-tiles">
          {addedMedia.length || packages.size || other.length ? (
            <div className="ce-tile ce-tile-green">
              <h5>▲ Gains</h5>
              <dl className="ce-kv">
                {addedMedia.length ? (
                  <>
                    <dt>
                      <TileIcon kind="media" /> Media
                    </dt>
                    <dd>
                      <ul className="ce-tile-list">
                        {addedMedia.map((m) => (
                          <li key={m.name} title={m.members.join(', ')}>
                            {m.name}
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </>
                ) : null}
                {packages.size ? (
                  <>
                    <dt>
                      <TileIcon kind="package" /> Packages
                    </dt>
                    <dd>
                      <ul className="ce-tile-list">
                        {[...packages].map(([name, why]) => (
                          <li key={name} title={why}>
                            {name}
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </>
                ) : null}
              </dl>
              {other.length ? (
                <ul className="ce-tile-list">
                  {other.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {losses.length ? (
            <div className="ce-tile ce-tile-red">
              <h5>▼ Losses</h5>
              <ul className="ce-tile-list">
                {losses.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {comingSoon.length ? (
            <div className="ce-tile ce-tile-soon">
              <h5>🚧 Coming soon</h5>
              <div className="ce-sm ce-muted">Not in Insights Studio yet: they keep these once it has them.</div>
              <ul className="ce-tile-list">
                {comingSoon.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {plan.impact.notInV1.length ? (
            <div className="ce-tile">
              <h5>ⓘ Not in Insights Studio V1</h5>
              <ul className="ce-tile-list">
                {plan.impact.notInV1.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <h4>Media by platform</h4>
        <div className="ce-tiles">
          {plan.impact.media.map((m) => {
            const kept = rollupNames(m.change.kept)
            // Premium media they do not get are never "added", in plans built before that was fixed too.
            const withheld = new Set(plan.accounts.flatMap((a) => a.coverage.withheld.map((w) => w.name)))
            const added = rollupNames(m.change.added).filter((x) => !kept.includes(x) && !withheld.has(x))
            return (
              <div key={m.platform} className="ce-tile">
                <h5>
                  <span className={`ce-badge ce-${m.platform}`}>{PLATFORM_LABEL[m.platform]}</span>
                </h5>
                <dl className="ce-kv">
                  <dt>Keeps</dt>
                  <dd>{kept.join(', ') || '—'}</dd>
                  {added.length ? (
                    <>
                      <dt>Adds</dt>
                      <dd className="ce-good">{added.join(', ')}</dd>
                    </>
                  ) : null}
                  {m.change.dropped.length ? (
                    <>
                      <dt>Coming soon</dt>
                      <dd className="ce-soon" title="Not in Insights Studio yet">
                        {m.change.dropped.join(', ')}
                      </dd>
                    </>
                  ) : null}
                </dl>
              </div>
            )
          })}
        </div>
      </>
    )
  }

  // Checklist
  return (
    <>
      <ul className="ce-check">
        {plan.checklist.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ul>
      {plan.notes.length ? (
        <details className="ce-sm ce-muted">
          <summary>Build notes ({n(plan.notes.length)})</summary>
          <ul className="ce-plan-list">
            {plan.notes.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  )
}


// ------------------------------------------------------------------ Migration Plan: review edits (1 December 2026)

/** What the plan's tabs need to edit it: who edited what, and saving or reverting an edit. */
interface EditCtx {
  marks: Record<string, EditMark>
  edits: PlanEdit[]
  busy: boolean
  save: (kind: EditKind, target: string, value: Record<string, unknown>) => Promise<void>
  revert: (kind: EditKind, target: string) => Promise<void>
}

/** "Edited by …", and a way back to the recommendation. */
function EditedNote({ ctx, kind, target }: { ctx: EditCtx; kind: EditKind; target: string }) {
  const m = ctx.marks[`${kind}:${target}`]
  if (!m) return null
  return (
    <div className="ce-edited ce-sm">
      <span title={when(m.at)}>✎ Edited by {m.by}</span>
      <button type="button" className="ce-link" disabled={ctx.busy} onClick={() => void ctx.revert(kind, target)} title="Back to the recommended plan">
        Revert changes
      </button>
    </div>
  )
}

function EditButtons({ editing, onEdit, onSave, onCancel, busy, label }: { editing: boolean; onEdit: () => void; onSave: () => void; onCancel: () => void; busy: boolean; label: string }) {
  return editing ? (
    <span className="ce-edit-btns">
      <button type="button" className="ce-icon-btn ce-save" disabled={busy} onClick={onSave} title="Save" aria-label={`Save ${label}`}>
        ✓
      </button>
      <button type="button" className="ce-icon-btn" disabled={busy} onClick={onCancel} title="Cancel" aria-label={`Cancel editing ${label}`}>
        ✕
      </button>
    </span>
  ) : (
    <button type="button" className="ce-icon-btn" disabled={busy} onClick={onEdit} title={`Edit ${label}`} aria-label={`Edit ${label}`}>
      ✎
    </button>
  )
}

/** A client's or account's name, renamed in place; the edit names what it was built as. */
function NameField({ ctx, target, name, built, what }: { ctx: EditCtx; target: string; name: string; built: string; what: string }) {
  const [draft, setDraft] = useState<string | null>(null)
  const save = async () => {
    const v = (draft ?? '').replace(/\s+/g, ' ').trim()
    if (!v || v === name) return setDraft(null)
    if (v === built) await ctx.revert('name', target)
    else await ctx.save('name', target, { name: v, label: built })
    setDraft(null)
  }
  const m = ctx.marks[`name:${target}`]
  return (
    <span className="ce-name-edit">
      {draft === null ? (
        <b className="ce-big" title={m ? `Was ${built}` : undefined}>
          {name}
        </b>
      ) : (
        <input
          className="ce-name-input"
          value={draft}
          autoFocus
          maxLength={120}
          aria-label={`New ${what}`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save()
            if (e.key === 'Escape') setDraft(null)
          }}
        />
      )}
      <EditButtons editing={draft !== null} busy={ctx.busy} label={what} onEdit={() => setDraft(name)} onSave={() => void save()} onCancel={() => setDraft(null)} />
      <EditedNote ctx={ctx} kind="name" target={target} />
    </span>
  )
}

/** The catalogue's media as the plan shows them: Linear TV, Magazines and Newspapers each one chip. */
const MEDIA_CHIPS = (() => {
  const out = new Map<string, number[]>()
  for (const m of MEDIA.filter((x) => x.active)) {
    const g = mediaGroupOf(m.name)
    ;(out.get(g) ?? out.set(g, []).get(g)!).push(m.id)
  }
  return [...out].map(([name, ids]) => ({ name, ids }))
})()

function MediaTile({ a, ctx }: { a: PlanAccount; ctx: EditCtx }) {
  const [editing, setEditing] = useState(false)
  const [ids, setIds] = useState<Set<number>>(new Set())
  const media = rollupMedia(a.coverage.media)
  function start() {
    setIds(new Set(a.coverage.media.map((m) => m.id)))
    setEditing(true)
  }
  async function save() {
    await ctx.save('media', a.key, { ids: [...ids], label: a.renamedFrom ?? a.name })
    setEditing(false)
  }
  return (
    <div className="ce-tile">
      <h5>
        <TileIcon kind="media" /> Media
        <EditButtons editing={editing} onEdit={start} onSave={() => void save()} onCancel={() => setEditing(false)} busy={ctx.busy} label="media" />
      </h5>
      {editing ? (
        <div className="ce-names">
          {MEDIA_CHIPS.map((c) => {
            const on = c.ids.every((id) => ids.has(id))
            return (
              <button
                key={c.name}
                type="button"
                className={`ce-name-chip ce-chip-toggle${on ? ' ce-chip-on' : ''}`}
                aria-pressed={on}
                onClick={() =>
                  setIds((s) => {
                    const next = new Set(s)
                    for (const id of c.ids) {
                      if (on) next.delete(id)
                      else next.add(id)
                    }
                    return next
                  })
                }
              >
                {on ? '✓ ' : '+ '}
                {c.name}
              </button>
            )
          })}
        </div>
      ) : (
        <div className="ce-names">
          {media.map((m) => (
            <span key={m.name} className={`ce-name-chip ce-m-${m.status}`} title={`${m.status === 'added' ? 'Added: new to them' : m.status === 'premium' ? 'Premium, kept: they have it today' : 'Has today, keeps'}${m.members.length > 1 ? ` (${m.members.join(', ')})` : ''}`}>
              {m.name}
            </span>
          ))}
          {a.coverage.withheld.map((w) => (
            <span key={w.name} className="ce-name-chip ce-withheld" title={w.why}>
              {w.name}
            </span>
          ))}
        </div>
      )}
      <EditedNote ctx={ctx} kind="media" target={a.key} />
    </div>
  )
}

function PackageTile({ a, ctx, keepView }: { a: PlanAccount; ctx: EditCtx; keepView: number | undefined }) {
  const [editing, setEditing] = useState(false)
  const [pk, setPk] = useState<Set<string>>(new Set())
  const [years, setYears] = useState(5)
  const [prelim, setPrelim] = useState(true)
  const [countries, setCountries] = useState<Set<CountryCode>>(new Set())
  const starting = a.packages.filter((p) => p.starting || p.kind !== 'add_on')
  const addOns = a.packages.filter((p) => p.kind === 'add_on')
  const lost = (a.contract.lookbackYears as { lost?: number }).lost
  function start() {
    setPk(new Set(a.packages.map((p) => p.key)))
    setYears(Math.min(5, Math.max(1, a.contract.lookbackYears.value)))
    setPrelim(a.contract.includePreliminary.value)
    setCountries(new Set(a.coverage.countries.map((c) => c.code)))
    setEditing(true)
  }
  async function save() {
    await ctx.save('package', a.key, { packages: [...pk], lookbackYears: years, includePreliminary: prelim, countries: [...countries], label: a.renamedFrom ?? a.name })
    setEditing(false)
  }
  const toggle = <T,>(set: Set<T>, x: T) => {
    const next = new Set(set)
    if (next.has(x)) next.delete(x)
    else next.add(x)
    return next
  }
  return (
    <div className="ce-tile">
      <h5>
        <TileIcon kind="package" /> Package
        <EditButtons editing={editing} onEdit={start} onSave={() => void save()} onCancel={() => setEditing(false)} busy={ctx.busy} label="package" />
      </h5>
      {editing ? (
        <dl className="ce-kv ce-kv-edit">
          <dt>Package</dt>
          <dd className="ce-names">
            {PACKAGES.filter((p) => p.kind === 'base').map((p) => (
              <button key={p.key} type="button" title={p.gives} aria-pressed={pk.has(p.key)} className={`ce-name-chip ce-chip-toggle${pk.has(p.key) ? ' ce-chip-on' : ''}`} onClick={() => setPk((s) => toggle(s, p.key))}>
                {pk.has(p.key) ? '✓ ' : '+ '}
                {p.name}
              </button>
            ))}
          </dd>
          <dt>Add-ons</dt>
          <dd className="ce-names">
            {PACKAGES.filter((p) => p.kind === 'add_on').map((p) => (
              <button key={p.key} type="button" title={p.gives} aria-pressed={pk.has(p.key)} className={`ce-name-chip ce-chip-toggle${pk.has(p.key) ? ' ce-chip-on' : ''}`} onClick={() => setPk((s) => toggle(s, p.key))}>
                {pk.has(p.key) ? '✓ ' : '+ '}
                {p.name}
              </button>
            ))}
          </dd>
          <dt>History</dt>
          <dd>
            <select value={years} onChange={(e) => setYears(Number(e.target.value))} aria-label="Years of history">
              {[1, 2, 3, 4, 5].map((y) => (
                <option key={y} value={y}>
                  {y} {y === 1 ? 'year' : 'years'}
                </option>
              ))}
            </select>
          </dd>
          <dt>Preliminary</dt>
          <dd>
            <select value={prelim ? 'yes' : 'no'} onChange={(e) => setPrelim(e.target.value === 'yes')} aria-label="Preliminary data">
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </dd>
          <dt>Countries</dt>
          <dd className="ce-names">
            {(Object.keys(COUNTRIES) as CountryCode[]).map((c) => (
              <button key={c} type="button" aria-pressed={countries.has(c)} className={`ce-name-chip ce-chip-toggle${countries.has(c) ? ' ce-chip-on' : ''}`} onClick={() => setCountries((s) => toggle(s, c))}>
                {countries.has(c) ? '✓ ' : '+ '}
                {COUNTRIES[c]}
              </button>
            ))}
          </dd>
        </dl>
      ) : (
        <dl className="ce-kv">
          <dt>Package</dt>
          <dd>
            {starting.map((p, i) => (
              <span key={p.key} title={p.why}>
                {i ? ', ' : ''}
                {p.name}
              </span>
            ))}
          </dd>
          {addOns.length ? (
            <>
              <dt>Add-ons</dt>
              <dd>
                {addOns.map((p, i) => (
                  <span key={p.key} title={p.why}>
                    {i ? ', ' : ''}
                    {p.name}
                  </span>
                ))}
              </dd>
            </>
          ) : null}
          <dt>History</dt>
          <dd title={a.contract.lookbackYears.why}>
            {a.contract.lookbackYears.value} years
            {lost ? (
              <span className="ce-bad-text">
                {' '}
                ({a.contract.lookbackYears.value + lost} today: {lost} lost)
              </span>
            ) : null}
          </dd>
          <dt>Preliminary</dt>
          <dd title={a.contract.includePreliminary.why}>{a.contract.includePreliminary.value ? 'Yes' : 'No'}</dd>
          <dt>Countries</dt>
          <dd>
            {a.coverage.countries.map((c, i) => (
              <span key={c.code} title={c.why}>
                {i ? ', ' : ''}
                {c.name}
              </span>
            ))}
          </dd>
          {a.coverage.limits?.length ? (
            <>
              <dt>Access</dt>
              <dd title={[a.coverage.limitsWhy ?? '', ...a.coverage.limits.map((l) => `${l.label}: ${l.items.join(', ')}${l.total > l.items.length ? ` and ${l.total - l.items.length} more` : ''}`)].filter(Boolean).join('\n')}>
                🔒 Limited to {a.coverage.limits.map((l) => `${n(l.total)} ${l.label.toLowerCase()}`).join(', ')}
              </dd>
            </>
          ) : null}
          {keepView ? (
            <>
              <dt>Workspaces</dt>
              <dd title="Their access is broader in Insights Studio than today; these workspaces keep each user on what they see now. See the Workspaces tab.">{n(keepView)} created to keep their current view</dd>
            </>
          ) : null}
        </dl>
      )}
      <EditedNote ctx={ctx} kind="package" target={a.key} />
    </div>
  )
}

/** The legacy accounts an account replaces; each can be moved to another account, or split into one of its own. */
function ReplacesTile({ a, plan, ctx }: { a: PlanAccount; plan: MigrationPlan; ctx: EditCtx }) {
  const current = ((ctx.edits.find((e) => e.kind === 'accounts' && e.target === '*')?.value as AccountsEdit | undefined)?.assign ?? {}) as Record<string, string>
  // Picked first, applied with ✓: a select changes on every arrow key, which must not move an account.
  const [pending, setPending] = useState<Record<string, string>>({})
  async function move(legacy: string) {
    const to = pending[legacy]
    if (!to) return
    await ctx.save('accounts', '*', { assign: { ...current, [legacy]: to } })
    setPending((p) => ({ ...p, [legacy]: '' }))
  }
  return (
    <div className="ce-tile">
      <h5>
        <TileIcon kind="account" /> Replaces
      </h5>
      <ul className="ce-tile-list">
        {a.from.map((f) => (
          <li key={f.key} title={`${n(f.activeUsers)} active users`}>
            <span className={`ce-badge ce-${f.platform}`}>{PLATFORM_LABEL[f.platform]}</span> {f.name}
            {plan.accounts.length > 1 || a.from.length > 1 ? (
              <select className="ce-move" value={pending[f.key] ?? ''} disabled={ctx.busy} onChange={(e) => setPending((p) => ({ ...p, [f.key]: e.target.value }))} aria-label={`Move ${f.name} to another account`} title="Combine with another account, or split into its own">
                <option value="">Move…</option>
                {plan.accounts
                  .filter((x) => x.key !== a.key)
                  .map((x) => (
                    <option key={x.key} value={x.key}>
                      Into {x.name}
                    </option>
                  ))}
                {a.from.length > 1 ? <option value="new">Split into its own account</option> : null}
              </select>
            ) : null}
            {pending[f.key] ? (
              <button type="button" className="ce-icon-btn ce-save" disabled={ctx.busy} onClick={() => void move(f.key)} title="Move it" aria-label={`Move ${f.name}`}>
                ✓
              </button>
            ) : null}
            {current[f.key] ? <span className="ce-edited-dot" title="Moved in review" /> : null}
          </li>
        ))}
      </ul>
    </div>
  )
}

function UserCreatePill({ u, ctx }: { u: PlanUser; ctx: EditCtx }) {
  const m = ctx.marks[`user:${u.key}`]
  return (
    <>
      <button type="button" className={`ce-pill ${u.create.value ? 'ce-pill-green' : ''}${m ? ' ce-pill-edited' : ''}`} title={`${u.create.why}\nClick to change.`} disabled={ctx.busy} onClick={() => void ctx.save('user', u.key, { create: !u.create.value, label: u.name })}>
        {u.create.value ? '✓ Create' : '✕ Not now'}
      </button>
      {m ? (
        <span className="ce-edited ce-sm">
          <span title={when(m.at)}>✎ {m.by}</span>
          <button type="button" className="ce-link" disabled={ctx.busy} onClick={() => void ctx.revert('user', u.key)} title="Back to the recommendation">
            Revert
          </button>
        </span>
      ) : null}
    </>
  )
}

const SET_ENTITY: Record<SetKey, string> = { advertisers: 'advertiser or brand', categories: 'category', markets: 'market', properties: 'property', competitiveProperties: 'property' }

/** A workspace: "don't migrate", items removed, Insights Studio entities added (found in Prod ClickHouse). */
function WorkspaceCard({ w, ctx, accountName, userName, reason }: { w: PlanWorkspace; ctx: EditCtx; accountName: string; userName: Map<string, string>; reason: string }) {
  const [editing, setEditing] = useState(false)
  const [removed, setRemoved] = useState<Set<string>>(new Set())
  const [added, setAdded] = useState<AddedItem[]>([])
  const [set, setSet] = useState<SetKey>('advertisers')
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<GpcHit[]>([])
  const [searchErr, setSearchErr] = useState<string | null>(null)
  const prior = ctx.edits.find((e) => e.kind === 'workspace' && e.target === w.key)?.value as WorkspaceEdit | undefined
  useEffect(() => {
    if (!editing || q.trim().length < 2) return
    const t = setTimeout(() => {
      get<{ hits: GpcHit[] }>({ op: 'gpc-search', set, q }).then(
        (r) => {
          setHits(r.hits)
          setSearchErr(null)
        },
        (e) => setSearchErr((e as Error).message),
      )
    }, 300)
    return () => clearTimeout(t)
  }, [q, set, editing])
  function start() {
    setRemoved(new Set())
    setAdded([])
    setQ('')
    setEditing(true)
  }
  // An edit is saved whole: what was saved before, plus what changed now. The label is the name the plan gave.
  const label = prior?.label ?? w.name
  async function save() {
    await ctx.save('workspace', w.key, { skip: prior?.skip, removed: [...new Set([...(prior?.removed ?? []), ...removed])], added: [...(prior?.added ?? []).filter((x) => !removed.has(`${x.entityType}:gpc:${x.id}`)), ...added], label })
    setEditing(false)
  }
  async function skip(on: boolean) {
    // Migrating it after all, with nothing else changed, is the recommendation again.
    if (!on && !prior?.removed?.length && !prior?.added?.length) await ctx.revert('workspace', w.key)
    else await ctx.save('workspace', w.key, { ...(prior ?? {}), skip: on, label })
  }
  return (
    <div className={`ce-acct${w.skip ? ' ce-skipped' : ''}`}>
      <div className="ce-acct-head" title={w.why}>
        <b className="ce-big">{w.name}</b>
        <span className={`ce-pill ce-sm${reason === '360 profile' ? '' : ' ce-pill-violet'}`} title={w.source}>
          {reason}
        </span>
        <span className="ce-pill" title={w.users.map((k) => userName.get(k) ?? k).join(', ')}>
          👤 {n(w.users.length)}
        </span>
        <span className="ce-count" />
        <button type="button" className={`btn ce-sm${w.skip ? ' btn-primary' : ''}`} disabled={ctx.busy} onClick={() => void skip(!w.skip)} title={w.skip ? 'Migrate this workspace after all' : 'Leave this workspace out of the migration'}>
          {w.skip ? '↺ Migrate after all' : "⊘ Don't migrate"}
        </button>
        {!w.skip ? <EditButtons editing={editing} onEdit={start} onSave={() => void save()} onCancel={() => setEditing(false)} busy={ctx.busy} label="workspace" /> : null}
      </div>
      {w.skip ? <div className="ce-sm ce-bad-text">Not migrated</div> : null}
      <div className="ce-sm">
        <TileIcon kind="account" /> <span className="ce-muted">Account:</span> <b>{accountName}</b>
      </div>
      <EditedNote ctx={ctx} kind="workspace" target={w.key} />
      {editing ? (
        <div className="ce-ws-add">
          <select value={set} onChange={(e) => setSet(e.target.value as SetKey)} aria-label="List to add to">
            {(Object.keys(SET_LABEL) as SetKey[]).map((k) => (
              <option key={k} value={k}>
                {SET_LABEL[k]}
              </option>
            ))}
          </select>
          <input className="ce-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Find an Insights Studio ${SET_ENTITY[set]}`} aria-label="Find an Insights Studio entity" />
          {searchErr ? <span className="ce-bad ce-sm">{searchErr}</span> : null}
          {q.trim().length >= 2 && hits.length ? (
            <div className="ce-merge-list">
              {hits.map((h) => (
                <button
                  key={`${h.entityType}:${h.id}`}
                  type="button"
                  className="ce-merge-pick"
                  onClick={() => {
                    setAdded((x) => (x.some((y) => y.id === h.id && y.set === set) ? x : [...x, { set, entityType: h.entityType, id: h.id, name: h.name, detail: h.detail }]))
                    setQ('')
                  }}
                >
                  <b>{h.name}</b> <span className="ce-muted">{h.detail}</span> <span className="ce-muted ce-sm">#{h.id}</span>
                </button>
              ))}
            </div>
          ) : null}
          {added.length ? (
            <div className="ce-names">
              {added.map((x) => (
                <span key={`${x.set}:${x.id}`} className="ce-name-chip ce-m-added">
                  + {x.name}{' '}
                  <button type="button" className="ce-x" onClick={() => setAdded((y) => y.filter((z) => z !== x))} aria-label={`Do not add ${x.name}`}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="ce-tiles">
        {w.sets.map((s) => {
          const shown = editing ? s.items : s.items.slice(0, 15)
          const rest = s.items.length + s.more - shown.length
          const matched = s.items.filter((i) => i.gpc).length
          return (
            <div key={s.set} className="ce-tile">
              <h5 title={`${n(matched)} of ${n(s.items.length)} matched to Insights Studio${s.items.some((i) => i.gpc?.guess) ? `; ${n(s.items.filter((i) => i.gpc?.guess).length)} as a best guess (?)` : ''}`}>
                <TileIcon kind={s.set === 'categories' ? 'category' : s.set === 'markets' ? 'market' : s.set === 'advertisers' ? 'advertiser' : 'property'} /> {SET_LABEL[s.set]} <span className="ce-muted">{n(s.items.length + s.more)}</span>
              </h5>
              <ul className={`ce-tile-list${editing ? ' ce-tile-scroll' : ''}`}>
                {shown.map((i) => {
                  const k = itemKey(i)
                  const gone = removed.has(k)
                  return (
                    <li key={k} className={[i.gpc ? '' : 'ce-muted', gone ? 'ce-struck' : '', i.added ? 'ce-good' : ''].filter(Boolean).join(' ') || undefined} title={`${ENTITY_TYPE[i.entityType] ?? i.entityType} · ${i.legacy.platform === 'edit' ? i.legacy.list : `from ${PLATFORM_LABEL[i.legacy.platform]} ${i.legacy.list}`}${i.gpc ? ` · Insights Studio: ${i.gpc.name} #${i.gpc.id} · ${i.gpc.how}` : ' · not matched to Insights Studio yet'}`}>
                      {i.added ? '+ ' : ''}
                      {i.gpc?.name ?? i.name}
                      {i.gpc?.guess ? ' ?' : ''}
                      {editing ? (
                        <button type="button" className="ce-x" onClick={() => setRemoved((r) => toggleSet(r, k))} aria-label={gone ? `Keep ${i.name}` : `Remove ${i.name}`} title={gone ? 'Keep' : 'Remove'}>
                          {gone ? '↺' : '×'}
                        </button>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
              {rest > 0 ? <div className="ce-muted ce-sm">and {n(rest)} more</div> : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const toggleSet = <T,>(set: Set<T>, x: T) => {
  const next = new Set(set)
  if (next.has(x)) next.delete(x)
  else next.add(x)
  return next
}

// ------------------------------------------------------------------ Migration Plan: review and approval (1 December 2026)

type Section = 'setup' | 'preconfig'
const SECTION_LABEL: Record<Section, string> = { setup: 'Client Setup', preconfig: 'Pre-configuration' }
const SECTION_TEXT: Record<Section, string> = { setup: 'Setup', preconfig: 'Pre-configuration' }

interface ReviewView {
  section: Section
  status: string
  by: string
  at: string
  detail?: Record<string, unknown>
}

/** Are you sure: a warning, with the reviewer's name, the section and the client. */
function ApproveConfirm({ section, client, me, onYes, onClose }: { section: Section; client: string; me: string | null; onYes: () => void; onClose: () => void }) {
  return (
    <Modal title="Reviewed & Approved" onClose={onClose}>
      <div className="ce-pop ce-confirm">
        <div className="ce-warn-big" aria-hidden="true">
          ⚠
        </div>
        <p className="ce-confirm-text">
          <b>{me ?? 'You'}</b>, please confirm you have reviewed the <b>{SECTION_TEXT[section]}</b> for <b>{client}</b>, and are ready for their Insights Studio configuration to be built.
        </p>
        <div className="ce-confirm-btns">
          <button type="button" className="btn btn-primary" onClick={onYes} autoFocus>
            YES
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  )
}

function ComingSoonPopup({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Pre-configuration" onClose={onClose}>
      <div className="ce-pop ce-confirm">
        <div className="ce-construction" aria-hidden="true">
          🚧
        </div>
        <p className="ce-confirm-text">
          <b>Pre-configuration Migration Capabilities Coming Soon</b>
        </p>
        <p className="ce-muted ce-sm">Your approval is recorded. Saved views, alerts and reports will be created here once Insights Studio can take them.</p>
        <div className="ce-confirm-btns">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            OK
          </button>
        </div>
      </div>
    </Modal>
  )
}

interface StepState {
  label: string
  status: 'waiting' | 'running' | 'done' | 'failed'
  pct: number
  message: string | null
  parts: Array<{ label: string; count: number | null; done: boolean }>
  simulated?: boolean
  notes?: string[]
}

/**
 * Building the client in Insights Studio after Client Setup is approved: three bars, one after another, each only if
 * the one before did not fail. The steps are simulated server-side until they are implemented (setup-steps.ts).
 */
function SetupProgress({ clientId, steps, onClose }: { clientId: string; steps: Array<{ key: string; label: string }>; onClose: () => void }) {
  const [state, setState] = useState<StepState[]>(steps.map((s) => ({ label: s.label, status: 'waiting', pct: 0, message: null, parts: [] })))
  const [finished, setFinished] = useState(false)
  const ran = useRef(false)
  useEffect(() => {
    if (ran.current) return
    ran.current = true
    const patch = (i: number, p: Partial<StepState>) => setState((s) => s.map((x, j) => (j === i ? { ...x, ...p } : x)))
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    void (async () => {
      for (let i = 0; i < steps.length; i++) {
        patch(i, { status: 'running', pct: 5 })
        let r: { ok: boolean; simulated?: boolean; message: string; notes?: string[]; parts: Array<{ label: string; count: number | null }> }
        try {
          r = await post({ op: 'setup-step', client: clientId, step: steps[i]!.key })
        } catch (e) {
          patch(i, { status: 'failed', message: (e as Error).message })
          setFinished(true)
          return
        }
        if (!r.ok) {
          patch(i, { status: 'failed', message: r.message })
          setFinished(true)
          return
        }
        const parts = r.parts.map((p) => ({ ...p, done: false }))
        patch(i, { parts, message: r.message, simulated: r.simulated !== false, notes: r.notes ?? [] })
        // Simulated: each part fills its share of the bar.
        for (let k = 0; k < parts.length; k++) {
          for (let t = 1; t <= 10; t++) {
            await wait(90)
            patch(i, { pct: Math.round(5 + (95 * (k + t / 10)) / parts.length) })
          }
          parts[k]!.done = true
          patch(i, { parts: [...parts] })
        }
        patch(i, { status: 'done', pct: 100 })
      }
      setFinished(true)
    })()
  }, [clientId, steps])
  return (
    <Modal title="Building in Insights Studio" onClose={onClose}>
      <div className="ce-pop ce-steps">
        {state.map((s, i) => (
          <div key={i} className={`ce-step ce-step-${s.status}`}>
            <div className="ce-step-head">
              <b>{s.label}</b>
              <span className="ce-muted ce-sm">{s.status === 'done' ? '✓ Done' : s.status === 'failed' ? '✕ Failed' : s.status === 'running' ? `${s.pct}%` : 'Waiting'}</span>
            </div>
            <div className="ce-bar" role="progressbar" aria-valuenow={s.pct} aria-valuemin={0} aria-valuemax={100} aria-label={s.label}>
              <div style={{ width: `${s.pct}%` }} />
            </div>
            {s.parts.length > 1 ? (
              <ul className="ce-step-parts ce-sm">
                {s.parts.map((p) => (
                  <li key={p.label} className={p.done ? 'ce-good' : 'ce-muted'}>
                    {p.done ? '✓' : '○'} {p.label}
                    {p.count != null ? ` (${n(p.count)})` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
            {s.message ? <div className={`ce-sm ${s.status === 'failed' ? 'ce-bad' : s.simulated === false ? 'ce-good' : 'ce-soon'}`}>{s.status === 'failed' || s.simulated === false ? s.message : `🚧 ${s.message}`}</div> : null}
            {s.notes?.length ? (
              <ul className="ce-sm ce-muted ce-step-notes">
                {s.notes.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ))}
        <div className="ce-confirm-btns">
          <button type="button" className="btn btn-primary" disabled={!finished} onClick={onClose}>
            {finished ? 'Close' : 'Working…'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

interface EntRun {
  id: number
  env: string
  status: string
  at: string
  byName: string | null
  by: string | null
  error: string | null
  rolledBackAt: string | null
  rolledBackBy: string | null
  summary: {
    organization?: { id: number; name: string; reused: boolean }
    accounts?: Array<{ id: number; name: string; packages: string[]; users: number; categories?: number; markets?: number; properties?: number; limited: boolean }>
    users?: { created: number; reused: number; skipped: Array<{ email: string; why: string }> }
    notes?: string[]
    records?: number
    rollback?: { removed: number; kept: string[] }
  }
}

/**
 * What this client has in the entitlement database (entitlement-writer.ts): each run, what it made, and, for admins,
 * Roll back, which removes every record it created. A migration is one-time: never updated, only undone.
 */
function EntRuns({ clientId, admin, tick, onChange }: { clientId: string; admin: boolean; tick: number; onChange: () => void }) {
  const [data, setData] = useState<{ target: string | null; runs: EntRun[] } | null>(null)
  const [busy, setBusy] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    get<{ target: string | null; runs: EntRun[] }>({ op: 'ent-runs', client: clientId }).then(setData, (e) => setError((e as Error).message))
  }, [clientId, tick])
  const runs = (data?.runs ?? []).filter((r) => r.status !== 'creating')
  if (!runs.length && !error) return null
  async function rollback(r: EntRun) {
    if (!window.confirm(`Remove everything this migration created in the ${r.env} entitlement database (${r.summary.records ?? 0} records)? Organizations and users that were already there stay.`)) return
    setBusy(r.id)
    setError(null)
    try {
      await post({ op: 'ent-rollback', run: r.id })
      onChange()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="ce-box ce-sm ce-ent-runs">
      {error ? <p className="mr-said mr-bad">{error}</p> : null}
      {runs.map((r) => (
        <div key={r.id} className="ce-ent-run">
          <div>
            <b>Entitlement database ({r.env})</b>{' '}
            <span className={r.status === 'created' ? 'ce-good' : r.status === 'failed' ? 'ce-bad' : 'ce-muted'}>
              {r.status === 'created' ? '✓ Created' : r.status === 'failed' ? '✕ Failed' : '↺ Rolled back'}
            </span>{' '}
            <span className="ce-muted">
              {when(r.at)} by {r.byName || r.by || 'someone'}
              {r.rolledBackAt ? ` · rolled back ${when(r.rolledBackAt)} by ${r.rolledBackBy ?? 'someone'}` : ''}
            </span>
            {admin && r.status === 'created' ? (
              <button type="button" className="btn ce-sm" disabled={busy !== null} onClick={() => void rollback(r)}>
                {busy === r.id ? 'Rolling back…' : 'Roll back'}
              </button>
            ) : null}
          </div>
          {r.status === 'failed' && r.error ? <div className="ce-bad">{r.error}</div> : null}
          {r.summary.organization ? (
            <div>
              Organization #{r.summary.organization.id} {r.summary.organization.name}
              {r.summary.organization.reused ? ' (already there)' : ''} ·{' '}
              {(r.summary.accounts ?? []).map((a) => `#${a.id} ${a.name}: ${a.packages.join(', ')}, ${a.users} users${a.categories ? `, ${a.categories} GPC categories` : ''}${a.markets ? `, ${a.markets} markets` : ''}${a.properties ? `, ${a.properties} properties` : ''}${a.limited ? ', other limits not written' : ''}`).join(' · ')}
              {r.summary.users ? ` · users ${r.summary.users.created} new, ${r.summary.users.reused} already there${r.summary.users.skipped.length ? `, ${r.summary.users.skipped.length} skipped` : ''}` : ''}
            </div>
          ) : null}
          {r.summary.rollback ? <div className="ce-muted">Removed {n(r.summary.rollback.removed)} rows{r.summary.rollback.kept.length ? `; kept: ${r.summary.rollback.kept.join(' ')}` : ''}</div> : null}
        </div>
      ))}
    </div>
  )
}

/** The client's Salesforce accounts, on the plan's Summary. */
function SalesforceTile({ list: matched, sf }: { list: SfAccount[]; sf: SfMatch | null }) {
  const list = sf?.account && !matched.some((a) => a.sfdcId === sf.account!.sfdcId) ? [sf.account, ...matched] : matched
  if (!list.length) return null
  return (
    <div className="ce-tile">
      <h5>
        <TileIcon kind="account" /> Salesforce <span className="ce-muted ce-sm">{list[0]!.source === 'sandbox' ? 'sandbox' : ''}</span>
      </h5>
      <table className="dtable ce-sf-table">
        <thead>
          <tr>
            <th>Account</th>
            <th>Account team</th>
            <th>Contract end</th>
            <th>Segment</th>
            <th>Line of business</th>
            <th className="ce-num">ARR</th>
          </tr>
        </thead>
        <tbody>
          {list.slice(0, 20).map((a) => (
            <tr key={a.sfdcId} title={a.how ? `Matched: ${a.how}` : undefined}>
              <td>
                <b>{a.name}</b>
                {sf?.account?.sfdcId === a.sfdcId ? <span className="ce-badge ce-360"> client&apos;s</span> : null}
                <div>
                  <code className="ce-sm">{a.sfdcId}</code>
                  {a.tier ? <span className="ce-muted ce-sm"> · {a.tier}</span> : null}
                </div>
              </td>
              <td className="ce-sm">
                <SfTeam account={a} />
              </td>
              <td>{a.contractEnd ?? '—'}</td>
              <td>{a.segment ?? '—'}</td>
              <td>{a.lineOfBusiness ?? '—'}</td>
              <td className="ce-num">{a.arr ? money(a.arr) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.length > 20 ? <div className="ce-muted ce-sm">and {n(list.length - 20)} more</div> : null}
    </div>
  )
}

/** Reports by phase. */
function PhaseCounts({ reports }: { reports: NonNullable<MigrationPlan['reports']> }) {
  const by = new Map<string, number>()
  for (const r of reports) {
    const k = r.phase ? `Phase ${r.phase}` : 'Not phased'
    by.set(k, (by.get(k) ?? 0) + 1)
  }
  if (by.size === 1 && by.has('Not phased')) return <p className="ce-muted ce-sm">Rebuild the plan to see each report&apos;s phase.</p>
  // Every phase gets a tile, with what it brings and when, even when none of this client's reports are in it.
  const tiles: Array<[string, number, Phase | null]> = ([1, 2, 3, 4] as Phase[]).map((p) => [`Phase ${p}`, by.get(`Phase ${p}`) ?? 0, p])
  if (by.has('Not phased')) tiles.push(['Not phased', by.get('Not phased')!, null])
  return (
    <div className="ce-plan-stats ce-phase-tiles">
      {tiles.map(([k, v, p]) => (
        <div key={k} className={p === 1 ? 'ce-tile-green' : p ? 'ce-tile-blue' : ''}>
          <b>{n(v)}</b>
          <span className="ce-phase-head">
            {k}
            {p && <em>{PHASE_INFO[p].when}</em>}
          </span>
          {p && <small>{PHASE_INFO[p].summary}</small>}
        </div>
      ))}
    </div>
  )
}

function PhaseBadge({ r }: { r: NonNullable<MigrationPlan['reports']>[number] }) {
  if (!r.phase) return <span className="ce-muted">—</span>
  const why = r.phaseWhy
  const tip = [why?.because.length ? `Set by: ${why.because.join(', ')}` : 'Every field it uses is in phase 1', why?.unknown.length ? `Not on the sheet (check): ${why.unknown.join(', ')}` : '', why?.laterMedia.length ? `Media arriving later: ${why.laterMedia.join(', ')}` : ''].filter(Boolean).join('\n')
  return (
    <span className={`ce-pill ce-sm ce-phase-${r.phase}`} title={tip}>
      Phase {r.phase}
      {why?.unknown.length ? ' ?' : ''}
    </span>
  )
}

/** What the media chips' colours mean. Each kind shows only where the list has it. */
function MediaKey({ premium, withheld, lost }: { premium?: boolean; withheld?: boolean; lost?: boolean }) {
  return (
    <div className="ce-key ce-sm ce-muted" aria-label="Key">
      <span className="ce-name-chip">Has today, keeps</span>
      {premium ? <span className="ce-name-chip ce-m-premium">Premium, has today, keeps</span> : null}
      <span className="ce-name-chip ce-m-added">Added</span>
      {lost ? <span className="ce-name-chip ce-out">Loses</span> : null}
      {withheld ? <span className="ce-name-chip ce-withheld">Premium, not included</span> : null}
    </div>
  )
}

/** What a Migration Plan covers: a client, or one account of a holding company. */
interface PlanSubject {
  id: string
  name: string
  account: string | null
}

function MigrationPlanPopup({ subject: client, onClose, onRenamed }: { subject: PlanSubject; onClose: () => void; onRenamed?: () => void }) {
  const [view, setView] = useState<PlanResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<PlanTab>('Summary')
  const [tick, setTick] = useState(0)
  const [saving, setSaving] = useState(false)
  const [approving, setApproving] = useState<Section | null>(null)
  const [after, setAfter] = useState<{ kind: 'soon' } | { kind: 'setup'; steps: Array<{ key: string; label: string }> } | null>(null)
  const asked = useRef(false)
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout> | null = null
    get<PlanResponse>({ op: 'plan', client: client.id }).then(
      async (r) => {
        if (!live) return
        setView(r)
        // No plan yet, or a light one: ask for it in full, once. A failed one only on request: it may have stopped the server.
        if (!asked.current && (r.status === 'none' || (r.status === 'ready' && r.depth === 'light'))) {
          asked.current = true
          try {
            await post({ op: 'plan', client: client.id })
          } catch (e) {
            setError((e as Error).message)
          }
          timer = setTimeout(() => setTick((t) => t + 1), 1500)
          return
        }
        if (r.status === 'queued' || r.status === 'building') timer = setTimeout(() => setTick((t) => t + 1), 3000)
      },
      (e) => live && setError((e as Error).message),
    )
    return () => {
      live = false
      if (timer) clearTimeout(timer)
    }
  }, [client.id, tick])

  async function rebuild() {
    try {
      await post({ op: 'plan', client: client.id })
      setTick((t) => t + 1)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function refreshAll() {
    if (!window.confirm('Rebuild every Migration Plan in the background? Plans stay readable until each is rebuilt.')) return
    try {
      await post({ op: 'plans-refresh' })
      setTick((t) => t + 1)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const plan = view?.plan ?? null
  const working = view?.status === 'queued' || view?.status === 'building' || view?.status === 'none'
  const created = (plan?.users ?? []).filter((u) => u.create.value)

  // Review edits: saved one at a time, then the plan is read again with them applied.
  async function edit(op: 'plan-edit' | 'plan-revert', kind: EditKind, target: string, value?: Record<string, unknown>) {
    setSaving(true)
    setError(null)
    try {
      await post({ op, client: client.id, kind, target, value })
      const r = await get<PlanResponse>({ op: 'plan', client: client.id })
      setView(r)
      if (kind === 'name' && target === CLIENT_TARGET) onRenamed?.()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  const ctx: EditCtx = {
    marks: view?.marks ?? {},
    edits: view?.edits ?? [],
    busy: saving,
    save: (kind, target, value) => edit('plan-edit', kind, target, value),
    revert: (kind, target) => edit('plan-revert', kind, target),
  }
  const reviewOf = (sec: Section) => view?.reviews?.find((r) => r.section === sec) ?? null
  const [sfShared, setSfShared] = useState<{ sfdcId: string; name: string } | null>(null)
  async function reloadView() {
    try {
      setView(await get<PlanResponse>({ op: 'plan', client: client.id }))
      onRenamed?.()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  // Approving needs a real Salesforce account (Scott, 2 December 2026).
  const sfBlock = !view?.sf?.account
    ? 'Approval is blocked: this client is not matched to a Salesforce account yet. Set its Salesforce account above.'
    : !view.sf.real
      ? `Approval is blocked: ${view.sf.account.name} is not a production Salesforce account. Set the real Salesforce account above.`
      : null
  async function approve(sec: Section) {
    setApproving(null)
    try {
      const r = (await post({ op: 'plan-review', client: client.id, section: sec })) as { steps: Array<{ key: string; label: string }> }
      setAfter(sec === 'preconfig' ? { kind: 'soon' } : { kind: 'setup', steps: r.steps })
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const editCount = (tabs: readonly string[]) => {
    const kinds = new Set<string>(tabs.includes('Accounts') ? ['media', 'package', 'accounts', 'user', 'workspace', 'name'] : [])
    return Object.keys(view?.marks ?? {}).filter((k) => kinds.has(k.split(':')[0]!)).length
  }

  return (
    <Modal title={`Migration Plan: ${plan?.client ?? client.name}`} onClose={onClose}>
      <div className="ce-pop ce-plan">
        <div className="ce-controls">
          {plan ? (
            <span className={`ce-verdict ${VERDICT[plan.review.verdict].cls}`}>{VERDICT[plan.review.verdict].label}</span>
          ) : null}
          <span className="ce-muted ce-sm">
            {working
              ? view?.status === 'building'
                ? `Building: ${view.step ?? 'starting'}…`
                : `Queued${view?.ahead ? ` (${n(view.ahead)} ahead)` : ''}…`
              : view?.status === 'failed'
                ? 'The last build failed.'
                : view?.builtAt
                  ? `Built ${when(view.builtAt)}${view.depth === 'light' ? ' · light' : ''}`
                  : ''}
          </span>
          <span className="ce-count" />
          <button type="button" className="btn ce-sm" disabled={!plan} onClick={() => openDeck(client.account ? { kind: 'account', key: client.account } : { kind: 'client', clientId: client.id }, client.name)} title="The Impact Deck, leading with the advertisers this plan found">
            Impact Deck ↓
          </button>
          <a className={`btn btn-primary ce-sm${plan ? '' : ' ce-disabled'}`} href={plan ? `/client-evaluation/api?op=plan-doc&client=${encodeURIComponent(client.id)}` : undefined} download aria-disabled={!plan} title="The plan as a Word document">
            Migration Plan ↓
          </a>
          {view?.admin || view?.status === 'failed' ? (
            <button type="button" className="btn ce-sm" disabled={working} onClick={() => void rebuild()} title={view?.status === 'failed' ? 'Build this plan again' : "Admins: rebuild this client's plan now"}>
              {view?.status === 'failed' ? 'Try again' : 'Rebuild'}
            </button>
          ) : null}
        </div>
        {view?.sf ? (
          <div className="ce-sf-bar">
            <span className="ce-sf-tag">Salesforce</span>
            <SfCell clientId={client.id} sf={view.sf} onChanged={() => void reloadView()} onShared={(a) => setSfShared({ sfdcId: a.sfdcId, name: a.name })} wide />
          </div>
        ) : null}
        {view?.admin && view.planner ? (
          <div className="ce-planner ce-sm ce-muted">
            Planner {view.planner.running ? 'running' : 'stopped'}: {n(view.planner.ready)} of {n(view.planner.total)} plans built ({n(view.planner.full)} full) · {n(view.planner.queued)} queued
            {view.planner.failed ? ` · ${n(view.planner.failed)} failed` : ''}
            {view.planner.building ? ` · now: ${view.planner.building}` : ''}
            <button type="button" className="ce-link" onClick={() => void refreshAll()}>
              Refresh all plans
            </button>
          </div>
        ) : null}
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        {view?.status === 'failed' && view.error ? <p className="mr-said mr-bad">{view.error}</p> : null}
        {!plan ? (
          <p className="ce-muted">{!view && !error ? 'Loading the plan…' : working ? 'Building the plan: a minute or two. You can close this and come back.' : 'No plan yet.'}</p>
        ) : (
          <>
            {view?.stale?.length ? (
              <div className="ce-box ce-box-amber ce-sm" title={view.stale.map((x) => `${x.kind}: ${x.label} (by ${x.by})`).join('\n')}>
                ⚠ {n(view.stale.length)} review {view.stale.length === 1 ? 'edit no longer fits' : 'edits no longer fit'} the rebuilt plan and {view.stale.length === 1 ? 'is' : 'are'} not applied: {view.stale.map((x) => x.label).slice(0, 4).join(', ')}
              </div>
            ) : null}
            <div className="ce-sections">
              {(['setup', 'preconfig'] as const).map((sec) => {
                const tabs = sec === 'setup' ? SETUP_TABS : PRECONFIG_TABS
                const rv = reviewOf(sec)
                const edits = editCount(tabs)
                return (
                  <div key={sec} className={`ce-section ce-section-${sec}`}>
                    <div className="ce-section-head">
                      <span className="ce-section-title">{SECTION_LABEL[sec]}</span>
                      {edits ? <span className="ce-muted ce-sm">✎ {n(edits)} edited</span> : null}
                      <span className="ce-count" />
                      {rv ? (
                        <span className="ce-approved ce-sm" title={when(rv.at)}>
                          ✓ {rv.status === 'built' ? (rv.detail?.simulated === false ? 'Built' : 'Built (simulated)') : 'Approved'} by {rv.by}
                        </span>
                      ) : null}
                      <span title={sfBlock ?? `Confirm the ${SECTION_LABEL[sec]} is reviewed and ready to build`}>
                        <button type="button" className="btn btn-primary ce-sm" disabled={!!sfBlock} onClick={() => setApproving(sec)} aria-label={sfBlock ? `Reviewed and Approved: ${sfBlock}` : undefined}>
                          {sfBlock ? '🔒 ' : ''}Reviewed &amp; Approved
                        </button>
                      </span>
                    </div>
                    <div className="ce-seg" role="tablist" aria-label={SECTION_LABEL[sec]}>
                      {tabs.map((t) => (
                        <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'ce-on' : undefined} onClick={() => setTab(t)}>
                          {t}
                          {t === 'Users' ? <span className="ce-muted"> {n(created.length)}</span> : null}
                          {t === 'Workspaces' ? <span className="ce-muted"> {n(plan.workspaces.filter((w) => !w.skip).length)}</span> : null}
                          {t === 'Saved views' ? <span className="ce-muted"> {n(plan.savedViews?.length ?? 0)}</span> : null}
                          {t === 'Reports' ? <span className="ce-muted"> {n(plan.reports?.length ?? 0)}</span> : null}
                          {t === 'Accounts' ? <span className="ce-muted"> {n(plan.accounts.length)}</span> : null}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
            <EntRuns clientId={client.id} admin={!!view?.admin} tick={tick} onChange={() => setTick((t) => t + 1)} />
            <div className="ce-scroll ce-plan-body">
              <PlanBody plan={plan} tab={tab} ctx={ctx} salesforce={view?.salesforce ?? []} sf={view?.sf ?? null} />
            </div>
          </>
        )}
        {sfShared ? <SfSharedPopup sfdcId={sfShared.sfdcId} name={sfShared.name} onClose={() => setSfShared(null)} /> : null}
        {approving ? <ApproveConfirm section={approving} client={client.name} me={view?.me ?? null} onYes={() => void approve(approving)} onClose={() => setApproving(null)} /> : null}
        {after?.kind === 'soon' ? (
          <ComingSoonPopup
            onClose={() => {
              setAfter(null)
              setTick((t) => t + 1)
            }}
          />
        ) : null}
        {after?.kind === 'setup' ? (
          <SetupProgress
            clientId={client.id}
            steps={after.steps}
            onClose={() => {
              setAfter(null)
              setTick((t) => t + 1)
            }}
          />
        ) : null}
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ No Recent Logins

interface InactiveData {
  since: string
  loginFrom: Record<Platform, string | null>
  accounts: InactiveAccount[]
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
const QUIET = [
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
  { label: '6 months', days: 182 },
  { label: '1 year', days: 365 },
  { label: '2 years', days: 730 },
]
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
/** Kept while an account popup is open over this one, so coming back keeps the choices. */
const inactiveChoice = { since: '', platform: 'all', internal: false, noCanada: true }
const SHOW_MAX = 500

/** Active accounts with no login since a day (Scott, 23 November 2026). From the snapshot. */
function InactivePopup({ onClose, onAccount }: { onClose: () => void; onAccount: (key: string) => void }) {
  const [since, setSince] = useState(inactiveChoice.since || daysAgo(182))
  const [platform, setPlatform] = useState(inactiveChoice.platform)
  const [internal, setInternal] = useState(inactiveChoice.internal)
  const [noCanada, setNoCanada] = useState(inactiveChoice.noCanada)
  const [data, setData] = useState<InactiveData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  Object.assign(inactiveChoice, { since, platform, internal, noCanada })
  const choose = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d === since) return
    setBusy(true)
    setError(null)
    setSince(d)
  }
  useEffect(() => {
    let live = true
    get<InactiveData>({ op: 'inactive', since }).then(
      (r) => {
        if (!live) return
        setData(r)
        setBusy(false)
      },
      (e) => {
        if (!live) return
        setError((e as Error).message)
        setBusy(false)
      },
    )
    return () => {
      live = false
    }
  }, [since])
  const shown = (data?.accounts ?? []).filter((a) => (internal || !a.internal) && (!noCanada || !a.canada) && (platform === 'all' || a.platform === platform))
  const users = shown.reduce((s, a) => s + a.activeUsers, 0)
  const never = shown.filter((a) => !a.lastLogin).length
  // Platforms whose login record starts after the chosen day: "none on record" there is not "never".
  const short = PLATFORMS.filter((p) => (platform === 'all' || p === platform) && data?.loginFrom[p] && data.loginFrom[p]! > since)
  function exportCsv() {
    const head = ['Platform', 'Account', 'Account code', 'Client', 'Active users', 'Users', 'Reports', 'Last login', 'Created']
    const lines = [head.join(',')]
    for (const a of shown) lines.push([PLATFORM_LABEL[a.platform], a.name, a.accountId, a.client, String(a.activeUsers), String(a.users), String(a.reports), a.lastLogin ?? 'None on record', a.created].map(csvField).join(','))
    const blob = new Blob(['﻿' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `No logins since ${since}${platform === 'all' ? '' : ` - ${PLATFORM_LABEL[platform as Platform]}`}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const preset = QUIET.find((x) => daysAgo(x.days) === since)
  return (
    <Modal title="No Recent Logins" onClose={onClose}>
      <div className="ce-pop">
        <div className="ce-controls">
          <label className="ce-tick">
            No login in
            <select id="ce-in-preset" value={preset ? String(preset.days) : ''} onChange={(e) => e.target.value && choose(daysAgo(Number(e.target.value)))}>
              {QUIET.map((x) => (
                <option key={x.days} value={x.days}>
                  the last {x.label}
                </option>
              ))}
              {!preset ? <option value="">since {dayLabel(since)}</option> : null}
            </select>
          </label>
          <label className="ce-tick">
            or since
            <input id="ce-in-since" type="date" value={since} max={daysAgo(0)} onChange={(e) => choose(e.target.value)} />
          </label>
          <select id="ce-in-platform" value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="Platform">
            <option value="all">All platforms</option>
            {PLATFORMS.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_LABEL[p]}
              </option>
            ))}
          </select>
          <label className="ce-tick">
            <input id="ce-in-internal" type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Show internal
          </label>
          <label className="ce-tick">
            <input id="ce-in-no-canada" type="checkbox" checked={noCanada} onChange={(e) => setNoCanada(e.target.checked)} /> Exclude Canada
          </label>
          <span className="ce-count">{busy ? 'Loading…' : `${n(shown.length)} accounts · ${n(users)} active users · ${n(never)} with no login on record`}</span>
          <button type="button" className="btn btn-primary ce-sm" disabled={busy || !shown.length} onClick={exportCsv}>
            Export
          </button>
        </div>
        <p className="ce-muted ce-sm">
          Active accounts where nobody has logged in since {dayLabel(since)}, from the last refresh.
          {short.map((p) => ` ${PLATFORM_LABEL[p]} logins are on record from ${dayLabel(data!.loginFrom[p]!)} only.`).join('')}
        </p>
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        <div className="ce-table ce-scroll">
          <table className="dtable">
            <thead>
              <tr>
                <th>Account</th>
                <th>Platform</th>
                <th>Active users</th>
                <th>Reports</th>
                <th>Last login</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, SHOW_MAX).map((a) => (
                <tr key={`${a.platform}:${a.accountId}`}>
                  <td>
                    <button type="button" className="ce-name" onClick={() => onAccount(memberKey(a.platform, a.accountId))}>
                      <b>{a.name}</b>
                    </button>
                    <div className="ce-sub">
                      {a.accountId}
                      {a.client && a.client !== a.name ? ` · ${a.client}` : ''}
                      {a.internal ? ' · internal' : ''}
                    </div>
                  </td>
                  <td>{PLATFORM_LABEL[a.platform]}</td>
                  <td>{n(a.activeUsers)}</td>
                  <td>{n(a.reports)}</td>
                  <td className="ce-date">{a.lastLogin ?? <span className="ce-muted">None on record</span>}</td>
                  <td className="ce-date">{a.created ?? ''}</td>
                </tr>
              ))}
              {shown.length > SHOW_MAX ? (
                <tr>
                  <td colSpan={6} className="ce-muted">
                    Showing {n(SHOW_MAX)} of {n(shown.length)}. Export has them all.
                  </td>
                </tr>
              ) : null}
              {!busy && !shown.length && !error ? (
                <tr>
                  <td colSpan={6} className="ce-muted">
                    Every active account has a login since then.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ 360 reporting profiles

function ProfilesPopup({ usrId, who, onClose }: { usrId: number; who: string; onClose: () => void }) {
  const [list, setList] = useState<ProfileSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<number | null>(null)
  useEffect(() => {
    get<{ profiles: ProfileSummary[] }>({ op: 'profiles', user: String(usrId) }).then(
      (r) => {
        setList(r.profiles)
        if (r.profiles.length === 1) setOpen(r.profiles[0]!.id)
      },
      (e) => setError((e as Error).message),
    )
  }, [usrId])
  return (
    <Modal title={`${who}'s 360 reporting profiles`} onClose={onClose}>
      <div className="ce-pop">
        <span className="ce-count">{list ? `${n(list.length)} profile${list.length === 1 ? '' : 's'}, read live from 360` : 'Reading 360…'}</span>
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        <div className="ce-filters">
          {(list ?? []).map((p) => (
            <div key={p.id} className="ce-report">
              <div>
                <button type="button" className="ce-link" onClick={() => setOpen(open === p.id ? null : p.id)}>
                  {open === p.id ? '▾' : '▸'} {p.name}
                </button>{' '}
                {p.isDefault ? <span className="ce-name-chip">Default</span> : null}{' '}
                <span className="ce-muted">
                  last used {p.lastUsed ?? '—'}
                  {p.lists.length ? ` · ${p.lists.map((l) => `${l.list} ${n(l.count)}`).join(' · ')}` : ''}
                </span>
              </div>
              {open === p.id ? (
                <dl className="ce-dl">
                  {p.description ? (
                    <>
                      <dt>About</dt>
                      <dd>{p.description}</dd>
                    </>
                  ) : null}
                  {p.lists.map((l) => (
                    <Fragment key={`${l.list}|${l.type}`}>
                      <dt>
                        {l.list}
                        <div className="ce-muted">{l.type}</div>
                      </dt>
                      <dd>
                        <Names items={l.names} total={l.count} />
                      </dd>
                    </Fragment>
                  ))}
                  <dt>Media</dt>
                  <dd>
                    {p.media === null ? (
                      'All media'
                    ) : p.media.length ? (
                      <div className="ce-filters">
                        {p.media.map((g) => (
                          <div key={g.type}>
                            <b>{g.type}</b> <MediaChips media={g.media} />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span className="ce-muted">Not set</span>
                    )}
                  </dd>
                  <dt>Measures</dt>
                  <dd>{p.measures.length ? <MediaChips media={p.measures} /> : <span className="ce-muted">Not set</span>}</dd>
                  <dt>Markets</dt>
                  <dd>{p.markets === null ? 'All markets' : p.markets.length ? <Names items={p.markets} /> : <span className="ce-muted">Not set</span>}</dd>
                  <dt>Demographics</dt>
                  <dd>
                    {p.demographics.length ? p.demographics.join(', ') : '—'}
                    {p.demographicMarket ? <span className="ce-muted"> · {p.demographicMarket} market</span> : null}
                  </dd>
                  {p.rating ? (
                    <>
                      <dt>Ratings</dt>
                      <dd>{p.rating}</dd>
                    </>
                  ) : null}
                  <dt>Layout</dt>
                  <dd className="ce-muted">{p.options.join(' · ') || '—'}</dd>
                </dl>
              ) : null}
            </div>
          ))}
        </div>
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ 360 reports

function ReportsPopup({ usrId, who, onClose, onReport }: { usrId: number; who: string; onClose: () => void; onReport: (key: string) => void }) {
  const [list, setList] = useState<Array<{ key: string; name: string; type: string; lastUsed: string | null }> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sort, setSort] = useState('recent')
  useEffect(() => {
    get<{ reports: typeof list }>({ op: 'reports', user: String(usrId) }).then((r) => setList(r.reports), (e) => setError((e as Error).message))
  }, [usrId])
  const shown = [...(list ?? [])].sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : (b.lastUsed ?? '').localeCompare(a.lastUsed ?? '')))
  return (
    <Modal title={`${who}'s 360 reports used in 2026`} onClose={onClose}>
      <div className="ce-pop">
        <div className="ce-controls">
          <select id="ce-reports-sort" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort reports">
            <option value="recent">Last used</option>
            <option value="name">A–Z</option>
          </select>
          <span className="ce-count">{list ? `${n(list.length)} reports, read live from 360` : 'Reading 360…'}</span>
        </div>
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        <div className="ce-table ce-scroll">
          <table className="dtable">
            <tbody>
              {shown.map((r) => (
                <tr key={r.key}>
                  <td>
                    <button type="button" className="ce-link" onClick={() => onReport(r.key)}>
                      {r.name}
                    </button>
                    <div className="ce-sub">{r.type}</div>
                  </td>
                  <td className="ce-num">{r.lastUsed ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  )
}

function ReportPopup({ k, onClose }: { k: string; onClose: () => void }) {
  const [r, setR] = useState<{ name: string; client: string; user: string; lastUsed: string | null; described: Described } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    get<NonNullable<typeof r>>({ op: 'report', key: k }).then(setR, (e) => setError((e as Error).message))
  }, [k])
  const d = r?.described
  const sel = d?.selections.find((s) => `${s.mpt}:${s.e}` === open)
  return (
    <Modal title={r?.name ?? 'Report'} onClose={onClose}>
      <div className="ce-pop">
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        {!r && !error ? <p className="ce-muted">Reading the report from 360…</p> : null}
        {r && d ? (
          <>
            <p className="ce-muted">
              {r.client} · {r.user} · last used {r.lastUsed ?? '—'}
            </p>
            <dl className="ce-dl">
              <dt>Type</dt>
              <dd>{d.type.name}</dd>
              <dt>Rows</dt>
              <dd>{[...d.pages, ...d.rows].map((x) => x.label).join(' › ') || '—'}</dd>
              <dt>Columns</dt>
              <dd>{d.columns.map((x) => x.label).join(', ') || '—'}</dd>
              <dt>Data</dt>
              <dd>{d.data.map((x) => x.label).join(', ') || '—'}</dd>
              <dt>Period</dt>
              <dd>{d.time.label ?? '—'}</dd>
              <dt>Selections</dt>
              <dd>
                {d.selections.length ? (
                  <div className="ce-chips">
                    {d.selections.map((s) => (
                      <button key={`${s.mpt}:${s.e}`} type="button" className={`ce-chip${open === `${s.mpt}:${s.e}` ? ' ce-on' : ''}`} onClick={() => setOpen(open === `${s.mpt}:${s.e}` ? null : `${s.mpt}:${s.e}`)}>
                        {s.label}: {s.picked.length}
                        {s.excluded.length ? ` (−${s.excluded.length})` : ''}
                      </button>
                    ))}
                  </div>
                ) : (
                  '—'
                )}
              </dd>
            </dl>
            {sel ? (
              <div className="ce-list">
                <b>{sel.label}</b>
                <ul>
                  {sel.picked.slice(0, 300).map((p) => (
                    <li key={p.id}>{p.name}</li>
                  ))}
                  {sel.excluded.slice(0, 100).map((p) => (
                    <li key={`x${p.id}`} className="ce-bad">
                      not {p.name}
                    </li>
                  ))}
                </ul>
                {sel.picked.length > 300 ? <p className="ce-muted">and {n(sel.picked.length - 300)} more</p> : null}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ entitlements

type MagnifierReport = {
  id: string
  name: string
  kind: string | null
  detail: {
    schema: string | null
    country: string | null
    description: string | null
    rel: { id: string | null; name: string | null; end: string | null; readable?: ReadableRel }
    defaultRel: { id: string | null; name: string | null; readable?: ReadableRel }
  }
}

interface AccountDetail {
  key: string
  platform: Platform
  accountId: string
  name: string
  company: string | null
  active: boolean
  users: number
  activeUsers: number
  reports: number
  summary: string | null
  entitlements: Entitlements
  info: Record<string, unknown>
  magnifierReports: MagnifierReport[]
}

function AccountPopup({ k, onClose }: { k: string; onClose: () => void }) {
  const [a, setA] = useState<AccountDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    get<AccountDetail>({ op: 'account', key: k }).then(setA, (e) => setError((e as Error).message))
  }, [k])
  return (
    <Modal title={a ? `${a.name} · ${PLATFORM_LABEL[a.platform]}` : 'Entitlements'} onClose={onClose}>
      <div className="ce-pop">
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        {a ? (
          <>
            <p className="ce-muted">
              Account {a.accountId}
              {a.company ? ` · 360 company ${a.company}` : ''} · {a.active ? 'active' : 'inactive'} · {n(a.activeUsers)} of {n(a.users)} users active
            </p>
            {a.entitlements.kind === '360' ? <Ent360View e={a.entitlements} /> : null}
            {a.entitlements.kind === 'classic' ? <EntClassicView e={a.entitlements} /> : null}
            {a.entitlements.kind === 'magnifier' ? <EntMagnifierView e={a.entitlements} reports={a.magnifierReports} /> : null}
            {a.entitlements.kind === 'winmo' ? <EntWinmoView e={a.entitlements} /> : null}
          </>
        ) : !error ? (
          <p className="ce-muted">Loading…</p>
        ) : null}
      </div>
    </Modal>
  )
}

function MediaChips({ media }: { media: string[] }) {
  return (
    <div className="ce-media">
      {media.map((m) => (
        <span key={m}>{m}</span>
      ))}
    </div>
  )
}

/** Names as chips: all of them when there are few, the first ones and a "show all" when there are many. */
function Names({ items, out = false, total }: { items: string[]; out?: boolean; total?: number }) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, 24)
  const more = (total ?? items.length) - shown.length
  return (
    <div className="ce-names">
      {shown.map((x) => (
        <span key={x} className={`ce-name-chip${out ? ' ce-out' : ''}`}>
          {x}
        </span>
      ))}
      {more > 0 ? (
        all || shown.length >= items.length ? (
          <span className="ce-muted">and {n(more)} more</span>
        ) : (
          <button type="button" className="ce-link" onClick={() => setAll(true)}>
            show all {n(total ?? items.length)}
          </button>
        )
      ) : null}
    </div>
  )
}

function Ent360View({ e }: { e: Ent360 }) {
  return (
    <>
      <dl className="ce-dl">
        <dt>Media</dt>
        <dd>
          {!e.media ? (
            'All media'
          ) : e.media.include.length ? (
            <MediaChips media={e.media.include} />
          ) : (
            <>
              All but <MediaChips media={e.media.exclude} />
            </>
          )}
        </dd>
        <dt>Application</dt>
        <dd>{e.application}</dd>
        <dt>History</dt>
        <dd>{e.years ? `${e.years} years` : '—'}</dd>
        {e.filters.map((f) => (
          <Fragment key={f.type}>
            <dt>{f.type}</dt>
            <dd>
              <Names items={f.include} total={f.count - f.exclude.length} />
              {f.exclude.length ? (
                <>
                  <span className="ce-muted">Not:</span> <Names items={f.exclude} out />
                </>
              ) : null}
            </dd>
          </Fragment>
        ))}
      </dl>
      {!e.filters.length ? <p className="ce-muted">No advertiser, category or property restrictions.</p> : null}
      <details className="ce-filter">
        <summary>
          <b>Features</b> <span className="ce-muted">{n(e.features.length)}</span>
        </summary>
        <p>{e.features.length ? e.features.join(', ') : 'None'}</p>
      </details>
    </>
  )
}

function EntClassicView({ e }: { e: EntClassic }) {
  return (
    <>
      <dl className="ce-dl">
        {e.media.length ? (
          <>
            <dt>Media</dt>
            <dd>
              <MediaChips media={e.media} />
            </dd>
          </>
        ) : null}
        <dt>Account type</dt>
        <dd>
          {e.accountType}
          {e.subAccountType ? ` · ${e.subAccountType}` : ''}
        </dd>
        <dt>Side</dt>
        <dd>{e.side ?? '—'}</dd>
        <dt>Expires</dt>
        <dd>{e.expires ?? '—'}</dd>
        <dt>Owned properties</dt>
        <dd>{e.owned.length ? e.owned.map((o) => `${o.format} ${n(o.count)}`).join(', ') : 'None'}</dd>
        <dt>Extra access</dt>
        <dd>{e.extra.length ? e.extra.map((x) => `${x.what}: ${n(x.items)} (${n(x.users)} users)`).join(' · ') : 'None'}</dd>
      </dl>
      <details className="ce-filter">
        <summary>
          <b>Features</b> <span className="ce-muted">{n(e.features.length)}</span>
        </summary>
        <p>{e.features.length ? e.features.join(', ') : 'None'}</p>
      </details>
      <p className="ce-muted">Classic has no category or product restrictions: media only. A publisher&apos;s media follow the properties it owns.</p>
    </>
  )
}

/** Winmo, from Salesforce: Contacts (Winmo) and News (Edge), who has each, and the account's switches. */
function EntWinmoView({ e }: { e: EntWinmo }) {
  return (
    <dl className="ce-dl">
      <dt>Products</dt>
      <dd>
        {[e.products.contacts ? `Contacts (Winmo) · ${n(e.contactsUsers.length)} users` : null, e.products.edge ? `News (Edge) · ${n(e.edgeUsers.length)} users` : null].filter(Boolean).join('  ·  ') || '—'}
      </dd>
      <dt>Subscription</dt>
      <dd>{[e.subType, e.region, e.contract.start || e.contract.end ? `${e.contract.start ?? '…'} to ${e.contract.end ?? '…'}` : null].filter(Boolean).join(' · ') || '—'}</dd>
      <dt>Features</dt>
      <dd>{e.features.length ? e.features.join(', ') : 'None'}</dd>
      {e.addOns.length ? (
        <>
          <dt>Add-ons</dt>
          <dd>{e.addOns.join(', ')}</dd>
        </>
      ) : null}
      <dt>Admins</dt>
      <dd>{n(e.admins.length)}</dd>
      {e.downloads !== null ? (
        <>
          <dt>Downloads allowed</dt>
          <dd>{e.downloads >= 999999 ? 'Unlimited' : n(e.downloads)}</dd>
        </>
      ) : null}
    </dl>
  )
}

function EntMagnifierView({ e, reports }: { e: EntMagnifier; reports: MagnifierReport[] }) {
  return (
    <>
      <dl className="ce-dl">
        <dt>Media</dt>
        <dd>{e.media.length ? <MediaChips media={e.media} /> : e.reports ? 'Not restricted by media' : '—'}</dd>
        <dt>Countries</dt>
        <dd>{e.countries.length ? e.countries.join(', ') : '—'}</dd>
        {e.access.map((x) => (
          <Fragment key={x.label}>
            <dt>{x.label}</dt>
            <dd>
              <Names items={x.items} total={x.total} />
            </dd>
          </Fragment>
        ))}
        <dt>Contract</dt>
        <dd>{e.contract.start || e.contract.end ? `${e.contract.start ?? '…'} to ${e.contract.end ?? '…'}` : '—'}</dd>
      </dl>
      {e.namesNote ? <p className="ce-muted">{e.namesNote}</p> : null}
      <details className="ce-filter">
        <summary>
          <b>Features</b> <span className="ce-muted">{n(e.flags.length)}</span>
        </summary>
        <p>{e.flags.length ? e.flags.join(', ') : 'None'}</p>
      </details>
      <h3 className="ce-h3">Reports</h3>
      <MagnifierReportList reports={reports} />
    </>
  )
}

function MagnifierReportList({ reports }: { reports: MagnifierReport[] }) {
  const [open, setOpen] = useState<string | null>(reports.length === 1 ? reports[0]!.id : null)
  if (!reports.length) return <p className="ce-muted">No reports set up.</p>
  return (
    <div className="ce-filters">
      {reports.map((r) => {
        const rel = r.detail.rel.readable
        return (
          <div key={r.id} className="ce-report">
            <div>
              <button type="button" className="ce-link" onClick={() => setOpen(open === r.id ? null : r.id)}>
                {open === r.id ? '▾' : '▸'} {r.name}
              </button>{' '}
              <span className="ce-muted">
                {[r.kind, r.detail.country].filter(Boolean).join(' · ')}
                {rel?.media.length ? ` · ${rel.media.join(', ')}` : ''}
              </span>
            </div>
            {open === r.id ? <RelView rel={rel} name={r.detail.rel.name} end={r.detail.rel.end} description={r.detail.description} /> : null}
          </div>
        )
      })}
    </div>
  )
}

function RelView({ rel, name, end, description }: { rel?: ReadableRel; name: string | null; end: string | null; description: string | null }) {
  if (!rel) return <p className="ce-muted">This report was loaded before RELs were read into names. Refresh Magnifier to see it.</p>
  return (
    <dl className="ce-dl">
      {description ? (
        <>
          <dt>About</dt>
          <dd>{description}</dd>
        </>
      ) : null}
      <dt>Media</dt>
      <dd>{rel.media.length ? <MediaChips media={rel.media} /> : 'Not restricted by media'}</dd>
      {rel.rows.map((row) => (
        <Fragment key={row.label}>
          <dt>{row.label}</dt>
          <dd>
            {row.items.length ? <Names items={row.items} total={row.total - row.excluded.length} /> : null}
            {row.excluded.length ? (
              <>
                <span className="ce-muted">Not:</span> <Names items={row.excluded} out />
              </>
            ) : null}
          </dd>
        </Fragment>
      ))}
      {rel.dates.length ? (
        <>
          <dt>Dates</dt>
          <dd>{rel.dates.join(' · ')}</dd>
        </>
      ) : null}
      {!rel.rows.length ? (
        <>
          <dt>Restrictions</dt>
          <dd>None beyond media and dates</dd>
        </>
      ) : null}
      <dt>Criteria</dt>
      <dd className="ce-muted">
        {name ?? '—'}
        {end ? ` · ends ${end}` : ''}
      </dd>
    </dl>
  )
}

function MagnifierReportsPopup({ k, who, onClose }: { k: string; who: string; onClose: () => void }) {
  const [a, setA] = useState<AccountDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    get<AccountDetail>({ op: 'account', key: k }).then(setA, (e) => setError((e as Error).message))
  }, [k])
  return (
    <Modal title={`Magnifier reports for ${who}`} onClose={onClose}>
      <div className="ce-pop">
        <p className="ce-muted">Magnifier sets reports up for the account, so everyone on it shares these.</p>
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        {a ? <MagnifierReportList reports={a.magnifierReports} /> : !error ? <p className="ce-muted">Loading…</p> : null}
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ Magnifier saved searches

interface SearchView {
  id: string
  title: string
  report: string | null
  country: string | null
  period: string | null
  keyword: string | null
  shared: boolean
  saved: string | null
  updated: string | null
  rel: ReadableRel
  tier?: Tier
  why?: string
  lastActivity?: string | null
  alerts?: SearchAlert[]
}

const TIERS: Tier[] = [1, 2, 3, 4, 5]
type TierFilter = Tier | 'migrate' | 'alerts' | 'all'

function TierBadge({ tier, why }: { tier?: Tier; why?: string }) {
  if (!tier) return null
  return (
    <span className={`ce-tier ce-t${tier}`} title={`${TIER_LABEL[tier]}${why ? `\n${why}` : ''}`}>
      {tier <= 2 ? '✓ ' : ''}
      {TIER_SHORT[tier]}
    </span>
  )
}

/** "Weekly (Mon) · Ad List - XLS", with when it last went out and to whom on hover. */
function AlertLine({ alerts, migrates }: { alerts: SearchAlert[]; migrates: boolean }) {
  if (!alerts.length) return null
  return (
    <span className="ce-alerts">
      {alerts.map((a, i) => (
        <span
          key={i}
          className={`ce-alert${a.onSchedule ? '' : ' ce-late'}`}
          title={[`Sent to ${a.recipient ?? 'the owner'}`, `Last sent ${a.lastSent ?? 'never'}`, a.created ? `Set up ${a.created}` : null, a.onSchedule ? null : 'Not sent on schedule: not migrated as an alert'].filter(Boolean).join('\n')}
        >
          ⏰ {a.label}
          {a.format ? <span className="ce-muted"> · {a.format}</span> : null}
        </span>
      ))}
      {migrates ? (
        <span className="ce-to-alert" title="Recreated as an Insights Studio alert once Insights Studio has alerts">
          → Alert
        </span>
      ) : null}
    </span>
  )
}

function SearchesPopup({ user, account, who, onClose }: { user: string; account: string; who: string; onClose: () => void }) {
  const [data, setData] = useState<{ searches: SearchView[]; counts?: Partial<Record<Tier, number>>; namesNote: string | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [tier, setTier] = useState<TierFilter>('migrate')
  useEffect(() => {
    get<{ searches: SearchView[]; counts?: Partial<Record<Tier, number>>; namesNote: string | null }>({ op: 'searches', user: user.trim(), accounts: account.trim() }).then(
      (r) => {
        setData(r)
        if (!r.searches.some((s) => (s.tier ?? 1) <= 2)) setTier('all')
      },
      (e) => setError((e as Error).message),
    )
  }, [user, account])
  const counts = data?.counts ?? {}
  const total = TIERS.reduce((sum, t) => sum + (counts[t] ?? 0), 0)
  const migrate = (counts[1] ?? 0) + (counts[2] ?? 0)
  const all = data?.searches ?? []
  const withAlerts = all.filter((s) => s.alerts?.length).length
  const shown = all.filter((s) => tier === 'all' || (tier === 'migrate' ? (s.tier ?? 1) <= 2 : tier === 'alerts' ? !!s.alerts?.length : s.tier === tier))
  const chips: Array<[TierFilter, string, number]> = [['migrate', 'To migrate', migrate], ['alerts', 'With alerts', withAlerts], ...TIERS.map((t): [TierFilter, string, number] => [t, TIER_SHORT[t], counts[t] ?? 0]), ['all', 'All', total]]
  return (
    <Modal title={`${who}'s Magnifier saved searches`} onClose={onClose}>
      <div className="ce-pop">
        <span className="ce-count">{data ? `${n(total || all.length)} saved searches · ${n(migrate)} to migrate${withAlerts ? ` · ${n(withAlerts)} with alerts` : ''}` : 'Reading Magnifier…'}</span>
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        {data?.namesNote ? <p className="ce-muted">{data.namesNote}</p> : null}
        {data ? (
          <div className="ce-chips">
            {chips.map(([k, label, c]) =>
              c || k === 'all' ? (
                <button key={String(k)} type="button" className={`ce-chip${tier === k ? ' ce-on' : ''}`} onClick={() => setTier(k)} title={typeof k === 'number' ? TIER_LABEL[k] : undefined}>
                  {label} <span className="ce-muted">{n(c)}</span>
                </button>
              ) : null,
            )}
          </div>
        ) : null}
        {data && all.length < total ? <p className="ce-muted ce-sm">Showing the first {n(all.length)}, the ones to migrate first.</p> : null}
        <div className="ce-filters">
          {shown.map((s) => (
            <div key={s.id} className="ce-report">
              <div>
                <button type="button" className="ce-link" onClick={() => setOpen(open === s.id ? null : s.id)}>
                  {open === s.id ? '▾' : '▸'} {s.title}
                </button>{' '}
                <TierBadge tier={s.tier} why={s.why} /> {s.shared ? <span className="ce-name-chip">Shared</span> : null}{' '}
                <span className="ce-muted">
                  {[s.country, s.period, s.lastActivity ? `last activity ${s.lastActivity}` : `updated ${s.updated ?? s.saved ?? '—'}`].filter(Boolean).join(' · ')}
                  {s.rel.media.length ? ` · ${s.rel.media.join(', ')}` : ''}
                </span>
                {s.alerts?.length ? (
                  <div>
                    <AlertLine alerts={s.alerts} migrates={migratesAsAlert(s)} />
                  </div>
                ) : null}
              </div>
              {open === s.id ? (
                <dl className="ce-dl">
                  {s.tier ? (
                    <>
                      <dt>Migration</dt>
                      <dd>
                        {TIER_LABEL[s.tier]}
                        {s.why ? <span className="ce-muted"> · {s.why}</span> : null}
                      </dd>
                    </>
                  ) : null}
                  {s.keyword ? (
                    <>
                      <dt>Keywords</dt>
                      <dd>{s.keyword}</dd>
                    </>
                  ) : null}
                  <dt>Media</dt>
                  <dd>{s.rel.media.length ? <MediaChips media={s.rel.media} /> : 'Not restricted by media'}</dd>
                  {s.rel.rows.map((row) => (
                    <Fragment key={row.label}>
                      <dt>{row.label}</dt>
                      <dd>
                        {row.items.length ? <Names items={row.items} total={row.total - row.excluded.length} /> : null}
                        {row.excluded.length ? (
                          <>
                            <span className="ce-muted">Not:</span> <Names items={row.excluded} out />
                          </>
                        ) : null}
                      </dd>
                    </Fragment>
                  ))}
                  <dt>Period</dt>
                  <dd>{s.period ?? '—'}</dd>
                  {s.alerts?.length ? (
                    <>
                      <dt>Alerts</dt>
                      <dd>
                        {s.alerts.map((a, i) => (
                          <div key={i}>
                            {a.label} · {a.format ?? '—'} · to {a.recipient ?? 'the owner'} · last sent {a.lastSent ?? 'never'}
                            {a.onSchedule ? '' : ' · late'}
                          </div>
                        ))}
                      </dd>
                    </>
                  ) : null}
                  <dt>Report</dt>
                  <dd className="ce-muted">
                    {s.report ?? '—'} · saved {s.saved ?? '—'}
                  </dd>
                </dl>
              ) : null}
            </div>
          ))}
          {data && !shown.length ? <p className="ce-muted">None here.</p> : null}
        </div>
      </div>
    </Modal>
  )
}

/** The plan's saved views: tiers 1 and 2, one per owner; those whose alert runs on schedule become alerts too. */
function SavedViewsTab({ plan, userName }: { plan: MigrationPlan; userName: Map<string, string> }) {
  const [only, setOnly] = useState<'all' | 'alerts'>('all')
  const views = plan.savedViews ?? []
  if (!views.length) return <p className="ce-muted">{plan.savedViews ? 'No Magnifier saved searches to migrate for the users created.' : 'Rebuild the plan to see saved searches.'}</p>
  const alerting = views.filter(migratesAsAlert)
  const tiered = views.some((v) => v.tier)
  const left = plan.searchesLeft ?? []
  const shown: PlanSavedView[] = only === 'alerts' ? alerting : views
  return (
    <div className="ce-table">
      <div className="ce-tiles">
        <div className="ce-tile ce-tile-green">
          <h5>✓ Saved views</h5>
          <b className="ce-tile-num">{n(views.length)}</b>
          <span className="ce-muted ce-sm">{tiered ? 'An alert running, or activity in the last 90 days. One per owner.' : 'Saved or updated in 2026 (built before tiers).'}</span>
        </div>
        {alerting.length ? (
          <div className="ce-tile ce-tile-violet">
            <h5>⏰ Become alerts</h5>
            <b className="ce-tile-num">{n(alerting.length)}</b>
            <span className="ce-muted ce-sm">Their Magnifier alert runs on schedule. Recreated once Insights Studio has alerts.</span>
          </div>
        ) : null}
        {left.length ? (
          <div className="ce-tile">
            <h5>Not migrated</h5>
            <ul className="ce-tile-list">
              {left.map((l) => (
                <li key={l.tier} title={TIER_LABEL[l.tier]}>
                  {TIER_SHORT[l.tier]}: {n(l.searches)}
                  {l.alerts ? (
                    <span className="ce-muted">
                      {' '}
                      ({n(l.alerts)} alert{l.alerts === 1 ? '' : 's'})
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      {alerting.length ? (
        <div className="ce-chips">
          <button type="button" className={`ce-chip${only === 'all' ? ' ce-on' : ''}`} onClick={() => setOnly('all')}>
            All <span className="ce-muted">{n(views.length)}</span>
          </button>
          <button type="button" className={`ce-chip${only === 'alerts' ? ' ce-on' : ''}`} onClick={() => setOnly('alerts')}>
            Become alerts <span className="ce-muted">{n(alerting.length)}</span>
          </button>
        </div>
      ) : null}
      <table className="dtable">
        <thead>
          <tr>
            <th>Saved search</th>
            <th>Person</th>
            <th>Why</th>
            <th>Alert</th>
            <th>Last activity</th>
          </tr>
        </thead>
        <tbody>
          {shown.slice(0, 500).map((v) => (
            <tr key={v.key}>
              <td title={[v.period, v.keyword ? `keyword "${v.keyword}"` : null, v.media.length ? v.media.join(', ') : null, ...v.filters.map((f) => `${f.label}: ${f.items.slice(0, 8).join(', ')}${f.total > 8 ? ` +${f.total - 8}` : ''}`)].filter(Boolean).join('\n') || 'No filters'}>
                ◆ {v.title} {v.shared ? <span className="ce-pill ce-sm">shared</span> : null}
              </td>
              <td>{userName.get(v.user) ?? v.user}</td>
              <td>
                <TierBadge tier={v.tier} why={v.why} />
              </td>
              <td>{v.alerts?.length ? <AlertLine alerts={v.alerts} migrates={migratesAsAlert(v)} /> : <span className="ce-muted">—</span>}</td>
              <td className="ce-date">{v.lastActivity ?? v.updated ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length > 500 ? <p className="ce-muted ce-sm">Showing 500 of {n(shown.length)}. The Word document has them all.</p> : null}
    </div>
  )
}

// ------------------------------------------------------------------ merging by hand

function ClientPickPopup({
  title,
  note,
  exclude,
  working,
  onPick,
  onClose,
}: {
  title: string
  note: string
  exclude: string[]
  /** What the popup says while the pick is being saved. */
  working?: (target: ClientRow) => string
  onPick: (target: ClientRow) => Promise<void>
  onClose: () => void
}) {
  const [target, setTarget] = useState<ClientRow | null>(null)
  const [q, setQ] = useState('')
  const [found, setFound] = useState<ClientRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const skip = exclude.join('|')
  useEffect(() => {
    if (q.trim().length < 2) return
    const t = setTimeout(() => {
      get<{ rows: ClientRow[] }>({ op: 'clients', q, platform: 'all', sort: 'name', active: '0', internal: '1', canada: '1' }).then(
        (r) => setFound(r.rows.filter((x) => !skip.split('|').includes(x.id)).slice(0, 20)),
        (e) => setError((e as Error).message),
      )
    }, 250)
    return () => clearTimeout(t)
  }, [q, skip])
  async function pick(target: ClientRow) {
    setTarget(target)
    setBusy(true)
    setError(null)
    try {
      await onPick(target)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal title={title} onClose={onClose}>
      {busy && target ? (
        <div className="ce-pop ce-working" role="status" aria-live="polite">
          <span className="ce-spinner" aria-hidden="true" />
          <div>
            <b>{working ? working(target) : `Saving: ${target.name}`}…</b>
            <p className="ce-muted">Moving the accounts and rebuilding the client list. This can take a minute; keep this page open.</p>
          </div>
        </div>
      ) : (
      <div className="ce-pop">
        <p className="ce-muted">{note}</p>
        <input id="ce-merge-q" className="ce-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find the client" aria-label="Find the client" autoFocus />
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        <div className="ce-merge-list">
          {(q.trim().length < 2 ? [] : found).map((c) => (
            <button key={c.id} type="button" className="ce-merge-pick" disabled={busy} onClick={() => void pick(c)}>
              <b>{c.name}</b>
              <span className="ce-badges">
                {c.platforms.map((p) => (
                  <Badge key={p} p={p} />
                ))}
              </span>
              <span className="ce-muted">{c.members.map((m) => m.name).slice(0, 3).join(' · ')}</span>
            </button>
          ))}
        </div>
      </div>
      )}
    </Modal>
  )
}

/** Money in short: $1.2M, $450K. */
const money = (x: number) => (x >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `$${Math.round(x / 1e3)}K` : x ? `$${n(Math.round(x))}` : '—')

/** The account team from Salesforce: the owner first, then client partners, CSMs and reps. */
function SfTeam({ account, max }: { account: SfAccount | null; max?: number }) {
  if (!account?.reps.length) return <span className="ce-muted">—</span>
  const shown = max ? account.reps.slice(0, max) : account.reps
  return (
    <div className="ce-sf-team" title={account.reps.map((r) => `${r.role}: ${r.name}`).join('\n')}>
      {shown.map((r) => (
        <div key={`${r.role}:${r.name}`}>
          <span className="ce-muted">{r.role}</span> {r.name}
        </div>
      ))}
      {max && account.reps.length > max ? <div className="ce-muted">+{account.reps.length - max} more</div> : null}
    </div>
  )
}

/**
 * A client's Salesforce account (Scott, 2 December 2026): its id and name, set by hand when the match is wrong
 * (verified as a real Salesforce account on save; who set it, and a revert), and a mark when other clients have the
 * same account.
 */
function SfCell({ clientId, sf, onChanged, onShared, wide }: { clientId: string; sf: SfMatch; onChanged: () => void; onShared: (a: SfAccount) => void; wide?: boolean }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [hits, setHits] = useState<SfAccount[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const a = sf.account
  useEffect(() => {
    if (!editing || text.trim().length < 2) return
    let live = true
    const t = setTimeout(async () => {
      try {
        const r = await get<{ accounts: SfAccount[] }>({ op: 'sf-search', q: text.trim() })
        if (live) setHits(r.accounts)
      } catch {
        if (live) setHits([])
      }
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [editing, text])
  async function save(id: string) {
    setBusy(true)
    setError(null)
    try {
      await post({ op: 'sf-link', client: clientId, sfdcId: id })
      setEditing(false)
      setText('')
      setHits([])
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function reject() {
    setBusy(true)
    setError(null)
    try {
      await post({ op: 'sf-ai-reject', client: clientId })
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function revert() {
    setBusy(true)
    setError(null)
    try {
      await post({ op: 'sf-unlink', client: clientId })
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={`ce-sf-cell${wide ? ' ce-sf-wide' : ''}`}>
      <div className="ce-sf-id-line">
        {a ? (
          <>
            <code className="ce-sf-id" title={`Salesforce account id${a.how && sf.how === 'auto' ? `\nMatched: ${a.how}` : ''}`}>
              {a.sfdcId}
            </code>
            {sf.shared ? (
              <button type="button" className="ce-sf-shared" onClick={() => onShared(a)} title={`${n(sf.shared)} other client${sf.shared === 1 ? ' has' : 's have'} this Salesforce account: see which`} aria-label={`${n(sf.shared + 1)} clients share this Salesforce account`}>
                ⧉ {n(sf.shared + 1)}
              </button>
            ) : null}
            {sf.how === 'ai' && sf.ai ? (
              <span className={`ce-badge ce-sf-guess ce-sf-guess-${sf.ai.confidence}`} title={`Best guess by the model (${sf.ai.confidence} confidence), not confirmed.
${sf.ai.why ?? ''}
Confirm it, reject it, or set the right account with ✎.`}>
                ≈ best guess
              </span>
            ) : null}
            {!sf.real ? (
              <span className="ce-badge ce-warn" title="Not a production Salesforce account">
                sandbox
              </span>
            ) : null}
          </>
        ) : (
          <span className="ce-muted">No match</span>
        )}
        <button type="button" className="ce-icon-btn" disabled={busy} onClick={() => setEditing((x) => !x)} title="Set the Salesforce account by hand" aria-label="Edit the Salesforce account">
          ✎
        </button>
      </div>
      {a ? (
        <div className="ce-sf-name">
          {a.name}
          {sf.others.length ? (
            <span className="ce-muted" title={sf.others.map((o) => `${o.name} (${o.sfdcId})`).join('\n')}>
              {' '}
              +{n(sf.others.length)} more matched
            </span>
          ) : null}
        </div>
      ) : null}
      {sf.how === 'ai' && a ? (
        <div className="ce-edited ce-sm">
          <button type="button" className="ce-link" disabled={busy} onClick={() => void save(a.sfdcId)} title="This is the right account: keep it as set by you">
            ✓ Confirm
          </button>
          <button type="button" className="ce-link" disabled={busy} onClick={() => void reject()} title="Not this account: back to no match (reruns leave it alone)">
            ✕ Reject
          </button>
        </div>
      ) : null}
      {!a && sf.ai?.possible ? (
        <div className="ce-muted ce-sm" title={`The model's low-confidence guess, not counted as a match.
${sf.ai.why ?? ''}`}>
          Possible: {sf.ai.possible.name}{' '}
          <button type="button" className="ce-link" disabled={busy} onClick={() => void save(sf.ai!.possible!.sfdcId)}>
            Use it
          </button>
        </div>
      ) : null}
      {sf.how === 'edited' && sf.link ? (
        <div className="ce-edited ce-sm">
          <span title={when(sf.link.at)}>✎ Set by {sf.link.by}</span>
          <button type="button" className="ce-link" disabled={busy} onClick={() => void revert()} title="Back to the automatic match">
            Revert
          </button>
        </div>
      ) : null}
      {editing ? (
        <div className="ce-sf-edit">
          <input
            value={text}
            autoFocus
            maxLength={80}
            placeholder="Salesforce account id, or search by name"
            aria-label="Salesforce account id or name"
            onChange={(e) => {
              setText(e.target.value)
              if (e.target.value.trim().length < 2) setHits([])
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && /^001[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(text.trim())) void save(text.trim())
              if (e.key === 'Escape') setEditing(false)
            }}
          />
          {hits.length ? (
            <ul className="ce-sf-hits">
              {hits.map((h) => (
                <li key={h.sfdcId}>
                  <button type="button" disabled={busy} onClick={() => void save(h.sfdcId)}>
                    <b>{h.name}</b> <code>{h.sfdcId}</code>{' '}
                    <span className="ce-muted">{[h.type, h.lineOfBusiness, h.arr ? `${money(h.arr)} ARR` : null].filter(Boolean).join(' · ')}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : text.trim().length >= 2 ? (
            <div className="ce-muted ce-sm">Type a name to search, or a full account id and press Enter.</div>
          ) : null}
        </div>
      ) : null}
      {error ? <div className="ce-bad ce-sm">{error}</div> : null}
    </div>
  )
}

/** The client list's account-team filter: anyone on a client's Salesforce account team, in any role. */
function TeamFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [team, setTeam] = useState<Array<{ name: string; roles: string[]; clients: number }>>([])
  useEffect(() => {
    get<{ team: typeof team }>({ op: 'team' })
      .then((r) => setTeam(r.team))
      .catch(() => {})
  }, [])
  return (
    <select id="ce-team" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Account team" title="Clients whose Salesforce account team includes this person, in any role">
      <option value="">Account team: anyone</option>
      {team.map((p) => (
        <option key={p.name} value={p.name}>
          {p.name} ({n(p.clients)})
        </option>
      ))}
    </select>
  )
}

/** The clients that have this Salesforce account; tick some or all to merge them into one client (3 December 2026). */
function SfSharedPopup({ sfdcId, name, onClose, onMerged }: { sfdcId: string; name: string; onClose: () => void; onMerged?: () => void }) {
  const [list, setList] = useState<Array<{ id: string; name: string; how: SfMatch['how'] }> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [mergedName, setMergedName] = useState(name)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  useEffect(() => {
    get<{ clients: Array<{ id: string; name: string; how: SfMatch['how'] }> }>({ op: 'sf-clients', id: sfdcId })
      .then((r) => setList(r.clients))
      .catch((e: Error) => setError(e.message))
  }, [sfdcId])
  const tick = (id: string, on: boolean) =>
    setTicked((s) => {
      const next = new Set(s)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  async function merge() {
    setBusy(true)
    setError(null)
    try {
      await post({ op: 'sf-merge', clients: [...ticked], name: mergedName, sfdcId })
      setDone(`Merged ${ticked.size} clients into ${mergedName.trim()}.`)
      setTicked(new Set())
      const r = await get<{ clients: Array<{ id: string; name: string; how: SfMatch['how'] }> }>({ op: 'sf-clients', id: sfdcId })
      setList(r.clients)
      onMerged?.()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const all = !!list?.length && list.every((c) => ticked.has(c.id))
  return (
    <Modal title={`Clients with ${name}`} onClose={onClose}>
      <div className="ce-pop">
        <p className="ce-muted ce-sm">
          Salesforce account <code>{sfdcId}</code>. More than one client has it: tick the ones to merge into one client, or set the right account on the others.
        </p>
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        {done ? <p className="mr-said">{done}</p> : null}
        {!list ? (
          <p className="ce-muted">Loading…</p>
        ) : (
          <>
            {list.length > 1 ? (
              <label className="ce-tick ce-sm">
                <input type="checkbox" checked={all} onChange={(e) => setTicked(e.target.checked ? new Set(list.map((c) => c.id)) : new Set())} /> All {list.length}
              </label>
            ) : null}
            <ul className="ce-tile-list ce-sf-merge-list">
              {list.map((c) => (
                <li key={c.id}>
                  <label className="ce-tick">
                    <input type="checkbox" checked={ticked.has(c.id)} onChange={(e) => tick(c.id, e.target.checked)} /> <b>{c.name}</b>{' '}
                    <span className="ce-muted ce-sm">{c.how === 'edited' ? 'set by hand' : c.how === 'ai' ? 'best guess' : 'matched'}</span>
                  </label>
                </li>
              ))}
            </ul>
            {ticked.size >= 2 ? (
              <div className="ce-sf-merge">
                <label className="ce-sm" htmlFor="ce-merged-name">
                  Merged client name
                </label>
                <input id="ce-merged-name" value={mergedName} onChange={(e) => setMergedName(e.target.value)} maxLength={120} />
                <button type="button" className="btn btn-primary ce-sm" disabled={busy || !mergedName.trim()} onClick={() => void merge()} title="Every account of the ticked clients becomes one client, kept through refreshes; its Migration Plan is rebuilt">
                  {busy ? 'Merging…' : `Merge ${ticked.size} clients`}
                </button>
              </div>
            ) : list.length > 1 ? (
              <p className="ce-muted ce-sm">Tick two or more to merge them.</p>
            ) : null}
          </>
        )}
      </div>
    </Modal>
  )
}

/** Every item a legacy account is restricted to today, read live (3 December 2026: the plan lists only a few). */
function RestrictionsPopup({ member, account, onClose }: { member: string; account: string; onClose: () => void }) {
  const [data, setData] = useState<{ lists: Array<{ type: string; items: string[] }>; note: string | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  useEffect(() => {
    get<NonNullable<typeof data>>({ op: 'restrictions', member })
      .then(setData)
      .catch((e: Error) => setError(e.message))
  }, [member])
  const needle = q.trim().toLowerCase()
  const csv = data ? ['Restriction,Item', ...data.lists.flatMap((l) => l.items.map((i) => `${csvField(l.type)},${csvField(i)}`))].join('\r\n') : ''
  return (
    <Modal title={`${account}: restricted to today`} onClose={onClose}>
      <div className="ce-pop">
        {error ? <p className="mr-said mr-bad">{error}</p> : null}
        {!data && !error ? <p className="ce-muted">Reading every item…</p> : null}
        {data ? (
          <>
            <div className="ce-planner">
              <input className="ce-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter" aria-label="Filter the items" />
              <a className="btn ce-sm" href={`data:text/csv;charset=utf-8,${encodeURIComponent('﻿' + csv)}`} download={`${account} restrictions.csv`}>
                CSV ↓
              </a>
            </div>
            {data.note ? <p className="ce-muted ce-sm">{data.note}</p> : null}
            {!data.lists.length ? <p className="ce-muted">No advertiser, category or other restrictions today.</p> : null}
            {data.lists.map((l) => {
              const shown = needle ? l.items.filter((i) => i.toLowerCase().includes(needle)) : l.items
              return (
                <div key={l.type} className="ce-tile">
                  <h5>
                    {l.type} <span className="ce-muted">{needle ? `${n(shown.length)} of ${n(l.items.length)}` : n(l.items.length)}</span>
                  </h5>
                  <ul className="ce-tile-list ce-all-items">
                    {shown.map((i) => (
                      <li key={i}>{i}</li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </>
        ) : null}
      </div>
    </Modal>
  )
}

/** A link opening every item of a legacy account's restrictions. */
function AllItems({ member, account, label }: { member: string; account: string; label: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="ce-link ce-sm" onClick={() => setOpen(true)}>
        {label}
      </button>
      {open ? <RestrictionsPopup member={member} account={account} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

/** CSV files used to update Salesforce, instead of the tool writing to it (Scott, 2 December 2026). */
function SfExportsPopup({ params, total, onClose }: { params: Record<string, string>; total: number; onClose: () => void }) {
  const today = new Date().toISOString().slice(0, 10)
  const [from, setFrom] = useState(() => new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10))
  const [to, setTo] = useState(today)
  const listHref = `${API}?${new URLSearchParams({ ...params, export: 'csv' })}`
  const migHref = `${API}?${new URLSearchParams({ op: 'sf-migrations', from, to })}`
  const okRange = !!from && !!to && from <= to
  return (
    <Modal title="Salesforce Exports" onClose={onClose}>
      <div className="ce-pop ce-sf-exports">
        <div className="ce-tile">
          <h5>Clients and accounts</h5>
          <p className="ce-muted ce-sm">
            The client list as filtered now ({n(total)} client{total === 1 ? '' : 's'}), one row per account under each client, with each client&apos;s Salesforce account.
          </p>
          <a className="btn btn-primary ce-sm" href={listHref} download>
            Download CSV
          </a>
        </div>
        <div className="ce-tile">
          <h5>Approved migrations</h5>
          <p className="ce-muted ce-sm">Clients whose Client Setup was approved between these dates: their Salesforce account, the Insights Studio accounts created and their entitlements.</p>
          <div className="ce-controls">
            <label className="ce-tick">
              From <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="ce-tick">
              To <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
            </label>
            <a className={`btn btn-primary ce-sm${okRange ? '' : ' ce-disabled'}`} href={okRange ? migHref : undefined} download aria-disabled={!okRange}>
              Download CSV
            </a>
          </div>
        </div>
      </div>
    </Modal>
  )
}

/** An Insights Studio account's contract end, from its own Salesforce account, else the client's. */
function ContractEnd({ a, salesforce, sf }: { a: PlanAccount; salesforce: SfAccount[]; sf: SfMatch | null }) {
  const [now] = useState(() => Date.now())
  const keys = new Set(a.from.map((f) => f.key))
  const own = salesforce.filter((s) => s.contractEnd && s.members.some((m) => keys.has(m))).sort((x, y) => (y.arr ?? 0) - (x.arr ?? 0))[0]
  const src = own ?? (sf?.account?.contractEnd ? sf.account : null)
  if (!src?.contractEnd) return <span className="ce-pill ce-muted" title="No contract end date in Salesforce">Contract end —</span>
  const soon = Date.parse(src.contractEnd) - now < 90 * 86_400_000
  return (
    <span className={`ce-pill${soon ? ' ce-pill-amber' : ''}`} title={`Salesforce Next Renewal Date of ${src.name} (${src.sfdcId})${soon ? '\nWithin 90 days' : ''}`}>
      📅 Contract ends {src.contractEnd}
    </span>
  )
}
