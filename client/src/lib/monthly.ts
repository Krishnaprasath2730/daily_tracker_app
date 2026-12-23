import type ExcelJS from "exceljs";
import type { DailyReport as Report } from "./types";
import { minutesAt } from "../../../shared/reportTime";

const production = ["EDR DRT", "EDR PMT", "MAN DRT", "MAN PMT", "TOTAL DRT", "TOTAL PMT"];
const extras = [
  "SUPPORT EDR DRT",
  "SUPPORT EDR PMT",
  "SUPPORT MAN DRT",
  "SUPPORT MAN PMT",
  "TOTAL AMENDMENT",
  "TOTAL PROCEEDS",
  "TOTAL CHECKING",
];
const metrics = [...production, "TOTAL LATE LOGIN (hh:mm)", "TOTAL EXTENDED (hh:mm)", ...extras];

export function shiftRecord(entries: Report[]) {
  return entries.find(e => e.shiftIn && e.shiftOut) ?? entries[0];
}

function aggregate(rows: Report[]) {
  const counts = [0, 0, 0, 0],
    other = extras.map(() => 0);
  const shifts = new Map<string, Report[]>();
  const worked = new Set<string>();
  for (const r of rows) {
    [r.edrDrt, r.edrPmt, r.manDrt, r.manPmt].forEach((v, i) => (counts[i] += v));
    [r.supportEdrDrt, r.supportEdrPmt, r.supportManDrt, r.supportManPmt, r.amendment, r.proceeds, r.checkingCount].forEach(
      (v, i) => (other[i] += v)
    );
    const key = r.reportDate + "-" + r.employeeId;
    if (r.edrDrt + r.edrPmt + r.manDrt + r.manPmt > 0) worked.add(key);
    const shift = key + "-" + r.shiftCode;
    if (!shifts.has(shift)) shifts.set(shift, []);
    shifts.get(shift)!.push(r);
  }
  const times = [...shifts.values()].map(shiftRecord);
  const late = times.reduce((s, r) => s + r.delayMinutes, 0) / 1440;
  const extended = times.reduce((s, r) => s + r.extendedMinutes, 0) / 1440;
  const drt = counts[0] + counts[2],
    pmt = counts[1] + counts[3];
  const outputs = [...counts, drt, pmt];
  return {
    counts,
    other,
    outputs,
    total: drt + pmt,
    days: worked.size,
    times,
    late,
    extended,
    values: [...outputs, late, extended, ...other],
  };
}

