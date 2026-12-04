/**
 * Creating a client in the entitlement database (Scott, 3 December 2026): its organization, accounts, contracts,
 * packages, coverage and users, straight from its approved Migration Plan, as the entitlement API's "Account/Setup"
 * would (creative-central-api ClientAccountService.SetupClientAccountAsync), but without inviting anyone.
 *
 * Rules, from that API and the database (read 3 December 2026):
 *   - One transaction per client. Ids are the database's (identity columns); every one is recorded in ce_ent_records
 *     so the tool knows what it made and a rollback removes exactly that.
 *   - One-time: a client is created once per environment and never updated. A second create is refused until the
 *     first is rolled back.
 *   - An organization with the same name (any case) is reused, not created; so is a user with the same email (email is
 *     unique across every organization, and one person may sit on accounts of several). A rollback leaves what it
 *     reused and removes only its memberships.
 *   - Accounts are created "provisioning" with a "pending" contract: not live, so nobody can be invited and nothing
 *     is sent. Users get an "invited" seat with no invite sent and no Cognito login; inviting (which creates or links
 *     the Cognito login and emails them) stays with the entitlement app.
 *   - Each account gets its own coverage package, as Setup makes it: every data provider, the plan's media and
 *     countries, linked to the contract, and a Market rule holding each country's national market (ApplyMarketsAsync:
 *     downstream reads no Market rule as every market).
 *   - The plan's GPC category limit becomes the package's category rules, as ApplyCategoriesAsync writes them: each
 *     GPC taxonomy node id is a value of one of the four GPC dimensions (industry group, industry, category,
 *     subcategory), and each dimension used gets a dimension row ("OR") and one include rule per node. Dev's taxonomy
 *     is older, so an id it lacks is found by the category's name. A limit none of whose categories can be written
 *     fails the client: no rule would mean every category.
 *   - A holding company's 360 market limit becomes Market rules beside the national market, as Setup writes DMAs
 *     (360's market ids are the entitlement database's); its 360 property limit becomes Property rules, matched by
 *     name (the entitlement database numbers its properties its own way). Magnifier's market codes become the same
 *     Market rules (magnifier-markets.ts). As with categories, a limit none of whose items can be written fails the
 *     client, and items left out are reported. Other kept limits are not written; such an account is reported.
 *   - Packages, media and countries are looked up by name in the target database: dev and prod differ (dev splits
 *     Commercial into Standard and Starter and lacks its add-ons; media ids differ).
 *   - After writing, entitlement.refresh_client_account_scope() builds the account's scope and "effective" tables,
 *     which nothing else recomputes.
 *   - Audit rows (schema logging) and uam are out of this login's reach, so created_by is left empty.
 */
import { and, desc, eq, inArray, ne } from 'drizzle-orm'
import { Pool, type PoolClient } from 'pg'
import type { Database } from '@/db/client'
import { ceEntRecords, ceEntRuns } from '@/db/schema'
import { MEDIA } from './catalog'
import type { MigrationPlan } from './types'

export type EntEnv = 'dev' | 'test' | 'prod'
export const ENT_ENVS: EntEnv[] = ['dev', 'test', 'prod']

/** Which entitlement database this deployment writes to: ENTITLEMENT_TARGET (dev by default). Prod only when named. */
export function entTarget(env: Record<string, string | undefined> = process.env): EntEnv | null {
  const t = (env.ENTITLEMENT_TARGET ?? 'dev').trim().toLowerCase()
  if (!ENT_ENVS.includes(t as EntEnv)) return null
  return entConfig(t as EntEnv, env) ? (t as EntEnv) : null
}

function entConfig(e: EntEnv, env: Record<string, string | undefined> = process.env) {
  const p = `ENTITLEMENT_${e.toUpperCase()}_PG`
  const host = env[`${p}HOST`]?.trim()
  const user = env[`${p}USER`]?.trim()
  const password = env[`${p}PASSWORD`]
  if (!host || !user || !password) return null
  return { host, user, password, port: Number(env[`${p}PORT`] || 5432), database: env[`${p}DATABASE`]?.trim() || 'postgres' }
}

const pools = new Map<EntEnv, Pool>()
function pool(e: EntEnv): Pool {
  const cfg = entConfig(e)
  if (!cfg) throw new Error(`The ${e} entitlement database is not configured on this server.`)
  let p = pools.get(e)
  if (!p) {
    p = new Pool({ ...cfg, ssl: { rejectUnauthorized: false }, max: 2, connectionTimeoutMillis: 20_000, statement_timeout: 120_000 })
    pools.set(e, p)
  }
  return p
}

