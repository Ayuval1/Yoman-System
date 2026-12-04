// אילו שיעורים בוטלו בתאריך, לפי עובדות הביטול השמורות (type=cancel או short_day, date, lesson="7" או "6,7", end_time="13:25"). המקום היחיד שקובע את זה לתצוגות, ל"אני פנוי?" ול-Google.
// שיעורים אינם שורות ב-events: התצוגות מציירות אותם ממערכת השעות, ולכן הביטול מונח עליה בזמן קריאה. פונקציות טהורות, חוץ מ-loadCancelRows (קריאה בלבד).
//  - ודאות (הכרעת יובל 30.11.2026, "כלל הוודאות"): מבטלים רק לפי העובדה sure_cancel, שנכתבת בקליטה כשההודעה חד-משמעית (lib/lesson-cancel-clear.js), ורק את המספרים ושעת הסיום
//    שבה, לא לפי העובדות lesson / end_time (שעלולות לכלול מספרים שלא בוטלו). בלי העובדה (גם בעובדות ישנות): לא מבטל כלום.
//  - שעת סיום (end_time) בתוך שיעורי היום (אחרי תחילת הראשון ולפני סוף האחרון): בוטלו השיעורים שמתחילים בשעה הזו או אחריה. מחוץ לטווח: כלום.
//  - confirm=no או fix=cancel ("לא קורה"): לא נספר.
//  - מקצוע שנאמר ואינו של השיעור במספר הזה (סתירה): אותו שיעור לא מבוטל, כמו ב-lib/homework-absence.js.
//  - עובדת match (lib/event-match.js: 'exam:...' או מזהה אירוע): הביטול הוא של מבחן או של אירוע קיים, לא של שיעור. [הנחה, לא אומת]
//  - early_leave ו-personal_event בשעת שיעור לא מסמנים שיעור כמבוטל (השפעתם על שאלת שיעורי הבית נשארת ב-homework-absence.js, בלי שינוי).
//  - החזרה (type=lesson_restore, date, restore_periods="7", lib/lesson-restore.js): מורידה את הביטול של המספרים האלה. המקורות מוחלים לפי זמן הקליטה (at), והאחרון קובע.
// פרטיות: שום לוג כאן, ונקראים רק סוג, תאריך, שיעור, מקצוע, אישור וקישור.
import { slotMatchesSubject, UNKNOWN_VALUE } from './intake-facts.js';
import { lessonsOnDate } from './school-calendar.js';
import { SURE_FACT, parseSureValue } from './lesson-cancel-clear.js';

// תוכנן בלבד (U+2064): עוטף בטקסט של הודעה את מה שצריך קו חוצה. התצוגה (public/index.html) מציירת את הקו; בלקוח ישן הסימן לא נראה.
export const CANCELLED_MARK = '⁤';
export const CANCELLED_WORD = 'בוטל';
export const ALL_CANCELLED_TEXT = 'כל השיעורים בוטלו';
export const struckLine = (text) => `${CANCELLED_MARK}${text}${CANCELLED_MARK} · ${CANCELLED_WORD}`;

const rowsOf = (result) => (Array.isArray(result) ? result : []);

// שורות -> [Map(field -> [values])] לפי source_id (מקור אחד = הודעה אחת).
function groupBySource(rows) {
  const bySource = new Map();
  for (const row of rowsOf(rows)) {
    if (!row || row.source_id === null || row.source_id === undefined || typeof row.field !== 'string') continue;
    if (!bySource.has(row.source_id)) bySource.set(row.source_id, new Map());
    const fields = bySource.get(row.source_id);
    if (row.at !== undefined && row.at !== null) fields.at = new Date(row.at).getTime();
    if (!fields.has(row.field)) fields.set(row.field, []);
    fields.get(row.field).push(typeof row.value === 'string' ? row.value.trim() : row.value);
  }
  return [...bySource.values()].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}

export const RESTORE_TYPE = 'lesson_restore';
export const RESTORE_FIELD = 'restore_periods';
export const periodList = (value) => String(value ?? '').split(',').filter((part) => /^[1-9]$/.test(part)).map(Number);

