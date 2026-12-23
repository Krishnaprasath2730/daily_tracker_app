import { addMonthlySummaries, shiftRecord } from "./monthly";
import ExcelJS from "exceljs";
import { ERROR_TYPES, OWNERSHIP, WORK_SHIFT_CODES } from "../../../shared/constants";
import { minutesAt } from "../../../shared/reportTime";
import type { DailyReport, EmployeeSummary, ErrorReport } from "./types";

function formatSheet(sheet: ExcelJS.Worksheet, headers: number, columns: number) {
  const edge: ExcelJS.Border = { style: "thin", color: { argb: "FF333333" } };
  sheet.eachRow((row, i) => {
    for (let col = 1; col <= columns; col++) {
      const cell = row.getCell(col);
      cell.border = { top: edge, bottom: edge, left: edge, right: edge };
      cell.alignment = { vertical: "middle", horizontal: i <= headers ? "center" : undefined, wrapText: true };
      if (i <= headers) {
        cell.font = { bold: true, size: 10, color: { argb: headers === 1 ? "FF000000" : "FFFFFFFF" } };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: headers === 1 ? "FF00B0F0" : i === 1 ? "FF0B4FB3" : "FFE8651A" },
        };
      }
    }
  });
  sheet.views = [{ state: "frozen", ySplit: headers, xSplit: 2 }];
}
function dropdown(cell: ExcelJS.Cell, formula: string) {
  cell.dataValidation = {
    type: "list",
    formulae: [formula],
    allowBlank: true,
    showErrorMessage: true,
    errorStyle: "stop",
    error: "Select an item in the list.",
  };
}
export const errorHeadings = [
  "S.NO",
  "DATE",
  "HAWB / HBL",
  "MAWB / OBL",
  "PERMIT NO",
  "EXPORTER / IMPORTER NAME",
  "ERR DETAILS (AME /CNL/REF/VDP)",
  "DECLARANT NAME",
  "QC IMPLEMENTED (Y/N)",
  "QC INCHARGE",
  "TEAM",
  "ACCOUNT",
  "OWNERSHIP (CS/LOC/HQ)",
  "ROOT CAUSE",
  "CORRECTIVE ACTION",
  "PREVENTIVE ACTION",
];
export function errorWorkbook(rows: ErrorReport[], people: EmployeeSummary[], accounts: string[]) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Error Report");
  sheet.addRow(errorHeadings).height = 34;
  [8, 15, 17, 17, 16, 30, 32, 25, 23, 24, 18, 26, 26, 34, 34, 34].forEach((w, i) => (sheet.getColumn(i + 1).width = w));
  rows.forEach((r, i) => {
    const row = sheet.addRow([
      i + 1,
      new Date(r.reportDate + "T00:00:00Z"),
      r.reference,
      r.mawb,
      r.permitNo,
      r.trader,
      r.errorType,
      r.employeeName,
      r.qcImplemented,
      r.qcName,
      r.team,
      r.account,
      r.ownership,
      r.description,
      r.correctiveAction,
      r.preventiveAction,
    ]);
    row.getCell(2).numFmt = "dd-mmm-yyyy";
  });
  sheet.autoFilter = "A1:P1";
  formatSheet(sheet, 1, 16);
  const master = book.addWorksheet("Master Data", { state: "hidden" });
  const teams = [...new Set(people.map(p => p.team))].sort();
  function list(col: number, title: string, items: string[]) {
    const column = master.getColumn(col);
    column.values = [title, ...items];
    const letter = column.letter;
    book.definedNames.add(`'Master Data'!$${letter}$2:$${letter}$${Math.max(2, items.length + 1)}`, title);
  }
  list(1, "Teams", teams);
  list(2, "Accounts", accounts);
  teams.forEach((team, i) => {
    const members = people.filter(p => p.team === team);
    list(
      3 + i * 2,
      "Members_" + (i + 1),
      members.map(p => p.name)
    );
    list(
      4 + i * 2,
      "Quality_" + (i + 1),
      members.filter(p => p.isQc).map(p => p.name)
    );
  });
  for (let i = 2; i <= rows.length + 101; i++) {
    const row = sheet.getRow(i);
    dropdown(row.getCell(7), '"' + ERROR_TYPES.join(",") + '"');
    dropdown(row.getCell(8), `INDIRECT("Members_"&MATCH($K${i},Teams,0))`);
    dropdown(row.getCell(9), '"Y,N"');
    dropdown(row.getCell(10), `INDIRECT("Quality_"&MATCH($K${i},Teams,0))`);
    dropdown(row.getCell(11), "Teams");
    dropdown(row.getCell(12), "Accounts");
    dropdown(row.getCell(13), '"' + OWNERSHIP.join(",") + '"');
  }
  return book;
}

function group<T>(items: T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(item);
  }
  return groups;
}

