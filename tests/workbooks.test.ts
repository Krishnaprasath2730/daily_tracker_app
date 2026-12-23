import { it, expect } from "vitest";
import ExcelJS from "exceljs";
import { dailyWorkbook, errorWorkbook } from "../client/src/lib/workbooks";
import type { DailyReport, ErrorReport } from "../client/src/lib/types";
import { shiftTiming } from "../shared/reportTime";

async function reopen(book: ExcelJS.Workbook) {
  const copy = new ExcelJS.Workbook();
  await copy.xlsx.load(await book.xlsx.writeBuffer());
  return copy;
}

it("exports the 16 error fields and team dependent validation", async () => {
  const people = [
    { id: 1, name: "Ann", employeeCode: "01", team: "A", isQc: 1 },
    { id: 2, name: "Ben", employeeCode: "02", team: "B", isQc: 0 },
  ];
  const book = await reopen(
    errorWorkbook(
      [{ reportDate: "2026-12-02", employeeName: "Ann", reference: "001", team: "A", preventiveAction: "Check again" } as ErrorReport],
      people,
      ["Test"]
    )
  );
  const sheet = book.worksheets[0];
  expect(sheet.getCell("P1").value).toBe("PREVENTIVE ACTION");
  expect(sheet.getCell("P2").value).toBe("Check again");
  expect(sheet.getCell("C2").value).toBe("001");
  expect(sheet.getCell("G2").dataValidation.formulae).toEqual(['"AME,CNL,REF,VDP"']);
  expect(sheet.getCell("J2").dataValidation.formulae[0]).toContain("MATCH($K2");
  expect(book.definedNames.getRanges("Quality_1").ranges[0]).toContain("$D$2");
  expect(book.getWorksheet("Master Data")?.getCell("F2").value).toBeNull();
});

it("groups account columns by employee and shift and calculates overnight durations", async () => {
  const row = {
    reportDate: "2026-12-01",
    employeeId: 1,
    employeeTeam: "KWE",
    employeeName: "Ann",
    employeeCode: "001",
    shiftCode: "2",
    shiftIn: "16:00",
    shiftOut: "01:00",
    delayMinutes: 150,
    extendedMinutes: 60,
    edrDrt: 2,
    edrPmt: 3,
    manDrt: 4,
    manPmt: 5,
    account: "A",
    supportEdrDrt: 2,
    supportEdrPmt: 0,
    supportManDrt: 0,
    supportManPmt: 1,
    amendment: 0,
    checkingCount: 3,
    proceeds: 0,
    notes: "Done",
  } as DailyReport;
  expect(shiftTiming(row)).toEqual({ worked: 540, delayMinutes: 150, extendedMinutes: 60 });
  const book = await reopen(dailyWorkbook([row, { ...row, account: "B", manPmt: 6 }]));
  const sheet = book.getWorksheet("DEC-01")!;
  expect(sheet.rowCount).toBe(5);
  expect(sheet.getCell("H5").value).toBe(17);
  expect(sheet.getCell("I5").value).toBe(12);
  expect(sheet.getCell("J5").value).toBe(6);
  expect(sheet.getCell("V5").value).toBe(6);
  expect(sheet.getCell("DS5").value).toBe(2);
  const date = book.getWorksheet("DATE WISE SUMMARY")!;
  expect(date.getCell("C4").value).toBe(1);
  expect(date.getCell("I35").value).toBe(17);
  expect(date.getCell("D70").value).toBe(29);
  expect(date.getCell("R35").value).toBe(6);
  const staff = book.getWorksheet("EMPLOYEE WISE SUMMARY")!;
  expect(staff.getCell("D4").value).toBe(1);
  expect(staff.getCell("J4").value).toBe(17);
  expect(staff.getCell("K4").numFmt).toBe("[h]:mm");
  const detail = book.getWorksheet("DATE-EMPLOYEE SUMMARY")!;
  expect(detail.getCell("M20").value).toBe(17);
  expect(detail.getCell("C20").value).toBe("1 days");
  expect(detail.getCell("Z20").value).toBe(6);
  expect(detail.getCell("M41").value).toBe(0);
  expect(book.getWorksheet("SUMMARY")!.getCell("J6").value).toBe(29);
  expect(book.getWorksheet("PRODUCTION SUMMARY")!.getCell("I6").value).toBe(29);
});

it("separates calendar months, counts production days and keeps support-only activity", async () => {
  const r = {
    employeeId: 1,
    employeeName: "A",
    employeeTeam: "North",
    employeeCode: "1",
    account: "Test",
    shiftCode: "1",
    reportDate: "2028-02-29",
    edrDrt: 0,
    edrPmt: 0,
    manDrt: 0,
    manPmt: 0,
    supportEdrDrt: 0,
    supportEdrPmt: 1,
    supportManDrt: 0,
    supportManPmt: 0,
    amendment: 1,
    proceeds: 2,
    checkingCount: 7,
    delayMinutes: 0,
    extendedMinutes: 0,
  } as DailyReport;
  const book = await reopen(
    dailyWorkbook([
      r,
      { ...r, employeeId: 2, employeeName: "B", employeeCode: "2", manPmt: 12 },
      { ...r, reportDate: "2028-03-01", edrDrt: 4 },
    ])
  );
  expect(book.getWorksheet("DATE WISE SUMMARY 2028-02")!.getCell("C32").value).toBe(1);
  expect(book.getWorksheet("DATE-EMPLOYEE SUMMARY 2028-02")!.getCell("C39").value).toBe("0 days");
  expect(book.getWorksheet("DATE WISE SUMMARY 2028-02")!.getCell("R33").value).toBe(14);
  expect(book.getWorksheet("PRODUCTION SUMMARY 2028-02")!.getCell("I5").value).toBe(12);
  expect(book.getWorksheet("PRODUCTION SUMMARY 2028-03")!.getCell("I5").value).toBe(4);
});
