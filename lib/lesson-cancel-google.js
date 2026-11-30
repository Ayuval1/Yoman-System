// ביטול שיעור ביומן "בית ספר" ב-Google (באג 29.11.2026; אושר ע"י יובל). רק מופע של התאריך עצמו, אף פעם לא הסדרה:
//  - מוחקים את מופע השיעור שבוטל, ואת ההפסקות שאיבדו משמעות (אין שיעור שמתקיים לפניהן או אחריהן). באמצע היום: רק השיעור.
//  - מעדכנים את כותרת היום (אירוע של יום שלם) לשעות האמיתיות, ואת רשימת השיעורים בתיאור.
// אידמפוטנטי: 404 / 410 = הצלחה, וה-PATCH שולח תמיד את אותו ערך. רץ מיד אחרי הקליטה (או אחרי תשובה לשאלת ההמשך), ושוב בבדיקה היומית להיום ולעתיד.
// אין שחזור: ביטול שיתברר כטעות לא מחזיר את המופעים (אין היום מסלול "ביטול הביטול").
// הנחה, לא אומת מול Google חי:
//  (1) מזהה מופע = '<מזהה הסדרה>_<YYYYMMDDTHHMMSSZ של ההתחלה המקורית>', ולאירוע יום שלם '<מזהה>_<YYYYMMDD>'. אם המזהה שגוי, DELETE יחזיר 404 וייחשב הצלחה.
//  (2) DELETE של מופע מבטל רק אותו, ו-PATCH של מופע משנה רק אותו.
//  (3) המשימה school-series (lib/ops/school-series.js) כותבת רק לסדרות עצמן ולא מחזירה מופע שבוטל. אם עדכון סדרה כן מאפס חריגים, הבדיקה היומית מוחקת שוב.
// סנכרון Google -> האפליקציה (lib/google-sync.js) קורא רק את היומן הראשי ומדלג על סדרות האפליקציה, ולכן לא מייבא את מה שנוגעים בו כאן.
// פרטיות: בלוג רק ספירות וקודים. מקצועות מופיעים רק בבועה של יובל באפליקציה.
import { deleteCalendarEvent, googleConfigFromEnv, patchCalendarEvent, shortReason } from './google.js';
import { connect, resolveCalendarId } from './event-sync.js';
import { loadTimetable, subjectLabel } from './timetable.js';
import { isSchoolDay, VACATIONS } from './school-calendar.js';
import { SCHOOL_CALENDAR, TIME_ZONE, HEADER_TITLE_PREFIX, buildSchoolSeries, schoolHeaderId } from './school-google.js';
import { addDays, localDateIso, weekdayOf, formatDayMonth, WEEKDAY_NAMES } from './intake-dates.js';
import { zonedToUtc } from './schedule-time.js';
import { ALL_CANCELLED_TEXT, CANCELLED_WORD, breakStillNeeded, cancelledPeriods, dayLessons, loadCancelRows } from './lesson-cancel.js';

const FAR_FUTURE = '9999-12-31';
const rowsOf = (result) => (Array.isArray(result) ? result : []);
const compactDate = (iso) => iso.replace(/-/g, '');
const instanceStamp = (dateIso, time) => zonedToUtc(dateIso, time, TIME_ZONE).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

