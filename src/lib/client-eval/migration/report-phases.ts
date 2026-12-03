/**
 * The Insights Studio phase a 360 report can migrate in (Scott, 1 December 2026), from the report-builder sheet
 * "Insights Studio report fields" (Google Sheet 1BkhZ_z_8-wsQtu8Lk5ge8WQUcelU3nUBcEZi83tz7Yg, read 1 December 2026, re-read 2 December):
 * its dimensions, metrics, media and configs tabs give each field a Phase, 1 to 4.
 *
 * A report needs every field it uses, so it migrates in the latest phase among its dimensions (rows, columns, pages
 * and filters), its measures and its options. Media are the exception: a report becomes useful once any of the media
 * it picks are in, so it takes the earliest phase among them (the later media are listed as arriving later).
 *
 * 360 names a field by its entity type (entmaj); each is mapped to the sheet's row by hand. A field the sheet does not
 * name is listed as unknown and the report is marked to review rather than guessed.
 */
import type { Described } from '@/lib/import360/decode'

export type Phase = 1 | 2 | 3 | 4

/**
 * What each phase brings and when it is expected (Scott, 3 December 2026: Phase 1 end of January, then one a month).
 * The summaries follow the tables below.
 */
export const PHASE_INFO: Record<Phase, { when: string; summary: string }> = {
  1: { when: 'End of January 2027', summary: 'TV, CTV, digital, search, social, radio and podcasts. Spend, units, impressions, GRPs, CPM/CPP and share of total, by brand, category, market, program, daypart and property.' },
  2: { when: 'End of February 2027', summary: 'Magazines and newspapers: pages, inches and print ad size. Cinema impressions and the broadcast calendar.' },
  3: { when: 'End of March 2027', summary: 'Out-of-home and cinema. Genre, league / event, seconds and average :30 spend and units.' },
  4: { when: 'End of April 2027', summary: 'The rest: clicks, growth %, device, creative attributes, print detail (section, zone, color, page), search keywords, mediator roles and promos.' },
}

/**
 * 360 entity type -> the sheet's field and its Phase (dimensions tab, column "Phase"; re-read 2 December 2026).
 * 360 has a second entity type (9xx) for several fields when they are used as a filter; both map to the same row.
 */
const DIMENSION: Record<number, [string, Phase]> = {
  700: ['Date', 1],
  703: ['Date', 1],
  747: ['Date', 1],
  798: ['Date & Time', 1],
  735: ['Month', 1],
  732: ['Quarter', 1],
  738: ['Annual', 1],
  797: ['Day of week', 1],
  107: ['Industry group', 1],
  105: ['Industry', 1],
  104: ['Industry', 1],
  103: ['Category', 1],
  904: ['Category', 1],
  135: ['Subcategory', 1],
  136: ['Subcategory', 1],
  935: ['Subcategory', 1],
  102: ['Parent brand', 1],
  903: ['Parent brand', 1],
  101: ['Subsidiary brand', 1],
  914: ['Subsidiary brand', 1],
  118: ['Brand', 1],
  920: ['Brand', 1],
  139: ['Brand', 1],
  932: ['Brand', 1],
  100: ['Product', 1],
  141: ['Product', 1],
  902: ['Product', 1],
  500: ['Market / Local markets', 1],
  912: ['Market / Local markets', 1],
  111: ['State', 1],
  303: ['National or local', 1],
  300: ['Media channel', 1],
  301: ['Media type', 1],
  413: ['Media type', 1],
  328: ['Media channel', 1],
  331: ['Media type', 1],
  476: ['Media owner', 1],
  477: ['Publisher / network', 1],
  478: ['Publisher / network', 1],
  373: ['Property', 1],
  921: ['Property', 1],
  379: ['Language', 1],
  325: ['Genre', 3],
  316: ['Daypart', 1],
  308: ['Daypart', 1],
  370: ['Device', 4],
  314: ['Length', 1],
  324: ['Program cluster', 4],
  310: ['Program type', 1],
  909: ['Program type', 1],
  309: ['Program', 1],
  907: ['Program', 1],
  305: ['Affiliate', 1],
  361: ['Pod placement', 1],
  362: ['Pod position', 1],
  363: ['Pod position', 1],
  364: ['Pod position', 1],
  407: ['Site category', 4],
  408: ['Parent site', 4],
  480: ['Mediator', 1],
  484: ['Mediator role', 4],
  485: ['Mediator role', 4],
  482: ['Direct or indirect', 1],
  481: ['Deployment chain', 4],
  483: ['Transaction type', 4],
  338: ['Ad size (digital)', 1],
  339: ['Ad type (digital)', 1],
  345: ['Magazine ad type', 4],
  346: ['Ad color', 4],
  344: ['Section', 4],
  354: ['Section', 4],
  495: ['Percent of book', 4],
  493: ['Total book', 4],
  341: ['Zone', 4],
  343: ['Edition type', 4],
  353: ['Page number', 4],
  443: ['Search keyword', 4],
  445: ['Search URL', 4],
  384: ['Outdoor ad type', 4],
  470: ['Cinema ad type', 4],
  431: ['Format (radio / other)', 4],
  329: ['League / Event', 3],
  320: ['First appear date', 1],
  // In the sheet with no phase yet: the last phase for now (Scott, 2 December 2026).
  319: ['Creative attributes', 4],
  311: ['Ad Code', 1],
  460: ['Ad Code', 1],
  321: ['Ad Code', 1],
  322: ['Ad Code', 1],
  438: ['Ad Code', 1],
  35: ['Missed business', 1],
}

