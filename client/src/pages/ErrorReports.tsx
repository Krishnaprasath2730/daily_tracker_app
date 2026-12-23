import {toast} from "sonner";
import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CircleAlert, Download, Plus, Search } from "lucide-react";
import { ERROR_STATUSES, ERROR_TYPES, SEVERITIES, OWNERSHIP, type ErrorStatus, type Severity } from "@shared/constants";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, ErrorState, Field, LoadingState, PageHeader, Panel, PanelHeader, StatusBadge } from "@/components/Workspace";
import { useAccounts, useApiMutation, useEmployees } from "@/hooks/use-data";
import { useDebounced } from "@/hooks/use-debounced";
import { api, exportData } from "@/lib/api";
import { formatDate, todayInput, saveWorkbook } from "@/lib/operations";
import type { ErrorReport } from "@/lib/types";
import { useAuth } from "@/providers/auth";

const blankForm = (employeeId: number) => ({
  employeeId,
  reportDate: todayInput(),
  account:"", team:"", mawb:"", permitNo:"", trader:"", qcImplemented:"", qcId:"", ownership:"", preventiveAction:"",
  errorType: "",
  reference: "",
  description: "",
  severity: "Medium" as Severity,
  correctiveAction: "",
});

export default function ErrorReports() {
  const { user, isManager } = useAuth();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(blankForm(user!.id));
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<ErrorStatus | "">("");
  const [severity, setSeverity] = useState<Severity | "">("");
  const debouncedSearch = useDebounced(search, 300);
  const employees = useEmployees();

  const master=useAccounts();
  const accounts=master.data?.filter(a=>a.active).map(a=>a.name)??[];
  const teams=[...new Set(employees.data?.map(e=>e.team))].sort();
  const members=employees.data?.filter(e=>e.team===form.team)??[];
  const all = useQuery({ queryKey: ["errors", "all"], queryFn: () => api.get<ErrorReport[]>("/errors") });
  const filters = { search: debouncedSearch, status, severity };
  const errors = useQuery({
    queryKey: ["errors", filters],
    queryFn: () => api.get<ErrorReport[]>("/errors", filters),
    placeholderData: keepPreviousData,
  });

  const create = useApiMutation((body: typeof form) => api.post("/errors", { ...body, qcId:Number(body.qcId)||undefined, reference: body.reference || undefined, correctiveAction: body.correctiveAction || undefined }), {
    invalidate: ["errors"],
    success: "Error report logged",
    errorTitle: "Could not log error",
  });
  const update = useApiMutation((input: { id: number; status: ErrorStatus }) => api.patch(`/errors/${input.id}`, { status: input.status }), {
    invalidate: ["errors"],
    success: (_r, input) => `Error marked ${input.status.toLowerCase()}`,
    errorTitle: "Could not update status",
  });

  const rows = errors.data ?? [];

  function submit(event: React.FormEvent) {
    event.preventDefault();
    create.mutate(form, { onSuccess: () => { setOpen(false); setForm(blankForm(user!.id)); } });
  }

  const [exporting,setExporting]=useState(false);
  async function exportRows() {
    setExporting(true);
    try {const {errorWorkbook}=await import("@/lib/workbooks");
    await saveWorkbook(errorWorkbook(await exportData<ErrorReport>("/errors", filters),employees.data??[],accounts), "Error Report");} catch {toast.error("Excel export failed")}finally{setExporting(false)}
  }

  return (
    <div>
      <PageHeader
        eyebrow="Quality & exceptions"
        title="Error report"
        description="Log operational issues, record corrective action and track each case through review to resolution."
        actions={<><Button variant="outline" onClick={exportRows} disabled={exporting || !employees.data || !master.data}><Download className="h-4 w-4" /> {exporting?"Exporting…":rows.length?"Export Excel":"Excel template"}</Button><Button onClick={() => { setForm({...blankForm(user!.id),team:employees.data?.find(e=>e.id===user!.id)?.team??user!.team}); setOpen(true); }}><Plus className="h-4 w-4" /> Log error</Button></>}
      />
      <div className="mb-5 grid grid-cols-3 gap-3">
        {ERROR_STATUSES.map((item) => (
          <button key={item} onClick={() => setStatus(status === item ? "" : item)} className={`rounded-xl border bg-white p-4 text-left transition-colors ${status === item ? "border-[#0064e6] ring-1 ring-[#0064e6]" : "border-[#e4e9f0] hover:border-[#b9d5fb]"}`}>
            <div className="flex items-center justify-between"><span className="text-xs font-medium text-[#667085]">{item}</span><CircleAlert className="h-4 w-4 text-[#98a2b3]" /></div>
            <div className="mt-2 font-mono text-2xl font-medium text-[#101828]">{(all.data ?? []).filter((e) => e.status === item).length}</div>
          </button>
        ))}
      </div>
      <Panel>
        <PanelHeader
          title="Exception register"
          description={`${rows.length} case${rows.length === 1 ? "" : "s"} shown`}
          action={
            <div className="flex flex-wrap gap-2">
              <div className="relative"><Search className="absolute left-3 top-3 h-4 w-4 text-[#98a2b3]" /><input className="form-input h-10 w-56 pl-9" placeholder="Search cases" maxLength={80} value={search} onChange={(e) => setSearch(e.target.value)} /></div>
              <select aria-label="Filter status" className="form-input h-10 w-36" value={status} onChange={(e) => setStatus(e.target.value as ErrorStatus | "")}><option value="">All statuses</option>{ERROR_STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
              <select aria-label="Filter severity" className="form-input h-10 w-36" value={severity} onChange={(e) => setSeverity(e.target.value as Severity | "")}><option value="">All severities</option>{SEVERITIES.map((s) => <option key={s}>{s}</option>)}</select>
            </div>
          }
        />
        {errors.isLoading ? <LoadingState /> : errors.error ? <ErrorState message={errors.error.message} retry={() => errors.refetch()} /> : rows.length ? (
          <div className="divide-y divide-[#edf0f4]">
            {rows.map((error) => (
              <article key={error.id} className="grid gap-4 px-5 py-5 lg:grid-cols-[minmax(0,1fr)_220px]">
                <div>
                  <div className="flex flex-wrap items-center gap-2"><StatusBadge status={error.severity} /><span className="font-mono text-[10px] uppercase tracking-wider text-[#667085]">{error.account}</span><span className="text-xs text-[#98a2b3]">·</span><span className="text-xs text-[#667085]">{error.errorType}</span></div>
                  <p className="mt-3 max-w-4xl whitespace-pre-line text-sm leading-6 text-[#344054]">{error.description}</p>
                  <p className="mt-2 text-xs text-slate-600">{[error.team,error.mawb,error.permitNo,error.trader,error.ownership,error.qcImplemented && "QC "+error.qcImplemented,error.qcName].filter(Boolean).join(" · ")}</p>
                  {error.preventiveAction && <p className="mt-2 text-xs">Preventive action · {error.preventiveAction}</p>}
                  {error.correctiveAction && <div className="mt-3 border-l-2 border-[#b9d5fb] pl-3 text-xs leading-5 text-[#667085]"><span className="font-medium text-[#344054]">Corrective action: </span>{error.correctiveAction}</div>}
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10px] uppercase tracking-wide text-[#98a2b3]"><span>{error.employeeName}</span><span>{formatDate(error.reportDate)}</span>{error.reference && <span>REF {error.reference}</span>}{error.reportedByName && <span>Logged by {error.reportedByName}</span>}</div>
                </div>
                <div className="flex items-center justify-start lg:justify-end">
                  {isManager ? (
                    <label className="flex items-center gap-2 text-xs text-[#667085]"><span>Status</span>
                      <select aria-label={`Status for error ${error.id}`} className="form-input h-10 w-36" value={error.status} disabled={update.isPending} onChange={(e) => update.mutate({ id: error.id, status: e.target.value as ErrorStatus })}>{ERROR_STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
                    </label>
                  ) : <StatusBadge status={error.status} />}
                </div>
              </article>
            ))}
          </div>
        ) : <EmptyState title="No matching error reports" description="Adjust the filters or log a new operational exception." />}
      </Panel>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[92dvh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>Log an error</DialogTitle><DialogDescription>Provide enough detail for review and corrective action.</DialogDescription></DialogHeader>
          <form onSubmit={submit} className="mt-2 space-y-4">
            {(employees.error||master.error) && <p role="alert">Unable to load master data. Refresh and try again.</p>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Date"><input required type="date" className="form-input" max={todayInput()} value={form.reportDate} onChange={e=>setForm({...form,reportDate:e.target.value})}/></Field>
              {([["reference","HAWB / HBL"],["mawb","MAWB / OBL"],["permitNo","Permit no"],["trader","Exporter / importer name"]] as const).map(([key,label])=><Field key={key} label={label}><input className="form-input" maxLength={key==="trader"?255:100} value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/></Field>)}
              <Field label="Team"><select className="form-input" required disabled={!isManager} value={form.team} onChange={e=>setForm({...form,team:e.target.value,employeeId:0,qcId:""})}><option value="">Select team</option>{teams.map(t=><option key={t}>{t}</option>)}</select></Field>
              <Field label="Declarant name"><select required disabled={!isManager} className="form-input" value={form.employeeId||""} onChange={e=>setForm({...form,employeeId:Number(e.target.value)})}><option value="">Select declarant</option>{members.map(m=><option key={m.id} value={m.id}>{m.name} · {m.employeeCode}</option>)}</select></Field>
              {([["errorType","Err details",ERROR_TYPES],["qcImplemented","QC implemented",["Y","N"]],["ownership","Ownership",OWNERSHIP],["account","Account",accounts]] as const).map(([key,label,options])=><Field key={key} label={label}><select className="form-input" required value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}><option value="">Select</option>{options.map(a=><option key={a}>{a}</option>)}</select></Field>)}
              <Field label="QC incharge" hint={members.some(m=>m.isQc)?undefined:"An admin can assign QC in Employees."}><select className="form-input" required={form.qcImplemented==="Y"} value={form.qcId} onChange={e=>setForm({...form,qcId:e.target.value})}><option value="">Select QC incharge</option>{members.filter(m=>m.isQc).map(m=><option key={m.id} value={m.id}>{m.name} · {m.employeeCode}</option>)}</select></Field>
              <Field label="Severity"><select className="form-input" value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value as Severity })}>{SEVERITIES.map((s) => <option key={s}>{s}</option>)}</select></Field>
            </div>
            <Field label="Root cause"><textarea required minLength={1} maxLength={3000} className="form-input" placeholder="Describe the cause of the error" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
            <Field label="Corrective action"><textarea maxLength={3000} className="form-input" placeholder="Action already taken or next verification step" value={form.correctiveAction} onChange={(e) => setForm({ ...form, correctiveAction: e.target.value })} /></Field>
            <Field label="Preventive action"><textarea className="form-input" maxLength={3000} value={form.preventiveAction} onChange={e=>setForm({...form,preventiveAction:e.target.value})}/></Field>
            <div className="flex justify-end gap-2 border-t border-[#edf0f4] pt-4"><Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" disabled={create.isPending}>{create.isPending ? "Logging…" : "Log error"}</Button></div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
