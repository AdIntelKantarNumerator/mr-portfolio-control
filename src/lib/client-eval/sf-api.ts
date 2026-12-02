/**
 * Read-only Salesforce (Scott, 2 December 2026: "READ ONLY salesforce integration"). Client-credentials OAuth and SOQL
 * SELECT, nothing else: the tool never writes to Salesforce; its exports are used to update it instead.
 *
 * Used by the laptop loader (scripts/load-salesforce.ts, credentials from ../.salesforce-prod.env) and, when this
 * deployment has SALESFORCE_DOMAIN / SALESFORCE_CLIENT_ID / SALESFORCE_CLIENT_SECRET, by the app to verify an account
 * typed in by hand. Without them the app verifies against the loaded snapshot (ce_sf_accounts, every account).
 */

export interface SfConfig {
  domain: string
  clientId: string
  clientSecret: string
}

type Rec = Record<string, unknown>

/** The account team: Salesforce's user fields on Account, in the order the list shows them. */
export const REP_FIELDS: Array<[string, string]> = [
  ['Owner', 'Owner'],
  ['Client_Partner__r', 'Client Partner'],
  ['Client_Partner_2__r', 'Client Partner 2'],
  ['Account_Manager__r', 'CSM'],
  ['Customer_Success_Manager_2__r', 'CSM 2'],
  ['Buy_Side_Rep__r', 'Brand & Agency Rep'],
  ['Sell_Side_Rep__r', 'Publisher & AdTech Rep'],
  ['Auxiliary_Rep__r', 'Auxiliary Rep'],
  ['Market_Research_Consulting_Rep__r', 'Specialty Sales Rep'],
  ['Canada_Rep__r', 'Canada Rep'],
  ['BDR__r', 'BDR'],
  ['onboarding_manager__r', 'Onboarding Manager'],
]

export const ACCOUNT_SELECT = `SELECT Id, Name, Type, Client_Segment__c, CE_Segment__c, Line_of_Business__c, ARR_Current_Year__c, Client_Partner_Tier__c,
  Next_Renewal_Date__c, Website, ParentId, churnzero_vx1_external_id__c, churnzero_vx2_external_id__c, ${REP_FIELDS.map(([f]) => `${f}.Name`).join(', ')}
  FROM Account`

const s = (v: unknown) => (v == null || v === '' ? null : String(v).trim())

/** An Account record as ce_sf_accounts keeps it (members and how are the loader's). */
export function accountRow(r: Rec, source: 'production' | 'sandbox') {
  const reps = REP_FIELDS.map(([f, role]) => ({ role, name: s((r[f] as Rec | null)?.Name) })).filter((x): x is { role: string; name: string } => !!x.name)
  return {
    sfdcId: String(r.Id),
    name: s(r.Name) ?? String(r.Id),
    owner: reps.find((x) => x.role === 'Owner')?.name ?? null,
    csm: reps.find((x) => x.role === 'CSM')?.name ?? null,
    segment: s(r.Client_Segment__c),
    ceSegment: s(r.CE_Segment__c),
    lineOfBusiness: s(r.Line_of_Business__c),
    arr: Number(r.ARR_Current_Year__c) || null,
    tier: s(r.Client_Partner_Tier__c),
    vx1: s(r.churnzero_vx1_external_id__c),
    vx2: s(r.churnzero_vx2_external_id__c),
    type: s(r.Type),
    contractEnd: s(r.Next_Renewal_Date__c),
    website: s(r.Website),
    parentId: s(r.ParentId),
    reps,
    source,
  }
}

export function sfConfigFromEnv(env: Record<string, string | undefined> = process.env): SfConfig | null {
  const domain = env.SALESFORCE_DOMAIN?.trim()
  const clientId = env.SALESFORCE_CLIENT_ID?.trim()
  const clientSecret = env.SALESFORCE_CLIENT_SECRET?.trim()
  return domain && clientId && clientSecret ? { domain, clientId, clientSecret } : null
}

/** A SOQL SELECT, every page. Refuses anything else. */
export async function soql(cfg: SfConfig, q: string, timeoutMs = 60_000): Promise<Rec[]> {
  if (!/^\s*select\b/i.test(q)) throw new Error('Salesforce: SELECT only.')
  const signal = AbortSignal.timeout(timeoutMs)
  const host = cfg.domain.replace(/^https?:\/\//, '').replace(/\/+$/, '')
  const tok = (await fetch(`https://${host}/services/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.clientId, client_secret: cfg.clientSecret }),
    signal,
  }).then((r) => r.json())) as { access_token?: string; instance_url?: string; error_description?: string }
  if (!tok.access_token || !tok.instance_url) throw new Error(`Salesforce sign-in failed: ${tok.error_description ?? 'no token'}`)
  const auth = { authorization: `Bearer ${tok.access_token}` }
  const versions = (await fetch(`${tok.instance_url}/services/data/`, { headers: auth, signal }).then((r) => r.json())) as Array<{ version: string }>
  const v = versions.map((x) => x.version).sort((a, b) => Number(b) - Number(a))[0]
  type Page = { records?: Rec[]; nextRecordsUrl?: string }
  let r = (await fetch(`${tok.instance_url}/services/data/v${v}/query?q=${encodeURIComponent(q)}`, { headers: auth, signal }).then((x) => x.json())) as Page | Array<{ message?: string }>
  if (Array.isArray(r)) throw new Error(`Salesforce: ${r[0]?.message ?? 'query failed'}`)
  const out = [...(r.records ?? [])]
  while (r.nextRecordsUrl) {
    r = (await fetch(`${tok.instance_url}${r.nextRecordsUrl}`, { headers: auth, signal }).then((x) => x.json())) as Page
    out.push(...(r.records ?? []))
  }
  return out
}

/** A Salesforce account id: 15 or 18 letters and digits, starting 001 (Account). */
export const looksLikeAccountId = (x: string) => /^001[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(x.trim())
