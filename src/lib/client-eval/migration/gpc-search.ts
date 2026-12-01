/**
 * Insights Studio (GPC) entities to add to a plan's workspace, searched by name in Prod ClickHouse (Scott, 1 December
 * 2026: "use ClickHouse data to enable this editing"). Read only, through lib/clickhouse.ts.
 *
 *   advertisers  reference.entity, survivors only (a merged entity points at the one it went into); depth 1 is a
 *                parent company, deeper ones brands under it
 *   categories   reference.taxonomy_node: industry groups, industries, categories, subcategories
 *   markets      mapping.dict_market
 *   properties   reference.property_360: Insights Studio keeps 360's property ids
 */
import { chQuery } from '@/lib/clickhouse'
import { requireGpcClickhouse } from '@/lib/gpc-clickhouse'
import type { SetKey } from './catalog'

export interface GpcHit {
  id: string
  name: string
  entityType: number
  /** A parent, a level, a market: what tells two alike names apart. */
  detail: string
}

const LEVEL_TYPE: Record<string, number> = { 'Industry Group': 107, Industry: 105, Category: 103, Subcategory: 135 }

export async function searchGpc(set: SetKey, q: string, limit = 20): Promise<GpcHit[]> {
  const term = q.trim().slice(0, 80)
  if (term.length < 2) return []
  const c = requireGpcClickhouse()
  const params = { q: term, lim: String(Math.min(50, limit)) }
  const settings = { max_execution_time: '15' }
  if (set === 'advertisers') {
    const rows = await chQuery<{ id: number; n: string; depth: number; parent: string | null }>(
      c,
      `SELECT e.entity_id AS id, coalesce(e.display_name, e.legal_name) AS n, e.depth AS depth, coalesce(p.display_name, p.legal_name) AS parent
       FROM reference.entity e LEFT JOIN reference.entity p ON p.entity_id = e.parent_entity_id
       WHERE (e.current_entity_id IS NULL OR e.current_entity_id = e.entity_id) AND positionCaseInsensitive(coalesce(e.display_name, e.legal_name), {q:String}) > 0
       ORDER BY positionCaseInsensitive(n, {q:String}) = 1 DESC, length(n), e.depth
       LIMIT {lim:UInt32}`,
      params,
      settings,
    )
    return rows.map((r) => ({ id: String(r.id), name: r.n, entityType: Number(r.depth) <= 1 ? 102 : 139, detail: Number(r.depth) <= 1 ? 'Parent company' : `Under ${r.parent ?? '?'}` }))
  }
  if (set === 'categories') {
    const rows = await chQuery<{ id: number; n: string; level: string; parent: string | null }>(
      c,
      `SELECT t.taxonomy_node_id AS id, t.name AS n, t.level AS level, p.name AS parent
       FROM reference.taxonomy_node t LEFT JOIN reference.taxonomy_node p ON p.taxonomy_node_id = t.parent_node_id
       WHERE t.is_active AND positionCaseInsensitive(t.name, {q:String}) > 0
       ORDER BY positionCaseInsensitive(n, {q:String}) = 1 DESC, length(n)
       LIMIT {lim:UInt32}`,
      params,
      settings,
    )
    return rows.map((r) => ({ id: String(r.id), name: r.n, entityType: LEVEL_TYPE[r.level] ?? 103, detail: `${r.level}${r.parent ? ` in ${r.parent}` : ''}` }))
  }
  if (set === 'markets') {
    const rows = await chQuery<{ id: number; n: string }>(
      c,
      `SELECT market_id AS id, market_name AS n FROM mapping.dict_market WHERE positionCaseInsensitive(market_name, {q:String}) > 0 ORDER BY length(n) LIMIT {lim:UInt32}`,
      params,
      settings,
    )
    return rows.map((r) => ({ id: String(r.id), name: r.n, entityType: 500, detail: 'Market' }))
  }
  // Many properties share a name (ESPN's networks, stations): the market tells them apart.
  const rows = await chQuery<{ id: number; n: string; market: string | null }>(
    c,
    `SELECT p.property_id AS id, any(p.master_n) AS n, any(m.market_name) AS market
     FROM reference.property_360 p LEFT JOIN mapping.dict_market m ON m.market_id = p.market_id
     WHERE positionCaseInsensitive(p.master_n, {q:String}) > 0 GROUP BY p.property_id ORDER BY length(n), n LIMIT {lim:UInt32}`,
    params,
    settings,
  )
  return rows.map((r) => ({ id: String(r.id), name: r.n, entityType: 373, detail: r.market && r.market !== 'National' ? `Property · ${r.market}` : 'Property · National' }))
}
