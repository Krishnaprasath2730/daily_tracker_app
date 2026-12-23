import {shiftTiming} from "../../shared/reportTime";
import { accountName, checkAccount } from "./accounts";
import { Router, type Request } from "express";
import { z } from "zod";
import { REPORT_STATUSES, SHIFT_CODES, type ReportStatus, type Role } from "../../shared/constants";
import { execute, query, queryOne } from "../db/pool";
import { isManager } from "../middleware/auth";
import { audit } from "../services/audit";
import { canReview, canView, editBlocker, reportQueueCounts, reviewScope, viewScope } from "../services/reports";
import { addDays, localDateKey } from "../utils/dates";
import { badRequest, conflict, forbidden, isDuplicateKey, notFound } from "../utils/errors";
import { dateString, idParam, optionalText, parse } from "../utils/validation";

export const reportsRouter = Router();

const count = z.number().int().min(0).max(100000);
const minutes = z.number().int().min(0).max(1440);

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).or(z.literal("")).default("");
const reportSchema = z.object({
  employeeId: z.number().int().positive().optional(),
  reportDate: dateString,
  account: accountName,
  shiftCode: z.enum(SHIFT_CODES as [string, ...string[]]),
  edrDrt: count,
  edrPmt: count,
  manDrt: count,
  manPmt: count,
  delayMinutes: minutes,
  extendedMinutes: minutes,
  shiftIn: clock, shiftOut: clock, amendment: count.default(0), proceeds: count.default(0), checkingCount: count.default(0), supportEdrDrt: count.default(0), supportEdrPmt: count.default(0), supportManDrt: count.default(0), supportManPmt: count.default(0),
  notes: optionalText(2000),
});

const listSchema = z.object({
  from: dateString.optional(),
  to: dateString.optional(),
  account: accountName.optional(),
  employeeId: z.coerce.number().int().positive().optional(),
  status: z.enum(REPORT_STATUSES).optional(),
  /** review = only the reports waiting for this person to verify. */
  queue: z.enum(["review"]).optional(),
  search: z.string().trim().max(80).optional(),
  offset: z.coerce.number().int().min(0).max(10000000).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(300),
});

type ReportRow = {
  id: number;
  employeeId: number;
  employeeRole: Role;
  employeeTeam: string;
  status: ReportStatus;
  createdAt: Date;
};

const SELECT = `SELECT r.id, r.employee_id AS employeeId, r.report_date AS reportDate, r.account, r.shift_code AS shiftCode,
    r.edr_drt AS edrDrt, r.edr_pmt AS edrPmt, r.man_drt AS manDrt, r.man_pmt AS manPmt,
    r.delay_minutes AS delayMinutes, r.extended_minutes AS extendedMinutes, r.notes, r.shift_in AS shiftIn, r.shift_out AS shiftOut, r.amendment AS amendment, r.proceeds AS proceeds, r.checking_count AS checkingCount, r.support_edr_drt AS supportEdrDrt, r.support_edr_pmt AS supportEdrPmt, r.support_man_drt AS supportManDrt, r.support_man_pmt AS supportManPmt,
    r.status, r.review_note AS reviewNote, r.reviewed_at AS reviewedAt, rv.name AS reviewedByName,
    r.created_by AS createdBy, r.created_at AS createdAt, r.updated_at AS updatedAt,
    e.name AS employeeName, e.employee_code AS employeeCode, e.team AS employeeTeam, e.role AS employeeRole
  FROM daily_reports r JOIN employees e ON e.id = r.employee_id LEFT JOIN employees rv ON rv.id = r.reviewed_by`;

