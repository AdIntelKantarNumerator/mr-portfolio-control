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
 * Not implemented yet: Insights Studio's provisioning interface is not in hand.
 * Each step reads what it would do from the plan (with its review edits) and reports it as simulated, so the flow,
 * the order and the stop-on-failure can be reviewed now and each step filled in later without changing the page.
 */
import type { Database } from '@/db/client'
import { applyEdits } from './edits'
import { readEdits } from './plan-edits'
import { readPlan } from './planner'

export const SETUP_STEPS = [
  { key: 'insights', label: 'Creating Insights Studio Account…' },
] as const
export type SetupStep = (typeof SETUP_STEPS)[number]['key']

export interface StepResult {
  ok: boolean
  simulated: boolean
  message: string
  /** Parts of the step, in order, for the progress bar. */
  parts: Array<{ label: string; count: number | null }>
}

export async function runSetupStep(d: Database, clientId: string, step: SetupStep): Promise<StepResult> {
  const view = await readPlan(clientId)
  if (!view.plan) return { ok: false, simulated: false, message: 'The plan is not built yet.', parts: [] }
  const plan = applyEdits(view.plan, await readEdits(d, clientId)).plan
  // One step today (insights); `step` picks among more when Insights Studio's interface brings them.
  void step
  const users = plan.users.filter((u) => u.create.value).length
  const workspaces = plan.workspaces.filter((w) => !w.skip).length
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
