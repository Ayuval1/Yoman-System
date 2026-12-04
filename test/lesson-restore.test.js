// החזרת שיעור שבוטל. מערכת השעות מהקובץ האמיתי; בלי מסד ובלי רשת (הכול מזויף ומומצא). ה-SQL וה-API של Google לא נוסו מול שירות אמיתי.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTimetableMarkdown } from '../lib/timetable.js';
import { cancelledPeriods, dayLessons, loadCancelRows } from '../lib/lesson-cancel.js';
import { answerRestore } from '../lib/lesson-restore.js';
import { readRestoreRequest } from '../lib/lesson-cancel-clear.js';
import { afterRestoreIntake, planCancelDay, syncLessonCancellations } from '../lib/lesson-cancel-google.js';
import { decideAbsence, loadAbsenceRows } from '../lib/homework-absence.js';
import { processSource } from '../lib/intake-process.js';
import { handle as intakeHandle } from '../api/intake.js';
import { TOKEN_ENDPOINT, CALENDAR_LIST_ENDPOINT, eventsEndpoint } from '../lib/google.js';
import { CONFIG, ACCESS_TOKEN, encRefresh } from './google-fixtures.js';
import { fakeFetch, fakeSql, jsonResponse, formRequest, captureConsole, FAKE_SECRET } from './helpers.js';

const TIMETABLE = parseTimetableMarkdown(readFileSync(new URL('../data/school-timetable-taf-shin-pe-zayin.md', import.meta.url), 'utf8'));
const SUNDAY = '2026-11-29';
const NEXT_SUNDAY = '2026-12-06';
const NOW = new Date('2026-11-29T05:00:00.000Z');
const SRC = '11111111-1111-4111-8111-111111111111';
const SCHOOL_CAL = 'school-cal-id@group.calendar.google.com';
const slots = TIMETABLE.slots.filter((s) => s.weekday === 1);

const source = (id, minute, fields) => Object.entries(fields).map(([field, value]) => ({ source_id: id, field, value, at: new Date(Date.UTC(2026, 10, 29, 4, minute)) }));
const cancel = (periods = '7', minute = 0, date = SUNDAY, id = `c${minute}${date}`) => source(id, minute, { type: 'cancel', date, sure_cancel: `${periods}|` });
const restore = (periods = '7', minute = 10, date = SUNDAY, id = `r${minute}${date}`) => source(id, minute, { type: 'lesson_restore', date, restore_periods: periods });
const gone = (rows, date = SUNDAY) => [...cancelledPeriods(rows, date, slots)].sort();

describe('lesson-restore: ניסוחים', () => {
  for (const text of ['להחזיר שיעור 7', 'תחזיר את שעה שביעית', 'שיעור 7 כן מתקיים', 'תחזיר את השעה השביעית', 'להחזיר את שיעור 7 בבקשה', 'שיעור 7 בכל זאת מתקיים', 'שיעור 7 חזר', 'כן יש שיעור 7']) {
    test(`מזוהה: ${text}`, () => assert.deepEqual(readRestoreRequest(text), { periods: [7], day: null, subjects: [] }));
  }
  test('עם יום', () => {
    assert.equal(readRestoreRequest('להחזיר שיעור 7 היום').day, 'היום');
    assert.equal(readRestoreRequest('מחר שיעור 7 כן מתקיים').day, 'מחר');
    assert.ok(readRestoreRequest('תחזיר את שיעור 7 ביום ראשון').day);
    assert.ok(readRestoreRequest('להחזיר שיעור 7 ב-6.12').day);
    assert.deepEqual(readRestoreRequest('להחזיר שיעורים 6 ו-7').periods, [6, 7]);
  });
  for (const text of [
    'להחזיר שיעור 7?', 'שיעור 7 כן מתקיים?', 'לא להחזיר שיעור 7', 'אל תחזיר את שיעור 7', 'שיעור 7 לא מתקיים', 'שיעורי בית להחזיר', 'להחזיר ספר',
    'להחזיר את הטופס בשיעור 7', 'להחזיר ספר בשעה 7', 'להחזיר בשיעור 7', 'להחזיר שיעור 7 ספר', 'שיעור 7 מתקיים בחדר אחר', 'להחזיר', 'שיעור 7 בוטל', 'להחזיר שיעור 7 היום ומחר',
  ]) {
    test(`לא מזוהה: ${text}`, () => assert.equal(readRestoreRequest(text), null));
  }
});

