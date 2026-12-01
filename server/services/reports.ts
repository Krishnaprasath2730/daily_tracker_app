/**
 * Daily report verification rules, in one place so the list, the queue count,
 * the dashboard and the review action can never disagree.
 *
 *   staff submits  →  Submitted  →  TL verifies            →  Verified (locked for the owner)
 *                                →  TL returns with a note  →  Returned  →  owner corrects  →  Submitted
 *
 * Who verifies what:
 *   admin    every report
 *   manager  every report except their own
 *   tl       reports of staff (role "employee") in their own team
 */
import { REPORT_EDIT_HOURS, type ReportStatus, type Role } from "../../shared/constants";
import { queryOne } from "../db/pool";

export type Actor = { id: number; role: Role; team: string };
export type ReportFacts = { employeeId: number; employeeRole: Role; employeeTeam: string; status: ReportStatus; createdAt: Date | string };

const isManagerRole = (role: Role) => role === "admin" || role === "manager";

/** May this person verify or return this report (whatever its current status)? */
export function canReview(actor: Actor, report: Pick<ReportFacts, "employeeId" | "employeeRole" | "employeeTeam">): boolean {
  if (actor.role === "admin") return true;
  if (report.employeeId === actor.id) return false;
  if (actor.role === "manager") return true;
  return actor.role === "tl" && report.employeeRole === "employee" && report.employeeTeam === actor.team;
}

/** May this person see this report at all? */
export function canView(actor: Actor, report: Pick<ReportFacts, "employeeId" | "employeeRole" | "employeeTeam">): boolean {
  return isManagerRole(actor.role) || report.employeeId === actor.id || canReview(actor, report);
}

/** Why the person may not change or delete the report, or null when they may. */
export function editBlocker(actor: Actor, report: ReportFacts, now = Date.now()): string | null {
  if (isManagerRole(actor.role)) return null;
  if (report.employeeId !== actor.id) return "You can only change your own reports";
  if (report.status === "Verified") return "This report is verified and locked. Ask your Team Lead to return it if it needs a change.";
  if (report.status === "Returned") return null; // sent back for correction: open until it is resubmitted
  const ageMs = now - new Date(report.createdAt).getTime();
  if (ageMs > REPORT_EDIT_HOURS * 3600_000) return `Reports can only be changed within ${REPORT_EDIT_HOURS} hours. Ask your Team Lead to return it.`;
  return null;
}

type Scope = { sql: string; params: (string | number)[] };

/** SQL condition (aliases: r = daily_reports, e = its employee) for the reports this person may see. */
export function viewScope(actor: Actor): Scope | null {
  if (isManagerRole(actor.role)) return null;
  if (actor.role === "tl") return { sql: "(r.employee_id = ? OR (e.role = 'employee' AND e.team = ?))", params: [actor.id, actor.team] };
  return { sql: "r.employee_id = ?", params: [actor.id] };
}

/** SQL condition for the reports this person may verify. "0 = 1" for people who verify nothing. */
export function reviewScope(actor: Actor): Scope {
  if (actor.role === "admin") return { sql: "1 = 1", params: [] };
  if (actor.role === "manager") return { sql: "r.employee_id <> ?", params: [actor.id] };
  if (actor.role === "tl") return { sql: "(e.role = 'employee' AND e.team = ? AND r.employee_id <> ?)", params: [actor.team, actor.id] };
  return { sql: "0 = 1", params: [] };
}

/** Counts behind the "To verify" inbox and the "returned to you" notice. */
export async function reportQueueCounts(actor: Actor): Promise<{ toVerify: number; returned: number }> {
  const scope = reviewScope(actor);
  const row = await queryOne<{ toVerify: number; returned: number }>(
    `SELECT
       (SELECT COUNT(*) FROM daily_reports r JOIN employees e ON e.id = r.employee_id WHERE r.status = 'Submitted' AND ${scope.sql}) AS toVerify,
       (SELECT COUNT(*) FROM daily_reports r WHERE r.status = 'Returned' AND r.employee_id = ?) AS returned`,
    [...scope.params, actor.id],
  );
  return { toVerify: Number(row?.toVerify ?? 0), returned: Number(row?.returned ?? 0) };
}
