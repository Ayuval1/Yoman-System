// ממצאי הבודק (30.11.2026): הסרה אוטומטית רק בניסוח שהקוד מזהה כחד-משמעי (כלל הוודאות, 03-permissions-rules.md).
// כל דבר אחר: לא מסירים כלום ואומרים זאת בבועה. מערכת השעות מהקובץ האמיתי; בלי מסד ובלי רשת. כל הנתונים מומצאים.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTimetableMarkdown } from '../lib/timetable.js';
import { readClearCancellation, sureCancelFact } from '../lib/lesson-cancel-clear.js';
import { processSource } from '../lib/intake-process.js';
import { cancelledPeriods } from '../lib/lesson-cancel.js';
import { afterCancelIntake, syncLessonCancellations } from '../lib/lesson-cancel-google.js';
import { extractFacts } from '../lib/intake-facts.js';
import { decideAbsence } from '../lib/homework-absence.js';
import { handle as chatHandle } from '../api/chat.js';
import { TOKEN_ENDPOINT, CALENDAR_LIST_ENDPOINT } from '../lib/google.js';
import { CONFIG, ACCESS_TOKEN, encRefresh } from './google-fixtures.js';
import { fakeFetch, fakeSql, jsonResponse, jsonRequest, captureConsole, FAKE_SECRET } from './helpers.js';

const TIMETABLE = parseTimetableMarkdown(readFileSync(new URL('../data/school-timetable-taf-shin-pe-zayin.md', import.meta.url), 'utf8'));
const SUNDAY = '2026-11-29';
const NOW = new Date('2026-11-29T05:00:00.000Z');
const SRC = '11111111-1111-4111-8111-111111111111';
const slots = TIMETABLE.slots.filter((s) => s.weekday === 1);

// שורות של מקור כמו שהן נטענות: העובדות שהחילוץ שומר ועוד עובדת הוודאות של הקליטה.
function stored(text, type, over = {}) {
  const extracted = extractFacts({ text, receivedAt: NOW, channel: 'shortcut', timetable: TIMETABLE, forcedType: type });
  const sure = sureCancelFact(type, text);
  const fields = { type, ...Object.fromEntries(extracted.facts.map((f) => [f.field, f.value])), date: SUNDAY, ...(sure ? { [sure.field]: sure.value } : {}), ...over };
  return Object.entries(fields).map(([field, value]) => ({ source_id: SRC, field, value }));
}
const periods = (rows) => [...cancelledPeriods(rows, SUNDAY, slots)].sort((a, b) => a - b);
const both = (text) => ['cancel', 'short_day'].map((type) => periods(stored(text, type)));

describe('רשימה לבנה: ניסוחים חד-משמעיים', () => {
  for (const [text, expected] of [
    ['שיעור 7 בוטל', [7]],
    ['שיעור 7 (היום) בוטל', [7]],
    ['היום שיעור 7 בוטל', [7]],
    ['שעה שביעית מבוטלת', [7]],
    ['בוטלה שעה שביעית, מסיימים ב-1:25', [7]],
    ['שיעור 7 בוטל, מסיימים ב-13:25', [7]],
    ['היום אין שיעור 7', [7]],
    ['מסיימים ב-13:25', [7]],
    ['מסיימים היום ב-13:25', [7]],
    ['מסיימים מחר ב-13:25', [7]],
    ['שימו לב, היום מסיימים ב-13:25', [7]],
    ['יום מקוצר מחר, מסיימים ב-13:25', [7]],
    ['שיעורים 6 ו-7 בוטלו', [6, 7]],
    ['שיעורים 5 עד 7 בוטלו', [5, 6, 7]],
  ]) {
    test(text, () => assert.deepEqual(both(text), [expected, expected]));
  }
  test('"מסיימים היום/מחר ב-13:25" מזוהה בחילוץ: end_time ויום מקוצר', () => {
    for (const text of ['מסיימים היום ב-13:25', 'מסיימים מחר ב-13:25']) {
      const result = extractFacts({ text, receivedAt: NOW, channel: 'shortcut', timetable: TIMETABLE });
      assert.equal(result.type, 'short_day', text);
      assert.equal(result.facts.find((f) => f.field === 'end_time')?.value, '13:25', text);
    }
  });
});

