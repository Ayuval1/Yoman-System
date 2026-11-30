// ביטול שיעור (באג אמיתי, 29.11.2026): "שיעור 7 בוטל, מסיימים 13:25" נענה "בוטל" ושום דבר לא השתנה.
// מערכת השעות: הקובץ האמיתי data/school-timetable-taf-shin-pe-zayin.md. בלי מסד ובלי רשת: הכול מזויף. כל הנתונים מומצאים.
// חשוב: ה-SQL לא הורץ מול Postgres אמיתי, והקריאות ל-Google לא נוסו מול Google אמיתי.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTimetableMarkdown } from '../lib/timetable.js';
import { CANCELLED_MARK, cancelledPeriods, dayLessons } from '../lib/lesson-cancel.js';
import { afterCancelAnswer, afterCancelIntake, planCancelDay, syncLessonCancellations } from '../lib/lesson-cancel-google.js';
import { loadCalendar } from '../lib/calendar-view.js';
import { briefCardData, composeBrief, schoolSummary } from '../lib/brief-view.js';
import { composeClosing, schoolTomorrowLines } from '../lib/closing-view.js';
import { loadBusy, composeFreeAnswer } from '../lib/free-check.js';
import { openWindows } from '../lib/time-suggest.js';
import { queryDaysText } from '../lib/show-request.js';
import { handle as intakeHandle } from '../api/intake.js';
import { processSource } from '../lib/intake-process.js';
import { handle as dailyHandle } from '../lib/ops/daily-check.js';
import { TOKEN_ENDPOINT, CALENDAR_LIST_ENDPOINT, eventsEndpoint } from '../lib/google.js';
import { CONFIG, ACCESS_TOKEN, encRefresh } from './google-fixtures.js';
import { fakeFetch, fakeSql, jsonResponse, formRequest, captureConsole, FAKE_CRON, FAKE_SECRET } from './helpers.js';

const TIMETABLE = parseTimetableMarkdown(readFileSync(new URL('../data/school-timetable-taf-shin-pe-zayin.md', import.meta.url), 'utf8'));
const SUNDAY = '2026-11-29';
const NOW = new Date('2026-11-29T05:00:00.000Z'); // ראשון 07:00 בישראל
const SRC = '11111111-1111-4111-8111-111111111111';
const SCHOOL_CAL = 'school-cal-id@group.calendar.google.com';

const source = (id, fields) => Object.entries(fields).map(([field, value]) => ({ source_id: id, field, value }));
// sure_cancel: עובדת הוודאות שהקליטה כותבת לניסוח חד-משמעי (lib/lesson-cancel-clear.js).
const sure = (lesson) => (/^\d(,\d)*$/.test(lesson ?? '') ? { sure_cancel: `${lesson}|` } : {});
const cancel = (lesson, extra = {}, id = SRC) => source(id, { type: 'cancel', date: SUNDAY, ...(lesson ? { lesson } : {}), ...sure(lesson), ...extra });
const slots = TIMETABLE.slots.filter((s) => s.weekday === 1);
const subjectAt = (period) => slots.find((s) => s.period === period).subject;
const periods = (rows, date = SUNDAY) => [...cancelledPeriods(rows, date, slots)].sort((a, b) => a - b);

