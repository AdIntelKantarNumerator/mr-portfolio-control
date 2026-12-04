/**
 * A Migration Plan (Scott, 23 November 2026): what one client becomes in
 * Insights Studio. Every fact in it comes from the data; the model only
 * chooses among options the code worked out, and reviews the result.
 */
import type { MediaChange } from '../media-map'
import type { Platform } from '../types'
import type { SearchAlert, Tier } from '../tier-labels'
import type { AccountType, CountryCode, Role, SetKey } from './catalog'

/**
 * 6 (3 December 2026): GPC category entitlements for brand clients' 360 restrictions; structured lifted restrictions.
 * 7 (same day): Magnifier "access today" workspaces drop the categories the entitlement already holds.
 * 8 (same day): the GPC category limit carries each category's GPC taxonomy node id, which the entitlement writer
 *   writes as the account's category rules.
 * 9 (same day): holding companies' 360 market and property limits carry every item (not the first 40) and their ids,
 *   for the entitlement writer's Market and Property rules; Magnifier's market codes carry market ids too, and a
 *   Magnifier account's markets stay a limit when its advertisers become GPC categories.
 */
export const PLAN_VERSION = 9

/** A choice and why it was made. */
export interface Reasoned<T> {
  value: T
  why: string
}

export interface PlanMedia {
  id: number
  name: string
  type: string
  /** kept: they have it today; added: new to them; premium: kept because they have it today. */
  status: 'kept' | 'added' | 'premium'
}

/** One Insights Studio client account under the organization. */
export interface PlanAccount {
  key: string
  name: string
  /** The name the builder gave it, when a reviewer renamed it (edits.ts). */
  renamedFrom?: string
  type: Reasoned<AccountType>
  /** The legacy accounts it replaces, "platform:id". */
  from: Array<{ key: string; platform: Platform; name: string; activeUsers: number }>
  why: string
  contract: { lookbackYears: Reasoned<number>; includePreliminary: Reasoned<boolean> }
  /** starting: the package the account's applications stand for (Competitive for 360/Classic, Creative for Magnifier), not a gain. */
  packages: Array<{ key: string; name: string; kind: 'base' | 'add_on'; why: string; starting?: boolean }>
  coverage: {
    media: PlanMedia[]
    /** Media in Insights Studio's catalogue but left out: premium they lack today. */
    withheld: Array<{ name: string; why: string }>
    countries: Array<{ code: CountryCode; name: string; why: string }>
    /** Restrictions today that the plan does not carry into the entitlement (they become workspaces). */
    widened: string[]
    /**
     * The same, structured (3 December 2026): the legacy account ("platform:id"), the restriction, its first items and
     * how many; the page lists every item on request (op=restrictions). Absent on older plans.
     */
    removed?: Array<{ key: string; platform: Platform; account: string; type: string; items: string[]; total: number }>
    /** Legacy accounts whose advertiser and category restrictions became the GPC category entitlement. */
    entitled?: string[]
    /**
     * Restrictions kept on the entitlement (agency holding companies): the account sees only these advertisers
     * and categories in Insights Studio, Creative Intel included.
     */
    limits?: Array<{
      label: string
      items: string[]
      total: number
      /**
       * What the entitlement writer writes it as (plan version 9): gpc, the GPC category limit; market, a 360 market
       * or Magnifier market limit; property, a 360 property limit. Absent: not written (it is reported instead).
       */
      kind?: 'gpc' | 'market' | 'property'
      /**
       * Each item's id, in the order of items; null where none was found. gpc: the GPC taxonomy node id
       * (global_catalog.taxonomy_node, the entitlement database's category node id). market: the global market id
       * (reference.global_market, the entitlement database's too): 360's own, Magnifier's codes through
       * magnifier-markets.ts, -1 for national. property: 360's property id, for reference only:
       * the entitlement database's property ids are its own, so the writer matches properties by name.
       */
      ids?: Array<number | null>
    }>
    /** Why the account is limited, when it is for a reason beyond keeping today's restrictions. */
    limitsWhy?: string
  }
  seats: number
}

export interface PlanUser {
  key: string
  name: string
  email: string | null
  account: string | null
  role: Reasoned<Role>
  create: Reasoned<boolean>
  lastSeen: string | null
  logins: Array<{ platform: Platform; account: string; login: string | null; lastSeen: string | null; active: boolean }>
}

export interface PlanWorkspaceItem {
  entityType: number
  name: string
  /** Where it came from: platform, the legacy list and id; "edit" for one added in review (edits.ts). */
  legacy: { platform: Platform | 'edit'; list: string; id: string }
  /** The Insights Studio (GPC) id, when it could be matched; null otherwise. */
  gpc: { id: string; name: string; how: string; guess?: boolean } | null
  /** Added in review (edits.ts). */
  added?: boolean
}