describe('lesson-restore: האחרון בזמן קובע', () => {
  test('ביטול ואז החזרה; ואז ביטול חדש', () => {
    assert.deepEqual(gone([...cancel(), ...restore()]), []);
    assert.deepEqual(gone([...restore(), ...cancel()]), [], 'הסדר לפי at ולא לפי סדר השורות');
    assert.deepEqual(gone([...cancel(), ...restore(), ...cancel('7', 20)]), [7]);
  });
  test('רק השיעור והתאריך שנאמרו; גם ביטול לפי שעת סיום', () => {
    assert.deepEqual(gone([...cancel('6,7'), ...restore('7')]), [6]);
    assert.deepEqual(gone([...cancel(), ...restore('7', 10, NEXT_SUNDAY)]), [7]);
    const byEnd = source('e', 0, { type: 'short_day', date: SUNDAY, sure_cancel: '|13:25' });
    assert.deepEqual(gone([...byEnd, ...restore()]), []);
  });
  test('שאלת שיעורי בית: שיעור שהוחזר אינו מבוטל', () => {
    const sequence = { lessonDate: SUNDAY, startPeriod: 7, endPeriod: 7, subject: slots.find((s) => s.period === 7).subject };
    assert.equal(decideAbsence({ rows: cancel(), sequence, timetable: TIMETABLE }).cancelled, true);
    assert.equal(decideAbsence({ rows: [...restore(), ...cancel()], sequence, timetable: TIMETABLE }).cancelled, false);
    assert.equal(decideAbsence({ rows: [...cancel(), ...restore(), ...cancel('7', 20)], sequence, timetable: TIMETABLE }).cancelled, true);
  });
  test('השאילתות טוענות גם החזרות, עם זמן הקליטה', async () => {
    const sql = fakeSql(() => []);
    await loadCancelRows(sql, SUNDAY);
    await loadAbsenceRows(sql, SUNDAY);
    for (const { text } of sql.calls) {
      assert.match(text, /'lesson_restore'/);
      assert.match(text, /received_at AS at/);
    }
  });
});

const intakeSql = (rows) => fakeSql((text) => (text.includes('lesson-cancel') ? rows : []));
const say = async (text, rows, extra = {}) => {
  const sql = intakeSql(rows);
  const result = await processSource({ sql, timetable: TIMETABLE, source: { id: SRC, channel: 'app', raw_content: text, content_hash: 'h', received_at: NOW }, ...extra });
  const [call] = sql.find('lesson-restore');
  const saved = call ? JSON.parse(call.values.find((v) => typeof v === 'string' && v.startsWith('['))) : null;
  return { sql, result, saved: saved && Object.fromEntries(saved.map((f) => [f.field, f.value])) };
};

describe('lesson-restore: הקליטה', () => {
  test('בלי יום, יום אחד: נשמרות העובדות, והבועה אומרת מה חזר ומתי מסיימים', async () => {
    let asked = 0;
    const { result, saved } = await say('להחזיר שיעור 7', cancel(), { understand: async () => { asked += 1; return { ok: false }; } });
    assert.equal(asked, 0);
    assert.equal(result.restore, true);
    assert.deepEqual(saved, { type: 'lesson_restore', date: SUNDAY, restore_periods: '7' });
    assert.match(result.reply, /החזרתי.*שיעור 7/);
    assert.match(result.reply, /היום אתה מסיים ב-14:15/);
  });
  test('כמה ימים: שואלים ליום ולא כותבים החזרה; עם תאריך: רק הוא', async () => {
    const rows = [...cancel(), ...cancel('7', 1, NEXT_SUNDAY)];
    const open = await say('להחזיר שיעור 7', rows);
    assert.deepEqual(open.saved, {});
    assert.equal(open.result.restore, undefined);
    assert.match(open.result.reply, /29\.11.*6\.12/s);
    assert.equal((await say('להחזיר שיעור 7 ב-6.12', rows)).saved.date, NEXT_SUNDAY);
    assert.equal((await say('להחזיר שיעור 7 היום', rows)).saved.date, SUNDAY);
  });
  test('אין מה להחזיר', async () => {
    for (const [text, rows] of [['להחזיר שיעור 7', []], ['להחזיר שיעור 6', cancel()], ['להחזיר שיעור 7 מחר', cancel()], ['להחזיר שיעור 7', [...cancel(), ...restore()]]]) {
      const { result, saved } = await say(text, rows);
      assert.deepEqual(saved, {});
      assert.match(result.reply, /אין מה להחזיר/);
    }
  });
  test('הודעה אחרת ממשיכה למסלול הרגיל', async () => {
    const { sql } = await say('להחזיר ספר לספריה', cancel());
    assert.equal(sql.find('lesson-restore').length, 0);
  });
  test('אותו ביטול שוב אחרי החזרה אינו "כבר קיבלתי"; בלי החזרה כן', async () => {
    for (const [restored, expected] of [[true, 'recorded'], [false, 'duplicate']]) {
      const sql = fakeSql((text) => {
        if (text.includes('restore-after')) return restored ? [{ found: 1 }] : [];
        return text.startsWith('SELECT 1 AS found') ? [{ found: 1 }] : [];
      });
      const result = await processSource({ sql, timetable: TIMETABLE, source: { id: SRC, channel: 'app', raw_content: 'היום שיעור 7 בוטל', content_hash: 'h', received_at: NOW } });
      assert.equal(result.status, expected);
    }
  });
  test('api/intake: אחרי restore נקרא lessonRestore והשורה מצורפת', async () => {
    const sql = fakeSql((text) => (text.includes('INTO sources') ? [{ id: SRC, received_at: NOW }] : []));
    const res = await intakeHandle(
      formRequest({ text: 'להחזיר שיעור 7', channel: 'app' }, { headers: { 'x-intake-secret': FAKE_SECRET } }),
      { sql, secret: FAKE_SECRET, processor: async () => ({ status: 'recorded', reply: 'החזרתי', restore: true }), eventSync: async () => ({ ok: true }), lessonRestore: async () => 'גם ב-Google.' },
    );
    assert.equal(await res.text(), 'החזרתי\nגם ב-Google.');
  });
});