describe('lesson-cancel: אילו שיעורים בוטלו (טהור)', () => {
  test('התרחיש: ראשון 29.11, שיעור 7 בוטל, היום נגמר ב-13:25', () => {
    assert.deepEqual(periods(cancel('7')), [7]);
    const day = dayLessons(SUNDAY, TIMETABLE, cancel('7'));
    assert.equal(day.active.map((l) => l.endsAt).sort().at(-1), '13:25');
    assert.deepEqual(day.cancelled.map((l) => l.period), [7]);
    assert.equal(day.lessons.length, slots.length, 'השיעור שבוטל נשאר ברשימה');
  });
  test('בלי מספר שיעור, מספר לא ידוע, תאריך אחר: לא מבטלים כלום', () => {
    assert.deepEqual(periods(cancel(null)), []);
    assert.deepEqual(periods(cancel('unknown')), []);
    assert.deepEqual(periods(cancel('7'), '2026-12-06'), []);
  });
  test('confirm=no ו-fix=cancel לא מבטלים', () => {
    assert.deepEqual(periods(cancel('7', { confirm: 'no' })), []);
    assert.deepEqual(periods(cancel('7', { fix: 'cancel' })), []);
  });
  test('מקצוע שסותר את מספר השיעור לא מבטל; מקצוע תואם מבטל', () => {
    assert.deepEqual(periods(cancel('7', { subject: 'מקצוע שלא קיים' })), []);
    assert.deepEqual(periods(cancel('7', { subject: subjectAt(7) })), [7]);
  });
  test('יציאה מוקדמת ואירוע בשעת שיעור לא מסמנים שיעור כמבוטל', () => {
    assert.deepEqual(periods(source('a', { type: 'early_leave', date: SUNDAY, time: '12:00', lesson: '6,7' })), []);
    assert.deepEqual(periods(source('b', { type: 'personal_event', date: SUNDAY, time: '13:30', lesson: '7' })), []);
  });
  test('ביטול של מבחן או של אירוע קיים (עובדת match) אינו ביטול שיעור', () => {
    assert.deepEqual(periods(cancel('7', { match: `exam:${SUNDAY}:${subjectAt(7)}` })), []);
    assert.deepEqual(periods(cancel('7', { match: '22222222-2222-4222-8222-222222222222' })), []);
  });
  test('כמה הודעות מתאחדות', () => {
    assert.deepEqual(periods([...cancel('7'), ...cancel('6', {}, 'other')]), [6, 7]);
  });
});

const calendarSql = (rows) => fakeSql((text) => (text.includes('lesson-cancel') ? rows : []));
const calendarDay = async (rows) => (await loadCalendar({ sql: calendarSql(rows), timetable: TIMETABLE, from: SUNDAY, days: 1, now: NOW, vacations: [], exams: [] })).days[0];
const hhmm = (iso) => new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

describe('lesson-cancel: היומן באפליקציה', () => {
  test('שיעור 7 נשאר, מסומן cancelled ו"בוטל"; ההפסקה שלפניו יורדת', async () => {
    const day = await calendarDay(cancel('7'));
    const lessons = day.items.filter((i) => i.kind === 'lesson');
    assert.equal(lessons.length, slots.length);
    const last = lessons.at(-1);
    assert.equal(last.cancelled, true);
    assert.match(last.title, /בוטל/);
    assert.equal(hhmm(day.items.filter((i) => i.kind === 'break').at(-1).end) <= '13:25', true);
    assert.equal(day.items.some((i) => i.kind === 'break' && hhmm(i.start) === '13:25'), false);
    assert.equal(lessons.filter((i) => i.cancelled).length, 1);
  });
  test('ביטול באמצע היום: ההפסקות נשארות', async () => {
    const before = await calendarDay([]);
    const after = await calendarDay(cancel('3'));
    assert.equal(after.items.length, before.items.length);
    assert.equal(after.items.filter((i) => i.cancelled).length, 1);
  });
  test('בלי ביטול: אין שדה cancelled', async () => {
    assert.equal((await calendarDay([])).items.some((i) => 'cancelled' in i), false);
  });
  test('תשובה על הלוח: בית ספר עד 13:25', async () => {
    const day = await calendarDay(cancel('7'));
    const text = queryDaysText([day], SUNDAY);
    assert.match(text, /בית ספר עד 13:25/);
    assert.match(text, /בוטל/);
  });
});

