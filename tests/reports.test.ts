// Daily report "send and receive" flow: staff submits → Team Lead verifies or returns → staff resubmits.
// Runs against the real Express app and database (XAMPP MySQL running, `npm run db:setup` done).
// The test creates its own accounts and removes them, with their reports, at the end.
import bcrypt from "bcryptjs";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCOUNTS } from "../shared/constants";
import { createApp } from "../server/app";
import { execute, pool } from "../server/db/pool";
import { canReview, editBlocker, type Actor, type ReportFacts } from "../server/services/reports";
import { localDateKey } from "../server/utils/dates";

describe("report verification rules", () => {
  const staff: Actor = { id: 10, role: "employee", team: "Support" };
  const tl: Actor = { id: 20, role: "tl", team: "Support" };
  const manager: Actor = { id: 30, role: "manager", team: "Support" };
  const admin: Actor = { id: 40, role: "admin", team: "Management" };
  const owned = (actor: Actor) => ({ employeeId: actor.id, employeeRole: actor.role, employeeTeam: actor.team });
  const report = (actor: Actor, status: ReportFacts["status"], hoursOld = 1): ReportFacts => ({ ...owned(actor), status, createdAt: new Date(Date.now() - hoursOld * 3600_000) });

  it("lets a Team Lead verify staff of their own team only", () => {
    expect(canReview(tl, owned(staff))).toBe(true);
    expect(canReview(tl, owned({ ...staff, team: "Billing" }))).toBe(false);
    expect(canReview(tl, owned(manager))).toBe(false);
    expect(canReview(tl, owned({ id: 21, role: "tl", team: "Support" }))).toBe(false);
  });

  it("never lets a Team Lead or manager verify their own report, and staff verify nothing", () => {
    expect(canReview(tl, owned(tl))).toBe(false);
    expect(canReview(manager, owned(manager))).toBe(false);
    expect(canReview(staff, owned(staff))).toBe(false);
    expect(canReview(staff, owned({ ...staff, id: 11 }))).toBe(false);
  });

  it("lets managers verify everyone else and admins everything", () => {
    expect(canReview(manager, owned(staff))).toBe(true);
    expect(canReview(manager, owned(tl))).toBe(true);
    expect(canReview(admin, owned(admin))).toBe(true);
  });

  it("locks a verified report for its owner and reopens a returned one", () => {
    expect(editBlocker(staff, report(staff, "Submitted"))).toBeNull();
    expect(editBlocker(staff, report(staff, "Submitted", 30))).toMatch(/24 hours/);
    expect(editBlocker(staff, report(staff, "Verified"))).toMatch(/verified and locked/);
    expect(editBlocker(staff, report(staff, "Returned", 200))).toBeNull();
    expect(editBlocker(tl, report(staff, "Submitted"))).toMatch(/your own reports/);
    expect(editBlocker(manager, report(staff, "Verified", 200))).toBeNull();
  });
});

const app = createApp();
const suffix = Date.now().toString(36).toUpperCase();
const PASSWORD = `Flow!${suffix}aB9x`;
const TEAM = `QA-${suffix}`;
const ids: number[] = [];

type Session = { agent: ReturnType<typeof request.agent>; csrf: string; id: number };
const people = {} as Record<"staff" | "tl" | "otherTl" | "manager", Session>;

async function createUser(code: string, role: string, team: string): Promise<number> {
  const result = await execute(
    "INSERT INTO employees (employee_code, name, team, role, password_hash, must_change_password) VALUES (?, ?, ?, ?, ?, 0)",
    [code, `Test ${code}`, team, role, await bcrypt.hash(PASSWORD, 4)],
  );
  ids.push(result.insertId);
  return result.insertId;
}

async function signIn(code: string, id: number): Promise<Session> {
  const agent = request.agent(app);
  const login = await agent.post("/api/auth/login").send({ identifier: code, password: PASSWORD });
  expect(login.status, `login ${code}`).toBe(200);
  const me = await agent.get("/api/auth/me");
  return { agent, csrf: me.body.csrfToken, id };
}

