import {shiftTiming} from "@shared/reportTime";
import {useAccounts} from "@/hooks/use-data";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check, Download, Pencil, Plus, Search, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { REPORT_STATUSES, type Account, type ReportStatus } from "@shared/constants";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmButton, EmptyState, ErrorState, Field, LoadingState, PageHeader, Panel, PanelHeader, StatusBadge } from "@/components/Workspace";
import { useApiMutation, useEmployees } from "@/hooks/use-data";
import { useDebounced } from "@/hooks/use-debounced";
import { api, exportData } from "@/lib/api";
import { SHIFTS, WORK_SHIFT_CODES, formatDate, todayInput, saveWorkbook } from "@/lib/operations";
import type { DailyReport, ReportSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuth } from "@/providers/auth";

type FormState = {
  shiftIn:string; shiftOut:string; supportEdrDrt:number; supportEdrPmt:number; supportManDrt:number; supportManPmt:number; amendment:number; proceeds:number; checkingCount:number;
  employeeId: number;
  reportDate: string;
  account: Account;
  shiftCode: string;
  edrDrt: number;
  edrPmt: number;
  manDrt: number;
  manPmt: number;
  delayMinutes: number;
  extendedMinutes: number;
  notes: string;
};

const blankForm = (employeeId: number): FormState => ({
  employeeId,
  reportDate: todayInput(),
  account: "",
  shiftCode: "1", shiftIn:"", shiftOut:"", supportEdrDrt:0, supportEdrPmt:0, supportManDrt:0, supportManPmt:0, amendment:0, proceeds:0, checkingCount:0,
  edrDrt: 0,
  edrPmt: 0,
  manDrt: 0,
  manPmt: 0,
  delayMinutes: 0,
  extendedMinutes: 0,
  notes: "",
});

const NUMBER_FIELDS = ["edrDrt", "edrPmt", "manDrt", "manPmt", "delayMinutes", "extendedMinutes"] as const;
const isStatus = (value: string | null): value is ReportStatus => REPORT_STATUSES.includes(value as ReportStatus);
const totalOf = (r: DailyReport) => r.edrDrt + r.edrPmt + r.manDrt + r.manPmt;

