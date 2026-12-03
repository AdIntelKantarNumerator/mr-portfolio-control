/**
 * What a client carries when other clients are grouped into it (Scott, 3 December 2026: "move all accounts under the
 * wrong client into the correct one and eliminate the wrong client").
 *
 * A client's id is its smallest account key (match.ts clientIdOf), so a grouping can give the merged client a new id,
 * even the id an absorbed client had. Everything set by hand is keyed by client id: the Salesforce link, the model's
 * Salesforce pick, plan edits (the rename among them) and approvals. Left alone, the merged client would lose the
 * kept client's and could pick up the absorbed one's. So the kept client's rows move to the merged id, the absorbed
 * clients' are dropped, the rename is re-pointed at the merged client's built name, and its plan is rebuilt now.
 */
import { and, eq, inArray } from 'drizzle-orm'
import type { Database } from '@/db/client'
import { cePlanEdits, cePlanReviews, cePlans, ceSfAi, ceSfLinks } from '@/db/schema'

export async function carryClientState(d: Database, keptId: string, absorbedIds: string[], merged: { id: string; name: string }): Promise<void> {
  const dropped = [...new Set(absorbedIds)].filter((id) => id !== keptId)
  // The absorbed clients' hand-set state goes, including whatever already sits at the merged id unless it is the kept one's.
  const clear = [...new Set([...dropped, ...(merged.id !== keptId ? [merged.id] : [])])]
  if (clear.length) {
    await d.delete(ceSfLinks).where(inArray(ceSfLinks.clientId, clear))
    await d.delete(ceSfAi).where(inArray(ceSfAi.clientId, clear))
    await d.delete(cePlanEdits).where(inArray(cePlanEdits.clientId, clear))
    await d.delete(cePlanReviews).where(inArray(cePlanReviews.clientId, clear))
    await d.delete(cePlans).where(inArray(cePlans.clientId, clear))
  }
  if (merged.id !== keptId) {
    await d.update(ceSfLinks).set({ clientId: merged.id }).where(eq(ceSfLinks.clientId, keptId))
    await d.update(ceSfAi).set({ clientId: merged.id }).where(eq(ceSfAi.clientId, keptId))
    await d.update(cePlanEdits).set({ clientId: merged.id }).where(eq(cePlanEdits.clientId, keptId))
    await d.update(cePlanReviews).set({ clientId: merged.id }).where(eq(cePlanReviews.clientId, keptId))
    await d.delete(cePlans).where(eq(cePlans.clientId, keptId))
  }
  // A rename applies only while the built name is the one it was made on; the merged client may be built under another.
  const [rn] = await d
    .select({ id: cePlanEdits.id, value: cePlanEdits.value })
    .from(cePlanEdits)
    .where(and(eq(cePlanEdits.clientId, merged.id), eq(cePlanEdits.kind, 'name'), eq(cePlanEdits.target, 'client')))
    .limit(1)
  const v = rn?.value as { name?: string; label?: string } | undefined
  if (rn && v?.name && v.label !== merged.name) await d.update(cePlanEdits).set({ value: { ...v, label: merged.name } }).where(eq(cePlanEdits.id, rn.id))
}