const dailyHeaders = [
  "EMPLOYEE NAME",
  "EMPLOYEE ID",
  "SHIFT CODE",
  "SHIFT IN",
  "SHIFT OUT",
  "LATE LOGIN",
  "EXTENDED HOURS",
  "TOTAL PMT",
  "TOTAL DRT",
  "TOTAL SUPPORT",
  "AMENDMENT",
  "PROCEEDS",
  "CHECKING COUNT",
  "TOTAL WORKING HOURS",
];
export function dailyWorkbook(rows: DailyReport[]) {
  const book = new ExcelJS.Workbook();
  const days = group(rows, r => r.reportDate);
  const order = ["KWE OCEAN EXPORT", "KWE OCEAN IMPORT", "KWE AIR IMPORT", "KWE AIR EXPORT"];
  const names = new Set(rows.map(r => r.account));
  const accounts = [...order.filter(a => names.has(a)), ...[...names].filter(a => !order.includes(a)).sort()];
  addMonthlySummaries(book,rows,accounts);
  // Keep DO:DS aligned with the source workbook even when fewer than 26 accounts are used.
  const remarks = 15 + 4 * Math.max(26, accounts.length);
  for (const date of [...days.keys()].sort()) {
    const records = days.get(date)!;
    const day = new Date(date + "T00:00:00Z");
    const month = day.toLocaleString("en-US", { month: "short", timeZone: "UTC" }).toUpperCase();
    const weekday = day.toLocaleString("en-US", { weekday: "long", timeZone: "UTC" }).toUpperCase();
    const label = month + "-" + date.slice(8);
    const sheet = book.addWorksheet(book.getWorksheet(label) ? label + "-" + date.slice(0, 4) : label);
    const teams = [...new Set(records.map(r => r.employeeTeam))];
    sheet.mergeCells("A1:N1");
    sheet.getCell("A1").value =
      `INFINITY SOLUTIONS - ${teams.join(", ").toUpperCase()} TEAM   DATE : ${date.slice(8)}-${month}-${date.slice(0, 4)} (${weekday})`;
    sheet.getRow(1).height = 26;
    dailyHeaders.forEach((name, i) => {
      sheet.mergeCells(2, i + 1, 4, i + 1);
      sheet.getCell(2, i + 1).value = name;
      sheet.getColumn(i + 1).width = [36, 20, 11, 12, 13, 14, 17, 11, 11, 13, 21, 12, 14, 16][i];
    });
    function block(col: number, title: string) {
      sheet.mergeCells(2, col, 2, col + 3);
      sheet.getCell(2, col).value = title;
      for (const offset of [0, 2]) {
        sheet.mergeCells(3, col + offset, 3, col + offset + 1);
        sheet.getCell(3, col + offset).value = offset ? "MAN" : "EDR";
        sheet.getCell(4, col + offset).value = "DRT";
        sheet.getCell(4, col + offset + 1).value = "PMT";
      }
    }
    accounts.forEach((name, i) => block(15 + 4 * i, name));
    for (let col = 15 + 4 * accounts.length; col < remarks; col++) sheet.getColumn(col).hidden = true;
    sheet.mergeCells(2, remarks, 4, remarks);
    sheet.getCell(2, remarks).value = "REMARKS";
    sheet.getColumn(remarks).width = 40;
    block(remarks + 1, "SUPPORT COUNT");
    sheet.getRow(2).height = 36;
    for (const entries of group(records, r => r.employeeId + "-" + r.shiftCode).values()) {
      const r = entries[0];
      const times = shiftRecord(entries);
      const sum = (
        key: "amendment" | "proceeds" | "checkingCount" | "supportEdrDrt" | "supportEdrPmt" | "supportManDrt" | "supportManPmt"
      ) => entries.reduce((n, e) => n + e[key], 0);
      const support = [sum("supportEdrDrt"), sum("supportEdrPmt"), sum("supportManDrt"), sum("supportManPmt")];
      const start = times?.shiftIn ? minutesAt(times.shiftIn) : null;
      const end = times?.shiftOut ? minutesAt(times.shiftOut) : null;
      const row = sheet.addRow([
        r.employeeName,
        r.employeeCode,
        r.shiftCode,
        start === null ? null : start / 1440,
        end === null ? null : end / 1440,
        times.delayMinutes / 1440,
        times.extendedMinutes / 1440,
        entries.reduce((n, e) => n + e.edrPmt + e.manPmt, 0),
        entries.reduce((n, e) => n + e.edrDrt + e.manDrt, 0),
        support.reduce((a, b) => a + b, 0),
        sum("amendment"),
        sum("proceeds"),
        sum("checkingCount"),
        start === null || end === null ? null : ((end - start + 1440) % 1440) / 1440,
      ]);
      for (const col of [4, 5, 6, 7, 14]) row.getCell(col).numFmt = col <= 5 ? "hh:mm" : "[h]:mm";
      dropdown(row.getCell(3), '"' + WORK_SHIFT_CODES.join(",") + '"');
      for (const e of entries) {
        const col = 15 + 4 * accounts.indexOf(e.account);
        [e.edrDrt, e.edrPmt, e.manDrt, e.manPmt].forEach((v, i) => (row.getCell(col + i).value = v));
      }
      row.getCell(remarks).value = entries
        .map(e => e.notes)
        .filter(Boolean)
        .join("\n");
      support.forEach((v, i) => (row.getCell(remarks + i + 1).value = v));
    }
    formatSheet(sheet, 4, remarks + 4);
  }
  return book;
}
