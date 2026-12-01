/**
 * The commercial team's migration rules, as written on the "Migration Rules" and "Holdco Overrides" tabs of the
 * Competitive Intel Migration Account List (Google Sheet 1CVbN-mZ1nymxRB0VGWgQdsWS1bF1frUlWL1s6dcp9xU), copied
 * 1 December 2026. Scott, 1 December 2026: these replace every package rule the plans had before, and he will say
 * here when the sheet's rules change. Change this file to match, and bump RULES_AS_OF, which re-queues every plan.
 *
 * The rules read the sheet's own inputs for each Salesforce account (ARR, platforms held, data feed), loaded by
 * `npm run load:migration-list` into ce_migration_list. On the 1 December copy they reproduce the sheet's
 * Commercial, Competitive and Creative columns for all 518 accounts, and its cohorts for all but two rows whose
 * cohort is typed as text ("W2 Medium Complexity", the same cohort 2). tests/migration-rules.test.ts keeps them so.
 */

/** When the rules below were copied from the sheet. Part of every plan's inputs hash. */
export const RULES_AS_OF = '2026-12-01'

/** "Classic ARR threshold for adding Competitive". Total ARR is account-level contract ARR, not Classic ARR alone. */
export const COMPETITIVE_ARR = 25_000

/** "Holdco ultimate parents": accounts rolling up to these go to the Holdcos cohort. Salesforce ultimate parent names. */
export const HOLDCO_PARENTS = [
  'Omnicom Media Group Holdings, Inc.',
  'WPP',
  'Publicis Groupe S.A.',
  'Havas Media',
  'Interpublic Group (IPG) FCB',
  'IPG Media Lab',
  'Stagwell Global LLC',
]

/** The Holdco Overrides tab, by Salesforce account id: Include makes a holdco account, Exclude never one. */
export const HOLDCO_OVERRIDES: Record<string, { account: string; action: 'include' | 'exclude'; basis: string }> = {
  '001Rl00000ExvauIAB': { account: 'GTB Agency, LLC- Ford (GroupM/WPP)', action: 'include', basis: 'WPP Media (GroupM) agency' },
  '001Rl00000ExvRVIAZ': { account: 'Initiative Media, LLC', action: 'include', basis: 'IPG Mediabrands agency; IPG acquired by Omnicom (Nov 2025)' },
  '001Rl00000ExvhZIAR': { account: 'Merkley + Partners', action: 'include', basis: 'Omnicom agency (DAS Group)' },
  '001Rl00000tlmSHIAY': { account: 'Omnicom Media Group / PHD USA', action: 'include', basis: 'Omnicom Media Group agency' },
  '001Rl00000ExuFFIAZ': { account: 'OMG23', action: 'include', basis: 'Omnicom Media Group dedicated unit (Disney)' },
  '001Rl00000ExvNQIAZ': { account: 'The Martin Agency', action: 'include', basis: 'IPG agency; now Omnicom' },
  '001Rl00000ExvIcIAJ': { account: 'BBDO', action: 'include', basis: 'Omnicom creative network' },
  '001Rl00000ExqUXIAZ': { account: 'Rapp Worldwide', action: 'include', basis: 'Omnicom agency' },
  '0010d00001IpcMFAAZ': { account: 'Epsilon Data Management, LLC', action: 'include', basis: 'Acquired by Publicis Groupe (2019)' },
  '001Rl00000Exp5cIAB': { account: 'Team One Advertising', action: 'include', basis: 'Saatchi & Saatchi / Publicis agency' },
  '001Rl00000Exs8tIAB': { account: 'Dentsu Media (Formerly Merkle)', action: 'include', basis: 'Dentsu (Merkle)' },
  '001Rl00001RZbpRIAT': { account: 'Dentsu International Americas, LLC', action: 'include', basis: 'Dentsu' },
  '001Rl00000Exs8KIAR': { account: 'Dentsu International Limited', action: 'include', basis: 'Dentsu' },
  '001Rl00000ExvJ7IAJ': { account: 'Dentsu Creative', action: 'include', basis: 'Dentsu' },
  '001Rl00000Exv9NIAR': { account: 'R/GA Media Group, Inc.', action: 'exclude', basis: 'IPG sold R/GA to Truelink Capital (Mar 2025)' },
  '001Rl00000ExqSEIAZ': { account: 'EP+Co', action: 'exclude', basis: 'Acquired by Bond Brand Loyalty, left Omnicom (Nov 2026)' },
  '001Rl00000ExvSlIAJ': { account: 'Attivo Marketing Services (Hill Holliday)', action: 'exclude', basis: 'IPG sold Hill Holliday to Attivo Group (Jan 2024)' },
}