const LESSON_7 = 'schoolser2027d1p7l_20261129T113000Z';
const BREAK_6 = 'schoolser2027d1p6b_20261129T112500Z';
// deleted: המזהים שהמופע שלהם כרגע מחוק (status cancelled).
function googleWorld({ deleted = [LESSON_7, BREAK_6], fail = false, missing = false } = {}) {
  return fakeFetch((url, options) => {
    if (url === TOKEN_ENDPOINT) return jsonResponse({ access_token: ACCESS_TOKEN });
    if (url.startsWith(CALENDAR_LIST_ENDPOINT)) return jsonResponse({ items: [{ id: SCHOOL_CAL, summary: 'בית ספר', accessRole: 'owner' }] });
    if (!url.startsWith(`${eventsEndpoint(SCHOOL_CAL)}/`)) throw new Error(`fetch לא צפוי: ${options.method} ${url}`);
    if (fail) return jsonResponse({ error: { code: 500 } }, 500);
    const id = decodeURIComponent(url.split('/events/')[1].split('?')[0]);
    if (missing && !id.includes('hdr')) return jsonResponse({ error: { code: 404 } }, 404);
    if (options.method === 'GET') return jsonResponse({ id, status: deleted.includes(id) ? 'cancelled' : 'confirmed' });
    return options.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse({});
  });
}
const writes = (f) => f.calls.filter((c) => ['DELETE', 'PATCH', 'POST', 'PUT'].includes(c.options.method) && c.url !== TOKEN_ENDPOINT)
  .map((c) => ({ method: c.options.method, id: decodeURIComponent(c.url.split('/events/')[1]), body: c.options.body ? JSON.parse(c.options.body) : null }));
const deps = (rows, f) => ({
  sql: fakeSql((text) => {
    if (text.includes('google_credentials')) return [{ refresh_token_enc: encRefresh() }];
    return text.includes('lesson-cancel') || text.includes('cancel-source') ? rows : [];
  }),
  config: CONFIG, fetchFn: f, now: NOW, timetable: TIMETABLE, vacations: [],
});
const restored = () => [...cancel('7', 0, SUNDAY, 'old'), ...restore('7', 10, SUNDAY, SRC)];