describe('lesson-cancel: בריף וסגירה', () => {
  test('schoolSummary: עד 13:25, 6 שיעורים', () => {
    const school = schoolSummary(SUNDAY, TIMETABLE, [], cancel('7'));
    assert.equal(school.endsAt, '13:25');
    assert.equal(school.lessons, 6);
  });
  test('בריף: שורת השיעור שבוטל עם סימון לקו חוצה ו"בוטל"; גם בכרטיס', () => {
    const brief = composeBrief({ dateIso: SUNDAY, timetable: TIMETABLE, vacations: [], exams: [], cancelRows: cancel('7') });
    assert.match(brief.text, /08:15–13:25/);
    assert.ok(brief.text.includes(`${CANCELLED_MARK}שיעור 7 · `));
    assert.ok(brief.text.includes(`${CANCELLED_MARK} · בוטל`));
    const card = briefCardData({ now: new Date('2026-11-29T06:00:00Z'), timetable: TIMETABLE, vacations: [], exams: [], cancelRows: cancel('7') });
    assert.equal(card.schoolEndsAt, '13:25');
  });
  test('סגירה, "מחר": עד 13:25 והשיעור שבוטל בפירוט', () => {
    const lines = schoolTomorrowLines(SUNDAY, TIMETABLE, cancel('7'));
    assert.match(lines[0], /08:15–13:25/);
    assert.equal(lines.filter((l) => l.startsWith(CANCELLED_MARK) && l.endsWith(' · בוטל')).length, 1);
    const closing = composeClosing({ dateIso: '2026-11-28', timetable: TIMETABLE, cancelRows: cancel('7') });
    assert.match(closing.text, /13:25/);
    assert.match(closing.text, /בוטל/);
  });
  test('כל השיעורים בוטלו: לא "אין בית ספר" ולא שעות', () => {
    const all = cancel(slots.map((s) => s.period).join(','));
    assert.match(schoolTomorrowLines(SUNDAY, TIMETABLE, all)[0], /כל השיעורים בוטלו/);
    const card = briefCardData({ now: new Date('2026-11-29T06:00:00Z'), timetable: TIMETABLE, vacations: [], exams: [], cancelRows: all });
    assert.equal(card.school, null);
    assert.equal(card.schoolDay, false);
  });
});

describe('lesson-cancel: "אני פנוי?" והצעות שעה', () => {
  const busyOf = (rows) => loadBusy({ sql: calendarSql(rows), dateIso: SUNDAY, timetable: TIMETABLE, vacations: [], exams: [] });
  test('שיעור 7 בוטל: בית ספר עד 13:25 ופנוי ב-13:30', async () => {
    const busy = await busyOf(cancel('7'));
    assert.equal(busy.items.find((i) => i.domain === 'school').end, '13:25');
    assert.match(composeFreeAnswer({ dateIso: SUNDAY, today: SUNDAY, times: ['13:30'], busy }), /ב-13:30 פנוי/);
  });
  test('ביטול באמצע היום: החלון של השיעור פנוי, ושעות הלמידה עדיין אחרי סוף היום', async () => {
    const third = slots.find((s) => s.period === 3);
    const busy = await busyOf(cancel('3'));
    assert.match(composeFreeAnswer({ dateIso: SUNDAY, today: SUNDAY, times: [third.startsAt], busy }), /פנוי\./);
    const full = await busyOf([]);
    assert.deepEqual(openWindows({ dateIso: SUNDAY, busy }), openWindows({ dateIso: SUNDAY, busy: full }));
  });
});

// ---------------------------------------------------------------------------
// Google
// ---------------------------------------------------------------------------
const LESSON_7 = 'schoolser2027d1p7l_20261129T113000Z';
const HEADER = 'schoolser2027d1hdr_20261129';

function googleWorld({ fail = false, gone = false } = {}) {
  return fakeFetch((url, options) => {
    if (url === TOKEN_ENDPOINT) return jsonResponse({ access_token: ACCESS_TOKEN });
    if (url.startsWith(CALENDAR_LIST_ENDPOINT)) return jsonResponse({ items: [{ id: SCHOOL_CAL, summary: 'בית ספר', accessRole: 'owner' }] });
    if (!url.startsWith(`${eventsEndpoint(SCHOOL_CAL)}/`)) throw new Error(`fetch לא צפוי: ${options.method} ${url}`);
    if (fail) return jsonResponse({ error: { code: 500 } }, 500);
    if (gone) return jsonResponse({ error: { code: 410 } }, 410);
    return options.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse({});
  });
}
const writes = (f) => f.calls.filter((c) => ['DELETE', 'PATCH', 'POST', 'PUT'].includes(c.options.method) && c.url !== TOKEN_ENDPOINT)
  .map((c) => ({ method: c.options.method, id: decodeURIComponent(c.url.split('/events/')[1]), body: c.options.body ? JSON.parse(c.options.body) : null }));
