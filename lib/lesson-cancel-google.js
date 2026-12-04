// ביטול שיעור ביומן "בית ספר" ב-Google (באג 29.11.2026; אושר ע"י יובל). רק מופע של התאריך עצמו, אף פעם לא הסדרה:
//  - מוחקים את מופע השיעור שבוטל, ואת ההפסקות שאיבדו משמעות (אין שיעור שמתקיים לפניהן או אחריהן). באמצע היום: רק השיעור.
//  - מעדכנים את כותרת היום (אירוע של יום שלם) לשעות האמיתיות, ואת רשימת השיעורים בתיאור.
// אידמפוטנטי: 404 / 410 = הצלחה, וה-PATCH שולח תמיד את אותו ערך. רץ מיד אחרי הקליטה (או אחרי תשובה לשאלת ההמשך), ושוב בבדיקה היומית להיום ולעתיד.
// שחזור (lib/lesson-restore.js): מופע שנמחק בגלל ביטול שהוחזר אחר כך מקבל status=confirmed, רק לתאריך הזה, והכותרת חוזרת. קוראים אותו לפני (events.get):
//   כך יודעים אם באמת שוחזר עכשיו, ו-404 לא נטען כהצלחה.
// הנחה, לא אומת מול Google חי:
//  (1) מזהה מופע = '<מזהה הסדרה>_<YYYYMMDDTHHMMSSZ של ההתחלה המקורית>', ולאירוע יום שלם '<מזהה>_<YYYYMMDD>'. אם המזהה שגוי, DELETE יחזיר 404:
//      לא נחשב כשל, אבל הבועה לא טוענת שהשיעור ירד (לא אומת שהמופע היה שם).
//  (4) events.get על מופע מחוק מחזיר status 'cancelled', ו-PATCH של status ל-'confirmed' מחזיר אותו.
//  (2) DELETE של מופע מבטל רק אותו, ו-PATCH של מופע משנה רק אותו.
//  (3) המשימה school-series (lib/ops/school-series.js) כותבת רק לסדרות עצמן ולא מחזירה מופע שבוטל. אם עדכון סדרה כן מאפס חריגים, הבדיקה היומית מוחקת שוב.
// סנכרון Google -> האפליקציה (lib/google-sync.js) קורא רק את היומן הראשי ומדלג על סדרות האפליקציה, ולכן לא מייבא את מה שנוגעים בו כאן.
// פרטיות: בלוג רק ספירות וקודים. מקצועות מופיעים רק בבועה של יובל באפליקציה.
import { deleteCalendarEvent, getCalendarEvent, googleConfigFromEnv, patchCalendarEvent, shortReason } from './google.js';
import { connect, resolveCalendarId } from './event-sync.js';
import { loadTimetable, subjectLabel } from './timetable.js';
import { isSchoolDay, VACATIONS } from './school-calendar.js';
import { SCHOOL_CALENDAR, TIME_ZONE, HEADER_TITLE_PREFIX, buildSchoolHeaders, buildSchoolSeries, schoolHeaderId } from './school-google.js';
import { addDays, localDateIso, weekdayOf, formatDayMonth, WEEKDAY_NAMES } from './intake-dates.js';
import { zonedToUtc } from './schedule-time.js';
import { ALL_CANCELLED_TEXT, CANCELLED_WORD, RESTORE_TYPE, breakStillNeeded, cancelledPeriods, dayLessons, loadCancelRows, periodList, RESTORE_FIELD } from './lesson-cancel.js';

const FAR_FUTURE = '9999-12-31';
const rowsOf = (result) => (Array.isArray(result) ? result : []);
export const NOT_SURE_NOTE = 'לא הורדתי שום שיעור, לא בטוח שזה ביטול. מערכת השעות והיומן נשארו כמו שהיו.';
const compactDate = (iso) => iso.replace(/-/g, '');
const instanceStamp = (dateIso, time) => zonedToUtc(dateIso, time, TIME_ZONE).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

