/**
 * Winmo, the fourth platform (Scott, 3 December 2026): its entitlements live in Salesforce, so its snapshot is read
 * from there, read only (sf-api.ts).
 *
 * Users are the contacts marked "Platform Access: Winmo = Active" (321 when first read), and their accounts are the
 * Salesforce accounts they belong to; a Winmo account is "winmo:<Salesforce account id>", so it matches its own
 * Salesforce account. Winmo has two products (Scott): Winmo, the contacts database (a Contacts client), and Edge, the
 * news (a News client); many have both. Salesforce marks them on the account (*F-Winmo, *F-WinmoEdge) and Edge on
 * the contact too (*S-WinmoEdge User), but the account flags are the same on almost every account (283 of 321 users),
 * so they cannot tell the two apart. Until Scott confirms where Winmo records it, every user has both (Scott,
 * 3 December 2026: "for now assume everyone gets both").
 *
 * Salesforce's Winmo usage figures stopped on 17 December 2025, and its contacts' last logins are mostly blank, so
 * last sign-ins come from the shared SSO pool instead (cognito-signins.ts), as for Magnifier.
 */
import { soql, type SfConfig } from './sf-api'
import type { AccountSnap, Progress, Snapshot, UserSnap } from './types'

type Rec = Record<string, unknown>
const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const b = (v: unknown) => v === true
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const day = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 10) : null)

/** Account flags, in the order the page lists them, with the names Winmo's team uses. */
export const WINMO_FEATURES: Array<[string, string]> = [
  ['F_HubIgnite__c', 'Winmo (contacts)'],
  ['F_DailyVista__c', 'Edge (news)'],
  ['F_Winmo_Reveal__c', 'Winmo Reveal'],
  ['F_RB2B__c', 'WinmoReveal (RB2B)'],
  ['F_Winmo_Answers__c', 'Winmo Answers'],
  ['F_API_Premium__c', 'API Premium'],
  ['F_API_Business_Only__c', 'API Business Only'],
  ['F_Salesforce__c', 'Salesforce export'],
  ['F_Hubspot__c', 'HubSpot export'],
  ['F_Dynamics__c', 'Dynamics export'],
  ['F_SF_Export__c', 'SF Export'],
  ['F_Bombora__c', 'Intent'],
  ['F_Email_Predict__c', 'Email Predict'],
  ['F_Personality__c', 'Personality'],
  ['F_Key_Accounts__c', 'Key Accounts'],
  ['F_Martech__c', 'Martech'],
  ['F_Search_Spend__c', 'Search Spend'],
  ['F_Brand_Level_Ad_Spend__c', 'Brand Level Ad Spend'],
  ['F_Canada__c', 'Canada'],
  ['F_SAML_SSO_Only_Login__c', 'SSO only'],
]

const ACCOUNT_FIELDS = [
  'Id', 'Name', 'Website', 'Account_ID_Winmo__c', 'Winmo_Customer__c', 'Platform_Winmo__c', 'UK_Client__c',
  'Sub_Type__c', 'Sub_Start__c', 'Sub_End__c', 'Sub_Add_on__c', 'S_Total_Downloads_Allowed__c',
  ...WINMO_FEATURES.map(([f]) => f),
]
const CONTACT_FIELDS = [
  'Id', 'AccountId', 'Name', 'Email', 'S_Username__c', 'S_Account_Admin__c', 'DV_User__c', 'S_Suspend_User__c',
  'S_User_Last_Login_Date_Time__c', 'S_User_Logins__c', 'CreatedDate',
]

export async function loadWinmo(cfg: SfConfig, progress: Progress): Promise<Snapshot> {
  await progress('Reading Winmo users from Salesforce')
  const contacts = await soql(cfg, `SELECT ${CONTACT_FIELDS.join(', ')} FROM Contact WHERE Platform_Access_Winmo__c = 'Active' AND AccountId != null`)
  const ids = [...new Set(contacts.map((c) => String(c.AccountId)))]
  await progress('Reading their accounts', 0, ids.length)
  const accounts: Rec[] = []
  for (let i = 0; i < ids.length; i += 200) {
    accounts.push(...(await soql(cfg, `SELECT ${ACCOUNT_FIELDS.join(', ')} FROM Account WHERE Id IN (${ids.slice(i, i + 200).map((x) => `'${x.replace(/[^A-Za-z0-9]/g, '')}'`).join(',')})`)))
    await progress('Reading their accounts', Math.min(i + 200, ids.length), ids.length)
  }
  const today = new Date().toISOString().slice(0, 10)
  const byAccount = new Map<string, Rec[]>()
  for (const c of contacts) (byAccount.get(String(c.AccountId)) ?? byAccount.set(String(c.AccountId), []).get(String(c.AccountId))!).push(c)

  const users: UserSnap[] = []
  const accts: AccountSnap[] = accounts.map((a) => {
    const id = String(a.Id)
    const people = byAccount.get(id) ?? []
    const contactsUsers: string[] = []
    const edgeUsers: string[] = []
    const admins: string[] = []
    for (const c of people) {
      const cid = String(c.Id)
      // Everyone has both for now (see above); the flags are still shown among the features.
      contactsUsers.push(cid)
      edgeUsers.push(cid)
      if (b(c.S_Account_Admin__c)) admins.push(cid)
      const email = s(c.Email)?.toLowerCase() ?? null
      users.push({
        accountId: id,
        userId: cid,
        name: s(c.Name) ?? email ?? cid,
        login: s(c.S_Username__c) ?? email,
        email,
        active: !b(c.S_Suspend_User__c),
        // Salesforce's own last login, when it has one; the SSO pool's replaces it (refresh.ts).
        lastSeen: day(c.S_User_Last_Login_Date_Time__c),
        reports: 0,
        created: day(c.CreatedDate),
      })
    }
    const end = day(a.Sub_End__c)
    const features = WINMO_FEATURES.filter(([f]) => b(a[f])).map(([, label]) => label)
    const products = [contactsUsers.length ? 'Contacts' : null, edgeUsers.length ? 'Edge' : null].filter(Boolean) as string[]
    return {
      accountId: id,
      name: s(a.Name) ?? id,
      company: null,
      // A subscription that has ended is inactive; one without an end date is taken as running.
      active: !end || end >= today,
      reports: 0,
      summary: [products.join(' + ') || 'Winmo', s(a.Sub_Type__c), end ? `to ${end}` : null].filter(Boolean).join(' · '),
      entitlements: {
        kind: 'winmo',
        contract: { start: day(a.Sub_Start__c), end },
        subType: s(a.Sub_Type__c),
        region: s(a.Winmo_Customer__c),
        products: { contacts: contactsUsers.length > 0, edge: edgeUsers.length > 0 },
        contactsUsers,
        edgeUsers,
        admins,
        features,
        addOns: s(a.Sub_Add_on__c)?.split(';').map((x) => x.trim()).filter(Boolean) ?? [],
        downloads: n(a.S_Total_Downloads_Allowed__c),
      },
      info: { winmoId: s(a.Account_ID_Winmo__c), website: s(a.Website), platformWinmo: b(a.Platform_Winmo__c), uk: b(a.UK_Client__c) },
    }
  })
  return { accounts: accts, users, reports: [] }
}