reportsRouter.get("/", async (req, res) => {
  const filters = parse(listSchema, req.query);
  const actor = req.user!;
  const where: string[] = [];
  const params: (string | number)[] = [];
  // Staff see their own reports, a Team Lead also sees the staff of their team, managers see everything.
  const scope = filters.queue === "review" ? reviewScope(actor) : viewScope(actor);
  if (scope) { where.push(scope.sql); params.push(...scope.params); }
  if (filters.queue === "review") where.push("r.status = 'Submitted'");
  if (filters.employeeId) { where.push("r.employee_id = ?"); params.push(filters.employeeId); }
  if (filters.status) { where.push("r.status = ?"); params.push(filters.status); }
  if (filters.from) { where.push("r.report_date >= ?"); params.push(filters.from); }
  if (filters.to) { where.push("r.report_date <= ?"); params.push(filters.to); }
  if (filters.account) { where.push("r.account = ?"); params.push(filters.account); }
  if (filters.search) {
    where.push("(e.name LIKE ? OR e.employee_code LIKE ? OR r.notes LIKE ?)");
    const term = `%${filters.search.replace(/[%_\\]/g, "\\$&")}%`;
    params.push(term, term, term);
  }
  const rows = await query<ReportRow>(
    `${SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY r.report_date DESC, r.id DESC LIMIT ${filters.limit} OFFSET ${filters.offset}`,
    params,
  );
  // The server decides what each person may do with a row; the page only shows the matching buttons.
  res.json(rows.map((row) => ({ ...row, canEdit: editBlocker(actor, row) === null, canReview: canReview(actor, row) })));
});

/** Numbers for the "To verify" inbox (reviewers) and the "returned to you" notice (everyone). */
reportsRouter.get("/summary", async (req, res) => {
  res.json(await reportQueueCounts(req.user!));
});

/** Staff and Team Leads file only for themselves and only for recent dates; managers may file for anyone. */
function resolveEmployee(req: Request, requested: number | undefined, reportDate: string) {
  if (isManager(req)) return requested ?? req.user!.id;
  if (requested && requested !== req.user!.id) throw forbidden("You can only submit reports for yourself");
  const today = localDateKey();
  if (reportDate > today) throw badRequest("Report date cannot be in the future");
  if (reportDate < addDays(today, -7)) throw badRequest("Reports older than 7 days must be filed by a manager");
  return req.user!.id;
}

reportsRouter.post("/", async (req, res) => {
  const input = parse(reportSchema, req.body);
  const timing=shiftTiming(input);
  if(timing){input.delayMinutes=timing.delayMinutes;input.extendedMinutes=timing.extendedMinutes;}
  await checkAccount(input.account);
  if (Boolean(input.shiftIn)!==Boolean(input.shiftOut)) throw badRequest("Enter both shift times");
  const employeeId = resolveEmployee(req, input.employeeId, input.reportDate);
  try {
    // Every new report starts as Submitted: it is now in the verification queue.
    const result = await execute(
      `INSERT INTO daily_reports (employee_id, report_date, account, shift_code, edr_drt, edr_pmt, man_drt, man_pmt,
         delay_minutes, extended_minutes, notes, shift_in, shift_out, amendment, proceeds, checking_count, support_edr_drt, support_edr_pmt, support_man_drt, support_man_pmt, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?)`,
      [employeeId, input.reportDate, input.account, input.shiftCode, input.edrDrt, input.edrPmt, input.manDrt, input.manPmt,
        input.delayMinutes, input.extendedMinutes, input.notes ?? null, input.shiftIn || null, input.shiftOut || null, input.amendment, input.proceeds, input.checkingCount, input.supportEdrDrt, input.supportEdrPmt, input.supportManDrt, input.supportManPmt, req.user!.id],
    );
    await audit(req, { action: "report.create", entity: "daily_report", entityId: result.insertId });
    res.status(201).json({ id: result.insertId, status: "Submitted" });
  } catch (error) {
    if (isDuplicateKey(error)) throw conflict("A report for this employee, date, account and shift already exists. Edit it instead.");
    throw error;
  }
});

async function loadReport(req: Request) {
  const id = parse(idParam, req.params.id);
  const report = await queryOne<ReportRow>(
    `SELECT r.id, r.employee_id AS employeeId, r.status, r.created_at AS createdAt, e.role AS employeeRole, e.team AS employeeTeam
       FROM daily_reports r JOIN employees e ON e.id = r.employee_id WHERE r.id = ?`,
    [id],
  );
  // Reports outside the person's view are reported as missing, so IDs cannot be probed.
  if (!report || !canView(req.user!, report)) throw notFound("Report not found");
  return report;
}

