// "מסיימים ב-1:25" (30.11.2026): הודעת בית ספר שאומרת מתי היום נגמר מורידה את השיעורים שמתחילים מאז, גם כשהסוג short_day.
// מערכת השעות מהקובץ האמיתי, בלי מסד ובלי רשת (ה-SQL וה-Google לא נוסו אמיתיים). כל הנתונים מומצאים.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTimetableMarkdown } from '../lib/timetable.js';
import { cancelledPeriods } from '../lib/lesson-cancel.js';
import { afterCancelIntake } from '../lib/lesson-cancel-google.js';
import { extractFacts } from '../lib/intake-facts.js';
import { processSource } from '../lib/intake-process.js';
import { decideAbsence } from '../lib/homework-absence.js';
import { sureCancelFact } from '../lib/lesson-cancel-clear.js';
import { schoolSummary } from '../lib/brief-view.js';
import { TOKEN_ENDPOINT, CALENDAR_LIST_ENDPOINT } from '../lib/google.js';
import { CONFIG, ACCESS_TOKEN, encRefresh } from './google-fixtures.js';
import { fakeFetch, fakeSql, jsonResponse } from './helpers.js';

const TIMETABLE = parseTimetableMarkdown(readFileSync(new URL('../data/school-timetable-taf-shin-pe-zayin.md', import.meta.url), 'utf8'));
const SUNDAY = '2026-11-29';
const NOW = new Date('2026-11-29T05:00:00.000Z');
const SRC = '11111111-1111-4111-8111-111111111111';
const slots = TIMETABLE.slots.filter((s) => s.weekday === 1);
const SENTENCES = ['בוטלה שעה שביעית, מסיימים ב-1:25', 'שיעור 7 בוטל, מסיימים ב-13:25'];
const TYPES = ['short_day', 'cancel'];

const source = (fields) => Object.entries(fields).map(([field, value]) => ({ source_id: SRC, field, value }));
const periods = (rows, date = SUNDAY) => [...cancelledPeriods(rows, date, slots)].sort((a, b) => a - b);
const extract = (text, type) => extractFacts({ text, receivedAt: NOW, channel: 'shortcut', timetable: TIMETABLE, forcedType: type });
const valuesOf = (result) => Object.fromEntries(result.facts.map((f) => [f.field, f.value]));
const sure = (type, text) => { const fact = sureCancelFact(type, text); return fact ? { [fact.field]: fact.value } : {}; };
const rowsFrom = (result, extra = {}, text = '') => source({ type: result.type, ...valuesOf(result), ...sure(result.type, text), ...extra });

describe('חילוץ: שעת הסיום ומספר השיעור נשמרים', () => {
  for (const text of SENTENCES) {
    for (const type of TYPES) {
      test(`${type}: ${text}`, () => {
        const result = extract(text, type);
        const facts = valuesOf(result);
        assert.equal(facts.end_time, '13:25');
        assert.equal(facts.lesson, '7');
        assert.equal(facts.date, undefined, 'בלי מילת יום אין תאריך: לא ממציאים');
        assert.deepEqual(periods(rowsFrom(result, {}, text)), [], 'בלי תאריך לא מבטלים');
        assert.deepEqual(periods(rowsFrom(result, { date: SUNDAY }, text)), [7]);
      });
      test(`${type}: היום, ${text}`, () => {
        assert.deepEqual(periods(rowsFrom(extract(`היום ${text}`, type), {}, `היום ${text}`)), [7]);
      });
    }
  }
  test('ניסוחים נוספים של שעת הסיום', () => {
    for (const [text, expected] of [['מסיימים 13:25', '13:25'], ['היום סיום בשעה 13:25', '13:25'], ['משתחררים ב-1', '13:00'], ['מסיימים כבר ב-12', '12:00']]) {
      assert.equal(valuesOf(extract(text, 'short_day')).end_time, expected, text);
    }
  });
  test('שלילה, שתי שעות שונות, או שעה שאינה של סיום: אין end_time', () => {
    for (const text of ['לא מסיימים ב-13:25', 'מסיימים ב-12 או מסיימים ב-13', 'יום מקוצר, מתחילים ב-10:00', 'מסיימים ב-3 בנובמבר']) {
      assert.equal(valuesOf(extract(text, 'short_day')).end_time, undefined, text);
    }
  });
  test('short_day בלי מילת ביטול: מספרי שיעור אינם ביטול', () => {
    assert.equal(valuesOf(extract('יום מקוצר היום, לומדים שיעורים 1-4', 'short_day')).lesson, undefined);
  });
  test('early_leave לא מקבל end_time ולא מבטל', () => {
    assert.equal(valuesOf(extract('אני יוצא מבית הספר ב-13:25', 'early_leave')).end_time, undefined);
    assert.deepEqual(periods(source({ type: 'early_leave', date: SUNDAY, time: '12:00', end_time: '12:00', lesson: '7' })), []);
  });
});