// התכנית ליום אחד (טהור), או null כשאין מה לעשות (אין לימודים, או לא בוטל כלום).
// restores: מופעים שביטול קודם מחק ועכשיו, אחרי החזרה, צריכים להתקיים.
// { dateIso, deletes: [{ eventId, kind, period, title }], restores: [אותו מבנה], header: { eventId, patch }, dayStart, dayEnd, usualStart }. כל הביטולים: dayStart ו-dayEnd = null.
export function planCancelDay({ dateIso, timetable, rows, vacations = VACATIONS }) {
  if (!timetable || !isSchoolDay(dateIso, timetable, vacations)) return null;
  const weekday = weekdayOf(dateIso) + 1;
  const series = buildSchoolSeries(timetable).filter((item) => item.weekday === weekday);
  const gone = cancelledPeriods(rows, dateIso, dayLessons(dateIso, timetable).lessons);
  const lessons = series.filter((item) => item.kind === 'lesson');
  const active = lessons.filter((item) => !gone.has(item.period));
  const removedBy = (periods) => {
    if (!lessons.some((item) => periods.has(item.period))) return [];
    const left = lessons.filter((item) => !periods.has(item.period));
    return series.filter((item) => (item.kind === 'lesson' ? periods.has(item.period) : !breakStillNeeded(item.startsAt, item.endsAt, left)));
  };
  const removed = removedBy(gone);
  // כל מה שהיה מחוק בשלב כלשהו (המצב אחרי כל מקור לפי הסדר), פחות מה שמחוק עכשיו.
  const sources = [...new Set([...rows].sort((a, b) => new Date(a.at ?? 0) - new Date(b.at ?? 0)).map((row) => row.source_id))];
  const hasRestore = rows.some((row) => row.field === 'type' && row.value === RESTORE_TYPE);
  const ever = new Set(!hasRestore ? [] : sources.flatMap((_, index) => {
    const upTo = new Set(sources.slice(0, index + 1));
    return removedBy(cancelledPeriods(rows.filter((row) => upTo.has(row.source_id)), dateIso, dayLessons(dateIso, timetable).lessons));
  }));
  const back = series.filter((item) => ever.has(item) && !removed.includes(item));
  if (removed.length === 0 && back.length === 0) return null;
  const instance = ({ eventId, kind, period, title, startsAt }) => ({ eventId: `${eventId}_${instanceStamp(dateIso, startsAt)}`, kind, period, title });
  const deletes = removed.map(instance);
  const dayStart = active[0]?.startsAt ?? null;
  const dayEnd = active.at(-1)?.endsAt ?? null;
  // שנת הלימודים נגזרת מהמזהים של הסדרות עצמן, כדי שהכותרת והשיעורים לא יתפצלו.
  const year = Number(/^[a-z]+(\d{4})d/.exec(series[0].eventId)?.[1]);
  const lines = lessons.map((item) => [item.period, `${item.startsAt}–${item.endsAt}`, item.title, ...(item.location ? [`חדר ${item.location}`] : []), ...(gone.has(item.period) ? [CANCELLED_WORD] : [])].join(' · '));
  // יום שחזר כולו: הכותרת והתיאור בדיוק כמו בסדרה.
  const usual = removed.length === 0 ? buildSchoolHeaders(series).find((item) => item.weekday === weekday) : null;
  return {
    dateIso, deletes, restores: back.map(instance), dayStart, dayEnd, usualStart: lessons[0].startsAt,
    header: {
      eventId: `${schoolHeaderId(year, weekday)}_${compactDate(dateIso)}`,
      patch: usual
        ? { summary: usual.title, description: usual.description }
        : { summary: `${HEADER_TITLE_PREFIX}${dayStart ? `${dayStart}–${dayEnd}` : ALL_CANCELLED_TEXT}`, description: lines.join('\n') },
    },
  };
}

// ביצוע תכנית אחת. { ok, reason?, removed, missing }. removed = שיעורים שנמחקו עכשיו; missing = מספרי שיעור שהמופע שלהם לא נמצא (404 / 410).
// ממשיך אחרי כשל, כדי להוריד כל מה שאפשר.
async function applyPlan({ plan, accessToken, calendarId, fetchFn }) {
  let failure = null;
  let removed = 0;
  const missing = [];
  for (const item of plan.deletes) {
    const done = await deleteCalendarEvent({ accessToken, calendarId, eventId: item.eventId, fetchFn });
    if (!done.ok) failure = shortReason(done.reason, done.status);
    else if (item.kind === 'lesson' && done.gone) missing.push(item.period);
    else if (item.kind === 'lesson') removed += 1;
  }
  const restored = [];
  const lost = [];
  for (const item of plan.restores) {
    const found = await getCalendarEvent({ accessToken, calendarId, eventId: item.eventId, fetchImpl: fetchFn });
    if (!found.ok) failure = shortReason(found.reason, found.status);
    else if (!found.found) { if (item.kind === 'lesson') lost.push(item.period); }
    else if (found.event.status === 'cancelled') {
      const done = await patchCalendarEvent({ accessToken, calendarId, eventId: item.eventId, patch: { status: 'confirmed' }, fetchFn });
      if (done.ok) restored.push(item);
      else failure = shortReason(done.reason, done.status);
    }
  }
  const patched = await patchCalendarEvent({ accessToken, calendarId, eventId: plan.header.eventId, patch: plan.header.patch, fetchFn });
  if (!patched.ok && patched.status !== 404 && patched.status !== 410) failure = shortReason(patched.reason, patched.status);
  return { ok: !failure, ...(failure ? { reason: failure } : {}), removed, missing, restored, lost };
}