const post = (who: Session, path: string, body: object) => who.agent.post(path).set("X-CSRF-Token", who.csrf).send(body);
const put = (who: Session, path: string, body: object) => who.agent.put(path).set("X-CSRF-Token", who.csrf).send(body);
const listIds = async (who: Session, query = "") => ((await who.agent.get(`/api/reports${query}`)).body as { id: number }[]).map((row) => row.id);
const find = async (who: Session, id: number) => ((await who.agent.get("/api/reports")).body as Record<string, unknown>[]).find((row) => row.id === id);

const body = { reportDate: localDateKey(), account: ACCOUNTS[0], shiftCode: "1", edrDrt: 12, edrPmt: 7, manDrt: 3, manPmt: 2, delayMinutes: 0, extendedMinutes: 0, notes: "Flow test" };

beforeAll(async () => {
  const codes = { staff: `T-STAFF-${suffix}`, tl: `T-TL-${suffix}`, otherTl: `T-TL2-${suffix}`, manager: `T-MGR-${suffix}` };
  people.staff = await signIn(codes.staff, await createUser(codes.staff, "employee", TEAM));
  people.tl = await signIn(codes.tl, await createUser(codes.tl, "tl", TEAM));
  people.otherTl = await signIn(codes.otherTl, await createUser(codes.otherTl, "tl", `${TEAM}-B`));
  people.manager = await signIn(codes.manager, await createUser(codes.manager, "manager", `${TEAM}-B`));
});

afterAll(async () => {
  if (ids.length) {
    const marks = ids.map(() => "?").join(",");
    await execute(`DELETE FROM audit_logs WHERE actor_id IN (${marks})`, ids);
    await execute(`DELETE FROM employees WHERE id IN (${marks})`, ids); // reports and sessions cascade
  }
  await pool.end();
});