// התכנית ליום אחד (טהור), או null כשאין מה לעשות (אין לימודים, או לא בוטל כלום).
// { dateIso, deletes: [{ eventId, kind, period, title }], header: { eventId, patch }, dayStart, dayEnd, usualStart }. כל הביטולים: dayStart ו-dayEnd = null.
export function planCancelDay({ dateIso, timetable, rows, vacations = VACATIONS }) {
  if (!timetable || !isSchoolDay(dateIso, timetable, vacations)) return null;
  const weekday = weekdayOf(dateIso) + 1;
  const series = buildSchoolSeries(timetable).filter((item) => item.weekday === weekday);
  const gone = cancelledPeriods(rows, dateIso, dayLessons(dateIso, timetable).lessons);
  const lessons = series.filter((item) => item.kind === 'lesson');
  if (!lessons.some((item) => gone.has(item.period))) return null;
  const active = lessons.filter((item) => !gone.has(item.period));
  const deletes = series
    .filter((item) => (item.kind === 'lesson' ? gone.has(item.period) : !breakStillNeeded(item.startsAt, item.endsAt, active)))
    .map(({ eventId, kind, period, title, startsAt }) => ({ eventId: `${eventId}_${instanceStamp(dateIso, startsAt)}`, kind, period, title }));
  const dayStart = active[0]?.startsAt ?? null;
  const dayEnd = active.at(-1)?.endsAt ?? null;
  // שנת הלימודים נגזרת מהמזהים של הסדרות עצמן, כדי שהכותרת והשיעורים לא יתפצלו.
  const year = Number(/^[a-z]+(\d{4})d/.exec(series[0].eventId)?.[1]);
  const lines = lessons.map((item) => [item.period, `${item.startsAt}–${item.endsAt}`, item.title, ...(item.location ? [`חדר ${item.location}`] : []), ...(gone.has(item.period) ? [CANCELLED_WORD] : [])].join(' · '));
  return {
    dateIso, deletes, dayStart, dayEnd, usualStart: lessons[0].startsAt,
    header: {
      eventId: `${schoolHeaderId(year, weekday)}_${compactDate(dateIso)}`,
      patch: { summary: `${HEADER_TITLE_PREFIX}${dayStart ? `${dayStart}–${dayEnd}` : ALL_CANCELLED_TEXT}`, description: lines.join('\n') },
    },
  };
}

// ביצוע תכנית אחת. { ok, reason? }. ממשיך אחרי כשל, כדי להוריד כל מה שאפשר.
async function applyPlan({ plan, accessToken, calendarId, fetchFn }) {
  let failure = null;
  for (const item of plan.deletes) {
    const done = await deleteCalendarEvent({ accessToken, calendarId, eventId: item.eventId, fetchFn });
    if (!done.ok) failure = shortReason(done.reason, done.status);
  }
  const patched = await patchCalendarEvent({ accessToken, calendarId, eventId: plan.header.eventId, patch: plan.header.patch, fetchFn });
  if (!patched.ok && patched.status !== 404 && patched.status !== 410) failure = shortReason(patched.reason, patched.status);
  return failure ? { ok: false, reason: failure } : { ok: true };
}

// כל הביטולים מהיום והלאה (או רק dates). לא זורק. { ok, days: [{ plan, ok }], reason? }. בלי מה לעשות: אפס קריאות ל-Google.
export async function syncLessonCancellations({
  sql, now = new Date(), fetchFn = fetch, config = googleConfigFromEnv(), timetable, vacations = VACATIONS, dates = null,
}) {
  try {
    const today = localDateIso(now, TIME_ZONE);
    const rows = await loadCancelRows(sql, today, FAR_FUTURE);
    const wanted = dates ?? [...new Set(rows.filter((row) => row.field === 'date').map((row) => row.value))].sort();
    const upcoming = wanted.filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= today);
    if (upcoming.length === 0) return { ok: true, days: [] };
    const table = timetable === undefined ? await loadTimetable(sql) : timetable;
    const plans = upcoming.map((dateIso) => planCancelDay({ dateIso, timetable: table, rows, vacations })).filter(Boolean);
    if (plans.length === 0) return { ok: true, days: [] };
    const failed = (reason) => ({ ok: false, reason, days: plans.map((plan) => ({ plan, ok: false })) });
    const connected = await connect({ sql, config, fetchFn, label: 'lesson-cancel' });
    if (!connected.ok) return failed(connected.reason);
    const calendar = resolveCalendarId(connected.calendars, SCHOOL_CALENDAR);
    if (!calendar.ok) return failed(calendar.reason);
    const days = [];
    let reason = null;
    for (const plan of plans) {
      const done = await applyPlan({ plan, accessToken: connected.accessToken, calendarId: calendar.calendarId, fetchFn });
      if (!done.ok) {
        reason = done.reason;
        console.error('lesson-cancel: כתיבה ל-Google נכשלה:', done.reason);
      }
      days.push({ plan, ok: done.ok });
    }
    return reason ? { ok: false, reason, days } : { ok: true, days };
  } catch (error) {
    console.error('lesson-cancel: קרס', error?.name);
    return { ok: false, reason: 'crashed', days: [] };
  }
}