/** The data origin the tool's accounts carry, so they can be told apart in the entitlement database. */
const ORIGIN = { name: 'portfolio_migration', label: 'Migration', description: 'Created by MR Portfolio Control from a Migration Plan (Client Evaluation).' }

interface Rec {
  table: string
  id: string
  reused?: boolean
  label?: string
}

export interface CreateResult {
  runId: number
  organization: { id: number; name: string; reused: boolean }
  accounts: Array<{ id: number; name: string; packages: string[]; media: number; countries: string[]; users: number; categories?: number; markets?: number; properties?: number; limited: boolean }>
  users: { created: number; reused: number; skipped: Array<{ email: string; why: string }> }
  notes: string[]
}

const snake = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
const splitName = (name: string, email: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (!parts.length || parts[0]!.includes('@')) return { first: email.split('@')[0]!, last: '' }
  return { first: parts[0]!, last: parts.slice(1).join(' ') }
}
const addYear = (d: string) => `${Number(d.slice(0, 4)) + 1}${d.slice(4)}`

/** The client's live run in an environment (created, or still creating), if any. */
export async function liveRun(d: Database, env: EntEnv, clientId: string) {
  const [r] = await d
    .select()
    .from(ceEntRuns)
    .where(and(eq(ceEntRuns.env, env), eq(ceEntRuns.clientId, clientId), inArray(ceEntRuns.status, ['creating', 'created'])))
    .orderBy(desc(ceEntRuns.at))
    .limit(1)
  return r ?? null
}

export async function runsFor(d: Database, clientId: string) {
  return d.select().from(ceEntRuns).where(eq(ceEntRuns.clientId, clientId)).orderBy(desc(ceEntRuns.at))
}

/**
 * Create the client in the entitlement database from its plan (with review edits applied). Throws, writing nothing
 * there, when anything fails; the run is kept as failed with the reason.
 */
export async function createInEntitlement(d: Database, env: EntEnv, clientId: string, plan: MigrationPlan, by: string | null, byName: string | null): Promise<CreateResult> {
  if (await liveRun(d, env, clientId)) throw new Error(`${plan.client} is already in the ${env} entitlement database. A migration is one-time: roll it back first to create it again.`)
  const [run] = await d.insert(ceEntRuns).values({ env, clientId, clientName: plan.client, status: 'creating', by, byName }).returning({ id: ceEntRuns.id })
  const runId = run!.id
  const recs: Rec[] = []
  const c = await pool(env).connect()
  try {
    await c.query('BEGIN')
    const result = await write(c, plan, recs, runId)
    await c.query('COMMIT')
    // Recorded after the commit, in one statement; the summary keeps them too, so they are never only in memory.
    if (recs.length) await d.insert(ceEntRecords).values(recs.map((r) => ({ runId, env, tableName: r.table, recordId: r.id, reused: !!r.reused, label: r.label ?? null })))
    await d.update(ceEntRuns).set({ status: 'created', summary: { ...result, records: recs.length } }).where(eq(ceEntRuns.id, runId))
    return result
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {})
    await d.update(ceEntRuns).set({ status: 'failed', error: String((err as Error)?.message ?? err).slice(0, 1000) }).where(eq(ceEntRuns.id, runId))
    throw err
  } finally {
    c.release()
  }
}

