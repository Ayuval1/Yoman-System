// האם הודעת ביטול חד-משמעית מספיק כדי להוריד שיעורים לבד (הכרעת יובל 30.11.2026; "כלל הוודאות" ב-docs/02-rules/03-permissions-rules.md: הקוד קובע ודאות).
// רשימה לבנה, שמרנית: כל ההודעה חייבת להיות מורכבת רק מהביטויים שכאן. מילה אחת לא מוכרת ("הבוחן", "כרגיל", "במקומו", "הטיול", "לא", "אני") או סימן שאלה = לא בטוח, ולא מורידים כלום.
// כל משפט (עד פסיק, נקודה, ! או שורה חדשה) נקרא בשלמותו, כדי שמספר ממשפט אחד לא יתחבר ל"בוטל" ממשפט אחר.
// [הנחה, לא אומת] רשימת הביטויים של Claude ולא נמדדה על הודעות אמיתיות. החמצה = בועת "לא בטוח" (בטוח); הרחבה = להוסיף ביטוי ובדיקה.
// ההכרעה נשמרת בקליטה כעובדה אחת (SURE_FACT), כדי שהתצוגות לא יקראו טקסט של הודעות. מקור בלי העובדה (כולל כל מה שנשמר לפני 30.11) לא מוריד שום שיעור.
// טהור: בלי מסד, בלי רשת, בלי לוג.
import { tokenize, cleanText, fin, unfin } from './intake-text.js';
import { SUBJECT_NAMES } from './intake-dictionary.js';
import { ordinalOf } from './intake-facts.js';