describe('לא מסירים: רק מה שבוטל, ושום דבר כשלא בטוח', () => {
  const never = (text, forbidden) => both(text).forEach((got) => assert.equal(got.some((p) => forbidden.includes(p)), false, `${text}: ${got}`));
  test('מספרים שלא בוטלו לעולם לא יורדים', () => {
    never('יום מקוצר מחר, שיעורים 1-5 בלבד. שאר השיעורים מבוטלים', [1, 2, 3, 4, 5]);
    never('שיעור 7 בוטל. שיעורים 1-4 כרגיל', [1, 2, 3, 4]);
    never('שיעור 2 בוטל, במקומו שיעור 5', [5]);
    never('שיעורים 1 עד 4. בוטל שיעור 7', [1, 2, 3, 4]);
  });
  for (const text of [
    'הבוחן בשיעור 7 מחר בוטל',
    'המבחן בשיעור 7 בוטל, השיעור מתקיים כרגיל',
    'שיעורי הבית לשיעור 3 בוטלו',
    'ההגשה בשיעור 5 בוטלה',
    'שיעור 7 מחר בוטל? ממש לא',
    'ביטול הביטול של שיעור 7',
    'מחר מסיימים ב-12? לא!',
    'שיעור 7 לא בוטל',
    'היום אני משתחרר ב-12',
    'היום סיום ב-12',
    'החוג מבוטל מחר, מסיימים ב-12',
    'מסיימים ב-12:00 את הטיול',
    'שיעורים 1 עד 4, 7 בוטל',
    'מסיימים היום ב-12 או ב-13',
    'היום מסיימים ב-12, מחר מסיימים ב-13',
  ]) {
    test(text, () => {
      assert.equal(readClearCancellation(text), null);
      assert.deepEqual(both(text), [[], []]);
    });
  }
  test('עובדות ישנות בלי עובדת ודאות לא מבטלות', () => {
    const rows = [['type', 'cancel'], ['date', SUNDAY], ['lesson', '1,2,3'], ['end_time', '12:00']].map(([field, value]) => ({ source_id: SRC, field, value }));
    assert.deepEqual(periods(rows), []);
  });
  test('שאלת שיעורי בית: שעת סיום מהודעה לא ודאית לא משתיקה', () => {
    const slot = slots.find((s) => s.period === 7);
    const sequence = { lessonDate: SUNDAY, subject: slot.subject, startPeriod: 7, endPeriod: 7 };
    assert.equal(decideAbsence({ rows: stored('מסיימים ב-12:00 את הטיול', 'short_day'), sequence, timetable: TIMETABLE }).cancelled, false);
    assert.equal(decideAbsence({ rows: stored('מסיימים היום ב-13:25', 'short_day'), sequence, timetable: TIMETABLE }).cancelled, true);
  });
});

function googleFetch({ status = 204 } = {}) {
  return fakeFetch((url, options) => {
    if (url === TOKEN_ENDPOINT) return jsonResponse({ access_token: ACCESS_TOKEN });
    if (url.startsWith(CALENDAR_LIST_ENDPOINT)) return jsonResponse({ items: [{ id: 'c@x', summary: 'בית ספר', accessRole: 'owner' }] });
    if (options.method !== 'DELETE') return jsonResponse({});
    return status === 204 ? new Response(null, { status }) : jsonResponse({ error: { code: status } }, status);
  });
}
const sqlFor = (rows) => fakeSql((text) => {
  if (text.includes('google_credentials')) return [{ refresh_token_enc: encRefresh() }];
  return text.includes('lesson-cancel') || text.includes('cancel-source') ? rows : [];
});
const calls = (f) => f.calls.filter((c) => ['DELETE', 'PATCH'].includes(c.options.method));
const after = (rows, f, sql = sqlFor(rows)) => afterCancelIntake({ sql, sourceId: SRC, now: NOW, fetchFn: f, config: CONFIG, timetable: TIMETABLE, vacations: [] });