export default function DailyReports() {
  const { user, isManager, isReviewer } = useAuth();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<DailyReport | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FormState>(blankForm(user!.id));
  const [search, setSearch] = useState("");
  const [account, setAccount] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [employeeFilter, setEmployeeFilter] = useState("");
  // The dashboard links here with ?view=review (inbox) or ?status=Returned.
  const [status, setStatus] = useState<ReportStatus | "">(() => (isStatus(params.get("status")) ? (params.get("status") as ReportStatus) : ""));
  const [inbox, setInbox] = useState(() => params.get("view") === "review");
  const [returning, setReturning] = useState<DailyReport | null>(null);
  const [returnNote, setReturnNote] = useState("");
  const debouncedSearch = useDebounced(search, 300);
  const [team,setTeam]=useState(user!.team);
  const master=useAccounts();
  const accounts=master.data?.filter(a=>a.active).map(a=>a.name)??[];
  const timing=shiftTiming(form);
  const employees = useEmployees();
  const reviewing = isReviewer && inbox;

  const filters = { search: debouncedSearch, account, from, to, employeeId: employeeFilter, status: reviewing ? "" : status, queue: reviewing ? "review" : "" };
  const reports = useQuery({
    queryKey: ["reports", filters],
    queryFn: () => api.get<DailyReport[]>("/reports", filters),
    placeholderData: keepPreviousData,
  });
  const summary = useQuery({ queryKey: ["reports", "summary"], queryFn: () => api.get<ReportSummary>("/reports/summary") });
  const toVerify = summary.data?.toVerify ?? 0;
  const returnedToMe = summary.data?.returned ?? 0;

  // Open the form directly from the dashboard ("New daily report").
  useEffect(() => {
    if (params.get("new") === "1") {
      startNew();
      setParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const save = useApiMutation(
    (input: { id?: number; resubmit?: boolean; body: FormState }) => {
      const body = { ...input.body, notes: input.body.notes || undefined, employeeId: isManager ? input.body.employeeId : undefined };
      return input.id ? api.put(`/reports/${input.id}`, body) : api.post("/reports", body);
    },
    {
      invalidate: ["reports"],
      success: (_r, input) => (input.resubmit ? "Report resubmitted for verification" : input.id ? "Report updated" : "Daily report sent for verification"),
      errorTitle: "Could not save report",
    },
  );
  const remove = useApiMutation((id: number) => api.delete(`/reports/${id}`), { invalidate: ["reports"], success: "Report deleted", errorTitle: "Could not delete report" });
  const review = useApiMutation(
    (input: { id: number; decision: "verify" | "return"; note?: string }) => api.post(`/reports/${input.id}/review`, { decision: input.decision, note: input.note || undefined }),
    {
      invalidate: ["reports"],
      success: (_r, input) => (input.decision === "verify" ? "Report verified" : "Report returned for correction"),
      errorTitle: "Could not save your decision",
    },
  );

  const rows = useMemo(() => reports.data ?? [], [reports.data]);
  const totals = useMemo(
    () => rows.reduce((sum, r) => ({ drt: sum.drt + r.edrDrt + r.manDrt, pmt: sum.pmt + r.edrPmt + r.manPmt }), { drt: 0, pmt: 0 }),
    [rows],
  );

  function startNew() {
    setTeam(user!.team);
    setEditing(null);
    setForm(blankForm(user!.id));
    setOpen(true);
  }

  function startEdit(report: DailyReport) {
    setTeam(report.employeeTeam);
    setEditing(report);
    setForm({
      employeeId: report.employeeId,
      reportDate: report.reportDate,
      account: report.account,
      shiftCode: report.shiftCode, shiftIn:report.shiftIn??"", shiftOut:report.shiftOut??"", supportEdrDrt:report.supportEdrDrt, supportEdrPmt:report.supportEdrPmt, supportManDrt:report.supportManDrt, supportManPmt:report.supportManPmt, amendment:report.amendment, proceeds:report.proceeds, checkingCount:report.checkingCount,
      edrDrt: report.edrDrt,
      edrPmt: report.edrPmt,
      manDrt: report.manDrt,
      manPmt: report.manPmt,
      delayMinutes: report.delayMinutes,
      extendedMinutes: report.extendedMinutes,
      notes: report.notes ?? "",
    });
    setOpen(true);
  }

  // Saving a report that was returned to you sends it back to the Team Lead.
  const resubmitting = Boolean(editing && editing.status === "Returned" && editing.employeeId === user!.id);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    save.mutate({ id: editing?.id, resubmit: resubmitting, body: form }, { onSuccess: () => setOpen(false) });
  }

  function startReturn(report: DailyReport) {
    setReturning(report);
    setReturnNote("");
  }

  function submitReturn(event: React.FormEvent) {
    event.preventDefault();
    if (!returning) return;
    review.mutate({ id: returning.id, decision: "return", note: returnNote.trim() }, { onSuccess: () => setReturning(null) });
  }

  const [exporting,setExporting]=useState(false);
  async function exportRows() {
    setExporting(true);
    try {
      const {dailyWorkbook}=await import("@/lib/workbooks");
      await saveWorkbook(dailyWorkbook(await exportData<DailyReport>("/reports",filters)), "Daily Report");
    } catch {toast.error("Excel export failed");}finally{setExporting(false)}
  }

  const hasFilters = Boolean(search || account || from || to || employeeFilter || (!reviewing && status));
  function clearFilters() {
    setSearch("");
    setAccount("");
    setFrom("");
    setTo("");
    setEmployeeFilter("");
    setStatus("");
  }

  return (
    <div>
      <PageHeader
        eyebrow="Production register"
        title="Daily report"
        description={
          isReviewer
            ? "Staff submit EDR and MAN production by account and shift. Verify each report, or return it with a note for correction."
            : "Submit your EDR and MAN production by account and shift. Your Team Lead verifies each report, or returns it with a note."
        }
        actions={<><Button variant="outline" onClick={exportRows} disabled={exporting || !rows.length}><Download className="h-4 w-4" /> {exporting?"Exporting…":"Export Excel"}</Button><Button onClick={startNew}><Plus className="h-4 w-4" /> New report</Button></>}
      />

      {returnedToMe > 0 && (
        <div className="mb-4 flex flex-col gap-3 rounded-xl border border-[#f5c6c0] bg-[#fff6f5] px-5 py-4 sm:flex-row sm:items-center sm:justify-between" role="status">
          <div className="flex items-start gap-3">
            <Undo2 className="mt-0.5 h-4 w-4 shrink-0 text-[#b42318]" />
            <div>
              <div className="text-sm font-semibold text-[#7a271a]">{returnedToMe} report{returnedToMe === 1 ? " was" : "s were"} returned to you</div>
              <div className="mt-0.5 text-xs leading-5 text-[#912018]">Read the reviewer's note, correct the report and save it to send it back for verification.</div>
            </div>
          </div>
          <Button variant="outline" className="shrink-0" onClick={() => { setInbox(false); setEmployeeFilter(String(user!.id)); setStatus("Returned"); }}>Show returned</Button>
        </div>
      )}

      {isReviewer && (
        <div className="mb-4 inline-flex rounded-lg border border-[#e4e9f0] bg-white p-1" role="tablist" aria-label="Report views">
          <ViewTab active={!reviewing} onClick={() => setInbox(false)} label="All reports" />
          <ViewTab active={reviewing} onClick={() => setInbox(true)} label="To verify" count={toVerify} />
        </div>
      )}

      <Panel>
        <PanelHeader
          title={reviewing ? "Waiting for your verification" : "Report register"}
          description={`${rows.length} ${reviewing ? "report" : "submission"}${rows.length === 1 ? "" : "s"} · ${totals.drt} DRT · ${totals.pmt} PMT`}
          action={
            <div className="flex flex-wrap gap-2">
              <div className="relative"><Search className="absolute left-3 top-3 h-4 w-4 text-[#98a2b3]" /><input className="form-input h-10 w-48 pl-9" placeholder="Search staff or notes" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={80} /></div>
              {isReviewer && (
                <select aria-label="Filter by employee" className="form-input h-10 w-44" value={employeeFilter} onChange={(e) => setEmployeeFilter(e.target.value)}>
                  <option value="">All staff</option>
                  {employees.data?.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              )}
              {!reviewing && (
                <select aria-label="Filter by status" className="form-input h-10 w-36" value={status} onChange={(e) => setStatus(e.target.value as ReportStatus | "")}>
                  <option value="">All statuses</option>
                  {REPORT_STATUSES.map((item) => <option key={item}>{item}</option>)}
                </select>
              )}
              <select aria-label="Filter by account" className="form-input h-10 w-44" value={account} onChange={(e) => setAccount(e.target.value)}><option value="">All accounts</option>{(master.data??[]).map(({name:item}) => <option key={item}>{item}</option>)}</select>
              <input aria-label="From date" type="date" className="form-input h-10 w-36" value={from} onChange={(e) => setFrom(e.target.value)} />
              <input aria-label="To date" type="date" className="form-input h-10 w-36" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
              {hasFilters && <Button variant="ghost" className="h-10" onClick={clearFilters}>Clear</Button>}
            </div>
          }
        />
        {reports.isLoading ? <LoadingState /> : reports.error ? <ErrorState message={reports.error.message} retry={() => reports.refetch()} /> : rows.length ? (
          <div className="overflow-x-auto">
            <table className="data-table min-w-[1380px]">
              <thead><tr><th>Employee</th><th>Date</th><th>Account</th><th>Shift</th><th className="text-right">EDR DRT</th><th className="text-right">EDR PMT</th><th className="text-right">MAN DRT</th><th className="text-right">MAN PMT</th><th className="text-right">Total</th><th className="text-right">Delay / Ext.</th><th>Verification</th><th className="w-40" /></tr></thead>
              <tbody>{rows.map((report) => (
                <tr key={report.id}>
                  <td><div className="font-medium text-[#1d2939]">{report.employeeName}</div><div className="mt-0.5 font-mono text-[10px]">{report.employeeCode}</div></td>
                  <td className="whitespace-nowrap">{formatDate(report.reportDate)}</td>
                  <td className="max-w-48 truncate text-xs" title={report.account}>{report.account}</td>
                  <td><span className="font-mono font-medium text-[#0064e6]">{report.shiftCode}</span><div className="mt-0.5 whitespace-nowrap text-[10px] text-[#98a2b3]">{SHIFTS[report.shiftCode] ?? ""}</div></td>
                  <td className="text-right font-mono">{report.edrDrt}</td><td className="text-right font-mono">{report.edrPmt}</td><td className="text-right font-mono">{report.manDrt}</td><td className="text-right font-mono">{report.manPmt}</td>
                  <td className="text-right font-mono font-semibold text-[#1d2939]">{totalOf(report)}</td>
                  <td className="whitespace-nowrap text-right font-mono text-xs">{report.delayMinutes}m / {report.extendedMinutes}m</td>
                  <td className="max-w-64"><VerificationCell report={report} /></td>
                  <td className="text-right">
                    <div className="flex justify-end gap-1">
                      {report.canReview && report.status !== "Verified" && (
                        <Button size="sm" className="h-8 bg-[#157347] px-2.5 hover:bg-[#0f5a37]" disabled={review.isPending} onClick={() => review.mutate({ id: report.id, decision: "verify" })}><Check className="h-3.5 w-3.5" /> Verify</Button>
                      )}
                      {report.canReview && report.status !== "Returned" && (
                        <Button size="icon" variant="ghost" aria-label="Return for correction" title="Return for correction" className="text-[#b42318] hover:text-[#b42318]" onClick={() => startReturn(report)}><Undo2 className="h-4 w-4" /></Button>
                      )}
                      {report.canEdit && (
                        <>
                          <Button size="icon" variant="ghost" aria-label="Edit report" title={report.status === "Returned" && report.employeeId === user!.id ? "Correct and resubmit" : "Edit report"} onClick={() => startEdit(report)}><Pencil className="h-4 w-4" /></Button>
                          <ConfirmButton title="Delete this report?" description={`${report.employeeName} · ${formatDate(report.reportDate)} · ${report.account}. This cannot be undone.`} confirmLabel="Delete" onConfirm={() => remove.mutate(report.id)}>
                            <Button size="icon" variant="ghost" aria-label="Delete report" className="text-[#b42318] hover:text-[#b42318]"><Trash2 className="h-4 w-4" /></Button>
                          </ConfirmButton>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : reviewing ? (
          <EmptyState title="Nothing to verify" description={hasFilters ? "No waiting reports match the filters." : "Every submitted report has been verified or returned."} />
        ) : <EmptyState title="No matching reports" description="Adjust the filters or submit a new daily report." />}
      </Panel>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>{resubmitting ? "Correct and resubmit" : editing ? "Edit daily report" : "New daily report"}</DialogTitle><DialogDescription>{editing ? "Record one employee’s production for an account and shift." : "Record one employee’s production for an account and shift. It is sent to the Team Lead for verification."}</DialogDescription></DialogHeader>
          <form onSubmit={submit} className="mt-2 space-y-5">
            {editing?.status === "Returned" && (
              <div className="rounded-lg border border-[#f5c6c0] bg-[#fff6f5] p-4">
                <div className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[#b42318]">Returned{editing.reviewedByName ? ` by ${editing.reviewedByName}` : ""}</div>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-[#7a271a]">{editing.reviewNote ?? "No note was given."}</p>
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Team"><select className="form-input" disabled={!isManager} value={team} onChange={e=>{setTeam(e.target.value);setForm({...form,employeeId:0})}}>{[...new Set([team,...(employees.data??[]).map(m=>m.team)])].sort().map(t=><option key={t}>{t}</option>)}</select></Field>
              <Field label="Employee name / ID">
                {isManager ? (
                  <select required className="form-input" value={form.employeeId||""} onChange={(e) => setForm({ ...form, employeeId: Number(e.target.value) })}><option value="">Select employee</option>{employees.data?.filter(m=>m.team===team).map((e) => <option value={e.id} key={e.id}>{e.name} · {e.employeeCode}</option>)}</select>
                ) : <input className="form-input bg-[#f8fafc]" disabled value={`${user!.name} · ${user!.employeeCode}`} />}
              </Field>
              <Field label="Report date"><input required type="date" className="form-input" max={isManager ? undefined : todayInput()} value={form.reportDate} onChange={(e) => setForm({ ...form, reportDate: e.target.value })} /></Field>
              <Field label="Account"><select required className="form-input" value={form.account} onChange={(e) => setForm({ ...form, account: e.target.value as Account })}><option value="">Select account</option>{accounts.map((item) => <option key={item}>{item}</option>)}</select></Field>
              <Field label="Shift code"><select className="form-input" value={form.shiftCode} onChange={(e) => setForm({ ...form, shiftCode: e.target.value })}>{WORK_SHIFT_CODES.map((code) => <option value={code} key={code}>{code} · {SHIFTS[code]}</option>)}</select></Field>
            </div>
            <div className="rounded-lg border border-[#e4e9f0] bg-[#f8fafc] p-4">
              <div className="mb-4 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[#667085]">Production count</div>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                {(["edrDrt", "edrPmt", "manDrt", "manPmt"] as const).map((key) => (
                  <Field key={key} label={`${key.startsWith("edr") ? "EDR" : "MAN"} · ${key.endsWith("Drt") ? "DRT" : "PMT"}`}>
                    <NumberInput value={form[key]} max={100000} onChange={(value) => setForm({ ...form, [key]: value })} />
                  </Field>
                ))}
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {(["shiftIn","shiftOut"] as const).map(k=><Field key={k} label={k==="shiftIn"?"Shift in":"Shift out"}><input type="time" required={Boolean(form.shiftIn||form.shiftOut)} className="form-input" value={form[k]} onChange={e=>setForm({...form,[k]:e.target.value})}/></Field>)}
              {NUMBER_FIELDS.slice(4).map((key) => (
                <Field key={key} label={key === "delayMinutes" ? "Late login (minutes)" : "Extended hours (minutes)"}>
                  {timing?<input className="form-input" readOnly value={key==="delayMinutes"?timing.delayMinutes:timing.extendedMinutes}/>:<NumberInput value={form[key]} max={1440} onChange={(value) => setForm({ ...form, [key]: value })} />}
                </Field>
              ))}
            </div>
            <p className="text-sm">Total working hours · {timing?Math.floor(timing.worked/60)+":"+String(timing.worked%60).padStart(2,"0"):"—"} · Total PMT {form.edrPmt+form.manPmt} · Total DRT {form.edrDrt+form.manDrt}</p>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
             {([["amendment","Amendment"],["proceeds","Proceeds"],["checkingCount","Checking count"]] as const).map(([key,label])=><Field key={key} label={label}><NumberInput max={100000} value={form[key]} onChange={v=>setForm({...form,[key]:v})}/></Field>)}
            </div>
            <p className="text-sm">Total support · {form.supportEdrDrt+form.supportEdrPmt+form.supportManDrt+form.supportManPmt}</p>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {([["supportEdrDrt","EDR DRT"],["supportEdrPmt","EDR PMT"],["supportManDrt","MAN DRT"],["supportManPmt","MAN PMT"]] as const).map(([key,label])=><Field key={key} label={label}><NumberInput max={100000} value={form[key]} onChange={v=>setForm({...form,[key]:v})}/></Field>)}
            </div>
            {master.error && <p role="alert">{master.error.message}</p>}
            <Field label="Remarks"><textarea className="form-input" maxLength={2000} placeholder="Handover notes, exceptions, or production context" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
            <div className="flex justify-end gap-2 border-t border-[#edf0f4] pt-4"><Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : resubmitting ? "Resubmit for verification" : editing ? "Save changes" : "Submit report"}</Button></div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(returning)} onOpenChange={(next) => { if (!next) setReturning(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Return for correction</DialogTitle><DialogDescription>The report goes back to the employee with your note. It returns to your queue when they resubmit it.</DialogDescription></DialogHeader>
          {returning && (
            <form onSubmit={submitReturn} className="mt-2 space-y-4">
              <div className="rounded-lg border border-[#e4e9f0] bg-[#f8fafc] p-4 text-sm">
                <div className="font-medium text-[#1d2939]">{returning.employeeName} <span className="font-mono text-[11px] font-normal text-[#667085]">{returning.employeeCode}</span></div>
                <div className="mt-1 text-xs text-[#667085]">{formatDate(returning.reportDate)} · {returning.account} · shift {returning.shiftCode}</div>
                <div className="mt-2 font-mono text-xs text-[#344054]">EDR {returning.edrDrt} DRT / {returning.edrPmt} PMT · MAN {returning.manDrt} DRT / {returning.manPmt} PMT · total {totalOf(returning)}</div>
              </div>
              <Field label="What needs to be corrected?"><textarea required autoFocus className="form-input min-h-24" maxLength={500} placeholder="e.g. MAN PMT count does not match the account sheet" value={returnNote} onChange={(e) => setReturnNote(e.target.value)} /></Field>
              <div className="flex justify-end gap-2 border-t border-[#edf0f4] pt-4"><Button type="button" variant="outline" onClick={() => setReturning(null)}>Cancel</Button><Button type="submit" disabled={review.isPending || !returnNote.trim()} className="bg-[#b42318] hover:bg-[#912018]">{review.isPending ? "Returning…" : "Return to employee"}</Button></div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ViewTab({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count?: number }) {
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick} className={cn("flex min-h-9 items-center gap-2 rounded-md px-3.5 text-[13px] font-medium transition-colors", active ? "bg-[#edf5ff] text-[#0053bf]" : "text-[#526174] hover:bg-[#f5f8fb]")}>
      {label}
      {count !== undefined && <span className={cn("rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none", count ? "bg-[#0064e6] text-white" : "bg-[#eef1f5] text-[#667085]")}>{count}</span>}
    </button>
  );
}

/** Where the report is in the flow, who decided and (when returned) why. */
function VerificationCell({ report }: { report: DailyReport }) {
  const who = report.reviewedByName ? `by ${report.reviewedByName}` : "";
  const when = report.reviewedAt ? formatDate(report.reviewedAt, { day: "2-digit", month: "short" }) : "";
  return (
    <div>
      <StatusBadge status={report.status} />
      {report.status === "Submitted" && <div className="mt-1 text-[11px] leading-4 text-[#667085]">Waiting for verification</div>}
      {report.status === "Verified" && (who || when || report.reviewNote) && (
        <div className="mt-1 text-[11px] leading-4 text-[#667085]" title={report.reviewNote ?? undefined}>
          {[who, when].filter(Boolean).join(" · ")}
          {report.reviewNote && <div className="line-clamp-2">{report.reviewNote}</div>}
        </div>
      )}
      {report.status === "Returned" && (
        <div className="mt-1 text-[11px] leading-4 text-[#912018]" title={report.reviewNote ?? undefined}>
          <span className="text-[#667085]">{[who, when].filter(Boolean).join(" · ")}</span>
          {report.reviewNote && <div className="mt-0.5 line-clamp-2">“{report.reviewNote}”</div>}
        </div>
      )}
    </div>
  );
}

function NumberInput({ value, max, onChange }: { value: number; max: number; onChange: (value: number) => void }) {
  return (
    <input
      required
      type="number"
      inputMode="numeric"
      min={0}
      max={max}
      step={1}
      className="form-input font-mono"
      value={value}
      onChange={(e) => onChange(Math.min(max, Math.max(0, Math.floor(Number(e.target.value) || 0))))}
    />
  );
}
