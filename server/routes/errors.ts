import { accountName, checkAccount } from "./accounts";
import { Router } from "express";
import { z } from "zod";
import { OWNERSHIP, ERROR_STATUSES, ERROR_TYPES, SEVERITIES } from "../../shared/constants";
import { execute, query, queryOne } from "../db/pool";
import { isManager, requireRole } from "../middleware/auth";
import { audit } from "../services/audit";
import { badRequest, notFound } from "../utils/errors";
import { dateString, idParam, optionalText, parse } from "../utils/validation";

export const errorsRouter = Router();

const listSchema = z.object({
  status: z.enum(ERROR_STATUSES).optional(),
  severity: z.enum(SEVERITIES).optional(),
  search: z.string().trim().max(80).optional(),
  offset: z.coerce.number().int().min(0).max(10000000).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(300),
});

errorsRouter.get("/", async (req, res) => {
  const filters = parse(listSchema, req.query);
  const where: string[] = [];
  const params: (string | number)[] = [];
  // Employees see cases about them and cases they reported.
  if (!isManager(req)) { where.push("(x.employee_id = ? OR x.reported_by = ?)"); params.push(req.user!.id, req.user!.id); }
  if (filters.status) { where.push("x.status = ?"); params.push(filters.status); }
  if (filters.severity) { where.push("x.severity = ?"); params.push(filters.severity); }
  if (filters.search) {
    const term = `%${filters.search.replace(/[%_\\]/g, "\\$&")}%`;
    where.push("(e.name LIKE ? OR x.account LIKE ? OR x.reference LIKE ? OR x.description LIKE ? OR x.mawb LIKE ? OR x.permit_no LIKE ? OR x.trader LIKE ? OR x.team LIKE ? OR x.qc_name LIKE ?)");
    params.push(term, term, term, term, term, term, term, term, term);
  }
  const rows = await query(
    `SELECT x.id, x.employee_id AS employeeId, x.report_date AS reportDate, x.account, x.error_type AS errorType,
            x.reference, x.description, x.severity, x.status, x.corrective_action AS correctiveAction,
            x.resolved_at AS resolvedAt, x.created_at AS createdAt,
            x.mawb, x.permit_no AS permitNo, x.trader, x.qc_implemented AS qcImplemented, x.qc_name AS qcName,
            x.team, x.ownership, x.preventive_action AS preventiveAction, COALESCE(x.declarant_name,e.name) AS employeeName, e.employee_code AS employeeCode, rep.name AS reportedByName
       FROM error_reports x
       JOIN employees e ON e.id = x.employee_id
       LEFT JOIN employees rep ON rep.id = x.reported_by
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY x.report_date DESC, x.id DESC LIMIT ${filters.limit} OFFSET ${filters.offset}`,
    params,
  );
  res.json(rows);
});

const createSchema = z.object({
  employeeId: z.number().int().positive(),
  reportDate: dateString,
  account: accountName,
  mawb: optionalText(100), permitNo:optionalText(100), trader:optionalText(255),
  team:z.string().trim().min(1).max(80), qcImplemented:z.enum(["Y","N"]),
  qcId:z.number().int().positive().optional(), ownership:z.enum(OWNERSHIP),
  preventiveAction:optionalText(3000),
  errorType: z.enum(ERROR_TYPES),
  reference: optionalText(100),
  description: z.string().trim().min(1).max(3000),
  severity: z.enum(SEVERITIES),
  correctiveAction: optionalText(3000),
});

errorsRouter.post("/", async (req, res) => {
  const input = parse(createSchema, req.body);
  // Employees can only log errors against themselves (self-reporting); managers can log for anyone.
  const employeeId = isManager(req) ? input.employeeId : req.user!.id;
  await checkAccount(input.account);
  const employee = await queryOne<{name:string;team:string}>("SELECT name,team FROM employees WHERE id=? AND is_active=1",[employeeId]);
  if (!employee || employee.team!==input.team) throw badRequest("Select a declarant from this team");
  const qc = input.qcId ? await queryOne<{name:string;team:string}>("SELECT name,team FROM employees WHERE id=? AND is_active=1 AND is_qc=1",[input.qcId]) : undefined;
  if ((input.qcImplemented==="Y" || input.qcId) && qc?.team!==input.team) throw badRequest("Select a QC incharge from this team");
  const result = await execute(
    `INSERT INTO error_reports (employee_id, report_date, account, error_type, reference, description, severity, corrective_action, reported_by, mawb,permit_no,trader,team,qc_implemented,qc_name,ownership,preventive_action,declarant_name)
     VALUES (?,?,?,?,?,?,?,?,?,?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [employeeId, input.reportDate, input.account, input.errorType, input.reference ?? null, input.description, input.severity,
      input.correctiveAction ?? null, req.user!.id, input.mawb??null,input.permitNo??null,input.trader??null,employee.team,input.qcImplemented,qc?.name??null,input.ownership,input.preventiveAction??null,employee.name],
  );
  await audit(req, { action: "error.create", entity: "error_report", entityId: result.insertId, details: { severity: input.severity } });
  res.status(201).json({ id: result.insertId });
});

const updateSchema = z.object({
  status: z.enum(ERROR_STATUSES),
  correctiveAction: optionalText(3000),
});

errorsRouter.patch("/:id", requireRole("admin", "manager"), async (req, res) => {
  const id = parse(idParam, req.params.id);
  const input = parse(updateSchema, req.body);
  const resolved = input.status === "Resolved";
  const result = await execute(
    `UPDATE error_reports SET status = ?, corrective_action = COALESCE(?, corrective_action),
       resolved_by = ?, resolved_at = ? WHERE id = ?`,
    [input.status, input.correctiveAction ?? null, resolved ? req.user!.id : null, resolved ? new Date() : null, id],
  );
  if (!result.affectedRows) throw notFound("Error report not found");
  await audit(req, { action: "error.update", entity: "error_report", entityId: id, details: { status: input.status } });
  res.json({ ok: true });
});
