/**
 * The dated closure sentences in the trails' own text ("As of December 2026 the
 * hut is closed …"), and when each falls due for a recheck. Nothing removes
 * them on its own, so `scripts/check-closures.ts` lists them by age.
 *
 * Pure, and imports nothing: it runs on Node's type stripping.
 */

const DAY_MS = 86_400_000;
const MONTHS = 'january february march april may june july august september october november december'.split(' ');
const DATE = new RegExp(
  String.raw`(?:(\d{1,2})(?:st|nd|rd|th)?\s*(?:[-–—]|and|to)\s*)?(?:(\d{1,2})(?:st|nd|rd|th)?\s+)?\b(${MONTHS.join('|')}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.?\s+(20\d\d)\b`,
  'gi'
);
/** `2026-09` and `2026-09-14`, as the CDT's text writes them. */
const ISO_DATE = /\b(20\d\d)-(0[1-9]|1[0-2])(?:-(\d\d))?\b/g;
const YEAR = /(?<![\d.,])(20\d\d)(?![\d]|[.,]\d)/g;
/** What closes or stops. "Reopened" and "removed" are history, with nothing left to recheck. */
const CLOSURE =
  /\b(clos(?:e[sd]?|ures?|ing)|suspend\w*|reopen(?:s|ing)?|washed out|out of (?:service|action|order)|not (?:operating|available)|leaking|under repair|do not cross|parking (?:is|there is) limited)\b/i;
/** Opening hours ("Wed closed"), which are not a closure. */
const WEEKLY = /\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.? closed\b/gi;
/** Directly before a date: the sentence was true on it. */
const AS_OF = /\b(?:as of|as at|reviewed|checked)\s+(?:on\s+)?$/i;
/** Directly before a date: what the sentence describes may end or change on it. */
const UNTIL =
  /\b(?:until|till|to|through|by|before|reopen(?:s|ing)?(?:\s+(?:on|in|at|between|from))?)\s+(?:at\s+least\s+)?(?:(?:early|mid)[\s-]+|the\s+)?$/i;
/** Directly before a month: nothing is expected until it is nearly or quite over. */
const LATE = /\b(?:later?(?:\s+in)?|(?:the\s+)?end\s+of)[\s-]+$/i;

export interface NamedDate {
  /** The first day the text can mean, as a UTC time: the 1st of a bare month, the start of a range. */
  from: number;
  /** The last day it can mean. */
  to: number;
  precision: 'day' | 'month' | 'year';
  role: 'asOf' | 'until' | 'other';
  /** "Until later in", "late" or "the end of" it. */
  late: boolean;
}