const googleSql = (rows) => fakeSql((text) => {
  if (text.includes('google_credentials')) return [{ refresh_token_enc: encRefresh() }];
  if (text.includes('lesson-cancel') || text.includes('cancel-source')) return rows;
  if (text.includes('cancel-answer')) return [{ source_id: SRC }];
  return [];
});
const deps = (rows, f) => ({ sql: googleSql(rows), config: CONFIG, fetchFn: f, now: NOW, timetable: TIMETABLE, vacations: [] });

describe('lesson-cancel: Google', () => {
  test('ראשון 29.11, שיעור 7: מוחקים את מופע השיעור ואת ההפסקה שלפניו, ומעדכנים את כותרת היום ל-13:25', async () => {
    const f = googleWorld();
    const out = await syncLessonCancellations(deps(cancel('7'), f));
    assert.equal(out.ok, true);
    const done = writes(f);
    assert.deepEqual(done.filter((w) => w.method === 'DELETE').map((w) => w.id).sort(), ['schoolser2027d1p6b_20261129T112500Z', LESSON_7].sort());
    const patch = done.find((w) => w.method === 'PATCH');
    assert.equal(patch.id, HEADER);
    assert.equal(patch.body.summary, '🏫 בית ספר · 08:15–13:25');
    assert.match(patch.body.description, /בוטל/);
    assert.equal(done.length, 3);
    assert.ok(done.every((w) => w.id.includes('_')), 'אף פעם לא הסדרה עצמה');
  });
  test('באמצע היום: רק מופע השיעור, והכותרת בלי שינוי שעות', async () => {
    const f = googleWorld();
    await syncLessonCancellations(deps(cancel('3'), f));
    assert.deepEqual(writes(f).filter((w) => w.method === 'DELETE').map((w) => w.id.split('_')[0]), ['schoolser2027d1p3l']);
    assert.equal(writes(f).find((w) => w.method === 'PATCH').body.summary, '🏫 בית ספר · 08:15–14:15');
  });
  test('404 / 410 = הצלחה (כבר ירד)', async () => {
    assert.equal((await syncLessonCancellations(deps(cancel('7'), googleWorld({ gone: true })))).ok, true);
  });
  test('כשל ב-Google: ok=false, בלי זריקה', async (t) => {
    captureConsole(t);
    assert.equal((await syncLessonCancellations(deps(cancel('7'), googleWorld({ fail: true })))).ok, false);
  });
  test('תאריך שעבר, ביטול בלי שיעור, או בלי ביטולים: אפס קריאות', async () => {
    for (const rows of [[], cancel(null), source(SRC, { type: 'cancel', date: '2026-11-22', lesson: '7' })]) {
      const f = googleWorld();
      assert.equal((await syncLessonCancellations(deps(rows, f))).ok, true);
      assert.equal(f.calls.length, 0);
    }
  });
  test('planCancelDay: כל השיעורים בוטלו', () => {
    const plan = planCancelDay({ dateIso: SUNDAY, timetable: TIMETABLE, rows: cancel(slots.map((s) => s.period).join(',')) });
    assert.equal(plan.dayEnd, null);
    assert.equal(plan.header.patch.summary, '🏫 בית ספר · כל השיעורים בוטלו');
    assert.equal(plan.deletes.filter((d) => d.kind === 'lesson').length, slots.length);
  });
  test('אחרי קליטה: ההודעה אומרת מה ירד ומתי מסיימים, ונכתבת לבועה', async () => {
    const d = deps(cancel('7'), googleWorld());
    const note = await afterCancelIntake({ ...d, sourceId: SRC });
    assert.match(note, /^ירד מהיומן: שיעור 7/);
    assert.match(note, /והפסקה/);
    assert.match(note, /מסיים ב-13:25/);
    assert.equal(d.sql.find('cancel-note').length, 1);
    assert.ok(d.sql.find('cancel-note')[0].values.some((v) => String(v).includes('13:25')));
  });
  test('Google נכשל: לא טוענים שירד', async (t) => {
    captureConsole(t);
    const note = await afterCancelIntake({ ...deps(cancel('7'), googleWorld({ fail: true })), sourceId: SRC });
    assert.doesNotMatch(note, /ירד מהיומן/);
    assert.match(note, /עוד לא עודכן/);
    assert.match(note, /13:25/);
  });
  test('מקור שאינו ביטול שיעור: null ובלי Google', async () => {
    const f = googleWorld();
    assert.equal(await afterCancelIntake({ ...deps(source(SRC, { type: 'exam', date: SUNDAY, lesson: '7' }), f), sourceId: SRC }), null);
    assert.equal(f.calls.length, 0);
  });
  test('אחרי תשובה לשאלת המשך: אותו מסלול, לפי המקור של השאלה', async () => {
    const f = googleWorld();
    const note = await afterCancelAnswer({ ...deps(cancel('7'), f), messageId: '33333333-3333-4333-8333-333333333333' });
    assert.match(note, /13:25/);
    assert.equal(writes(f).length, 3);
  });
});

