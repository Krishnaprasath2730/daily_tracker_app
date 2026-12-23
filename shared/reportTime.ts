import { SHIFT_BY_CODE } from "./roster";

export function minutesAt(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

export function shiftTiming({ shiftIn, shiftOut, shiftCode }: { shiftIn: string | null; shiftOut: string | null; shiftCode: string }) {
  const shift = SHIFT_BY_CODE.get(shiftCode);
  if (!shiftIn || !shiftOut || !shift?.start || !shift.end) return null;
  const worked = (minutesAt(shiftOut) - minutesAt(shiftIn) + 1440) % 1440;
  const scheduled = (minutesAt(shift.end) - minutesAt(shift.start) + 1440) % 1440;
  return {
    worked,
    delayMinutes: Math.max(0, ((minutesAt(shiftIn) - minutesAt(shift.start) + 2160) % 1440) - 720),
    extendedMinutes: Math.max(0, worked - scheduled),
  };
}