/** Every date a sentence names. */
export function namedDates(sentence: string): NamedDate[] {
  const out: NamedDate[] = [];
  const role = (index: number): Pick<NamedDate, 'role' | 'late'> => {
    const before = sentence.slice(0, index);
    const early = before.replace(LATE, '');
    return { role: AS_OF.test(before) ? 'asOf' : UNTIL.test(early) ? 'until' : 'other', late: early !== before };
  };
  const rest = sentence.replace(DATE, (match, first, day, month: string, year, index: number) => {
    const m = MONTHS.findIndex(name => name.startsWith(month.toLowerCase().slice(0, 3)));
    const end = Number(day ?? first) || 0;
    const start = Number(first ?? day) || 0;
    out.push({
      from: Date.UTC(Number(year), m, start || 1),
      to: end ? Date.UTC(Number(year), m, end) : Date.UTC(Number(year), m + 1, 0),
      precision: end ? 'day' : 'month',
      ...role(index),
    });
    return ' '.repeat(match.length);
  });
  const years = rest.replace(ISO_DATE, (match, year, month, day, index: number) => {
    const [y, m, d] = [Number(year), Number(month) - 1, Number(day ?? 0)];
    const precision = d ? 'day' : 'month';
    out.push({
      from: Date.UTC(y, m, d || 1),
      to: d ? Date.UTC(y, m, d) : Date.UTC(y, m + 1, 0),
      precision,
      ...role(index),
    });
    return ' '.repeat(match.length);
  });
  for (const m of years.matchAll(YEAR)) {
    const year = Number(m[1]);
    out.push({ from: Date.UTC(year, 0, 1), to: Date.UTC(year, 11, 31), precision: 'year', ...role(m.index) });
  }
  return out;
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=["'‘“(]?\p{Lu})|\n+/u)
    .map(s => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

export interface DatedSentence {
  trailId: string;
  /** The waypoint's name, or "Trail description". */
  where: string;
  text: string;
  /** The day the age counts from: the "as of" date, else the latest date it names that has passed. */
  checked: string | null;
  ageDays: number | null;
  /** The latest day it fell due by a date it names, e.g. "closed until 31 December 2026". */
  passed: string | null;
  /** The month it names whose end made it due on `passed`, as `2027-01`. */
  monthOver: string | null;
  /** The next day it falls due by a date it names. */
  next: string | null;
  overdue: 'named date' | 'age' | null;
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * A sentence's dates read against today, or null when it is not a dated
 * closure or an "as of" status. A bare month counts from its 1st, so an
 * overdue sentence is flagged early rather than late; a bare year counts from
 * its last day. "Until" a month falls due on its 1st and again once it is
 * over; "until later in", "late" or "the end of" it, only once it is over. A date more than two calendar years back, with no "as of", is
 * history ("first closed in 2013"). `placeChecked` is the date of the
 * waypoint's own "Checked 2026-09." line, which covers its other sentences.
 */
export function datedSentence(
  sentence: string,
  today: number,
  reviewDays: number,
  placeChecked?: NamedDate
): Omit<DatedSentence, 'trailId' | 'where' | 'text'> | null {
  const oldest = Date.UTC(new Date(today).getUTCFullYear() - 2, 0, 1);
  const dates = namedDates(sentence).filter(d => d.role === 'asOf' || d.from >= oldest);
  if (dates.length === 0) return null;
  const closure = CLOSURE.test(sentence.replace(WEEKLY, ''));
  if (!closure && !/\bas (?:of|at)\s/i.test(sentence)) return null;
  const asOf = dates.filter(d => d.role === 'asOf');
  if (!closure && asOf.length === 0) return null;
  if (asOf.length === 0 && placeChecked) asOf.push(placeChecked);

  const start = (d: NamedDate) => (d.precision === 'year' ? d.to : d.from);
  const past = (asOf.length > 0 ? asOf : dates.filter(d => d.role === 'other')).filter(d => d.from <= today);
  const checked = past.length > 0 ? Math.min(today, Math.max(...past.map(start))) : null;
  // Days the text looks ahead to: later than the day it was true on, or an
  // "until" no earlier than it ("As of December 2026 closed until December 2026").
  const ahead = dates
    .filter(d => d.role !== 'asOf' && !(d.late && d.role === 'until' && d.precision === 'month'))
    .filter(d =>
      d.role === 'until'
        ? checked === null || start(d) >= checked
        : d.precision !== 'year' && start(d) > (checked ?? today)
    )
    .map(start);
  // The day after each "until" month, unless the text was checked on its last day or later.
  const over = dates
    .filter(d => d.role === 'until' && d.precision === 'month' && (checked === null || checked < d.to))
    .map(d => d.to + DAY_MS);
  const days = [...ahead, ...over].sort((a, b) => a - b);
  const passed = days.filter(t => t <= today).pop() ?? null;
  const next = days.find(t => t > today) ?? null;
  const ageDays = checked === null ? null : Math.floor((today - checked) / DAY_MS);
  return {
    checked: checked === null ? null : isoDay(checked),
    ageDays,
    passed: passed === null ? null : isoDay(passed),
    monthOver: passed !== null && over.includes(passed) ? isoDay(passed - DAY_MS).slice(0, 7) : null,
    next: next === null ? null : isoDay(next),
    overdue: passed !== null ? 'named date' : ageDays !== null && ageDays > reviewDays ? 'age' : null,
  };
}

/** The parts of a built trail (`mobile/assets/trails/<id>.json`) that carry prose. */
export interface TrailText {
  config: { id: string; description?: string };
  waypoints: { name: string; description?: string }[];
  offTrailWaypoints?: { name: string; description?: string }[];
  alternates?: { name: string; waypoints?: { name: string; description?: string }[] }[];
  sideTrips?: { name: string; waypoints?: { name: string; description?: string }[] }[];
}

/** Every dated closure sentence of a trail, each text once per place. */
export function trailSentences(trail: TrailText, today: number, reviewDays: number): DatedSentence[] {
  const places = [
    { name: 'Trail description', description: trail.config.description },
    ...trail.waypoints,
    ...(trail.offTrailWaypoints ?? []),
    ...[...(trail.alternates ?? []), ...(trail.sideTrips ?? [])].flatMap(v => v.waypoints ?? []),
  ];
  const seen = new Set<string>();
  const out: DatedSentence[] = [];
  for (const place of places) {
    const sentences = splitSentences(place.description ?? '');
    const stamp = sentences.find(s => /^Checked [^.]{1,20}\.?$/i.test(s));
    const placeChecked = stamp ? namedDates(stamp)[0] : undefined;
    for (const text of sentences) {
      const dated = datedSentence(text, today, reviewDays, placeChecked);
      const key = `${place.name}\n${text}`;
      if (!dated || seen.has(key)) continue;
      seen.add(key);
      out.push({ trailId: trail.config.id, where: place.name, text, ...dated });
    }
  }
  return out;
}