// השורה לבועה: מה ירד מהיומן ומתי מסיימים. ok=false: לא טוענים שירד.
export function cancelNote({ plan, ok, today }) {
  const day = plan.dateIso === today ? 'היום' : plan.dateIso === addDays(today, 1) ? 'מחר' : `ביום ${WEEKDAY_NAMES[weekdayOf(plan.dateIso)]} ${formatDayMonth(plan.dateIso)}`;
  const end = plan.dayEnd === null
    ? `אין לך בית ספר ${day}.`
    : `${day} אתה ${plan.dayStart !== plan.usualStart ? `מתחיל ב-${plan.dayStart} ו` : ''}מסיים ב-${plan.dayEnd}.`;
  if (!ok) return `היומן ב-Google עוד לא עודכן, אנסה שוב בבדיקה היומית. ${end}`;
  const lessons = plan.deletes.filter((item) => item.kind === 'lesson').map((item) => `שיעור ${item.period} (${subjectLabel(item.title)})`);
  const breaks = plan.deletes.length - lessons.length;
  const breakText = breaks === 0 ? '' : breaks === 1 ? ' והפסקה' : ` ו-${breaks} הפסקות`;
  return `ירד מהיומן: ${lessons.join(', ')}${breakText}. ${end}`;
}

// מוסיף את השורה לבועה האחרונה של המקור, או יוצר בועה כשאין. פקודה אחת; אותה שורה לא נוספת פעמיים.
async function writeNote(sql, sourceId, note) {
  await sql`
    /* cancel-note */ WITH last AS (
      SELECT id FROM messages WHERE direction = 'out' AND kind = 'update' AND entity_type = 'source' AND entity_id = ${sourceId}::uuid
      ORDER BY sent_at DESC LIMIT 1
    ), upd AS (
      UPDATE messages SET body = body || chr(10) || ${note}::text
      WHERE id IN (SELECT id FROM last) AND position(${note}::text in body) = 0
      RETURNING id
    ), ins AS (
      INSERT INTO messages (direction, body, kind, sent_at, awaiting_reply, reply_source_id, expires_at, entity_type, entity_id, attempt)
      SELECT 'out', ${note}::text, 'update', now(), false, NULL::uuid, NULL::timestamptz, 'source', ${sourceId}::uuid, NULL::integer
      WHERE NOT EXISTS (SELECT 1 FROM last)
      RETURNING id
    )
    SELECT (SELECT count(*) FROM upd)::int AS updated, (SELECT count(*) FROM ins)::int AS inserted
  `;
}

// אחרי שמקור נקלט: אם הוא ביטול שיעור (או יום מקוצר שמוריד שיעורים) עם תאריך מהיום והלאה, מורידים מהיומן וכותבים בבועה. מחזיר את השורה, או null. לא זורק.
export async function afterCancelIntake({ sql, sourceId, now = new Date(), fetchFn = fetch, config = googleConfigFromEnv(), timetable, vacations = VACATIONS }) {
  try {
    const own = rowsOf(await sql`/* cancel-source */ SELECT source_id, field, value FROM facts WHERE source_id = ${sourceId}::uuid`);
    if (!own.some((row) => row.field === 'type' && (row.value === 'cancel' || row.value === 'short_day'))) return null;
    const today = localDateIso(now, TIME_ZONE);
    const dateIso = own.find((row) => row.field === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(row.value) && row.value >= today)?.value;
    if (!dateIso) return null;
    const table = timetable === undefined ? await loadTimetable(sql) : timetable;
    if (!planCancelDay({ dateIso, timetable: table, rows: own, vacations })) return null; // המקור הזה לא מבטל שיעור
    const synced = await syncLessonCancellations({ sql, now, fetchFn, config, timetable: table, vacations, dates: [dateIso] });
    const day = synced.days[0];
    if (!day) return null;
    const note = cancelNote({ plan: day.plan, ok: day.ok, today });
    await writeNote(sql, sourceId, note);
    return note;
  } catch (error) {
    console.error('lesson-cancel: אחרי קליטה קרס', error?.name);
    return null;
  }
}

// אחרי תשובה לשאלה בצ'אט: answerQuestion לא מחזיר את מזהה המקור, ולכן הוא נקרא משורת השאלה. לא זורק.
export async function afterCancelAnswer({ sql, messageId, ...rest }) {
  try {
    const [found] = rowsOf(await sql`/* cancel-answer */ SELECT entity_id AS source_id FROM messages WHERE id = ${messageId}::uuid AND entity_type = 'source'`);
    return found?.source_id ? await afterCancelIntake({ sql, sourceId: String(found.source_id), ...rest }) : null;
  } catch (error) {
    console.error('lesson-cancel: אחרי תשובה קרס', error?.name);
    return null;
  }
}
