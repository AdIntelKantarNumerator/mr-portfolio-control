/**
 * Building a client in Insights Studio once its Client Setup is approved (Scott, 1 December 2026). Steps run in order,
 * each only if the one before did not fail.
 *
 *   insights    create the account and its entitlements, the user logins, the workspaces
 *
 * Salesforce is not written to (Scott, 2 December 2026): the tool is read only there, and the "approved migrations"
 * Salesforce export is used to update it instead, so the earlier "Updating Salesforce" and "Linking to Salesforce"
 * steps are gone.
 *
 * Since 3 December 2026 the step writes the organization, accounts, contracts, packages, coverage and users into the
 * entitlement database this deployment targets (ENTITLEMENT_TARGET, dev by default; entitlement-writer.ts), once:
 * nobody is invited and no sign-in is made. Without a target configured it is simulated, as before. Workspaces are
 * not in the entitlement database; they come later, in Insights Studio's own database.
 */
import type { Database } from '@/db/client'
import { applyEdits } from './edits'
import { readEdits } from './plan-edits'
import { readPlan } from './planner'
import { createInEntitlement, entTarget } from './entitlement-writer'

export const SETUP_STEPS = [
  { key: 'insights', label: 'Creating Insights Studio Account…' },
] as const
export type SetupStep = (typeof SETUP_STEPS)[number]['key']

export interface StepResult {
  ok: boolean
  simulated: boolean
  message: string
  /** The entitlement run, when one was written. */
  runId?: number
  env?: string
  notes?: string[]
  /** Parts of the step, in order, for the progress bar. */
  parts: Array<{ label: string; count: number | null }>
}

export async function runSetupStep(d: Database, clientId: string, step: SetupStep, by: string | null = null, byName: string | null = null): Promise<StepResult> {
  const view = await readPlan(clientId)
  if (!view.plan) return { ok: false, simulated: false, message: 'The plan is not built yet.', parts: [] }
  const plan = applyEdits(view.plan, await readEdits(d, clientId)).plan
  // One step today (insights); `step` picks among more when Insights Studio's interface brings them.
  void step
  const users = plan.users.filter((u) => u.create.value).length
  const workspaces = plan.workspaces.filter((w) => !w.skip).length
  const env = entTarget()
  if (env) {
    try {
      const r = await createInEntitlement(d, env, clientId, plan, by, byName)
      return {
        ok: true,
        simulated: false,
        runId: r.runId,
        env,
        message: `Created in the ${env} entitlement database (provisioning; nobody invited). Organization ${r.organization.reused ? 'reused' : 'created'}: ${r.organization.name}.`,
        notes: [...r.notes, ...r.users.skipped.map((x) => `${x.email}: ${x.why}`)],
        parts: [
          { label: 'Creating the account and establishing the entitlements', count: r.accounts.length },
          ...(r.accounts.some((a) => a.categories) ? [{ label: 'Limiting it to its GPC categories', count: r.accounts.reduce((s, a) => s + (a.categories ?? 0), 0) }] : []),
          ...(r.accounts.some((a) => a.markets) ? [{ label: 'Limiting it to its markets', count: r.accounts.reduce((s, a) => s + (a.markets ?? 0), 0) }] : []),
          ...(r.accounts.some((a) => a.properties) ? [{ label: 'Limiting it to its properties', count: r.accounts.reduce((s, a) => s + (a.properties ?? 0), 0) }] : []),
          { label: `Creating the users (${r.users.reused} already there)`, count: r.users.created + r.users.reused },
          { label: 'Workspaces: later, in Insights Studio', count: 0 },
        ],
      }
    } catch (err) {
      return { ok: false, simulated: false, env, message: (err as Error).message, parts: [] }
    }
  }
  return {
    ok: true,
    simulated: true,
    message: 'Insights Studio Account Creation Implementation Coming Soon',
    parts: [
      { label: 'Creating the account and establishing the entitlements', count: plan.accounts.length },
      { label: 'Creating the user logins', count: users },
      { label: 'Creating workspaces', count: workspaces },
    ],
  }
}
