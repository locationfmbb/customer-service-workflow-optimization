// เวลาไทย (UTC+7 ไม่มี daylight saving) และการนับ "นาทีในเวลาทำการ"
const OFFSET = 7 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

/** วันที่แบบ YYYY-MM-DD ตามเวลาไทย */
export function bkkDate(ms) {
  return new Date(ms + OFFSET).toISOString().slice(0, 10);
}

/** เวลา HH:MM ตามเวลาไทย */
export function bkkTime(ms) {
  return new Date(ms + OFFSET).toISOString().slice(11, 16);
}

export function bkkDateTime(ms) {
  return ms ? `${bkkDate(ms)} ${bkkTime(ms)}` : '';
}

/** epoch ms ของเวลา 00:00 (ไทย) ของวันที่ระบุ */
export function bkkDayStart(dateStr) {
  return Date.parse(`${dateStr}T00:00:00Z`) - OFFSET;
}

/**
 * นับจำนวนนาทีระหว่าง start ถึง end เฉพาะช่วงเวลาทำการ
 * เช่น ลูกค้าทัก 22:00 ตอบ 08:40 วันถัดไป = 10 นาที (ถ้าเริ่มงาน 08:30)
 */
export function businessMinutes(start, end, cfg) {
  if (end <= start) return 0;
  let total = 0;
  let dayStartLocal = Math.floor((start + OFFSET) / DAY) * DAY; // 00:00 ของวันแรก (local)
  const endLocal = end + OFFSET;
  const startLocal = start + OFFSET;
  while (dayStartLocal < endLocal) {
    const weekday = new Date(dayStartLocal).getUTCDay();
    if (cfg.workDays.includes(weekday)) {
      const ws = dayStartLocal + cfg.workStart * 60000;
      const we = dayStartLocal + cfg.workEnd * 60000;
      const s = Math.max(ws, startLocal);
      const e = Math.min(we, endLocal);
      if (e > s) total += e - s;
    }
    dayStartLocal += DAY;
  }
  return total / 60000;
}
