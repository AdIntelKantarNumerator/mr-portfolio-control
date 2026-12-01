/**
 * Building a client in Insights Studio once its Client Setup is approved (Scott, 1 December 2026): three steps, run
 * in order, each only if the one before did not fail.
 *
 *   salesforce  update the Migration (Migration__c) record's status
 *   insights    create the account and its entitlements, the user logins, the workspaces
 *   link        link the Insights Studio account to the Salesforce account
 *
 * None is implemented yet: the Salesforce write access and Insights Studio's provisioning interface are not in hand.
 * Each step reads what it would do from the plan (with its review edits) and reports it as simulated, so the flow,
 * the order and the stop-on-failure can be reviewed now and each step filled in later without changing the page.
 */
import type { Database } from '@/db/client'
import { applyEdits } from './edits'
import { readEdits } from './plan-edits'
import { readPlan } from './planner'

export const SETUP_STEPS = [
  { key: 'salesforce', label: 'Updating Salesforce…' },
  { key: 'insights', label: 'Creating Insights Studio Account…' },
  { key: 'link', label: 'Linking Insights Studio Account to Salesforce' },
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
  if (step === 'salesforce')
    return {
      ok: true,
      simulated: true,
      message: 'Salesforce Update Implementation Coming Soon',
      parts: [{ label: `Migration status for ${plan.migrationList?.accounts.length ? `${plan.migrationList.accounts.length} Salesforce account${plan.migrationList.accounts.length === 1 ? '' : 's'}` : 'the client'}`, count: null }],
    }
  if (step === 'insights') {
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
  return { ok: true, simulated: true, message: 'Salesforce Linking Implementation Coming Soon', parts: [{ label: 'Linking the account to Salesforce', count: null }] }
}