describe('בועה, Google והבדיקה היומית', () => {
  test('לא ודאי: בועה "לא הורדתי שום שיעור, לא בטוח" ובלי שום קריאה ל-Google', async () => {
    const f = googleFetch();
    const sql = sqlFor(stored('שיעור 7 בוטל. שיעורים 1-4 כרגיל', 'cancel'));
    const note = await after(null, f, sql);
    assert.match(note, /^לא הורדתי שום שיעור, לא בטוח/);
    assert.equal(sql.find('cancel-note').length, 1);
    assert.equal(f.calls.length, 0);
  });
  test('ביטול של אירוע קיים (match = מזהה) או הודעה בלי מספר ובלי שעה: בלי בועה', async () => {
    const f = googleFetch();
    assert.equal(await after(stored('הבוחן בשיעור 7 בוטל', 'cancel', { match: '22222222-2222-4222-8222-222222222222' }), f), null);
    assert.equal(await after(stored('החוג מבוטל מחר', 'cancel'), f), null);
    assert.equal(f.calls.length, 0);
  });
  test('הקליטה שומרת את עובדת הוודאות רק לניסוח חד-משמעי, והתצוגות לא קוראות טקסט הודעה', async () => {
    const saved = async (text) => {
      const sql = fakeSql(() => []);
      await processSource({ sql, timetable: TIMETABLE, source: { id: SRC, channel: 'shortcut', raw_content: text, content_hash: 'h', received_at: NOW } });
      const [call] = sql.find('INTO facts');
      return JSON.parse(call.values.find((v) => typeof v === 'string' && v.startsWith('[{"field"')));
    };
    assert.equal((await saved('היום שיעור 7 בוטל, מסיימים ב-13:25')).find((f) => f.field === 'sure_cancel')?.value, '7|13:25');
    assert.equal((await saved('היום אין שיעור 7, במקומו שיעור 5')).some((f) => f.field === 'sure_cancel'), false);
    const sql = sqlFor(stored('שיעור 7 בוטל', 'cancel'));
    await after(null, googleFetch(), sql);
    for (const query of [...sql.find('cancel-source'), ...sql.find('lesson-cancel')]) assert.doesNotMatch(query.text, /raw_content/);
  });
  test('404: לא טוענים שהשיעור ירד', async () => {
    const note = await after(stored('שיעור 7 בוטל', 'cancel'), googleFetch({ status: 404 }));
    assert.doesNotMatch(note, /ירד מהיומן/);
    assert.match(note, /לא מצאתי ביומן Google את שיעור 7/);
    assert.match(note, /13:25/);
  });
  test('הבדיקה היומית לא מחילה עובדות ישנות שאינן ודאיות; ודאיות כן, ועם הודעה כשמשהו באמת ירד', async (t) => {
    captureConsole(t);
    const run = async (rows, f) => {
      const sql = sqlFor(rows);
      const out = await syncLessonCancellations({ sql, now: NOW, fetchFn: f, config: CONFIG, timetable: TIMETABLE, vacations: [], notify: true });
      return { out, sql };
    };
    const quiet = googleFetch();
    assert.equal((await run(stored('שיעור 7 בוטל. שיעורים 1-4 כרגיל', 'cancel'), quiet)).out.days.length, 0);
    assert.equal(quiet.calls.length, 0);
    const clear = await run(stored('שיעור 7 בוטל', 'cancel'), googleFetch());
    assert.equal(clear.sql.find('cancel-note').length, 1);
    const again = await run(stored('שיעור 7 בוטל', 'cancel'), googleFetch({ status: 410 }));
    assert.equal(again.sql.find('cancel-note').length, 0, 'כבר ירד: בלי הודעה חוזרת');
  });
});

describe('"לא, חדש" בשאלת זיהוי', () => {
  const MSG = '33333333-3333-4333-8333-333333333333';
  const payload = {
    options: [{ id: '22222222-2222-4222-8222-222222222222', title: 'תגבור', date: SUNDAY, time: '15:00', domain: 'school', sourceId: SRC, target: { cancel: true } }],
    type: 'cancel', facts: [{ field: 'date', value: SUNDAY }, { field: 'lesson', value: '7' }], certainty: 'probable', understanding: null,
  };
  test('ביטול שיעור אחרי "לא, חדש" מפעיל את עדכון Google והבועה', async () => {
    const source = { source_id: SRC, channel: 'app', raw_content: 'היום אין שיעור 7', content_hash: 'h', received_at: NOW.toISOString() };
    const sql = fakeSql((text) => {
      if (text.includes("m.entity_type = 'event_match'") && text.includes('JOIN sources s')) return [{ id: MSG, awaiting_reply: true, ...source, pending: JSON.stringify(payload) }];
      if (text.includes('WITH closed AS') && text.includes("'event_match'")) return [{ closed: 1, answer_source_id: null }];
      if (text.includes('AS unread')) return [{ pending: 0, unread: 0 }];
      return [];
    });
    const seen = [];
    const res = await chatHandle(
      jsonRequest({ action: 'answer', message_id: MSG, answer: 'לא, חדש' }, { headers: { 'x-intake-secret': FAKE_SECRET }, url: 'https://x.test/api/chat' }),
      {
        sql, secret: FAKE_SECRET, timetable: TIMETABLE, now: () => NOW, googleDay: undefined, sendQueue: async () => {},
        sourceSync: async () => ({ ok: true }), cancelSource: async ({ sourceId }) => { seen.push(sourceId); return null; },
      },
    );
    assert.equal(res.status, 200);
    assert.deepEqual(seen, [SRC]);
  });
});

describe('סימנים לא מוכרים: לא בטוח', () => {
  for (const text of [
    'היום שיעור 7 בוטל❓',
    'היום שיעור 7 בוטל ❔',
    'היום שיעור 7 בוטל⁉️',
    'היום שיעור 7 בוטל？',
    'היום שיעור 7 בוטל‽',
    '~היום שיעור 7 בוטל~',
    '~היום מסיימים ב-13:25~',
    'היום מסיימים ב-13:25❓',
    'היום שיעור 7 בוטל 🙃',
  ]) {
    test(text, () => assert.equal(readClearCancellation(text), null));
  }
});

describe('פיסוק רגיל, הדגשה של וואטסאפ וחתימה לא חוסמים', () => {
  for (const text of [
    '*היום שעה שביעית מבוטלת*',
    '📢 שימו לב‼️ היום שיעור 7 בוטל',
    'היום שעה שביעית מבוטלת.\nמסיימים ב-13:25.\nיום טוב',
    'היום שיעור 7 בוטל, המשך יום נעים',
    'היום שיעור 7 בוטל. תודה, בברכה',
  ]) {
    test(text, () => assert.deepEqual(readClearCancellation(text)?.periods, [7]));
  }
});
