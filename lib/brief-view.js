// תוכן הודעת הבוקר (שלב B-1, docs/08-chapter8/68-chapter8-brief-prd.md: D1-D5, D8, D15, D16, D17 ותבנית ההודעה בסעיף 6). פונקציה טהורה: בלי מסד, בלי רשת, בלי שעון (התאריך מגיע מבחוץ).
// הטקסט, ליום לימודים:
//   בריף · יום שני 26.10
//   08:15–15:45 · 9 שיעורים
//   היום: מבחן במתמטיקה ב-10:05
//   משימות פתוחות (3):
//   · שיעורי בית · אנגלית — עד חמישי 29.10
//   · שיעורי בית · היסטוריה — באיחור (היה עד ראשון 25.10)
//   · דף תרגילים — בלי תאריך
//   שאלות שממתינות: שיעורי בית בפיזיקה · ועוד שאלה אחת
//   לפי מערכת השעות, שינויים שנקלטו היום לא מוצגים.
// פרטיות (D17): שאלת שיעורי בית בשם המקצוע בלבד; כל שאלה אחרת רק כמספר, בלי טקסט הודעה. אין שמות מורים או טלפונים (לא נקראים כאן בכלל).
// מערכת שעות חסרה (null): בלי שורת בית ספר, ובלי נוסח "יום פנוי" (אי אפשר לטעון שאין בית ספר).
import { sha256Hex, subjectLabel } from './timetable.js';
import { localParts } from './schedule-time.js';
import { WEEKDAY_NAMES, formatDayMonth, localDateIso, weekdayOf } from './intake-dates.js';
import { examsToday } from './exam-line.js';
import { isSchoolDay, VACATIONS } from './school-calendar.js';
import { ALL_CANCELLED_TEXT, dayLessons, struckLine } from './lesson-cancel.js';

export const BRIEF_FOOTER = 'לפי מערכת השעות, שינויים שנקלטו היום לא מוצגים.';
export const FREE_DAY_LINE = 'יום פנוי: אין בית ספר ואין משימות פתוחות';
const TIME_ZONE = 'Asia/Jerusalem';
const DASH = '–'; // מקף בין שעות, כמו בתבנית
const LRI = '\u2066'; // בידוד כיווני משמאל לימין: בפסקה עברית (RTL) בלי זה ציר השעות מתהפך חזותית (15:45–08:15)
const PDI = '\u2069'; // סוף הבידוד

const dayLabel = (dateIso) => `${WEEKDAY_NAMES[weekdayOf(dateIso)]} ${formatDayMonth(dateIso)}`;

// שורת בית הספר: { startsAt, endsAt, lessons, text } או null. כל השיעורים נספרים, גם פטורים (D2).
// שיעור שבוטל (cancelRows, lib/lesson-cancel.js) לא נספר ולא קובע שעות. הכול בוטל: allCancelled, בלי שעות.
export function schoolSummary(dateIso, timetable, vacations = VACATIONS, cancelRows = []) {
  if (!isSchoolDay(dateIso, timetable, vacations)) return null;
  const lessons = dayLessons(dateIso, timetable, cancelRows).active;
  if (lessons.length === 0) return { startsAt: null, endsAt: null, lessons: 0, allCancelled: true, text: ALL_CANCELLED_TEXT };
  const periods = new Set(lessons.map((lesson) => lesson.period));
  const startsAt = lessons.map((lesson) => lesson.startsAt).sort()[0];
  const endsAt = lessons.map((lesson) => lesson.endsAt).sort().at(-1);
  const count = periods.size;
  const countText = count === 1 ? 'שיעור אחד' : `${count} שיעורים`;
  return { startsAt, endsAt, lessons: count, text: `${LRI}${startsAt}${DASH}${endsAt}${PDI} · ${countText}` };
}

// משימה -> שורה. due_at (ISO) מומר לתאריך הישראלי; מוקדם מהיום = באיחור (D16, מחושב ולא נשמר); משימה שמועדה היום עוד לא באיחור.
// taskLine, sortedTasks ו-pendingLine מיוצאות מאז C-1 (docs/08-chapter8/90 E4, E11): הסגירה של 21:00 (lib/closing-view.js) משתמשת בהן כמו שהן, בלי העתקה.
export function taskLine(task, todayIso) {
  const title = typeof task.title === 'string' && task.title.trim() !== '' ? task.title.trim() : 'משימה';
  const dueMs = task.due_at ? Date.parse(task.due_at) : NaN;
  if (Number.isNaN(dueMs)) return `· ${title} — בלי תאריך`;
  const dueIso = localDateIso(new Date(dueMs), TIME_ZONE);
  return dueIso < todayIso ? `· ${title} — באיחור (היה עד ${dayLabel(dueIso)})` : `· ${title} — עד ${dayLabel(dueIso)}`;
}