describe("daily report send → verify flow", () => {
  let reportId = 0;

  it("staff sends a report and it waits as Submitted", async () => {
    const res = await post(people.staff, "/api/reports", body);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe("Submitted");
    reportId = res.body.id;
    expect(await find(people.staff, reportId)).toMatchObject({ status: "Submitted", canEdit: true, canReview: false, reviewedByName: null });
  });

  it("the Team Lead of that team receives it in the verify queue", async () => {
    expect(await listIds(people.tl, "?queue=review")).toEqual([reportId]);
    expect((await people.tl.agent.get("/api/reports/summary")).body).toEqual({ toVerify: 1, returned: 0 });
    expect(await find(people.tl, reportId)).toMatchObject({ canReview: true, canEdit: false });
    expect((await people.tl.agent.get("/api/dashboard")).body.stats.reportsToVerify).toBe(1);
  });

  it("a Team Lead of another team neither sees nor can verify it", async () => {
    expect(await listIds(people.otherTl)).not.toContain(reportId);
    expect(await listIds(people.otherTl, "?queue=review")).toEqual([]);
    const res = await post(people.otherTl, `/api/reports/${reportId}/review`, { decision: "verify" });
    expect(res.status).toBe(404);
  });

  it("staff cannot verify their own report, and nobody verifies without the security token", async () => {
    expect((await post(people.staff, `/api/reports/${reportId}/review`, { decision: "verify" })).status).toBe(403);
    expect((await people.tl.agent.post(`/api/reports/${reportId}/review`).send({ decision: "verify" })).status).toBe(403);
    expect((await find(people.staff, reportId))?.status).toBe("Submitted");
  });

  it("returning needs a note; the staff member then receives it back with that note", async () => {
    expect((await post(people.tl, `/api/reports/${reportId}/review`, { decision: "return" })).status).toBe(400);
    const res = await post(people.tl, `/api/reports/${reportId}/review`, { decision: "return", note: "MAN PMT looks wrong" });
    expect(res.body).toEqual({ ok: true, status: "Returned" });
    expect(await find(people.staff, reportId)).toMatchObject({ status: "Returned", reviewNote: "MAN PMT looks wrong", canEdit: true });
    expect((await people.staff.agent.get("/api/reports/summary")).body).toEqual({ toVerify: 0, returned: 1 });
    expect((await people.tl.agent.get("/api/reports/summary")).body.toVerify).toBe(0);
  });

  it("the Team Lead cannot change the numbers; the correction comes from the staff member", async () => {
    expect((await put(people.tl, `/api/reports/${reportId}`, { ...body, manPmt: 99 })).status).toBe(403);
  });

  it("staff corrects and resubmits; it is back in the Team Lead's queue", async () => {
    const res = await put(people.staff, `/api/reports/${reportId}`, { ...body, manPmt: 4 });
    expect(res.body).toEqual({ ok: true, status: "Submitted" });
    expect(await listIds(people.tl, "?queue=review")).toEqual([reportId]);
    expect(await find(people.tl, reportId)).toMatchObject({ status: "Submitted", manPmt: 4 });
  });

  it("the Team Lead verifies; the report is locked for the staff member", async () => {
    const res = await post(people.tl, `/api/reports/${reportId}/review`, { decision: "verify" });
    expect(res.body).toEqual({ ok: true, status: "Verified" });
    expect((await post(people.tl, `/api/reports/${reportId}/review`, { decision: "verify" })).status).toBe(409);
    const row = await find(people.staff, reportId);
    expect(row).toMatchObject({ status: "Verified", canEdit: false, reviewNote: null });
    expect(String(row?.reviewedByName)).toContain("T-TL-");
    expect(row?.reviewedAt).toBeTruthy();
    expect((await put(people.staff, `/api/reports/${reportId}`, { ...body, manPmt: 50 })).status).toBe(403);
    expect((await people.staff.agent.delete(`/api/reports/${reportId}`).set("X-CSRF-Token", people.staff.csrf)).status).toBe(403);
    expect(await listIds(people.tl, "?queue=review")).toEqual([]);
    expect(await listIds(people.staff, "?status=Verified")).toEqual([reportId]);
  });

  it("a Team Lead's own report is verified by a manager, not by the Team Lead", async () => {
    const own = await post(people.tl, "/api/reports", body);
    expect(own.status).toBe(201);
    expect((await post(people.tl, `/api/reports/${own.body.id}/review`, { decision: "verify" })).status).toBe(403);
    expect(await listIds(people.manager, "?queue=review")).toContain(own.body.id);
    expect((await post(people.manager, `/api/reports/${own.body.id}/review`, { decision: "verify" })).body.status).toBe("Verified");
  });

  it("staff still cannot file a report for someone else", async () => {
    const res = await post(people.staff, "/api/reports", { ...body, employeeId: people.tl.id, shiftCode: "2" });
    expect(res.status).toBe(403);
  });
});

it("checks account, team and QC assignments before storing error fields",async()=>{
  const {staff,tl,otherTl}=people;
  await execute("UPDATE employees SET is_qc=1 WHERE id IN (?,?)",[tl.id,otherTl.id]);
  const input={employeeId:staff.id,reportDate:localDateKey(),team:TEAM,account:"KWE AIR IMPORT",qcImplemented:"Y",qcId:tl.id,errorType:"CNL",ownership:"CS",description:"Test cause",severity:"Medium",mawb:"001",trader:"Test",permitNo:"P1",preventiveAction:"Follow up"};
  for(const change of [{qcId:otherTl.id},{team:TEAM+"-B"},{account:"missing-"+suffix}]){
    expect((await post(staff,"/api/errors",{...input,...change})).status).toBe(400);
  }
  const result=await post(staff,"/api/errors",input);
  expect(result.status).toBe(201);
  const errors=await staff.agent.get("/api/errors");
  expect(errors.body).toContainEqual(expect.objectContaining({id:result.body.id,team:TEAM,mawb:"001",preventiveAction:"Follow up",qcName:expect.any(String)}));
});
