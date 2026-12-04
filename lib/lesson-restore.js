// החזרת שיעור שבוטל ("להחזיר שיעור 7"). רק הודעה מוקלדת, בקוד ולפני המוח, לפי הרשימה הלבנה ב-lib/lesson-cancel-clear.js.
// שומרים עובדות (type=lesson_restore, date, restore_periods) ולא מוחקים כלום: התצוגות מחשבות לפי זמן הקליטה, והאחרון קובע (lib/lesson-cancel.js).
// היומן ב-Google: afterRestoreIntake ב-lib/lesson-cancel-google.js. [הנחה, לא אומת] נוסחי הבועה של Claude. ה-SQL לא הורץ מול מסד אמיתי.
import { cancelledPeriods, dayLessons, loadCancelRows, RESTORE_FIELD, RESTORE_TYPE } from './lesson-cancel.js';
import { slotMatchesSubject } from './intake-facts.js';
import { subjectLabel } from './timetable.js';
import { addDays, localDateIso, weekdayOf, formatDayMonth, WEEKDAY_NAMES } from './intake-dates.js';

const TIME_ZONE = 'Asia/Jerusalem';
const rowsOf = (result) => (Array.isArray(result) ? result : []);

// ביטוי היום מ-readRestoreRequest -> תאריך. "ביום ראשון" ביום ראשון = היום. תאריך בלי שנה = הקרוב קדימה. תאריך שלא קיים בלוח (31.11, 6.13) = null.
function dateOf(day, today) {
  if (day === 'היום') return today;
  if (day === 'מחר') return addDays(today, 1);
  const named = WEEKDAY_NAMES.findIndex((name) => day === `ביום ${name}`);
  if (named >= 0) return addDays(today, (named - weekdayOf(today) + 7) % 7);
  const [d, m, y] = day.split(' ')[1].split(/[./]/).map(Number);
  const iso = (year) => `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const exists = (year) => { const date = new Date(Date.UTC(year, m - 1, d)); return date.getUTCMonth() === m - 1 && date.getUTCDate() === d; };
  const year = Number(today.slice(0, 4));
  const years = y !== undefined ? [y < 100 ? 2000 + y : y] : [year, year + 1];
  const valid = years.filter(exists).map(iso);
  return valid.find((date) => date >= today) ?? valid[0] ?? null;
}

const dayName = (iso, today) => (iso === today ? 'היום' : iso === addDays(today, 1) ? 'מחר' : `ביום ${WEEKDAY_NAMES[weekdayOf(iso)]} ${formatDayMonth(iso)}`);

// התוכנית (טהורה): { reply, facts }. facts ריק = לא מחזירים כלום.
export function planRestore({ request, rows, today, timetable }) {
  // בלי פסיקים: ההצעה בבועה צריכה להיקרא חזרה ב-readRestoreRequest, ופסיק מפצל משפטים.
  const label = `${request.periods.length > 1 ? 'שיעורים' : 'שיעור'} ${request.periods.join(' ו-')}`;
  const named = request.day ? dateOf(request.day, today) : null;
  if (request.day && !named) return { reply: `התאריך ${request.day.split(' ')[1]} לא קיים. לא החזרתי כלום.`, facts: [] };
  const wanted = request.day ? [named] : [...new Set(rows.filter((row) => row.field === 'date').map((row) => row.value))].sort();
  const options = wanted.filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= today).map((date) => {
    const slots = dayLessons(date, timetable).lessons;
    const gone = cancelledPeriods(rows, date, slots);
    const items = slots.filter((slot) => gone.has(slot.period) && request.periods.includes(slot.period)
      && (request.subjects.length === 0 || request.subjects.some((subject) => slotMatchesSubject(slot.subject, subject))));
    return { date, items };
  }).filter((option) => option.items.length > 0);
  if (options.length === 0) return { reply: `אין מה להחזיר: לא מצאתי ביטול של ${label}${request.day ? ` ${dayName(wanted[0], today)}` : ' מהיום והלאה'}.`, facts: [] };
  if (options.length > 1) {
    const days = options.map(({ date }) => `${WEEKDAY_NAMES[weekdayOf(date)]} ${formatDayMonth(date)}`).join(', ');
    return { reply: `${label} בוטל בכמה ימים: ${days}. לא החזרתי כלום. כתוב שוב עם תאריך, למשל: להחזיר ${label} ב-${formatDayMonth(options[0].date).replace(/\.$/, '')}`, facts: [] };
  }
  const [{ date, items }] = options;
  const periods = [...new Set(items.map((item) => item.period))];
  const facts = [{ field: 'type', value: RESTORE_TYPE }, { field: 'date', value: date }, { field: RESTORE_FIELD, value: periods.join(',') }];
  const added = [...rows, ...facts.map((fact) => ({ ...fact, source_id: 'new', at: new Date(8.64e15) }))];
  const end = dayLessons(date, timetable, added).active.map((lesson) => lesson.endsAt).sort().at(-1);
  const names = periods.map((period) => `שיעור ${period} (${subjectLabel(items.find((item) => item.period === period).subject)})`).join(', ');
  const day = dayName(date, today);
  return { reply: `החזרתי ביומן האפליקציה: ${names} ${day}. ${day} אתה מסיים ב-${end}.`, facts };
}

// { status, reply, restore? }. כשל מסד בכתיבה נזרק (הצינור מטפל). קריאת הביטולים שנכשלה = [] = "אין מה להחזיר".
export async function answerRestore({ sql, source, request, timetable }) {
  const today = localDateIso(source.received_at, TIME_ZONE);
  const rows = await loadCancelRows(sql, today, '9999-12-31');
  const { reply, facts } = planRestore({ request, rows, today, timetable });
  const written = rowsOf(await sql`
    /* lesson-restore */ WITH claim AS (
      UPDATE sources SET processed_at = now() WHERE id = ${source.id}::uuid AND processed_at IS NULL RETURNING id
    ), f AS (
      INSERT INTO facts (source_id, field, value, confidence, extracted_by, entity_type, entity_id, origin, haiku_confidence)
      SELECT claim.id, x.field, x.value, 'certain', 'script', NULL::text, NULL::uuid, 'read', NULL::text
      FROM claim, jsonb_to_recordset(${JSON.stringify(facts)}::jsonb) AS x(field text, value text)
      RETURNING id
    ), b AS (
      INSERT INTO messages (direction, body, kind, sent_at, awaiting_reply, reply_source_id, expires_at, entity_type, entity_id, attempt)
      SELECT 'out', ${reply}::text, 'update', now(), false, NULL::uuid, NULL::timestamptz, 'source', claim.id, NULL::integer FROM claim
      RETURNING id
    )
    SELECT (SELECT count(*) FROM claim)::int AS claimed
  `);
  if (written.length > 0 && Number(written[0].claimed) === 0) return { status: 'skipped', reply: 'התקבל' };
  return { status: 'recorded', reply, ...(facts.length > 0 ? { restore: true } : {}) };
}