// כל הביטולים מהיום והלאה (או רק dates). לא זורק. { ok, days: [{ plan, ok, missing }], reason? }. בלי מה לעשות: אפס קריאות ל-Google.
// notify (הבדיקה היומית): כשמשהו נמחק עכשיו, נכתבת בועה חדשה (מנגנון 1: אין הסרה בלי הודעה).
export async function syncLessonCancellations({
  sql, now = new Date(), fetchFn = fetch, config = googleConfigFromEnv(), timetable, vacations = VACATIONS, dates = null, notify = false,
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
      days.push({ plan, ok: done.ok, missing: done.missing, lost: done.lost });
      if (notify && done.restored.length > 0) {
        const sourceId = rows.filter((row) => row.field === 'type' && row.value === RESTORE_TYPE && rows.some((r) => r.source_id === row.source_id && r.field === 'date' && r.value === plan.dateIso)).at(-1)?.source_id;
        const note = restoreNote({ dateIso: plan.dateIso, items: done.restored, ok: done.ok, lost: done.lost, today });
        if (sourceId && note) await writeNote(sql, sourceId, note, { fresh: true }); // רק הפסקה חזרה: אין מה לומר
      }
      if (notify && done.removed > 0) {
        // המקור האחרון שביטל משהו ביום הזה.
        const slots = dayLessons(plan.dateIso, table).lessons;
        const sourceId = [...new Set(rows.map((row) => row.source_id))].filter((id) => cancelledPeriods(rows.filter((row) => row.source_id === id), plan.dateIso, slots).size > 0).at(-1);
        if (sourceId) await writeNote(sql, sourceId, cancelNote({ plan, ok: done.ok, missing: done.missing, today }), { fresh: true });
      }
    }
    return reason ? { ok: false, reason, days } : { ok: true, days };
  } catch (error) {
    console.error('lesson-cancel: קרס', error?.name);
    return { ok: false, reason: 'crashed', days: [] };
  }
}

// השורה על Google אחרי החזרה. items: מה שהוחזר. כשל: לא טוענים שהוחזר.
export function restoreNote({ dateIso, items, ok, lost = [], today }) {
  if (!ok) return 'היומן ב-Google עוד לא עודכן, אנסה שוב בבדיקה היומית.';
  const names = items.filter((item) => item.kind === 'lesson' && !lost.includes(item.period)).map((item) => `שיעור ${item.period} (${subjectLabel(item.title)})`);
  const day = dateIso === today ? 'היום' : dateIso === addDays(today, 1) ? 'מחר' : `ביום ${WEEKDAY_NAMES[weekdayOf(dateIso)]} ${formatDayMonth(dateIso)}`;
  return [
    ...(names.length > 0 ? [`גם ביומן Google החזרתי את ${names.join(', ')} ${day}.`] : []),
    ...(lost.length > 0 ? [`לא מצאתי ביומן Google את שיעור ${lost.join(', ')}, אז לא החזרתי שם. כדאי להציץ.`] : []),
  ].join(' ');
}

// אחרי שבקשת החזרה נקלטה (lib/lesson-restore.js): משחזרים ב-Google ומוסיפים שורה לבועה. מחזיר את השורה או null. לא זורק.
export async function afterRestoreIntake({ sql, sourceId, now = new Date(), fetchFn = fetch, config = googleConfigFromEnv(), timetable, vacations = VACATIONS }) {
  try {
    const own = rowsOf(await sql`/* cancel-source */ SELECT source_id, field, value FROM facts WHERE source_id = ${sourceId}::uuid`)
      .filter((row) => String(row.source_id) === String(sourceId));
    const dateIso = own.find((row) => row.field === 'date')?.value;
    const periods = periodList(own.find((row) => row.field === RESTORE_FIELD)?.value);
    if (!dateIso || periods.length === 0) return null;
    const synced = await syncLessonCancellations({ sql, now, fetchFn, config, timetable, vacations, dates: [dateIso] });
    const day = synced.days[0];
    if (!day && synced.ok) return null;
    // השיעורים שנתבקשו (גם אם המופע כבר היה במקום).
    const items = (day?.plan.restores ?? []).filter((item) => periods.includes(item.period));
    const note = restoreNote({ dateIso, items, ok: Boolean(day?.ok), lost: (day?.lost ?? []).filter((p) => periods.includes(p)), today: localDateIso(now, TIME_ZONE) });
    if (!note) return null;
    await writeNote(sql, sourceId, note);
    return note;
  } catch (error) {
    console.error('lesson-cancel: אחרי החזרה קרס', error?.name);
    return null;
  }
}

