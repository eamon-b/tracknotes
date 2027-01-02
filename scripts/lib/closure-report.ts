/**
 * The closure check's comparison and its report: what DOC lists now against
 * the committed baseline, the dated sentences due for a recheck, the Markdown
 * for the run summary and the issue, and what to do with the issue.
 *
 * Two rules hold throughout. A source that could not be read is "not checked",
 * with the time it last was, and its earlier findings stay as they were. And
 * nothing here says a place is open: it says what DOC lists.
 *
 * Pure. Runs on Node's type stripping.
 */

import { createHash } from 'crypto';
import type { DatedSentence } from './closure-sentences.ts';
import type { AlertRow, DocAlert } from './closure-sources.ts';

export const SOURCES = {
  tracks: "Track status, DOC's open data",
  huts: "Hut status, DOC's open data",
  campsites: "Campsite status, DOC's open data",
  'track-alerts': "Track alerts, DOC's API",
  'hut-alerts': "Hut alerts, DOC's API",
  'campsite-alerts': "Campsite alerts, DOC's API",
} as const;
export type SourceId = keyof typeof SOURCES;
export const SOURCE_IDS = Object.keys(SOURCES) as SourceId[];
const isAlerts = (id: SourceId) => id.endsWith('-alerts');

/** One watched place, or one alert on one. */
export interface Entry {
  name: string;
  /** DOC's status, or an alert's heading. */
  status: string;
  /** Our trails it touches, comma-separated. */
  trails: string;
  /** A track beside a route, not on it: its reopening can matter (Te Paki's closed half). */
  nearby?: true;
}
export type Entries = Record<string, Entry>;

export type SourceResult =
  | { state: 'read'; readAt: string; entries: Entries; note?: string; details?: Record<string, DocAlert> }
  | { state: 'failed'; reason: string }
  | { state: 'no-key' };
export type Results = Record<SourceId, SourceResult>;

/** `data/closure-baseline.json`: what a person last accepted. A source never read has no entry. */
export interface Baseline {
  note: string;
  sources: Partial<Record<SourceId, { acceptedAt: string; entries: Entries }>>;
}

export interface Item {
  /** Changes when what it says changes, so a reported item is not news the next night. */
  key: string;
  source: SourceId | 'sentences';
  /** One Markdown list entry, already escaped. */
  text: string;
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);

/** Fetched HTML or text as one plain line: no tags, control or invisible characters. */
export function plainText(s: string): string {
  const named: Record<string, string> = { nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' };
  return s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#(\d{1,6})|#x([0-9a-f]{1,5})|(nbsp|quot|apos|lt|gt|amp));/gi, (_, dec, hex, name?: string) => {
      const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : 0;
      return name ? named[name.toLowerCase()] : code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/\s+/g, ' ')
    .replace(/\p{C}/gu, '')
    .trim();
}

/**
 * Text someone else wrote, for Markdown: a code span, where GitHub renders no
 * link, mention, issue reference or HTML. What could end the span or imitate
 * this report's marker comment is replaced, and mentions are broken as well,
 * since an email shows the source.
 */