async function write(c: PoolClient, plan: MigrationPlan, recs: Rec[], runId: number): Promise<CreateResult> {
  const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows as T[]
  const notes: string[] = []

  // Reference data, by name.
  const pk = new Map((await q<{ id: number; name: string }>('select intelligence_package_id id, name from entitlement.intelligence_package where is_active')).map((r) => [r.name, r.id]))
  const media = new Map((await q<{ id: number; name: string }>('select media_id id, name from entitlement.media where is_active')).map((r) => [r.name, r.id]))
  // By code and by name: dev keeps three-letter codes (USA) in its two-letter column.
  const countries = new Map<string, number>()
  for (const r of await q<{ id: number; code: string; name: string }>('select country_id id, country_iso_2_code code, country_name name from entitlement.country')) {
    countries.set(r.code.toUpperCase(), r.id)
    countries.set(r.name.toLowerCase(), r.id)
  }
  const types = new Map((await q<{ id: number; name: string }>('select client_account_type_id id, name from entitlement.client_account_type where is_active')).map((r) => [r.name, r.id]))
  const providers = (await q<{ id: number }>('select data_provider_id id from entitlement.data_provider')).map((r) => r.id)
  const dims = new Map(
    (await q<{ id: number; name: string }>("select row_entitlement_dimension_id id, name from entitlement.row_entitlement_dimension where is_active and name in ('industry_group', 'industry', 'category', 'subcategory', 'market', 'property')")).map((r) => [r.name, r.id]),
  )
  const gpcDims = ['industry_group', 'industry', 'category', 'subcategory'].map((n) => dims.get(n)).filter((x): x is number => x !== undefined)
  // Each country's national market ("* TOTAL US", "*TOTAL CANADA"): a Market value with the country, named TOTAL.
  const nationals = new Map(
    dims.has('market')
      ? (await q<{ node: string; country: number }>("select node_id node, country_id country from entitlement.row_entitlement_value where row_entitlement_dimension_id = $1 and country_id is not null and name ~* '^[*][[:space:]]*total'", [dims.get('market')])).map((r) => [r.country, r.node])
      : [],
  )
  /** Rules of one dimension on a new coverage package, as ReplaceIncludedRulesAsync writes them. */
  const addRules = async (pkg: number, dim: number, nodes: Array<string | number>) => {
    if (!nodes.length) return
    await q("insert into entitlement.data_coverage_package_dimension (data_coverage_package_id, row_entitlement_dimension_id, values_combine_with) values ($1, $2, 'OR')", [pkg, dim])
    for (const n of new Set(nodes.map(String))) await q('insert into entitlement.data_coverage_package_rule (data_coverage_package_id, row_entitlement_dimension_id, node_id, include_flag) values ($1, $2, $3, true)', [pkg, dim, n])
  }
  let [origin] = await q<{ id: number }>('select data_origin_id id from entitlement.data_origin where name = $1', [ORIGIN.name])
  if (!origin) {
    ;[origin] = await q<{ id: number }>('insert into entitlement.data_origin (name, display_label, is_real, description) values ($1, $2, true, $3) returning data_origin_id id', [ORIGIN.name, ORIGIN.label, ORIGIN.description])
    recs.push({ table: 'data_origin', id: String(origin!.id), label: ORIGIN.name })
  }

  // Organization: reused when the name is taken.
  const orgName = plan.organization.name.trim()
  const [have] = await q<{ id: number; name: string; active: boolean }>('select organization_id id, name, is_active active from entitlement.organization where lower(name) = lower($1)', [orgName])
  let org: { id: number; name: string; reused: boolean }
  if (have) {
    org = { id: have.id, name: have.name, reused: true }
    recs.push({ table: 'organization', id: String(have.id), reused: true, label: have.name })
    notes.push(`Organization "${have.name}" was already there; the accounts were added to it.`)
  } else {
    const [o] = await q<{ id: number }>('insert into entitlement.organization (name) values ($1) returning organization_id id', [orgName])
    org = { id: o!.id, name: orgName, reused: false }
    recs.push({ table: 'organization', id: String(o!.id), label: orgName })
  }

  // The database's date, not this server's UTC one.
  const [{ today }] = await q<{ today: string }>("select to_char(current_date, 'YYYY-MM-DD') today")
  const accountId = new Map<string, number>()
  const accounts: CreateResult['accounts'] = []
  for (const a of plan.accounts) {
    const typeId = types.get(a.type.value)
    if (!typeId) throw new Error(`Account type ${a.type.value} is not in this entitlement database.`)
    const name = a.name.trim()
    const [dup] = await q('select 1 from entitlement.client_account where organization_id = $1 and lower(name) = lower($2)', [org.id, name])
    if (dup) throw new Error(`"${org.name}" already has an account named "${name}".`)
    const [acct] = await q<{ id: number }>(
      `insert into entitlement.client_account (organization_id, name, purpose, client_account_type_id, lifecycle_status, seats_contracted, is_internal, data_origin_id, created_on)
       values ($1, $2, $3, $4, 'provisioning', 0, false, $5, current_date) returning client_account_id id`,
      [org.id, name, `Migrated by MR Portfolio Control (run ${runId}) from ${a.from.map((f) => f.key).join(', ')}`.slice(0, 500), typeId, origin!.id],
    )
    const id = acct!.id
    accountId.set(a.key, id)
    recs.push({ table: 'client_account', id: String(id), label: name })

    const lookback = Math.min(10, Math.max(1, Number(a.contract.lookbackYears.value) || 3))
    const [k] = await q<{ id: number }>(
      `insert into entitlement.contract (client_account_id, name, status, valid_from, valid_to, lookback_complete_years, include_ytd, include_preliminary, all_years, include_local_clearance, include_cue_tone)
       values ($1, $2, 'pending', $3, $4, $5, true, $6, false, false, false) returning contract_id id`,
      [id, `${name} (migration)`, today, addYear(today), lookback, !!a.contract.includePreliminary.value],
    )
    recs.push({ table: 'contract', id: String(k!.id), label: name })

    // Packages. Commercial is one package in prod; dev splits it into Standard (with the add-ons) and Starter.
    const keys = a.packages.map((p) => p.key)
    const commercialAddOns = ['custom_concierge_requests', 'ai_assistant', 'crm_integrations']
    const wanted: string[] = []
    for (const key of keys) {
      if (pk.has(key)) wanted.push(key)
      else if (key === 'commercial') wanted.push(keys.some((x) => commercialAddOns.includes(x)) ? 'commercial_standard' : 'commercial_starter')
      else if (commercialAddOns.includes(key) && pk.has('commercial_standard')) continue
      else notes.push(`${name}: package ${key} is not in this entitlement database; left out.`)
    }
    const pkgNames: string[] = []
    for (const key of [...new Set(wanted)]) {
      const pid = pk.get(key)
      if (!pid) {
        notes.push(`${name}: package ${key} is not in this entitlement database; left out.`)
        continue
      }
      const [r] = await q<{ id: string }>(
        'insert into entitlement.contract_intelligence_package (contract_id, intelligence_package_id, valid_from, valid_to) values ($1, $2, $3, $4) returning contract_intelligence_package_id id',
        [k!.id, pid, today, addYear(today)],
      )
      recs.push({ table: 'contract_intelligence_package', id: String(r!.id), label: `${name}: ${key}` })
      pkgNames.push(key)
    }
    if (!pkgNames.length) throw new Error(`${name}: none of its packages (${keys.join(', ') || 'none'}) exist in this entitlement database.`)

    // Its own coverage package, as Setup makes it.
    const [cov] = await q<{ id: number }>(
      `insert into entitlement.data_coverage_package (name, display_name, description, is_template, is_standard, owner_client_account_id, is_active)
       values ($1, $2, $3, false, false, $4, true) returning data_coverage_package_id id`,
      [`account-${id}-coverage`, `${name} coverage`, `Migrated by MR Portfolio Control (run ${runId}).`, id],
    )
    recs.push({ table: 'data_coverage_package', id: String(cov!.id), label: `${name} coverage` })
    for (const p of providers) await q('insert into entitlement.data_coverage_package_provider (data_coverage_package_id, data_provider_id) values ($1, $2)', [cov!.id, p])
    let mediaCount = 0
    for (const m of a.coverage.media) {
      const cat = MEDIA.find((x) => x.id === m.id)
      const mid = media.get(snake(cat?.name ?? m.name))
      if (!mid) {
        notes.push(`${name}: medium ${m.name} is not in this entitlement database; left out.`)
        continue
      }
      await q('insert into entitlement.data_coverage_package_media (data_coverage_package_id, media_id, include_flag) values ($1, $2, true)', [cov!.id, mid])
      mediaCount++
    }
    const codes: string[] = []
    const countryIds: number[] = []
    for (const ct of a.coverage.countries) {
      const cid = countries.get(String(ct.code).toUpperCase()) ?? countries.get(String(ct.name).toLowerCase())
      if (!cid) {
        notes.push(`${name}: country ${ct.code} is not in this entitlement database; left out.`)
        continue
      }
      await q('insert into entitlement.data_coverage_package_country (data_coverage_package_id, country_id, include_flag) values ($1, $2, true)', [cov!.id, cid])
      codes.push(ct.code)
      countryIds.push(cid)
    }
    if (!mediaCount || !codes.length) throw new Error(`${name}: an account needs at least one medium and one country (found ${mediaCount} media, ${codes.length} countries here).`)
    const [link] = await q<{ id: string }>(
      'insert into entitlement.contract_data_coverage_package (contract_id, data_coverage_package_id, valid_from, valid_to) values ($1, $2, $3, $4) returning contract_data_coverage_package_id id',
      [k!.id, cov!.id, today, addYear(today)],
    )
    recs.push({ table: 'contract_data_coverage_package', id: String(link!.id), label: `${name} coverage` })
    // Markets: every country's national market, and a holding company's 360 markets (local markets, as Setup's DMAs).
    const limitOf = (kind: 'gpc' | 'market' | 'property', label: string) => (a.coverage.limits ?? []).find((l) => l.kind === kind || (!l.kind && l.label === label))
    const written = new Set<object>()
    let markets: number | undefined
    let properties: number | undefined
    if (dims.has('market')) {
      const missing = countryIds.filter((x) => !nationals.has(x))
      if (missing.length) throw new Error(`${name}: countries ${missing.join(', ')} have no national market in this entitlement database.`)
      const local: string[] = []
      const ml = limitOf('market', '')
      if (ml?.kind === 'market' && ml.ids) {
        const want = ml.ids.filter((x): x is number => x !== null)
        const national = new Set([...nationals.values()].map(String))
        const found = new Set(
          (await q<{ node: string }>('select node_id node from entitlement.row_entitlement_value where row_entitlement_dimension_id = $1 and node_id = any($2::bigint[]) and country_id = any($3::int[])', [dims.get('market'), want, countryIds])).map((r) => String(r.node)),
        )
        local.push(...[...found].filter((x) => !national.has(x)))
        const lost = ml.items.filter((_, k) => ml.ids![k] === null || !found.has(String(ml.ids![k])))
        if (!found.size) throw new Error(`${name}: none of its ${ml.items.length} markets (${ml.items.slice(0, 5).join(', ')}${ml.items.length > 5 ? ' …' : ''}) are in this entitlement database, and an account with no local market rule sees every market.`)
        if (lost.length) notes.push(`${name}: ${lost.length} of its markets are not in this entitlement database, so it sees fewer than planned: ${lost.slice(0, 8).join(', ')}${lost.length > 8 ? ' …' : ''}.`)
        markets = found.size
        written.add(ml)
      }
      await addRules(cov!.id, dims.get('market')!, [...countryIds.map((x) => nationals.get(x)!), ...local])
    }

    // A holding company's 360 properties, by name.
    const pl = limitOf('property', '')
    if (pl?.kind === 'property' && dims.has('property')) {
      const rows = await q<{ node: string; name: string }>('select node_id node, upper(name) as name from entitlement.row_entitlement_value where row_entitlement_dimension_id = $1 and upper(name) = any($2::text[])', [dims.get('property'), pl.items.map((x) => x.toUpperCase())])
      const byName = new Map(rows.map((r) => [r.name, r.node]))
      const lost = pl.items.filter((x) => !byName.has(x.toUpperCase()))
      if (!byName.size) throw new Error(`${name}: none of its ${pl.items.length} 360 properties (${pl.items.slice(0, 5).join(', ')}${pl.items.length > 5 ? ' …' : ''}) are in this entitlement database, and an account with no property rule sees every property.`)
      await addRules(cov!.id, dims.get('property')!, [...byName.values()])
      if (lost.length) notes.push(`${name}: ${lost.length} of its ${pl.items.length} 360 properties are not in this entitlement database, so it sees fewer than planned: ${lost.slice(0, 5).join(', ')}${lost.length > 5 ? ' …' : ''}.`)
      properties = new Set(byName.values()).size
      written.add(pl)
    }

    // The GPC category limit, as category rules.
    let categories: number | undefined
    const gpc = limitOf('gpc', 'GPC categories')
    if (gpc) {
      written.add(gpc)
      if (!gpc.ids) throw new Error(`${name}: its plan has GPC category limits without GPC ids (an older plan). Rebuild the plan, then approve it again.`)
      const ids = gpc.ids.filter((x): x is number => x !== null)
      const byId = new Map(
        ids.length
          ? (await q<{ node: string; dim: number }>('select node_id node, row_entitlement_dimension_id dim from entitlement.row_entitlement_value where taxonomy_node_id is not null and node_id = any($1::bigint[]) and row_entitlement_dimension_id = any($2::int[])', [ids, gpcDims])).map((r) => [Number(r.node), r])
          : [],
      )
      const picks: Array<{ node: string; dim: number }> = []
      const lost: string[] = []
      for (const [k, item] of gpc.items.entries()) {
        const gid = gpc.ids[k] ?? null
        let hit = gid !== null ? byId.get(gid) : undefined
        if (!hit && dims.has('category'))
          [hit] = await q<{ node: string; dim: number }>('select node_id node, row_entitlement_dimension_id dim from entitlement.row_entitlement_value where row_entitlement_dimension_id = $1 and taxonomy_node_id is not null and lower(name) = lower($2) limit 1', [dims.get('category'), item])
        if (hit) picks.push(hit)
        else lost.push(item)
      }
      if (!picks.length) throw new Error(`${name}: none of its ${gpc.items.length} GPC categories are in this entitlement database, and an account with no category rule sees every category.`)
      for (const dim of gpcDims) await addRules(cov!.id, dim, picks.filter((x) => x.dim === dim).map((x) => x.node))
      categories = new Set(picks.map((x) => x.node)).size
      if (lost.length) notes.push(`${name}: ${lost.length} of its GPC categories are not in this entitlement database, so it sees fewer than planned: ${lost.slice(0, 5).join(', ')}${lost.length > 5 ? ' …' : ''}.`)
    }
    const other = (a.coverage.limits ?? []).filter((l) => !written.has(l))
    const limited = other.length > 0
    if (limited) notes.push(`${name}: its other limits (${other.map((l) => l.label).join(', ')}) are not written; keep it in provisioning until they are.`)
    accounts.push({
      id,
      name,
      packages: pkgNames,
      media: mediaCount,
      countries: codes,
      users: 0,
      ...(categories !== undefined ? { categories } : {}),
      ...(markets !== undefined ? { markets } : {}),
      ...(properties !== undefined ? { properties } : {}),
      limited,
    })
  }

  // Users: one per email, reused when the email is already there.
  let created = 0
  let reused = 0
  const skipped: CreateResult['users']['skipped'] = []
  for (const u of plan.users) {
    if (!u.create.value) continue
    const email = u.email?.trim().toLowerCase()
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      skipped.push({ email: email || u.name, why: 'No usable email.' })
      continue
    }
    const acct = u.account ? accountId.get(u.account) : undefined
    if (!acct) {
      skipped.push({ email, why: 'Not on one of the plan’s accounts.' })
      continue
    }
    const [ex] = await q<{ id: number; active: boolean }>('select user_id id, is_active active from entitlement."user" where lower(email) = $1', [email])
    let uid: number
    if (ex) {
      if (!ex.active) {
        skipped.push({ email, why: 'Disabled in the entitlement database already; not added.' })
        continue
      }
      uid = ex.id
      reused++
      recs.push({ table: 'user', id: String(uid), reused: true, label: email })
    } else {
      const { first, last } = splitName(u.name, email)
      const [r] = await q<{ id: number }>('insert into entitlement."user" (organization_id, email, first_name, last_name) values ($1, $2, $3, $4) returning user_id id', [org.id, email, first, last])
      uid = r!.id
      created++
      recs.push({ table: 'user', id: String(uid), label: email })
    }
    await q(`insert into entitlement.client_account_membership (client_account_id, user_id, role_code, seat_status, is_internal_user) values ($1, $2, null, 'invited', false)`, [acct, uid])
    recs.push({ table: 'client_account_membership', id: `${acct}:${uid}`, label: email })
    const row = accounts.find((x) => x.id === acct)
    if (row) row.users++
  }

  // Scope and the effective tables, as Setup does last.
  for (const a of accounts) await q('select entitlement.refresh_client_account_scope($1, $2)', [a.id, `Migration (MR Portfolio Control run ${runId})`])

  return { runId, organization: org, accounts, users: { created, reused, skipped }, notes }
}