type Sheet = ExcelJS.Worksheet;
type Value = string | number | Date | null;
function line(sheet: Sheet, values: Value[], kind?: "title" | "header" | "total") {
  const row = sheet.addRow(values);
  if (kind) row.height = kind === "header" ? 42 : 26;
  values.forEach((value, index) => {
    const cell = row.getCell(index + 1);
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    if (value instanceof Date) cell.numFmt = "dd-mmm-yyyy";
    const color =
      kind === "title" ? "0B4FB3" : kind === "header" ? "E8651A" : kind === "total" ? "BBD8FF" : row.number % 2 ? "EAF3FF" : "FFFFFF";
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF" + color } };
    cell.font = { size: 10, bold: !!kind, color: { argb: kind === "title" || kind === "header" ? "FFFFFFFF" : "FF143251" } };
    cell.border = { bottom: { style: "thin", color: { argb: "FFB7CDE6" } } };
    const col = sheet.getColumn(index + 1);
    col.width = Math.max(col.width ?? 0, value instanceof Date ? 16 : 13);
  });
  return row;
}
function banner(sheet: Sheet, title: string, width: number) {
  const row = line(sheet, [title], "title");
  sheet.mergeCells(row.number, 1, row.number, width);
}
function duration(row: ExcelJS.Row, col: number) {
  row.getCell(col).numFmt = "[h]:mm";
  row.getCell(col + 1).numFmt = "[h]:mm";
}
function table(sheet: Sheet, headers: string[], widths: number[]) {
  banner(sheet, "INFINITY SOLUTIONS - " + sheet.name, headers.length);
  sheet.addRow([]);
  line(sheet, headers, "header");
  widths.forEach((w, i) => (sheet.getColumn(i + 1).width = w));
}
export function addMonthlySummaries(book: ExcelJS.Workbook, rows: Report[], accountOrder: string[]) {
  const months = [...new Set(rows.map(r => r.reportDate.slice(0, 7)))].sort();
  for (const month of months) {
    const data = rows.filter(r => r.reportDate.startsWith(month));
    const accounts = accountOrder.filter(a => data.some(r => r.account === a));
    const staff = [...new Map(data.map(r => [r.employeeId, r])).values()].sort(
      (a, b) => a.employeeName.localeCompare(b.employeeName) || a.employeeId - b.employeeId
    );
    const employees = staff.map(r => data.filter(e => e.employeeId === r.employeeId));
    const byEmployee = employees.map(aggregate);
    const all = aggregate(data);
    const [year, m] = month.split("-").map(Number);
    const length = new Date(Date.UTC(year, m, 0)).getUTCDate();
    const days = Array.from({ length }, (_, index) => {
      const date = new Date(Date.UTC(year, m - 1, index + 1));
      const key = date.toISOString().slice(0, 10);
      const entries = data.filter(e => e.reportDate === key);
      const members = staff.map(r => aggregate(entries.filter(e => e.employeeId === r.employeeId)));
      return {
        date,
        weekday: date.toLocaleString("en-US", { weekday: "short", timeZone: "UTC" }),
        entries,
        members,
        summary: aggregate(entries),
      };
    });
    const create = (name: string, xSplit = 2, ySplit = 3) => {
      const sheet = book.addWorksheet(name + (months.length > 1 ? " " + month : ""));
      sheet.views = [{ state: "frozen", xSplit, ySplit }];
      return sheet;
    };

    const byDate = create("DATE WISE SUMMARY");
    table(byDate, ["DATE", "DAY", "EMPLOYEES WORKED", ...metrics], [17, 13, 17]);
    for (const d of days) duration(line(byDate, [d.date, d.weekday, d.summary.days, ...d.summary.values]), 10);
    // The workbook uses peak daily headcount in this total cell.
    duration(line(byDate, ["TOTAL", null, Math.max(...days.map(d => d.summary.days)), ...all.values], "total"), 10);
    byDate.addRow([]);
    banner(byDate, "DATE WISE - ACCOUNT WISE PRODUCTION (DRT + PMT)", Math.max(6, accounts.length + 2));
    line(byDate, ["DATE", ...accounts, "TOTAL"], "header");
    const accountTotals = accounts.map(a => aggregate(data.filter(r => r.account === a)));
    for (const d of days)
      line(byDate, [d.date, ...accounts.map(a => aggregate(d.entries.filter(r => r.account === a)).total), d.summary.total]);
    line(byDate, ["TOTAL", ...accountTotals.map(a => a.total), all.total], "total");

    const matrix = create("SUMMARY", 1);
    const columns = [...staff.map(s => s.employeeName), "ACCOUNT TOTAL"];
    line(matrix, ["ACC NAME/ EMPLOYEE NAME", ...columns.flatMap(c => [c, null, null, null]), null], "title");
    line(matrix, [null, ...columns.flatMap(() => ["EDR", null, "MAN", null]), "TOTAL"], "header");
    line(matrix, [null, ...columns.flatMap(() => ["DRT", "PMT", "DRT", "PMT"]), null], "header");
    matrix.getColumn(1).width = 38;
    matrix.mergeCells("A1:A3");
    columns.forEach((_, i) => {
      const col = 2 + 4 * i;
      matrix.mergeCells(1, col, 1, col + 3);
      matrix.mergeCells(2, col, 2, col + 1);
      matrix.mergeCells(2, col + 2, 2, col + 3);
    });
    const last = 2 + 4 * columns.length;
    matrix.mergeCells(2, last, 3, last);
    accounts.forEach((a, i) =>
      line(matrix, [
        a,
        ...employees.flatMap(records => aggregate(records.filter(r => r.account === a)).counts),
        ...accountTotals[i].counts,
        accountTotals[i].total,
      ])
    );
    line(matrix, ["TOTAL", ...byEmployee.flatMap(e => e.counts), ...all.counts, all.total], "total");
    matrix.addRow([]);
    banner(matrix, "EMPLOYEE WISE SUPPORT COUNT / AMENDMENT / PROCEEDS (not split by account)", last);
    const groups = [...byEmployee, all];
    line(matrix, [
      "SUPPORT COUNT (EDR DRT / EDR PMT / MAN DRT / MAN PMT)",
      ...groups.flatMap(e => e.other.slice(0, 4)),
      all.other.slice(0, 4).reduce((a, b) => a + b, 0),
    ]).height = 42;
    for (const i of [4, 5, 6]) line(matrix, [extras[i], ...groups.flatMap(e => [e.other[i], null, null, null]), all.other[i]]);

    const people = create("EMPLOYEE WISE SUMMARY");
    table(people, ["S.NO", "EMPLOYEE NAME", "EMPLOYEE ID", "DAYS WORKED", ...metrics], [10, 30, 20, 14]);
    staff.forEach((s, i) =>
      duration(line(people, [i + 1, s.employeeName, s.employeeCode, byEmployee[i].days, ...byEmployee[i].values]), 11)
    );
    duration(line(people, ["TOTAL", null, null, all.days, ...all.values], "total"), 11);
    people.addRow([]);
    people.addRow([]);
    banner(people, "EMPLOYEE WISE - DAILY PRODUCTION (DRT + PMT)", days.length + 3);
    line(people, ["S.NO", "EMPLOYEE NAME", ...days.map(d => d.date), "TOTAL"], "header");
    staff.forEach((s, i) => line(people, [i + 1, s.employeeName, ...days.map(d => d.members[i].total), byEmployee[i].total]));
    line(people, ["TOTAL", null, ...days.map(d => d.summary.total), all.total], "total");

    const detail = create("DATE-EMPLOYEE SUMMARY", 2, 4);
    const fields = ["SHIFT CODE", "SHIFT IN", "SHIFT OUT", "LATE LOGIN", "EXTENDED HOURS", ...production, ...extras.slice(0, 6)];
    const teamStart = 3 + fields.length * staff.length;
    const teams = [...new Set(data.map(r => r.employeeTeam))].join(", ").toUpperCase();
    banner(detail, "INFINITY SOLUTIONS - " + teams + " TEAM - DATE WISE / EMPLOYEE WISE SUMMARY", Math.min(teamStart, 12));
    for (const start of [1, 16]) {
      if (start === 16) detail.addRow([]);
      const end = start === 1 ? 15 : length;
      const range = (start === 1 ? "01" : "16") + " - " + end;
      banner(detail, "PERIOD " + (start === 1 ? 1 : 2) + " : " + range, 10);
      const header = line(
        detail,
        ["DATE", "DAY", ...staff.flatMap(s => [s.employeeName, ...Array<null>(fields.length - 1).fill(null)]), "TEAM TOTAL"],
        "title"
      );
      line(detail, [null, null, ...staff.flatMap(() => fields), ...extras], "header");
      for (let i = 0; i < staff.length; i++) {
        const col = 3 + i * fields.length;
        detail.mergeCells(header.number, col, header.number, col + fields.length - 1);
      }
      detail.mergeCells(header.number, teamStart, header.number, teamStart + extras.length - 1);
      const period = days.slice(start - 1, end);
      function render(
        label: Date | string,
        weekday: string | null,
        members: ReturnType<typeof aggregate>[],
        summary: ReturnType<typeof aggregate>,
        subtotal = false
      ) {
        const values = members.flatMap(e => {
          const clocks = (field: "shiftIn" | "shiftOut") => {
            const times = e.times.map(r => r[field]).filter((v): v is string => !!v);
            return times.length === 1 ? minutesAt(times[0]) / 1440 : times.join(" / ");
          };
          return [
            subtotal ? e.days + " days" : e.times.map(t => t.shiftCode).join(" / "),
            subtotal ? null : clocks("shiftIn"),
            subtotal ? null : clocks("shiftOut"),
            e.late,
            e.extended,
            ...e.outputs,
            ...e.other.slice(0, 6),
          ];
        });
        const row = line(detail, [label, weekday, ...values, ...summary.other], subtotal ? "total" : undefined);
        members.forEach((_, i) => {
          const col = 3 + i * fields.length;
          for (const offset of [1, 2]) row.getCell(col + offset).numFmt = "hh:mm";
          duration(row, col + 3);
        });
      }
      for (const d of period) render(d.date, d.weekday, d.members, d.summary);
      const entries = period.flatMap(d => d.entries);
      render(
        "TOTAL " + range,
        null,
        staff.map(s => aggregate(entries.filter(r => r.employeeId === s.employeeId))),
        aggregate(entries),
        true
      );
    }
    detail.getColumn(1).width = 20;

    const output = create("PRODUCTION SUMMARY");
    table(output, ["S.NO", "ACCOUNT NAME", ...production, "TOTAL PRODUCTION"], [10, 35, 14, 14, 14, 14, 14, 14, 19]);
    output.getCell("A1").value = "INFINITY SOLUTIONS - PRODUCTION SUMMARY (ACCOUNT WISE)";
    accounts.forEach((a, i) => line(output, [i + 1, a, ...accountTotals[i].outputs, accountTotals[i].total]));
    line(output, ["TOTAL", null, ...all.outputs, all.total], "total");
    output.addRow([]);
    banner(output, "TEAM TOTAL - SUPPORT COUNT / AMENDMENT / PROCEEDS (not split by account)", 9);
    extras.forEach((label, i) => line(output, [null, label, all.other[i]]));
  }
}