// סדר: due_at עולה (הקרוב ראשון), בלי תאריך בסוף; שוויון נשאר בסדר הקלט (המיון יציב).
export function sortedTasks(tasks) {
  const key = (task) => { const ms = task.due_at ? Date.parse(task.due_at) : NaN; return Number.isNaN(ms) ? Infinity : ms; };
  return [...tasks].sort((a, b) => { const ka = key(a); const kb = key(b); return ka === kb ? 0 : ka < kb ? -1 : 1; });
}

// "שאלות שממתינות": שאלת שיעורי בית בשם המקצוע, כל אחת בשמה; כל השאר רק כמספר. null כשאין שאלות.
export function pendingLine(pending) {
  const list = Array.isArray(pending) ? pending : [];
  const homework = list.filter((item) => item?.kind === 'homework' && typeof item.subject === 'string' && item.subject.trim() !== '');
  const others = list.length - homework.length;
  if (list.length === 0) return null;
  const parts = homework.map((item) => `שיעורי בית ב${subjectLabel(item.subject.trim())}`);
  if (others > 0) {
    const base = others === 1 ? 'שאלה אחת' : `${others} שאלות`;
    parts.push(homework.length > 0 ? `ועוד ${base}` : base);
  }
  return `שאלות שממתינות: ${parts.join(' · ')}`;
}

// מרכיב את הודעת הבוקר. dateIso: תאריך המשבצת (YYYY-MM-DD). tasks: מ-loadOpenTasks. pending: מ-loadPending. timetable: { slots } או null.
// partial=true: חלק מהנתונים (משימות או שאלות) לא נטענו; אסור להציג "יום פנוי", כי אי אפשר לטעון שאין משימות או שאלות.
// מחזיר { text, school (מ-schoolSummary או null), schoolDay, tasks (מספר), exams (מערך של examsToday) }, כדי ש-B-2 ישתמש באותם מספרים בהתראה.
// answers (B-3ב): Map תאריך -> 'פיזיקה' | 'כימיה' מ-loadExamAnswers; מבחן "מדעים" שיש לו תשובה מוצג בשם המקצוע (ובשעה). שאלת exam ממתינה נספרת כמספר, כמו כל שאלה שאינה שיעורי בית (D17).
export function composeBrief({ dateIso, timetable = null, tasks = [], pending = [], vacations = VACATIONS, exams, partial = false, answers, listening = null, away = null, fitness = null, cancelRows = [] } = {}) {
  const taskList = sortedTasks(Array.isArray(tasks) ? tasks : []);
  const school = schoolSummary(dateIso, timetable, vacations, cancelRows);
  const examList = examsToday(dateIso, { timetable, ...(exams ? { exams } : {}), ...(answers ? { answers } : {}) });
  const questions = pendingLine(pending);

  const lines = [`בריף · יום ${dayLabel(dateIso)}`];
  if (school) {
    lines.push(school.text);
    for (const lesson of dayLessons(dateIso, timetable, cancelRows).cancelled) lines.push(struckLine(`שיעור ${lesson.period} · ${subjectLabel(lesson.subject)}`));
  } else if (!partial && timetable && taskList.length === 0 && !questions && examList.length === 0) lines.push(FREE_DAY_LINE);
  for (const exam of examList) lines.push(`היום: ${exam.text}`);
  if (typeof away === 'string' && away.trim() !== '') lines.push(`היום: ${away.trim()}`); // אירוע של כמה ימים (חופשה, טיול; lib/away.js awayOn)
  if (taskList.length > 0) {
    lines.push(`משימות פתוחות (${taskList.length}):`);
    for (const task of taskList) lines.push(taskLine(task, dateIso));
  }
  if (questions) lines.push(questions);
  if (typeof listening === 'string' && listening !== '') lines.push(listening); // בלוק 9: "להאזנה היום"
  if (typeof fitness === 'string' && fitness !== '') lines.push(fitness); // לוז 4fitness לא הגיע (lib/fitness-reminder.js), ראשון ושני
  lines.push(BRIEF_FOOTER);
  return { text: lines.join('\n'), school, schoolDay: school !== null, tasks: taskList.length, exams: examList };
}

export const BRIEF_PUSH_WAITING = 'הבריף של היום מחכה';