/**
 * Remove everything a run created, in the order the foreign keys need, in one transaction. What it reused stays;
 * a user it created who has since been put on another account stays too (reported).
 */
export async function rollbackRun(d: Database, runId: number, by: string | null): Promise<{ removed: number; kept: string[] }> {
  const [run] = await d.select().from(ceEntRuns).where(eq(ceEntRuns.id, runId)).limit(1)
  if (!run) throw new Error('No such run.')
  if (run.status !== 'created') throw new Error(`That run is ${run.status}; only a created one can be rolled back.`)
  const env = run.env as EntEnv
  const recs = await d.select().from(ceEntRecords).where(eq(ceEntRecords.runId, runId))
  const ids = (t: string, own = true) => recs.filter((r) => r.tableName === t && (!own || !r.reused)).map((r) => Number(r.recordId))
  const accounts = ids('client_account')
  const contracts = ids('contract')
  const covers = ids('data_coverage_package')
  const users = ids('user')
  const orgs = ids('organization')
  const memberships = recs.filter((r) => r.tableName === 'client_account_membership').map((r) => r.recordId.split(':').map(Number) as [number, number])
  const kept: string[] = []
  let removed = 0
  const c = await pool(env).connect()
  try {
    await c.query('BEGIN')
    const del = async (sql: string, params: unknown[]) => {
      removed += (await c.query(sql, params)).rowCount ?? 0
    }
    for (const [a, u] of memberships) await del('delete from entitlement.client_account_membership where client_account_id = $1 and user_id = $2', [a, u])
    if (accounts.length) {
      // Anything the entitlement app has since hung on these accounts goes with them.
      await del('delete from entitlement.client_account_membership where client_account_id = any($1)', [accounts])
      for (const t of ['client_account_invite_schedule', 'client_account_status_schedule', 'client_account_pending_change', 'client_account_activity', 'client_account_dataset_grant', 'usage_daily', 'client_account_effective_media_country', 'client_account_effective_row_entitlement', 'client_account_effective_data_asset', 'client_account_effective_provider', 'client_account_effective_provider_exclusion', 'client_account_scope', 'client_account_scope_version_archive'])
        await del(`delete from entitlement.${t} where client_account_id = any($1)`, [accounts])
      const runs = (await c.query('select run_id from entitlement.provisioning_run where client_account_id = any($1)', [accounts])).rows.map((r) => r.run_id)
      if (runs.length) await del('delete from entitlement.provisioning_step where run_id = any($1)', [runs])
      await del('delete from entitlement.provisioning_run where client_account_id = any($1)', [accounts])
    }
    if (contracts.length) {
      await del('delete from entitlement.contract_intelligence_package where contract_id = any($1)', [contracts])
      await del('delete from entitlement.contract_data_coverage_package where contract_id = any($1)', [contracts])
    }
    if (covers.length) {
      for (const t of ['data_coverage_package_rule', 'data_coverage_package_dimension', 'data_coverage_package_rule_group', 'data_coverage_package_media', 'data_coverage_package_country', 'data_coverage_package_provider'])
        await del(`delete from entitlement.${t} where data_coverage_package_id = any($1)`, [covers])
      await del('delete from entitlement.data_coverage_package where data_coverage_package_id = any($1)', [covers])
    }
    if (contracts.length) await del('delete from entitlement.contract where contract_id = any($1)', [contracts])
    if (accounts.length) await del('delete from entitlement.client_account where client_account_id = any($1)', [accounts])
    for (const u of users) {
      const [{ n }] = (await c.query('select count(*)::int n from entitlement.client_account_membership where user_id = $1', [u])).rows
      const [x] = (await c.query('select email, cognito_sub from entitlement."user" where user_id = $1', [u])).rows
      if (!x) continue
      if (n > 0 || x.cognito_sub) {
        kept.push(`${x.email}: ${n > 0 ? 'on another account now' : 'has a sign-in linked'}; kept.`)
        continue
      }
      await del('delete from entitlement.user_cognito_error where user_id = $1', [u])
      await del('delete from entitlement."user" where user_id = $1', [u])
    }
    for (const o of orgs) {
      const [{ n }] = (await c.query('select (select count(*) from entitlement.client_account where organization_id = $1) + (select count(*) from entitlement."user" where organization_id = $1) n', [o])).rows
      if (Number(n) > 0) {
        kept.push(`Organization ${o}: still has accounts or users; kept.`)
        continue
      }
      await del('delete from entitlement.organization where organization_id = $1', [o])
    }
    await c.query('COMMIT')
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    c.release()
  }
  await d.update(ceEntRuns).set({ status: 'rolled_back', rolledBackAt: new Date(), rolledBackBy: by, summary: { ...(run.summary as object), rollback: { removed, kept } } }).where(eq(ceEntRuns.id, runId))
  return { removed, kept }
}

/** Every run in an environment (newest first), for the page. */
export async function runsIn(d: Database, env: EntEnv) {
  return d.select().from(ceEntRuns).where(and(eq(ceEntRuns.env, env), ne(ceEntRuns.status, 'creating'))).orderBy(desc(ceEntRuns.at)).limit(500)
}