describe('אילו שיעורים בוטלו לפי שעת הסיום', () => {
  for (const type of TYPES) {
    const rows = ({ end_time: end, ...extra }) => source({ type, date: SUNDAY, end_time: end, ...sure(type, `מסיימים ב-${end}`), ...extra });
    test(`${type}: שעת סיום בלבד מבטלת את מה שמתחיל מאז`, () => {
      assert.deepEqual(periods(rows({ end_time: '13:25' })), [7]);
      const from = slots.filter((s) => s.startsAt >= '12:00').map((s) => s.period).sort((a, b) => a - b);
      assert.deepEqual(periods(rows({ end_time: '12:00' })), from);
    });
    test(`${type}: שעה מחוץ לשיעורי היום, תאריך אחר, confirm=no: כלום`, () => {
      for (const end of ['07:00', '08:15', '18:00', 'unknown']) assert.deepEqual(periods(rows({ end_time: end })), [], end);
      assert.deepEqual(periods(rows({ end_time: '13:25' }), '2026-12-06'), []);
      assert.deepEqual(periods(rows({ end_time: '13:25', confirm: 'no' })), []);
    });
  }
  test('short_day עם מספר שיעור בלבד', () => {
    assert.deepEqual(periods(source({ type: 'short_day', date: SUNDAY, lesson: '7', sure_cancel: '7|' })), [7]);
  });
  test('short_day שמור עם תאריך בלבד: כלום', () => {
    assert.deepEqual(periods(source({ type: 'short_day', date: SUNDAY })), []);
  });
  test('שאלת שיעורי בית: רצף שירד לפי שעת הסיום מושתק', () => {
    const slot = slots.find((s) => s.period === 7);
    const sequence = { lessonDate: SUNDAY, subject: slot.subject, startPeriod: 7, endPeriod: 7 };
    const rows = source({ type: 'short_day', date: SUNDAY, end_time: '13:25', sure_cancel: '|13:25' });
    assert.equal(decideAbsence({ rows, sequence, timetable: TIMETABLE }).cancelled, true);
  });
});

describe('מהקליטה עד Google', () => {
  const run = async (text) => {
    const sql = fakeSql(() => []);
    const result = await processSource({ sql, timetable: TIMETABLE, source: { id: SRC, channel: 'shortcut', raw_content: text, content_hash: 'h', received_at: NOW } });
    const [call] = sql.find('INTO facts');
    const saved = JSON.parse(call.values.find((v) => typeof v === 'string' && v.startsWith('[{"field"')));
    return { result, rows: saved.map(({ field, value }) => ({ source_id: SRC, field, value })) };
  };
  for (const text of SENTENCES) {
    test(`היום, ${text}: short_day, מסומן cancel, והיום נגמר ב-13:25`, async () => {
      const { result, rows } = await run(`היום ${text}`);
      assert.equal(rows.find((r) => r.field === 'type').value, 'short_day');
      assert.equal(result.cancel, true);
      assert.equal(schoolSummary(SUNDAY, TIMETABLE, [], rows).endsAt, '13:25');
    });
    test(`${text}: בלי תאריך לא יורד כלום`, async () => {
      const { rows } = await run(text);
      assert.equal(rows.some((r) => r.field === 'date'), false);
      assert.equal(schoolSummary(SUNDAY, TIMETABLE, [], rows).lessons, slots.length);
    });
  }
  test('short_day אחרי קליטה: Google והבועה', async () => {
    const rows = source({ type: 'short_day', date: SUNDAY, end_time: '13:25', sure_cancel: '|13:25' });
    const sql = fakeSql((text) => {
      if (text.includes('google_credentials')) return [{ refresh_token_enc: encRefresh() }];
      return text.includes('lesson-cancel') || text.includes('cancel-source') ? rows : [];
    });
    const fetchFn = fakeFetch((url, options) => {
      if (url === TOKEN_ENDPOINT) return jsonResponse({ access_token: ACCESS_TOKEN });
      if (url.startsWith(CALENDAR_LIST_ENDPOINT)) return jsonResponse({ items: [{ id: 'c@x', summary: 'בית ספר', accessRole: 'owner' }] });
      return options.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse({});
    });
    const note = await afterCancelIntake({ sql, sourceId: SRC, now: NOW, fetchFn, config: CONFIG, timetable: TIMETABLE, vacations: [] });
    assert.match(note, /^ירד מהיומן: שיעור 7/);
    assert.match(note, /מסיים ב-13:25/);
    assert.match(sql.find('lesson-cancel')[0].text, /'short_day'/);
  });
});