describe('lesson-restore: Google', () => {
  test('משחזרים רק את מופעי היום (שיעור והפסקה) ואת כותרת היום; בלי מחיקות ובלי סדרה', async () => {
    const f = googleWorld();
    assert.equal((await syncLessonCancellations(deps(restored(), f))).ok, true);
    const done = writes(f);
    assert.equal(done.some((w) => w.method !== 'PATCH'), false);
    assert.deepEqual(done.filter((w) => w.body.status === 'confirmed').map((w) => w.id).sort(), [BREAK_6, LESSON_7].sort());
    const header = done.find((w) => w.id === 'schoolser2027d1hdr_20261129');
    assert.equal(header.body.summary, '🏫 בית ספר · 08:15–14:15');
    assert.doesNotMatch(header.body.description, /בוטל/);
    assert.equal(done.length, 3);
  });
  test('החזרה חלקית: שיעור 6 נשאר מחוק', () => {
    const plan = planCancelDay({ dateIso: SUNDAY, timetable: TIMETABLE, rows: [...cancel('6,7'), ...restore('7')], vacations: [] });
    assert.deepEqual(plan.deletes.filter((d) => d.kind === 'lesson').map((d) => d.period), [6]);
    assert.ok(plan.restores.some((r) => r.eventId === LESSON_7));
    assert.equal(plan.restores.some((r) => plan.deletes.some((d) => d.eventId === r.eventId)), false);
  });
  test('ביטול חדש אחרי החזרה: מוחקים שוב ולא משחזרים', async () => {
    const f = googleWorld();
    await syncLessonCancellations(deps([...restored(), ...cancel('7', 20)], f));
    assert.ok(writes(f).some((w) => w.method === 'DELETE' && w.id === LESSON_7));
    assert.equal(writes(f).some((w) => w.body?.status === 'confirmed'), false);
  });
  test('אחרי קליטה: אומרים שחזר ב-Google', async () => {
    const note = await afterRestoreIntake({ ...deps(restored(), googleWorld()), sourceId: SRC });
    assert.match(note, /גם ביומן Google החזרתי/);
  });
  test('כשל או 404: לא טוענים שהוחזר', async (t) => {
    captureConsole(t);
    const failed = await afterRestoreIntake({ ...deps(restored(), googleWorld({ fail: true })), sourceId: SRC });
    assert.match(failed, /עוד לא עודכן, אנסה שוב בבדיקה היומית/);
    const lost = await afterRestoreIntake({ ...deps(restored(), googleWorld({ missing: true })), sourceId: SRC });
    assert.match(lost, /לא מצאתי ביומן Google את שיעור 7/);
    assert.doesNotMatch(lost, /החזרתי את/);
  });
  test('בדיקה יומית: כותבת בועה רק כשמשהו שוחזר עכשיו', async () => {
    const now = deps(restored(), googleWorld());
    await syncLessonCancellations({ ...now, notify: true });
    assert.equal(now.sql.find('cancel-note').length, 1);
    const later = deps(restored(), googleWorld({ deleted: [] }));
    await syncLessonCancellations({ ...later, notify: true });
    assert.equal(later.sql.find('cancel-note').length, 0);
    assert.equal(writes(later.fetchFn).some((w) => w.body?.status === 'confirmed' || w.method === 'DELETE'), false);
  });
  test('תצוגות: היום חוזר להיות מלא', () => {
    assert.equal(dayLessons(SUNDAY, TIMETABLE, restored()).cancelled.length, 0);
  });
});

describe('lesson-restore: יום בשם', () => {
  test('"ביום ראשון" ביום ראשון = היום; "ביום שני" בלי ביטול = אין מה להחזיר', async () => {
    assert.equal((await say('להחזיר שיעור 7 ביום ראשון', cancel())).saved.date, SUNDAY);
    assert.match((await say('להחזיר שיעור 7 ביום שני', cancel())).result.reply, /אין מה להחזיר/);
  });
});

describe('lesson-restore: תיקוני הבודק', () => {
  for (const [periods, label] of [['7', 'שיעור 7'], ['6,7', 'שיעורים 6 ו-7'], ['5,6,7', 'שיעורים 5 ו-6 ו-7']]) {
    test(`ההצעה בבועה נקראת חזרה: ${label}`, async () => {
      const rows = [...cancel(periods), ...cancel(periods, 1, NEXT_SUNDAY)];
      const { result } = await say(`להחזיר ${label}`, rows);
      const suggestion = result.reply.split('למשל: ')[1];
      assert.deepEqual(readRestoreRequest(suggestion)?.periods, periods.split(',').map(Number));
      assert.equal((await say(suggestion, rows)).saved.date, SUNDAY);
    });
  }
  for (const date of ['31.11', '6.13', '31.11.2026', '0.12']) {
    test(`תאריך שלא קיים: ${date}`, async () => {
      const { result, saved } = await say(`להחזיר שיעור 7 ב-${date}`, cancel());
      assert.deepEqual(saved, {});
      assert.equal(result.restore, undefined);
      assert.equal(result.reply, `התאריך ${date} לא קיים. לא החזרתי כלום.`);
    });
  }
  test('בדיקה יומית שמשחזרת רק הפסקה: בלי בועה ריקה', async () => {
    const d = deps(restored(), googleWorld({ deleted: [BREAK_6] }));
    await syncLessonCancellations({ ...d, notify: true });
    assert.ok(writes(d.fetchFn).some((w) => w.id === BREAK_6 && w.body?.status === 'confirmed'));
    assert.equal(d.sql.find('cancel-note').length, 0);
  });
});

describe('כשל בקריאת הביטולים', () => {
  test('loadCancelRows בלי strict בולע כשל; עם strict זורק', async (t) => {
    const sql = fakeSql(() => { throw new Error('db down'); });
    captureConsole(t);
    assert.deepEqual(await loadCancelRows(sql, SUNDAY), []);
    await assert.rejects(() => loadCancelRows(sql, SUNDAY, SUNDAY, { strict: true }), /db down/);
  });
  test('answerRestore: כשל קריאה נזרק ולא נכתבת הודעה "אין מה להחזיר"', async () => {
    const sql = fakeSql(() => { throw new Error('db down'); });
    await assert.rejects(() => answerRestore({ sql, source: { id: SRC, received_at: NOW }, request: { subjects: [], day: null }, timetable: TIMETABLE }), /db down/);
    assert.equal(sql.find('lesson-restore').length, 0);
  });
});