/**
 * 360 measure (entmaj 8xx) -> the metrics tab's field and Phase. Ratings, impressions, CPM and CPP "support
 * demographic groups" (the sheet's notes), so a demographic target takes the measure's phase. The value measures
 * (845-847) are 360's spend, units and impressions shown as values, so they take those phases.
 */
const METRIC: Record<number, [string, Phase]> = {
  800: ['Spend', 1],
  845: ['Spend', 1],
  801: ['Units', 1],
  846: ['Units', 1],
  802: ['Ratings / GRP (linear)', 1],
  823: ['National GRP', 1],
  820: ['GRP equivalent (GRPE)', 1],
  803: ['Impressions (linear TV)', 1],
  819: ['Impressions equivalent (IMPE)', 1],
  837: ['Impressions (digital)', 1],
  847: ['Impressions (digital)', 1],
  843: ['Impressions (cinema)', 2],
  805: ['CPM (linear)', 1],
  804: ['CPP (linear)', 1],
  821: ['CPPE (linear)', 1],
  822: ['CPME (linear)', 1],
  806: ['Seconds', 3],
  818: ['Avg 30 Spend', 3],
  817: ['Avg 30 Units', 3],
  807: ['Pages (print)', 1],
  827: ['Inches (print)', 2],
  808: ['Ad size (print, magazine)', 2],
  // In the sheet with no phase yet: the last phase for now (Scott, 2 December 2026).
  838: ['Clicks', 4],
}

/**
 * Calculations on a measure (360 calc names). Growth is in the sheet with no phase yet, so the last phase for now;
 * share of total (360's horizontal and vertical %) is not in the sheet and is assumed Phase 1 (Scott, 2 December 2026).
 */
const CALC: Array<[RegExp, string, Phase | null]> = [
  [/growth/i, 'Growth %', 4],
  [/horizontal|vertical|%/i, 'Share of total %', 1],
]

/** Legacy media names (360's submedia and media) -> the media tab's phase. */
export function mediaPhase(name: string): Phase | null {
  const n = name.toLowerCase()
  if (/outdoor|out-of-home|cinema/.test(n)) return 3
  if (/magazine|newspaper|usa today|wall street|nyt|journal/.test(n)) return 2
  if (/tv|syndication|cable|avod|ctv|streaming|browser|mobile|display|video|search|social|tiktok|native|radio|podcast|app/.test(n)) return 1
  return null
}

/** Selections that are 360's defaults rather than a choice the user made. */
const DEFAULT_SELECTIONS = new Set([333])

export interface ReportPhase {
  /** The latest phase among the fields the sheet names; with unknown fields it may be later still. */
  phase: Phase
  /** The fields that set the phase, "Genre (3)". */
  because: string[]
  /** Fields the sheet does not name: the report is to review. */
  unknown: string[]
  /** Media picked that arrive after the report's phase. */
  laterMedia: string[]
}

export function reportPhase(d: Described, typeName: (e: number) => string | undefined, calcName: (id: number) => string | undefined = () => undefined): ReportPhase {
  const fields = new Map<string, Phase>()
  const unknown = new Set<string>()
  const add = (e: number, label: string, table: Record<number, [string, Phase]>) => {
    const hit = table[e]
    if (hit) fields.set(hit[0], hit[1])
    else unknown.add(label)
  }
  for (const x of [...d.rows, ...d.columns, ...d.pages]) add(x.e, x.label, x.e >= 800 && x.e < 900 ? METRIC : DIMENSION)
  for (const x of d.data) {
    add(x.e, x.label, METRIC)
    if (!x.calc) continue
    const name = calcName(x.calc) ?? ''
    const hit = CALC.find(([re]) => re.test(name))
    if (hit?.[2]) fields.set(hit[1], hit[2])
    else unknown.add(hit?.[1] ?? (name || `Calculation ${x.calc}`))
  }
  for (const s of d.selections) if (!DEFAULT_SELECTIONS.has(s.e) && s.e !== 301 && s.e !== 300 && (s.picked.length || s.excluded.length)) add(s.e, s.label, DIMENSION)
  // Time: a broadcast calendar is a config of phase 2; any other period is a date (phase 1).
  if (d.time.e != null && /broadcast/i.test(typeName(d.time.e) ?? '')) fields.set('Broadcast calendar', 2)
  if (d.includePromos) fields.set('Promos', 4)

  const media = d.selections.filter((s) => s.e === 301 || s.e === 300).flatMap((s) => s.picked.map((p) => p.name))
  const phased = media.map((m) => [m, mediaPhase(m)] as const).filter((x): x is readonly [string, Phase] => x[1] != null)
  const mediaMin = phased.length ? (Math.min(...phased.map((x) => x[1])) as Phase) : null
  if (mediaMin && mediaMin > 1) fields.set('Media', mediaMin)

  const top = fields.size ? (Math.max(...fields.values()) as Phase) : 1
  const because = [...fields].filter(([, p]) => p === top && top > 1).map(([f, p]) => `${f} (${p})`)
  const laterMedia = [...new Set(phased.filter((x) => x[1] > top).map((x) => x[0]))]
  return { phase: top, because, unknown: [...unknown], laterMedia }
}