export function quoted(s: string, max: number): string {
  let text = plainText(s).replace(/`/g, "'").replace(/</g, '‹').replace(/>/g, '›').replace(/@/g, '@\u200b');
  if ([...text].length > max) text = `${[...text].slice(0, max - 1).join('')}…`;
  return text ? `\`${text}\`` : '(no text)';
}

/** What makes an alert the same alert: its words, without the "published" and "reviewed" dates DOC renews. */
export function alertHash(alert: DocAlert): string {
  const renewed = /\b(?:published|(?:last )?reviewed|updated)(?: on|:)? \d{1,2} \w+ 20\d\d\.?/gi;
  const detail = plainText(alert.detail).replace(renewed, '').replace(/\s+/g, ' ').trim();
  return hash(`${plainText(alert.heading)}\n${detail}`);
}

/** The alerts on the places in `watched` (asset id to trails), keyed by place and wording. */
export function alertEntries(
  rows: AlertRow[],
  watched: Map<string, string[]>
): { entries: Entries; details: Record<string, DocAlert> } {
  const entries: Entries = {};
  const details: Record<string, DocAlert> = {};
  for (const row of rows) {
    const trails = watched.get(row.assetId);
    if (!trails) continue;
    for (const alert of row.alerts) {
      const key = `${row.assetId}:${alertHash(alert)}`;
      entries[key] = {
        name: plainText(row.name).slice(0, 120),
        status: plainText(alert.heading || alert.detail).slice(0, 160),
        trails: trails.join(', '),
      };
      details[key] = alert;
    }
  }
  return { entries, details };
}

export interface TrailLink {
  name: string;
  url?: string;
}

/** Our name for each trail, linked to its DOC page where our own data has one; no fetched URL is ever used. */
function trailList(trails: string, links: Record<string, TrailLink>): string {
  return trails
    .split(', ')
    .filter(Boolean)
    .map(id => {
      const link = links[id] ?? { name: id };
      const safe = link.url && /^https:\/\/www\.doc\.govt\.nz\/[\w\-./]*$/.test(link.url);
      return safe ? `[${link.name}](${link.url})` : link.name;
    })
    .join(', ');
}

/** The status of a track a trail's recipe names that DOC no longer lists. */
export const MISSING = "not in DOC's data";

interface AlertGroup {
  key: string;
  entry: Entry;
  names: Set<string>;
  ids: string[];
  trails: Set<string>;
}

/** The alerts in `entries` but not in `other`, one per wording: DOC puts one alert on every place it affects. */
function alertGroups(entries: Entries, other: Entries): Map<string, AlertGroup> {
  const out = new Map<string, AlertGroup>();
  for (const [key, entry] of Object.entries(entries)) {
    if (key in other) continue;
    const colon = key.lastIndexOf(':');
    const wording = key.slice(colon + 1);
    const group = out.get(wording) ?? { key, entry, names: new Set(), ids: [], trails: new Set() };
    group.names.add(entry.name);
    group.ids.push(key.slice(0, colon));
    for (const trail of entry.trails.split(', ')) group.trails.add(trail);
    out.set(wording, group);
  }
  return out;
}

/** What DOC lists now against what was accepted, for one source that was read. */
export function diffSource(
  source: SourceId,
  now: Extract<SourceResult, { state: 'read' }>,
  accepted: Entries | undefined,
  links: Record<string, TrailLink>
): Item[] {
  const items: Item[] = [];
  const before = accepted ?? {};
  const add = (key: string, text: string) => items.push({ key: hash(`${source}\n${key}`), source, text });

  if (isAlerts(source)) {
    const where = (g: AlertGroup) =>
      `${trailList([...g.trails].join(', '), links)}: on ${quoted([...g.names].join('; '), 200)}`;
    for (const [wording, g] of alertGroups(now.entries, before)) {
      const alert = now.details?.[g.key];
      const dated = alert?.displayDate ? `, dated ${quoted(alert.displayDate, 40)}` : '';
      const detail = alert && plainText(alert.detail) ? ` ${quoted(alert.detail, 400)}` : '';
      add(
        `new ${wording} ${g.ids.sort().join()}`,
        `**New alert** ${where(g)}${dated}: ${quoted(g.entry.status, 160)}${detail}`
      );
    }
    for (const [wording, g] of alertGroups(before, now.entries)) {
      add(
        `gone ${wording} ${g.ids.sort().join()}`,
        `**Alert no longer listed** (reworded or lifted; not proof that it is open) ${where(g)}: ${quoted(g.entry.status, 160)}`
      );
    }
    return items;
  }

  for (const key of [...new Set([...Object.keys(now.entries), ...Object.keys(before)])].sort()) {
    const is = now.entries[key];
    const was = before[key];
    // No longer watched because our own route moved, not because DOC changed anything.
    if (!is || is.status === was?.status) continue;
    // Newly watched: news only when it is not listed as open.
    if (!was && is.status === 'OPEN') continue;
    const label = is.status === MISSING ? 'Gone from the data' : was ? 'Status changed' : 'Listed, not recorded';
    const change = was
      ? `${quoted(was.status, 40)} to ${quoted(is.status, 40)}`
      : `${quoted(is.status, 40)}, not in the baseline`;
    const beside = is.nearby ? ' (beside the route)' : '';
    add(
      `${key} ${was?.status ?? ''} ${is.status}`,
      `**${label}** ${trailList(is.trails, links)}${beside}: ${quoted(is.name, 120)} (${quoted(key, 60)}): ${change}`
    );
  }
  return items;
}

/** The dated sentences that are due, and again each time another review interval passes unanswered. */
export function sentenceItems(
  sentences: DatedSentence[],
  reviewDays: number,
  links: Record<string, TrailLink>
): Item[] {
  return sentences
    .filter(s => s.overdue)
    .map(s => {
      const named = s.overdue === 'named date';
      const why = named ? `it names ${s.passed}, which has come` : `last dated ${s.checked}, ${s.ageDays} days ago`;
      const round = named ? s.passed : Math.floor((s.ageDays ?? 0) / reviewDays);
      return {
        key: hash(`sentence\n${s.trailId}\n${s.where}\n${s.text}\n${round}`),
        source: 'sentences' as const,
        text: `**Recheck** ${trailList(s.trailId, links)}, ${quoted(s.where, 80)}: ${why}. ${quoted(s.text, 300)}`,
      };
    });
}

/** What outlives a run (the workflow's cache): when each source was last read, and what it then showed. */
export interface State {
  lastRead: Partial<Record<SourceId, { at: string; items: Item[] }>>;
}

export interface Report {
  checkedAt: string;
  items: Item[];
  /** One line per source. */
  sources: { id: SourceId; state: SourceResult['state']; text: string }[];
  /** Sources not read this time: an issue's earlier findings from them still stand. */
  unread: SourceId[];
  /** A source that should have been read was not (a missing key is not a failure). */
  failed: boolean;
}

export function buildReport(
  results: Results,
  baseline: Baseline,
  sentences: DatedSentence[],
  state: State,
  options: { checkedAt: string; reviewDays: number; links: Record<string, TrailLink> }
): { report: Report; state: State } {
  const items: Item[] = [];
  const lastRead = { ...state.lastRead };
  const sources: Report['sources'] = [];
  for (const id of SOURCE_IDS) {
    const result = results[id];
    const accepted = baseline.sources[id];
    if (result.state === 'read') {
      const found = diffSource(id, result, accepted?.entries, options.links);
      items.push(...found);
      lastRead[id] = { at: result.readAt, items: found };
      const entries = Object.values(result.entries);
      const counts = isAlerts(id)
        ? `${entries.length} alert(s) on our places`
        : `${entries.length} watched, ${entries.filter(e => e.status !== 'OPEN').length} not listed as open`;
      const against = accepted
        ? `${found.length} change(s) since the baseline of ${accepted.acceptedAt.slice(0, 10)}`
        : 'nothing accepted yet, so all of it is listed';
      const note = result.note ? `; ${result.note}` : '';
      sources.push({ id, state: 'read', text: `read ${result.readAt}: ${counts}; ${against}${note}` });
      continue;
    }
    const last = lastRead[id];
    // What it last showed still stands, marked as such.
    for (const item of last?.items ?? []) {
      items.push({ ...item, text: `${item.text} _(as read ${last?.at}; not checked this time)_` });
    }
    const when = last
      ? `last read ${last.at}`
      : accepted
        ? `no read on record since the baseline's, ${accepted.acceptedAt}`
        : 'never read';
    const why = result.state === 'no-key' ? '`DOC_API_KEY` is not set' : quoted(result.reason, 200);
    sources.push({ id, state: result.state, text: `**not checked** (${why}); ${when}` });
  }
  items.push(...sentenceItems(sentences, options.reviewDays, options.links));
  const unread = SOURCE_IDS.filter(id => results[id].state !== 'read');
  const failed = SOURCE_IDS.some(id => results[id].state === 'failed');
  return { report: { checkedAt: options.checkedAt, items, sources, unread, failed }, state: { lastRead } };
}

/** The baseline with every source that was read brought up to date; the others keep what was accepted. */
export function acceptResults(baseline: Baseline, results: Results, now: string): Baseline {
  const sources = { ...baseline.sources };
  for (const id of SOURCE_IDS) {
    const result = results[id];
    if (result.state !== 'read') continue;
    const sorted = Object.entries(result.entries).sort(([a], [b]) => (a < b ? -1 : 1));
    sources[id] = { acceptedAt: now, entries: Object.fromEntries(sorted) };
  }
  return { note: baseline.note, sources };
}

/** The baseline file: one line an entry, so a diff reads as the list of what was accepted. */
export function baselineJson(baseline: Baseline): string {
  const sources = Object.entries(baseline.sources).map(([id, source]) => {
    const entries = Object.entries(source.entries).map(
      ([k, e]) => `        ${JSON.stringify(k)}: ${JSON.stringify(e)}`
    );
    const body = entries.length > 0 ? `{\n${entries.join(',\n')}\n      }` : '{}';
    return `    ${JSON.stringify(id)}: {\n      "acceptedAt": ${JSON.stringify(source.acceptedAt)},\n      "entries": ${body}\n    }`;
  });
  return `{\n  "note": ${JSON.stringify(baseline.note)},\n  "sources": {\n${sources.join(',\n')}\n  }\n}\n`;
}

const MAX_ITEMS = 80;

function itemList(items: Item[], max = MAX_ITEMS): string[] {
  const lines = items.slice(0, max).map(i => `- ${i.text}`);
  if (items.length > max) lines.push(`- … and ${items.length - max} more: \`npm run check:closures\` lists them.`);
  return lines;
}

export function reportMarkdown(report: Report, max = MAX_ITEMS): string {
  const section = (title: string, ...ids: Item['source'][]) => {
    const items = report.items.filter(i => ids.includes(i.source));
    return items.length > 0 ? ['', `### ${title}`, '', ...itemList(items, max)] : [];
  };
  const unread = report.unread.length > 0 ? ` ${report.unread.length} source(s) were **not checked**.` : '';
  return [
    report.items.length === 0
      ? `Nothing to recheck in what was read.${unread}`
      : `${report.items.length} thing(s) to recheck.${unread}`,
    '',
    "This is what DOC lists, never proof that a track is open: DOC's open data misses closures (the Hump Ridge viaducts), and no alert does not mean open.",
    ...section('DOC track, hut and campsite status', 'tracks', 'huts', 'campsites'),
    ...section('DOC alerts', 'track-alerts', 'hut-alerts', 'campsite-alerts'),
    ...section('Dated sentences due for a recheck', 'sentences'),
    '',
    '### What was checked',
    '',
    `At ${report.checkedAt}:`,
    '',
    ...report.sources.map(s => `- ${SOURCES[s.id]}: ${s.text}`),
  ].join('\n');
}

/** The run summary's list of every dated sentence, oldest first. */
export function sentencesMarkdown(sentences: DatedSentence[]): string {
  const rows = [...sentences].sort((a, b) => (b.ageDays ?? 1e6) - (a.ageDays ?? 1e6));
  return [
    `### All ${sentences.length} dated closure sentences`,
    '',
    ...rows.map(s => {
      const age = s.ageDays === null ? 'no date it was checked' : `${s.ageDays} days (${s.checked})`;
      const next = s.next ? `, names ${s.next}` : '';
      const due = s.overdue ? ', **due**' : '';
      return `- ${s.trailId}, ${quoted(s.where, 80)}: ${age}${next}${due}. ${quoted(s.text, 160)}`;
    }),
  ].join('\n');
}

export const ISSUE_TITLE = 'Trail closures to recheck';
const MARKER = /<!-- closure-check (\{[^<>]*\}) -->\s*$/;

/** The keys an issue body already reports, by source; null when it is not this check's. */
export function readMarker(body: string): Record<string, string[]> | null {
  const m = body.match(MARKER);
  if (!m) return null;
  try {
    const value = JSON.parse(m[1]) as Record<string, unknown>;
    const lists = Object.entries(value).filter((e): e is [string, unknown[]] => Array.isArray(e[1]));
    return Object.fromEntries(lists.map(([k, v]) => [k, v.map(String)]));
  } catch {
    return null;
  }
}

export interface ExistingIssue {
  number: number;
  open: boolean;
  body: string;
}

export type IssuePlan =
  | { action: 'none'; why: string }
  | { action: 'create'; body: string }
  | { action: 'update'; number: number; body: string; reopen: boolean; comment: string | null };

/** GitHub's limit for an issue body or comment is 65,536 characters. */
const MAX_BODY = 60_000;

/**
 * What to do with the one issue. It is created on the first finding, and then
 * edited, with a comment (which notifies) only for findings it has not had.
 * Closing it acknowledges what it lists: it is reopened only for something new.
 */
export function planIssue(existing: ExistingIssue | null, report: Report, runUrl: string): IssuePlan {
  const had = (existing && readMarker(existing.body)) ?? {};
  const keys: Record<string, string[]> = {};
  for (const id of [...SOURCE_IDS, 'sentences'] as const) {
    const now = report.items.filter(i => i.source === id).map(i => i.key);
    // Not read: what the issue already reports from it has not gone away.
    const kept = id !== 'sentences' && report.unread.includes(id) ? (had[id] ?? []) : [];
    const all = [...new Set([...now, ...kept])].sort();
    if (all.length > 0) keys[id] = all;
  }
  const hadKeys = new Set(Object.values(had).flat());
  const fresh = report.items.filter(i => !hadKeys.has(i.key));
  const count = Object.values(keys).flat().length;
  if (!existing && count === 0) return { action: 'none', why: 'nothing to report' };
  if (existing && fresh.length === 0 && count === hadKeys.size) {
    return { action: 'none', why: `#${existing.number} already says it` };
  }

  const tail = [
    '',
    '### When these are dealt with',
    '',
    'Recheck each against its source and correct the trail text by hand, then record what DOC lists now: `npm run check:closures -- --accept`, and commit `data/closure-baseline.json` (`docs/deploys.md`, "Closure check").',
    'Closing this issue also acknowledges what it lists: it is reopened only for something new.',
    `Last edited by ${runUrl}.`,
    '',
    `<!-- closure-check ${JSON.stringify(keys)} -->`,
  ].join('\n');
  // The marker must survive, so a long report lists fewer items.
  let max = MAX_ITEMS;
  while (max > 1 && reportMarkdown(report, max).length + tail.length > MAX_BODY) max = Math.floor(max / 2);
  const body = `${reportMarkdown(report, max)}\n${tail}`;
  if (!existing) return { action: 'create', body };
  const comment =
    fresh.length > 0
      ? [`${fresh.length} new since this was last edited:`, '', ...itemList(fresh, 20)].join('\n')
      : null;
  return { action: 'update', number: existing.number, body, reopen: !existing.open && comment !== null, comment };
}