// השורה לבועה: מה ירד מהיומן ומתי מסיימים. ok=false: לא טוענים שירד.
export function cancelNote({ plan, ok, today, missing = [] }) {
  const day = plan.dateIso === today ? 'היום' : plan.dateIso === addDays(today, 1) ? 'מחר' : `ביום ${WEEKDAY_NAMES[weekdayOf(plan.dateIso)]} ${formatDayMonth(plan.dateIso)}`;
  const end = plan.dayEnd === null
    ? `אין לך בית ספר ${day}.`
    : `${day} אתה ${plan.dayStart !== plan.usualStart ? `מתחיל ב-${plan.dayStart} ו` : ''}מסיים ב-${plan.dayEnd}.`;
  if (!ok) return `היומן ב-Google עוד לא עודכן, אנסה שוב בבדיקה היומית. ${end}`;
  const all = plan.deletes.filter((item) => item.kind === 'lesson');
  const name = (item) => `שיעור ${item.period} (${subjectLabel(item.title)})`;
  const removed = all.filter((item) => !missing.includes(item.period)).map(name);
  const notFound = all.filter((item) => missing.includes(item.period)).map(name);
  const breaks = plan.deletes.length - all.length;
  const breakText = breaks === 0 ? '' : breaks === 1 ? ' והפסקה' : ` ו-${breaks} הפסקות`;
  const parts = [
    ...(removed.length > 0 ? [`ירד מהיומן: ${removed.join(', ')}${breakText}.`] : []),
    ...(notFound.length > 0 ? [`לא מצאתי ביומן Google את ${notFound.join(', ')}, אז לא הסרתי משם. כדאי להציץ.`] : []),
  ];
  return `${parts.join(' ')} ${end}`;
}

// מוסיף את השורה לבועה האחרונה של המקור, או יוצר בועה כשאין. פקודה אחת; אותה שורה לא נוספת פעמיים.
// fresh: תמיד בועה חדשה (לא נקראה), כי תוספת לבועה ישנה אינה הודעה שיובל יראה.
async function writeNote(sql, sourceId, note, { fresh = false } = {}) {
  await sql`
    /* cancel-note */ WITH last AS (
      SELECT id FROM messages WHERE direction = 'out' AND kind = 'update' AND entity_type = 'source' AND entity_id = ${sourceId}::uuid
        AND NOT ${fresh}::boolean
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
// ניסוח לא חד-משמעי שיש בו מספר שיעור או שעת סיום (חשד לביטול): לא מורידים כלום, ואומרים זאת בבועה (NOT_SURE_NOTE). לא כשההודעה עדכנה אירוע קיים.
export async function afterCancelIntake({ sql, sourceId, now = new Date(), fetchFn = fetch, config = googleConfigFromEnv(), timetable, vacations = VACATIONS }) {
  try {
    const own = rowsOf(await sql`/* cancel-source */ SELECT source_id, field, value FROM facts WHERE source_id = ${sourceId}::uuid`);
    if (!own.some((row) => row.field === 'type' && (row.value === 'cancel' || row.value === 'short_day'))) return null;
    const today = localDateIso(now, TIME_ZONE);
    const dateIso = own.find((row) => row.field === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(row.value) && row.value >= today)?.value;
    if (!dateIso) return null;
    const table = timetable === undefined ? await loadTimetable(sql) : timetable;
    if (!planCancelDay({ dateIso, timetable: table, rows: own, vacations })) {
      // המקור הזה לא מוריד שיעור. אם יש בו חשד לביטול ביום לימודים: אומרים זאת.
      const suspicious = own.some((row) => row.field === 'lesson' || row.field === 'end_time')
        && !own.some((row) => row.field === 'match' && !String(row.value).startsWith('exam:'))
        && isSchoolDay(dateIso, table, vacations);
      if (!suspicious) return null;
      await writeNote(sql, sourceId, NOT_SURE_NOTE);
      return NOT_SURE_NOTE;
    }
    const synced = await syncLessonCancellations({ sql, now, fetchFn, config, timetable: table, vacations, dates: [dateIso] });
    const day = synced.days[0];
    if (!day) return null;
    const note = cancelNote({ plan: day.plan, ok: day.ok, today, missing: day.missing });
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