export interface PlanWorkspace {
  key: string
  account: string
  name: string
  source: string
  users: string[]
  sets: Array<{ set: SetKey; items: PlanWorkspaceItem[]; more: number }>
  why: string
  /** "Don't migrate", set in review (edits.ts). */
  skip?: boolean
}

/**
 * A Magnifier saved search to recreate as an Insights Studio saved view (Creative Intel keeps saved views as
 * isappdata.dashboard rows of type 4; Insights Studio has no "saved searches"). Since 1 December 2026 only tiers 1
 * and 2 migrate (search-tiers.ts), one per owner; before, every search saved or updated in 2026.
 */
export interface PlanSavedView {
  key: string
  /** The plan user it belongs to. */
  user: string
  account: string | null
  title: string
  report: string | null
  country: string | null
  period: string | null
  keyword: string | null
  shared: boolean
  updated: string | null
  filters: Array<{ label: string; items: string[]; excluded: string[]; total: number }>
  media: string[]
  tier?: Tier
  why?: string
  lastActivity?: string | null
  /** Its Magnifier alerts. One running on schedule is recreated as an Insights Studio alert, once those exist. */
  alerts?: SearchAlert[]
}

/**
 * A 360 report used in 2026, proposed for migration (Scott, 24 November 2026). It can move only once Insights
 * Studio has its report builder, which does not exist yet: the tab is the list to migrate then.
 */
export interface PlanReport {
  key: string
  user: string
  account: string | null
  name: string
  type: string
  lastUsed: string | null
  /** 360's key, "mnemonic:reportset_id". */
  id?: string
  /** The Insights Studio phase it can migrate in (report-phases.ts); absent before 1 December 2026 or when unread. */
  phase?: 1 | 2 | 3 | 4
  /** What sets the phase, fields the sheet does not name, and media that arrive later. */
  phaseWhy?: { because: string[]; unknown: string[]; laterMedia: string[] }
}

export interface PlanImpact {
  media: Array<{ platform: Platform; change: MediaChange }>
  gains: string[]
  losses: string[]
  /** Lost today only because Insights Studio does not have it yet (1 December 2026); older plans keep these in losses. */
  comingSoon?: string[]
  /** What Insights Studio V1 cannot express that they have today. */
  notInV1: string[]
}

export interface PlanListInfo {
  /** rules.ts RULES_AS_OF. */
  rulesAsOf: string
  accounts: Array<{
    sfdcId: string
    name: string
    type: string | null
    tier: string | null
    arr: number
    /** rules.ts COHORT_LABEL. */
    cohort: string
    holdco: boolean
    platforms: string
    dataConcern: boolean
    accountSwitching: boolean
    readyDate: string | null
    gatedBy: string | null
    usersToMigrate: number | null
    weeks: number | null
    complete: string | null
    migrationTier: string | null
    approach: string | null
    csm: string | null
    notes: string | null
    /** How it was matched to Client Evaluation. */
    how: string | null
  }>
}

export interface PlanReview {
  verdict: 'ok' | 'check' | 'problem'
  issues: string[]
  model: string | null
}

export interface MigrationPlan {
  version: number
  clientId: string
  client: string
  /** The client name the builder gave, when a reviewer renamed it (edits.ts). */
  clientRenamedFrom?: string
  built: string
  depth: 'full' | 'light'
  summary: string[]
  organization: { name: string; why: string }
  accounts: PlanAccount[]
  users: PlanUser[]
  workspaces: PlanWorkspace[]
  /** How the accounts were planned (holding company, market accounts, or the model's split), and why. */
  mode?: { kind: 'holding' | 'markets' | 'standard'; why: string }
  /** Legacy accounts left out: inactive, or dormant (no login in 12 months and nothing run in 2026). */
  notMigrated?: Array<{ name: string; platform: Platform; why: string }>
  /** Why the legacy accounts are one client: the grouping's links between them (Client Evaluation's matching). */
  grouping?: Array<{ a: string; b: string; why: string }>
  /** Absent on plans built before 24 November 2026. */
  savedViews?: PlanSavedView[]
  /** 360 reports used in 2026; absent on plans built before 24 November 2026. */
  reports?: PlanReport[]
  /** Magnifier saved searches on the plan's accounts that do not migrate, by tier, with the alerts on them (1 December 2026). */
  searchesLeft?: Array<{ tier: Tier; searches: number; alerts: number }>
  /**
   * The commercial team's Migration Account List behind the plan (1 December 2026): its Salesforce accounts, with
   * the cohort the rules give and the sheet's schedule. Absent on older plans; empty accounts when not on the list.
   */
  migrationList?: PlanListInfo
  impact: PlanImpact
  checklist: string[]
  review: PlanReview
  /** Advertisers to lead the Impact Deck with, per platform: the legacy ids the plan found most used. */
  deckFocus: Array<{ platform: Platform; taxonomy: 'VX1' | 'VX2'; items: Array<{ id: string; name: string }> }>
  notes: string[]
}
