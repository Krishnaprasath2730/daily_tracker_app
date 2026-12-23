import { Router } from "express";
import { z } from "zod";
import { execute, query, queryOne } from "../db/pool";
import { requireRole } from "../middleware/auth";
import { audit } from "../services/audit";
import { badRequest } from "../utils/errors";
import { parse } from "../utils/validation";

export const accountsRouter = Router();
export const accountName = z.string().trim().min(1).max(80);
export async function checkAccount(name: string) {
  if (!(await queryOne("SELECT name FROM report_accounts WHERE BINARY name = ? AND active=1", [name])))
    throw badRequest("Select an active account from Master data");
}
accountsRouter.get("/", async (_req, res) => {
  res.json(await query("SELECT name, active FROM report_accounts ORDER BY name"));
});
accountsRouter.post("/", requireRole("admin"), async (req, res) => {
  const { name, active } = parse(z.object({ name: accountName, active: z.boolean() }), req.body);
  await execute("INSERT INTO report_accounts(name,active) VALUES (?,?) ON DUPLICATE KEY UPDATE active=?", [
    name,
    Number(active),
    Number(active),
  ]);
  await audit(req, { action: "account.update", entity: "report_account", details: { name, active } });
  res.json({ ok: true });
});