/** A platform as the sheet records it: held in full (Y), not held (N), or only a media add-on. */
export type Holding = 'Y' | 'N' | 'Media Add-On'

/** One Salesforce account on the sheet's Account List: the rules' inputs and the sheet's schedule for it. */
export interface ListAccount {
  sfdcId: string
  name: string
  type: string | null
  tier: string | null
  arr: number
  ultimateParent: string | null
  p360: Holding
  classic: Holding
  winmo: Holding
  magnifier: Holding
  dataFeed: boolean
  /** Inputs the sheet takes from Salesforce lists (DQ cases, OBO opportunities), kept as the sheet has them. */
  dataConcern: boolean
  accountSwitching: boolean
  /** The sheet's schedule, shown as it is. */
  readyDate: string | null
  gatedBy: string | null
  usersToMigrate: number | null
  weeks: number | null
  complete: string | null
  migrationTier: string | null
  approach: string | null
  csm: string | null
  notes: string | null
  /** What the sheet itself worked out, kept to check the rules here against (tests, the loader's report). */
  sheet: { commercial: boolean; competitive: boolean; creative: boolean; cohort: string | null }
}

export type PackageKey = 'commercial' | 'competitive' | 'creative'
export interface RulePackage {
  key: PackageKey
  why: string
}

const PLATFORM = { p360: '360', classic: 'MediaRadar Classic', winmo: 'Winmo', magnifier: 'Magnifier' } as const
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`

/** The platforms an account holds in full: media add-ons do not count (sheet: "not counted toward Commercial or Competitive"). */
export function fullPlatforms(a: ListAccount): Array<keyof typeof PLATFORM> {
  return (Object.keys(PLATFORM) as Array<keyof typeof PLATFORM>).filter((k) => a[k] === 'Y')
}

/**
 * The sheet's rule table:
 *   Magnifier -> Creative; Classic below the threshold -> Commercial; Classic at or above it -> Commercial and
 *   Competitive; Winmo -> Commercial; 360 -> Competitive (and so 360 + Classic, 360 + Winmo -> both).
 *   Data Feed only -> none (its own wave). Media add-ons (360 or Classic without the full platform) count toward
 *   neither, so Magnifier with only a narrow 360 or Classic gets Creative only.
 */
export function packagesFor(a: ListAccount): RulePackage[] {
  const out: RulePackage[] = []
  if (a.classic === 'Y' || a.winmo === 'Y') {
    const from = [a.classic === 'Y' ? PLATFORM.classic : '', a.winmo === 'Y' ? PLATFORM.winmo : ''].filter(Boolean).join(' and ')
    out.push({ key: 'commercial', why: `${from} ${a.classic === 'Y' && a.winmo === 'Y' ? 'move' : 'moves'} to Commercial.` })
  }
  if (a.p360 === 'Y') out.push({ key: 'competitive', why: '360 moves to Competitive.' })
  else if (a.classic === 'Y' && a.arr >= COMPETITIVE_ARR)
    out.push({ key: 'competitive', why: `MediaRadar Classic with total ARR of ${money(a.arr)}, at or above ${money(COMPETITIVE_ARR)}, adds Competitive.` })
  if (a.magnifier === 'Y') out.push({ key: 'creative', why: 'Magnifier moves to Creative.' })
  return out
}

/** Why an account gets nothing, or less than its platforms suggest, in the sheet's words. */
export function packageCaveats(a: ListAccount): string[] {
  const out: string[] = []
  const addOns = (['p360', 'classic'] as const).filter((k) => a[k] === 'Media Add-On').map((k) => PLATFORM[k])
  if (addOns.length) out.push(`${addOns.join(' and ')} ${addOns.length === 1 ? 'is a media add-on' : 'are media add-ons'} only (no full platform): not counted toward Commercial or Competitive; review case by case.`)
  if (a.magnifier === 'Y' && addOns.length && fullPlatforms(a).length === 1) out.push('Magnifier with only a narrow 360 or Classic: Creative only; needs confirmation.')
  if (a.classic === 'Y' && a.p360 !== 'Y' && a.arr < COMPETITIVE_ARR) out.push(`MediaRadar Classic with total ARR of ${money(a.arr)}, below ${money(COMPETITIVE_ARR)}: Commercial only.`)
  if (a.dataFeed && !fullPlatforms(a).length) out.push('Data feed only: no packages; handled as its own wave.')
  return out
}

export type Cohort = '5' | '4' | '3' | '2' | '1' | 'Review'
export const COHORT_LABEL: Record<Cohort, string> = {
  '5': '5 Holdcos',
  '4': '4 Data feeds + custom',
  '3': '3 Creative-Forward',
  '2': '2 Medium Complexity',
  '1': '1 Low Complexity',
  Review: 'Review',
}

export function isHoldco(a: Pick<ListAccount, 'sfdcId' | 'ultimateParent'>): boolean {
  const o = HOLDCO_OVERRIDES[a.sfdcId]
  if (o) return o.action === 'include'
  return !!a.ultimateParent && HOLDCO_PARENTS.includes(a.ultimateParent)
}

/** The sheet's cohorts, applied top-down, first match wins. */
export function cohortOf(a: ListAccount): Cohort {
  const full = fullPlatforms(a)
  if (isHoldco(a)) return '5'
  if (a.dataFeed) return '4'
  if (a.magnifier === 'Y' && full.length > 1) return '3'
  if (full.length >= 2 && a.magnifier !== 'Y') return '2'
  if (full.length === 1 && /publisher|other/i.test(a.type ?? '')) return '2'
  if (full.length === 1) return '1'
  return 'Review'
}

/**
 * A plan account's packages from the list accounts behind it: every package any of them gets. With none (the
 * client is not on the list), the same rules on the platforms Client Evaluation sees, which cannot know ARR or
 * add-ons: Classic gets Commercial only, and the plan asks for the list to be checked.
 */
export function planPackages(rows: ListAccount[], platforms: Iterable<string>): { packages: RulePackage[]; caveats: string[]; onList: boolean } {
  const out: RulePackage[] = []
  const put = (p: RulePackage, who: string | null) => {
    if (!out.some((x) => x.key === p.key)) out.push({ key: p.key, why: who ? `${who}: ${p.why}` : p.why })
  }
  if (rows.length) {
    const several = rows.length > 1
    for (const a of rows) for (const p of packagesFor(a)) put(p, several ? a.name : null)
    const caveats = rows.flatMap((a) => packageCaveats(a).map((c) => (several ? `${a.name}: ${c}` : c)))
    return { packages: out, caveats, onList: true }
  }
  const has = new Set(platforms)
  if (has.has('classic')) put({ key: 'commercial', why: 'MediaRadar Classic moves to Commercial.' }, null)
  if (has.has('360')) put({ key: 'competitive', why: '360 moves to Competitive.' }, null)
  if (has.has('magnifier')) put({ key: 'creative', why: 'Magnifier moves to Creative.' }, null)
  const caveats = has.has('classic') && !has.has('360') ? [`Its ARR is not known here: MediaRadar Classic with total ARR of ${money(COMPETITIVE_ARR)} or more also gets Competitive.`] : []
  return { packages: out, caveats, onList: false }
}

/** The sheet's cohort cell as one of ours: "W2 Medium Complexity" is cohort 2. */
export function sheetCohort(v: string | null): Cohort | null {
  const m = String(v ?? '').match(/[1-5]/)
  if (m) return m[0] as Cohort
  return /review/i.test(v ?? '') ? 'Review' : null
}