// רשימה לבנה גם לתווים: tokenize זורק סימנים, ולכן סימן שאלה מיוחד או ~בוטל~ (קו חוצה בוואטסאפ = חזרה בה) היו נקראים כוודאיים.
// מותר: עברית, לטינית וספרות (נבדקות כמילים), רווחים, פיסוק רגיל, הדגשה של וואטסאפ ואימוג'י של "שימו לב".
const UNKNOWN_SIGN = /[^א-תA-Za-z0-9\s.,;:!()\-–—־/"'״׳’*_❗‼⚠📢📣📌🔔\u{FE0F}]/u;
const words = (text) => tokenize(text).tokens.map((token) => token.w);
// ביטוי רגולרי על המילים המנורמלות, מופרדות ברווח, שנתפס רק בתחילת מה שנשאר ועד סוף מילה.
const at = (source) => new RegExp(`^(?:${fin(source)})(?= |$)`);

const WEEKDAY = '(?:ראשון|שני|שלישי|רביעי|חמישי|שישי)';
const DAY = `(?:היום|מחר|ביום ${WEEKDAY}|ב \\d{1,2}[./]\\d{1,2}(?:[./]\\d{2,4})?)`;
const ORDINAL = 'ה?(?:ראשון|ראשונה|שני|שניה|שנייה|שלישי|שלישית|רביעי|רביעית|חמישי|חמישית|שישי|שישית|שביעי|שביעית|שמיני|שמינית|תשיעי|תשיעית)';
const SUBJECT = SUBJECT_NAMES.map((name) => words(name).join(' ')).sort((a, b) => b.length - a.length).join('|');
// "שיעור 7", "בשעה השביעית" אינו כאן (קידומת ב' = "בשיעור 7" של משהו אחר). "שיעורים 5 עד 7", "שעות 6 ו 7", ועוד מקצוע אופציונלי.
const HEAD = 'ו?ה?(?:שיעור|שעה|שיעורים|שעות)(?: מספר)?';
const ITEM = `(?:[1-9]|${ORDINAL})`;
const LESSONS = `${HEAD} ${ITEM}(?: (?:(?:ו |עד )?[1-9]|ו${ORDINAL}))*(?: ב?(?:${SUBJECT}))?`;
const AFTER = 'ו?(?:בוטל|בוטלה|בוטלו|מבוטל|מבוטלת|מבוטלים|מבוטלות)';
const BEFORE = 'ו?(?:אין|בוטל|בוטלה|בוטלו|מבוטל|מבוטלת|ביטלו(?: את)?)';

const CANCEL_CLAUSES = [
  at(`(?:${DAY} )?(?<lessons>${LESSONS})(?: ${DAY})? ${AFTER}(?: ${DAY})?`),
  at(`(?:${DAY} )?${BEFORE}(?: ${DAY})? (?<lessons>${LESSONS})(?: ${DAY})?`),
];
// "מסיימים (היום / מחר) ב-13:25". רק "מסיימים": "סיום", "אני משתחרר" ו"מסיים" אינם כאן. השעה חייבת "ב", "שעה" או דקות.
const END_CLAUSE = at(`(?:(?:ו|ולכן|אז|ואז) )?(?:אנחנו )?ו?מסיימים(?: ${DAY})?(?: את הלימודים)?(?: ${DAY})?(?: כבר)?(?: ב(?: ?ה?שעה)?| ב?שעה| (?=\\d{1,2}:)) ?(?<hour>\\d{1,2}(?::\\d{2})?)`);
const FILLER = at(`שימו לב|עדכון|שלום|לכולם|תלמידים|תודה|בוקר טוב|יום טוב|המשך יום (?:טוב|נעים)|בברכה|אז|לכן|ולכן|יום (?:לימודים )?מקוצר|${DAY}`);
const DAY_MENTION = new RegExp(`(?:^| )(${fin(DAY)})(?= |$)`, 'g');

// "ב-1:25" בבית ספר = 13:25 (כמו findSchoolEndTime). null לשעה לא תקינה.
function clock(raw) {
  const [h, m = '00'] = raw.split(':');
  const hour = Number(h);
  if (hour > 23 || Number(m) > 59) return null;
  return `${String(hour >= 1 && hour <= 6 ? hour + 12 : hour).padStart(2, '0')}:${m}`;
}

// "שעה 6 עד 7" / "שיעורים 6 ו 7" -> [6, 7].
function periodsIn(phrase) {
  const out = [];
  let range = false;
  for (const word of phrase.split(' ').slice(1)) {
    const n = /^[1-9]$/.test(word) ? Number(word) : ordinalOf(word);
    if (word === 'עד') range = true;
    if (n === null) continue;
    if (range) for (let k = out.at(-1) + 1; k < n; k += 1) out.push(k);
    out.push(n);
    range = false;
  }
  return out;
}

// המשפטים של ההודעה, כל אחד כמחרוזת מילים מנורמלות. מקף בין שני מספרים = "עד". כל פסיק הוא סוף משפט ("שיעורים 1-4, 7 בוטל" אינו חד-משמעי).
function segments(text) {
  const prepared = String(text).replace(/(\d)\s*[-–־]\s*(?=\d)/g, '$1 עד ');
  return prepared.split(/(?<!\d)\.|\.(?!\d)|[,;!\n]/).map((part) => words(part).join(' ')).filter(Boolean);
}

// { periods: [מספרי שיעור שנאמרו], endTime: 'HH:MM' או null }, או null כשההודעה אינה חד-משמעית.
export function readClearCancellation(text) {
  if (typeof text !== 'string' || text.length > 200 || UNKNOWN_SIGN.test(cleanText(text))) return null;
  const periods = new Set();
  const ends = new Set();
  const days = new Set();
  for (const segment of segments(text)) {
    for (const match of segment.matchAll(DAY_MENTION)) days.add(match[1]);
    let rest = segment;
    while (rest !== '') {
      let found = null;
      for (const pattern of [...CANCEL_CLAUSES, END_CLAUSE, FILLER]) {
        found = pattern.exec(rest);
        if (!found) continue;
        if (found.groups?.lessons) for (const n of periodsIn(found.groups.lessons)) periods.add(n);
        if (found.groups?.hour) ends.add(clock(found.groups.hour));
        break;
      }
      if (!found) return null;
      rest = rest.slice(found[0].length).trimStart();
    }
  }
  if (days.size > 1 || ends.size > 1 || ends.has(null) || (periods.size === 0 && ends.size === 0)) return null;
  return { periods: [...periods].sort((a, b) => a - b), endTime: [...ends][0] ?? null };
}

// --- החזרת שיעור שבוטל ---
// אותה שיטה ואותה שמרנות: כל ההודעה היא בקשת החזרה אחת (ועוד יום, "בבקשה" / "תודה"). שאלה, "לא", או כל מילה אחרת = null, וההודעה ממשיכה במסלול הרגיל.
// [הנחה, לא אומת] רשימת הניסוחים של Claude ולא נמדדה על הודעות אמיתיות.
const RESTORE_SUBJECT = new RegExp(`(?:^| )ב?(${SUBJECT})(?= |$)`);
const COMES_BACK = '(?:כן |בכל זאת )(?:מתקיים|מתקיימת|מתקיימים|יתקיים|תתקיים|יתקיימו)';
const RESTORE_CLAUSES = [
  at(`(?:${DAY} )?(?:להחזיר|תחזיר|תחזירי|החזר)(?: לי)?(?: ${DAY})?(?: את)? (?<lessons>${LESSONS})(?: ${DAY})?`),
  at(`(?:${DAY} )?(?<lessons>${LESSONS})(?: ${DAY})? (?:${COMES_BACK}|חזר|חזרה|חזרו)(?: ${DAY})?`),
  at(`(?:${DAY} )?(?:כן|בכל זאת) יש(?: ${DAY})? (?<lessons>${LESSONS})(?: ${DAY})?`),
];
const RESTORE_FILLER = at(`בבקשה|תודה|${DAY}`);

// { periods, day: ביטוי היום המנורמל או null, subjects: [מקצוע אם נאמר] }, או null.
export function readRestoreRequest(text) {
  if (typeof text !== 'string' || text.length > 100 || UNKNOWN_SIGN.test(cleanText(text))) return null;
  const periods = new Set();
  const days = new Set();
  const subjects = [];
  let clauses = 0;
  for (const segment of segments(text)) {
    for (const match of segment.matchAll(DAY_MENTION)) days.add(match[1]);
    let rest = segment;
    while (rest !== '') {
      const clause = RESTORE_CLAUSES.map((pattern) => pattern.exec(rest)).find(Boolean);
      const found = clause ?? RESTORE_FILLER.exec(rest);
      if (!found) return null;
      if (clause) {
        clauses += 1;
        for (const n of periodsIn(clause.groups.lessons)) periods.add(n);
        const subject = RESTORE_SUBJECT.exec(clause.groups.lessons)?.[1];
        if (subject) subjects.push(SUBJECT_NAMES.find((name) => words(name).join(' ') === subject));
      }
      rest = rest.slice(found[0].length).trimStart();
    }
  }
  if (clauses !== 1 || days.size > 1 || periods.size === 0) return null;
  return { periods: [...periods].sort((a, b) => a - b), day: [...days][0]?.split(' ').map(unfin).join(' ') ?? null, subjects };
}

// העובדה שנשמרת: value = "<מספרי שיעור מופרדים בפסיק>|<שעת סיום או ריק>". null כשההודעה אינה חד-משמעית.
export const SURE_FACT = 'sure_cancel';
export function sureCancelFact(type, text) {
  if (type !== 'cancel' && type !== 'short_day') return null;
  const clear = readClearCancellation(text);
  return clear ? { field: SURE_FACT, value: `${clear.periods.join(',')}|${clear.endTime ?? ''}`, origin: 'read' } : null;
}
export function parseSureValue(value) {
  const found = /^([1-9](?:,[1-9])*)?\|((?:[01]\d|2[0-3]):[0-5]\d)?$/.exec(String(value ?? ''));
  return found ? { periods: found[1] ? found[1].split(',').map(Number) : [], endTime: found[2] ?? null } : null;
}