// מספרי השיעורים שמתחילים מ-endTime והלאה, או [] כשהשעה לא בתוך שיעורי היום.
export function periodsFromEnd(slots, endTime) {
  const list = rowsOf(slots);
  if (typeof endTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime) || list.length === 0) return [];
  const first = list.map((slot) => slot.startsAt).sort()[0];
  const last = list.map((slot) => slot.endsAt).sort().at(-1);
  if (endTime <= first || endTime >= last) return [];
  return list.filter((slot) => slot.startsAt >= endTime).map((slot) => slot.period);
}

// slots: השיעורים של היום ({ period, subject, startsAt, endsAt }). מחזיר Set של מספרי שיעור שבוטלו, רק מתוך השיעורים של היום.
export function cancelledPeriods(rows, dateIso, slots) {
  const cancelled = new Set();
  for (const fields of groupBySource(rows)) {
    const has = (field, value) => (fields.get(field) ?? []).includes(value);
    if (has('type', RESTORE_TYPE)) {
      if (has('date', dateIso)) for (const period of periodList(fields.get(RESTORE_FIELD)?.[0])) cancelled.delete(period);
      continue;
    }
    if (!(has('type', 'cancel') || has('type', 'short_day')) || !has('date', dateIso) || has('confirm', 'no') || has('fix', 'cancel') || fields.has('match')) continue;
    const clear = parseSureValue(fields.get(SURE_FACT)?.[0]);
    if (!clear) continue;
    const subjects = (fields.get('subject') ?? []).filter((value) => typeof value === 'string' && value !== '' && value !== UNKNOWN_VALUE);
    for (const period of clear.periods) {
      const here = rowsOf(slots).filter((slot) => slot.period === period);
      if (here.length === 0) continue;
      if (subjects.length > 0 && !here.some((slot) => subjects.some((subject) => slotMatchesSubject(slot.subject, subject)))) continue;
      cancelled.add(period);
    }
    for (const period of periodsFromEnd(slots, clear.endTime)) cancelled.add(period);
  }
  return cancelled;
}

// שיעורי היום ממוינים לפי שעה: { lessons (הכול, כל אחד עם cancelled), active, cancelled }. בלי קשר לחופשה (כמו lessonsOnDate).
export function dayLessons(dateIso, timetable, rows = []) {
  const slots = [...lessonsOnDate(dateIso, timetable)].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const gone = cancelledPeriods(rows, dateIso, slots);
  const lessons = slots.map((slot) => ({ ...slot, cancelled: gone.has(slot.period) }));
  return { lessons, active: lessons.filter((l) => !l.cancelled), cancelled: lessons.filter((l) => l.cancelled) };
}

// הפסקה (startsAt עד endsAt) רלוונטית רק כשיש שיעור שמתקיים לפניה וגם אחריה: הפסקה לפני ביטול בסוף היום (או אחרי ביטול בתחילתו) יורדת.
export function breakStillNeeded(startsAt, endsAt, active) {
  return active.some((l) => l.endsAt <= startsAt) && active.some((l) => l.startsAt >= endsAt);
}

// כל העובדות של מקורות הביטול שתאריכם בטווח [fromIso, toIso]. קריאה בלבד. לא זורק: כשל = [] (מוצגת מערכת השעות הרגילה).
export async function loadCancelRows(sql, fromIso, toIso = fromIso, { strict = false } = {}) {
  try {
    return rowsOf(await sql`
      /* lesson-cancel */ SELECT c.source_id, c.field, c.value, s.received_at AS at
      FROM facts c
      JOIN sources s ON s.id = c.source_id
      WHERE c.source_id IN (
        SELECT t.source_id
        FROM facts t
        JOIN facts d ON d.source_id = t.source_id AND d.field = 'date' AND d.value >= ${fromIso}::text AND d.value <= ${toIso}::text
        WHERE t.field = 'type' AND t.value IN ('cancel', 'short_day', 'lesson_restore')
      )
    `);
  } catch (error) {
    if (strict) throw error; // כתיבה שתלויה בקריאה (החזרת שיעור): כשל לא הופך ל"אין מה להחזיר"
    console.error('lesson-cancel: קריאת הביטולים נכשלה', error?.name);
    return [];
  }
}