describe('lesson-cancel: חיבור לקליטה ולבדיקה היומית', () => {
  test('api/intake: אחרי recorded נקרא lessonCancel, והתשובה כוללת את השורה', async () => {
    const sql = fakeSql((text) => (text.includes('INTO sources') ? [{ id: SRC, received_at: NOW }] : []));
    const seen = [];
    const res = await intakeHandle(
      formRequest({ text: 'שיעור 7 בוטל', channel: 'app' }, { headers: { 'x-intake-secret': FAKE_SECRET } }),
      {
        sql, secret: FAKE_SECRET, processor: async () => ({ status: 'recorded', reply: 'נרשם · ביטול', cancel: true }), eventSync: async () => ({ ok: true }),
        lessonCancel: async ({ sourceId }) => { seen.push(sourceId); return 'ירד מהיומן: שיעור 7.'; },
      },
    );
    assert.equal(await res.text(), 'נרשם · ביטול\nירד מהיומן: שיעור 7.');
    assert.deepEqual(seen, [SRC]);
  });
  test('הבדיקה היומית מתקנת ביטול שכבר שמור (29.11)', async (t) => {
    captureConsole(t);
    const f = googleWorld();
    const sql = googleSql(cancel('7'));
    const base = sql;
    const wrapped = fakeSql((text, values) => (text.includes('FROM timetable') ? [] : base([text], ...values)));
    const res = await dailyHandle(new Request('https://x.test/api/ops?task=daily-check', { headers: { authorization: `Bearer ${FAKE_CRON}` } }), {
      sql: wrapped, secret: FAKE_CRON, config: CONFIG, fetchImpl: f, now: () => NOW, loadTable: async () => TIMETABLE,
    });
    const body = await res.json();
    assert.equal(body.lesson_cancel.ok, true);
    assert.equal(writes(f).filter((w) => w.id === LESSON_7).length, 1);
  });
});

describe('lesson-cancel: מההודעה עצמה', () => {
  test('"היום אין שיעור 7": נשמרים date ו-lesson=7, התוצאה מסומנת cancel, והיום נגמר ב-13:25', async () => {
    const sql = fakeSql(() => []);
    const result = await processSource({
      sql, timetable: TIMETABLE,
      source: { id: SRC, channel: 'shortcut', raw_content: 'היום אין שיעור 7', content_hash: 'h', received_at: NOW },
    });
    assert.equal(result.status, 'recorded');
    assert.equal(result.cancel, true);
    const [call] = sql.find('INTO facts');
    const saved = JSON.parse(call.values.find((v) => typeof v === 'string' && v.startsWith('[{"field"')));
    const rows = saved.map(({ field, value }) => ({ source_id: SRC, field, value }));
    assert.equal(schoolSummary(SUNDAY, TIMETABLE, [], rows).endsAt, '13:25');
  });
});