/** The owner can change a report until it is verified (see editBlocker); managers at any time. */
async function loadEditable(req: Request) {
  const report = await loadReport(req);
  const blocker = editBlocker(req.user!, report);
  if (blocker) throw forbidden(blocker);
  return report;
}

reportsRouter.put("/:id", async (req, res) => {
  const report = await loadEditable(req);
  const input = parse(reportSchema, req.body);
  const timing=shiftTiming(input);
  if(timing){input.delayMinutes=timing.delayMinutes;input.extendedMinutes=timing.extendedMinutes;}
  await checkAccount(input.account);
  if (Boolean(input.shiftIn)!==Boolean(input.shiftOut)) throw badRequest("Enter both shift times");
  const employeeId = isManager(req) ? (input.employeeId ?? report.employeeId) : report.employeeId;
  // Saving a returned report is the owner's answer to the Team Lead: it goes back into the queue.
  const resubmit = report.status === "Returned" && report.employeeId === req.user!.id;
  const status: ReportStatus = resubmit ? "Submitted" : report.status;
  try {
    await execute(
      `UPDATE daily_reports SET employee_id = ?, report_date = ?, account = ?, shift_code = ?, edr_drt = ?, edr_pmt = ?,
         man_drt = ?, man_pmt = ?, delay_minutes = ?, extended_minutes = ?, notes = ?, shift_in = ?, shift_out = ?, amendment = ?, proceeds = ?, checking_count = ?, support_edr_drt = ?, support_edr_pmt = ?, support_man_drt = ?, support_man_pmt = ?, status = ? WHERE id = ?`,
      [employeeId, input.reportDate, input.account, input.shiftCode, input.edrDrt, input.edrPmt, input.manDrt, input.manPmt,
        input.delayMinutes, input.extendedMinutes, input.notes ?? null, input.shiftIn || null, input.shiftOut || null, input.amendment, input.proceeds, input.checkingCount, input.supportEdrDrt, input.supportEdrPmt, input.supportManDrt, input.supportManPmt, status, report.id],
    );
  } catch (error) {
    if (isDuplicateKey(error)) throw conflict("Another report already exists for this employee, date, account and shift");
    throw error;
  }
  await audit(req, { action: resubmit ? "report.resubmit" : "report.update", entity: "daily_report", entityId: report.id });
  res.json({ ok: true, status });
});

reportsRouter.delete("/:id", async (req, res) => {
  const report = await loadEditable(req);
  await execute("DELETE FROM daily_reports WHERE id = ?", [report.id]);
  await audit(req, { action: "report.delete", entity: "daily_report", entityId: report.id });
  res.json({ ok: true });
});

const reviewSchema = z.object({
  decision: z.enum(["verify", "return"]),
  note: optionalText(500),
});

/** Team Lead / manager decision on a report: verify it, or return it to the owner with a note. */
reportsRouter.post("/:id/review", async (req, res) => {
  const report = await loadReport(req);
  const input = parse(reviewSchema, req.body);
  if (!canReview(req.user!, report)) {
    throw forbidden(report.employeeId === req.user!.id ? "You cannot verify your own report" : "You can only verify reports of staff in your team");
  }
  const status: ReportStatus = input.decision === "verify" ? "Verified" : "Returned";
  if (status === "Returned" && !input.note) throw badRequest("Add a note so the employee knows what to correct");
  if (report.status === status) throw conflict(`This report is already ${status.toLowerCase()}`);

  // The status check in WHERE makes two people reviewing at the same moment safe: only one wins.
  const result = await execute(
    "UPDATE daily_reports SET status = ?, reviewed_by = ?, reviewed_at = NOW(), review_note = ? WHERE id = ? AND status = ?",
    [status, req.user!.id, input.note ?? null, report.id, report.status],
  );
  if (!result.affectedRows) throw conflict("This report changed while you were reviewing it. Refresh and try again.");
  await audit(req, {
    action: status === "Verified" ? "report.verify" : "report.return",
    entity: "daily_report",
    entityId: report.id,
    details: input.note ? { note: input.note } : undefined,
  });
  res.json({ ok: true, status });
});