// נוסח התראת הבוקר (B-2, 68 D6; ההכרעה של יובל ב-B-2: ההתראה נשלחת כל יום, גם בשבת ובחופשה). פונקציה טהורה, מספרים ותוויות בלבד:
// אף פעם לא כותרת משימה, טקסט הודעה, שם מורה או טלפון. brief = התוצאה של composeBrief (אותם נתונים כמו ההודעה). timetable: { slots } או null.
// partial=true: המשימות לא נטענו, ולכן אין ספירת משימות ואין טענת "יום פנוי".
//  - מערכת שעות חסרה: "הבריף של היום מחכה".
//  - יום לימודים: [שורת מבחן · ] שורת בית הספר [· N משימות פתוחות].
//  - יום בלי בית ספר: [שורת מבחן · ] "יום פנוי · N משימות פתוחות"; בלי משימות ובלי מבחן: נוסח "יום פנוי" של D8.
// הנחה, לא אומת: מערכת שעות חסרה גוברת גם על מבחן להיום (בלי מערכת שעות אין שעה ואין ידיעה אם זה יום לימודים).
export function briefPushText({ brief, timetable = null, partial = false } = {}) {
  if (!timetable || !brief) return BRIEF_PUSH_WAITING;
  const taskCount = partial ? 0 : brief.tasks;
  const taskText = taskCount === 1 ? 'משימה אחת פתוחה' : taskCount > 1 ? `${taskCount} משימות פתוחות` : null;
  const examParts = (Array.isArray(brief.exams) ? brief.exams : []).map((exam) => exam.text);
  const parts = [...examParts];
  if (brief.school) {
    parts.push(brief.school.text);
    if (taskText) parts.push(taskText);
  } else if (taskText) {
    parts.push('יום פנוי', taskText);
  } else if (examParts.length === 0) {
    if (partial) return BRIEF_PUSH_WAITING;
    parts.push(FREE_DAY_LINE);
  }
  return parts.join(' · ');
}

// מזהה דטרמיניסטי בפורמט uuid למפתח משבצת (D10 א): sha256 של המפתח, עם ביטי גרסה (5) וווריאנט תקינים. אותו מפתח = אותו מזהה, ולכן ההכנסה ל-messages אידמפוטנטית בלי שינוי סכמה.
export function briefEntityId(slotKey) {
  const hex = sha256Hex(String(slotKey));
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// נתוני כרטיס הבריף החי בראש האפליקציה (docs/08-chapter8/68, הכרעת יובל 21.10.2026: כרטיס בנוסף להודעת הצ'אט). פונקציה טהורה: now מגיע מבחוץ.
// null לפני 07:30 שעון ישראל; מ-07:30 ועד סוף היום הישראלי: { dateIso, title, school (טקסט או null), exams (שורות "היום: ..."), freeDay, text }.
// text הוא בדיוק composeBrief(...).text של התאריך הישראלי של now, עם המשימות והשאלות הנוכחיות, כך שהמסך המלא תמיד טרי. בלי לשכפל את הלוגיקה של composeBrief.
// החישוב לפי Intl באזור Asia/Jerusalem (localParts), ולכן בטוח למעבר שעון (25.10.2026).
export const BRIEF_CARD_FROM_MINUTES = 7 * 60 + 30;
export function briefCardData({ now, timetable = null, tasks = [], pending = [], vacations = VACATIONS, exams, answers, away = null, cancelRows = [] } = {}) {
  const parts = localParts(now instanceof Date ? now : new Date(now), TIME_ZONE); // זורק RangeError על now לא תקין; הקורא עוטף
  if (parts.hour * 60 + parts.minute < BRIEF_CARD_FROM_MINUTES) return null;
  const dateIso = localDateIso(now instanceof Date ? now : new Date(now), TIME_ZONE);
  const brief = composeBrief({ dateIso, timetable, tasks, pending, vacations, ...(exams ? { exams } : {}), ...(answers ? { answers } : {}), away, cancelRows });
  const lines = brief.text.split('\n');
  const school = brief.school?.allCancelled ? null : brief.school; // כל השיעורים בוטלו: בכרטיס זה יום בלי בית ספר
  return {
    dateIso,
    title: lines[0],
    school: school ? school.text : null,
    // שדות מספריים/שעות לכרטיס (הוספה בלבד): נלקחים ישירות מ-brief.school (schoolSummary), בלי לפרסר את מחרוזת school. null כשאין יום לימודים (שבת, חופשה, מערכת שעות חסרה).
    schoolLessons: school ? school.lessons : null,
    schoolStartsAt: school ? school.startsAt : null,
    schoolEndsAt: school ? school.endsAt : null,
    // schoolDay: true = יום לימודים, false = ידוע שאין בית ספר (שבת, חופשה, חג), null = לא ידוע (מערכת שעות חסרה). הכרטיס כותב "יום פנוי" רק על false, כי בלי מערכת שעות אי אפשר לטעון שאין בית ספר (כלל היסוד: בלי מקור לא משלימים). freeDay לבדו לא מספיק: הוא true רק כשאין גם משימות, שאלות ומבחנים.
    schoolDay: timetable ? school !== null : null,
    exams: brief.exams.map((exam) => `היום: ${exam.text}`),
    freeDay: lines.includes(FREE_DAY_LINE),
    text: brief.text,
  };
}
