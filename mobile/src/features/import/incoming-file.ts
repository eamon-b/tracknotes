/**
 * "Open with Tracknotes" — the receive half of the import flow.
 *
 * The manifest half lives in `mobile/app.json`: Android intent filters for
 * `ACTION_VIEW`/`ACTION_SEND` of GPX and `.tracknotes.json`, and the iOS
 * `CFBundleDocumentTypes` / UTI declarations. Those make the OS offer
 * Tracknotes in a file manager's "open with" list and in the share sheet. This
 * module is what happens after the OS says yes: the launch URL arrives through
 * `expo-linking`, and a file URL is turned into a push onto the existing import
 * review screen.
 *
 * Three things are worth knowing about the shape of this:
 *
 * 1. **Not every incoming URL is a file.** The same `Linking` channel carries
 *    `tracknotes://` deep links, which are expo-router's business, and
 *    `app/+native-intent.tsx` keeps the file URLs from the router. This module
 *    claims `content://` and `file://` URLs and returns null for everything
 *    else — {@link classifyIncomingUrl} is the whole of that decision, and it is
 *    pure so the rule is testable without a device.
 *
 * 2. **The URI is copied into the cache before use.** An Android `content://`
 *    URI carries a read grant scoped to the activity that received the intent;
 *    it can stop resolving as soon as that activity is recreated (rotation, a
 *    process restart, Fast Refresh in dev). The review screen may sit unread
 *    for minutes, so {@link stageIncomingFile} takes a copy immediately and the
 *    screen only ever sees a `file://` URI it owns.
 *
 * 3. **`content://` reads go through `new File(uri).text()`.** In
 *    expo-file-system 57 the `File` class dispatches non-SAF content URIs to a
 *    `ContentProviderFile` backed by `ContentResolver.openInputStream` — its
 *    own docs name "share intent URIs" as a case it handles — so the modern API
 *    reads them directly and the legacy `readAsStringAsync` surface is not
 *    needed. What does *not* work on a content URI is anything routed through
 *    `javaFile` (`rename`, and `create` on a SAF URI), which is why staging
 *    writes a fresh file rather than copying in place.
 *
 * **iOS opens a copy, not the file.** `LSSupportsOpeningDocumentsInPlace` is
 * false in `app.json`, so iOS copies the file into the app before launching it.
 * Opened in place, the URL is readable only through the `URL` object iOS
 * delivers (a security scope), and React Native's Linking passes on just its
 * string: on a phone every file from Files or Mail would fail to read. The
 * simulator does not enforce that, so it cannot show the difference.
 *
 * iOS types a file by its last extension only, so `x.tracknotes.json` is plain
 * JSON to it: `app.json` lists `public.json` too, or Tracknotes would never be
 * offered one. Any other JSON is refused by the import screen.
 *
 * **Why `app.json` has four Android filters instead of one.** Android merges the
 * attributes of every `<data>` element inside a single `<intent-filter>` into
 * one set — schemes, MIME types and path patterns are unioned, not paired — so
 * a single filter carrying both `application/gpx+xml` and a `.*\\.gpx` path
 * pattern would silently require the *path* to end in `.gpx` even for the
 * precise MIME type, which an opaque `content://…/document/msf%3A1` never does.
 * The filters are therefore split by how they match: precise MIME with no path
 * gate, generic MIME (`text/xml`, `application/xml`,
 * `application/octet-stream`) gated on a `.gpx` name so Tracknotes does not
 * claim every octet-stream on the device, and the handoff JSON gated on
 * `.tracknotes.json`. The gated filters are `content://` only, because a path
 * pattern is consulted only when the filter declares an authority and
 * `host="*"` cannot match an authority-less `file:///…` URI — which is moot in
 * practice, since Android N+ blocks `file://` URIs in intents anyway.
 *
 * **`ACTION_SEND` — "Share to Tracknotes".** The Android share sheet delivers
 * the payload in `Intent.EXTRA_STREAM`, not in the intent's data URI, and
 * React Native's Linking only surfaces the data URI of an `ACTION_VIEW`. The
 * `plugins/with-share-intent.js` config plugin closes that gap natively:
 * `MainActivity` rewrites a SEND carrying a stream into the VIEW of that URI
 * before React Native reads the intent, so a share arrives here exactly like
 * "Open with" — from a file manager, Downloads, or Gmail's attachment preview.
 * A SEND has no path for a filter to gate on, so the plugin applies the gate
 * the VIEW filters' path patterns do: a generic type (octet-stream, JSON, XML)
 * is promoted only when the provider's display name ends in `.gpx` or
 * `.tracknotes.json`, and anything else opens the app without importing.
 */

import { useEffect, useRef, useState } from 'react';
import { Alert, Platform } from 'react-native';
import { usePathname, useRouter, useRootNavigationState } from 'expo-router';
import { addEventListener, getInitialURL } from 'expo-linking';
import { Directory, File, Paths } from 'expo-file-system';
import { HANDOFF_EXTENSION } from '@lib/trail-handoff';

import { detectImportFormat } from './import-gpx';

/** Cache subdirectory holding the staged copy. Never more than one file. */
export const INCOMING_DIR = 'incoming';

/** Schemes that name a file rather than a deep link. */
const FILE_SCHEMES = new Set(['content', 'file']);

/**
 * Extensions this app claims. Anything else with a recognisable extension is
 * somebody else's file and is left alone.
 */
const ACCEPTED_EXTENSIONS = ['.gpx', '.json', '.xml'];

/**
 * The most this will stage. Matches `MAX_IMPORT_BYTES` in `./import-gpx`, which
 * refuses a bigger file before reading it — but staging reads the WHOLE file
 * into a JS string first, so without its own check here the cap was enforced
 * one full read too late (a ~100 MB string for a 50 MB file: an out-of-memory
 * kill on a mid-range phone, not an error message).
 */
export const MAX_INCOMING_BYTES = 20 * 1024 * 1024;

/** A file URL the OS handed us, plus whatever display name we could recover. */
export interface IncomingFile {
  /** `content://` or `file://` URI. */
  uri: string;
  /** Display name, or `''` when the URI is an opaque document id. */
  fileName: string;
}

/**
 * Decide whether a launch URL names a file this app should import.
 *
 * Returns null — meaning "not mine, leave it to expo-router" — for deep links,
 * `http(s)`, anything schemeless, and any file whose extension belongs to some
 * other app.
 *
 * A URI with *no* extension is accepted, not rejected. Android content URIs are
 * routinely opaque (`content://…/document/msf%3A1000000123`), and the OS has
 * already filtered by MIME type on our behalf before launching us; the file's
 * own bytes settle the format later via `detectImportFormat`. The cost of being
 * wrong is a parse error on a screen the user opened deliberately.
 */
export function classifyIncomingUrl(url: string | null | undefined): IncomingFile | null {
  if (!url) return null;
  const trimmed = url.trim();

  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed)?.[1]?.toLowerCase();
  if (!scheme || !FILE_SCHEMES.has(scheme)) return null;

  const fileName = fileNameFromUrl(trimmed);
  const lower = fileName.toLowerCase();

  if (ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext))) return { uri: trimmed, fileName };
  // A recognisable extension we do not claim (.pdf, .jpg, …) is a hard no.
  if (/\.[a-z0-9]{1,8}$/.test(lower)) return null;
  return { uri: trimmed, fileName };
}

/**
 * Copy an incoming file into the app cache and return the URI to hand onward.
 *
 * The reported `fileName` is deliberately the *original* one — it is only ever
 * used to suggest a guide name — while the file on disk is named from the
 * sniffed format so the extension downstream is always trustworthy.
 *
 * The directory is wiped first rather than accumulating: staging is a handoff
 * between two screens milliseconds apart, so exactly one file needs to exist,
 * and a cache that grows once per share is a slow leak nobody would notice.
 */
export async function stageIncomingFile(incoming: IncomingFile): Promise<IncomingFile> {
  const source = new File(incoming.uri);
  // Before the read, not after. A provider that will not say how big the file
  // is reports 0 (or nothing), which reads as "under the cap": the import
  // screen's parser limits then have the last word, as they do for a pick.
  const size = source.size ?? 0;
  if (size > MAX_INCOMING_BYTES) {
    const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    throw new Error(`That file is ${mb(size)} — the limit is ${mb(MAX_INCOMING_BYTES)}.`);
  }
  const text = await source.text();
  const dir = new Directory(Paths.cache, INCOMING_DIR);
  if (dir.exists) dir.delete();
  dir.create({ intermediates: true, idempotent: true });

  const staged = new File(dir, stagedFileName(incoming.fileName, text));
  staged.writeSync(text);

  // The copy iOS made in the app's own Documents/Inbox, which it leaves the app
  // to delete. Anywhere else, and on Android, the file is the hiker's.
  if (Platform.OS === 'ios' && incoming.uri.includes('/Documents/Inbox/')) {
    try {
      source.delete();
    } catch {
      // A leftover copy is no reason to refuse the import.
    }
  }

  return { uri: staged.uri, fileName: incoming.fileName };
}

/** On-disk name for the staged copy: a fixed base plus the sniffed extension. */
export function stagedFileName(fileName: string, text: string): string {
  return detectImportFormat(fileName, text) === 'handoff'
    ? `incoming${HANDOFF_EXTENSION}`
    : 'incoming.gpx';
}

/** The `router.push` argument for a staged file — the review screen's contract. */
export function incomingImportRoute(staged: IncomingFile): {
  pathname: '/import';
  params: { uri: string; fileName: string };
} {
  return { pathname: '/import', params: { uri: staged.uri, fileName: staged.fileName } };
}

/**
 * How long after a delivery the same URL is taken for a repeat of it. A cold
 * start may report the launch URL both as the initial URL and as an event; a
 * hiker opening the same file again takes longer than this.
 */
export const REPEAT_DELIVERY_MS = 1500;

/** One URL handed to the app. A new object per delivery, the URL aside. */
interface Delivery {
  url: string;
  at: number;
}

/** Set by {@link forgetLaunchUrl} for the next mount of {@link useIncomingUrl}. */
let launchUrlForgotten = false;

/**
 * The root layout is about to be mounted again in a running app, after a
 * crash. The OS goes on reporting the launch URL for as long as the app runs,
 * so without this a file that started the app would open its review again, and
 * one whose review is what crashed would leave no way out of the crash screen.
 */
export function forgetLaunchUrl(): void {
  launchUrlForgotten = true;
}

/**
 * The launch URL, then every URL delivered to the running app, each as its own
 * {@link Delivery}. Not `expo-linking`'s `useURL`: that is state keyed on the
 * string, so opening the same file a second time changed nothing, rendered
 * nothing and was dropped.
 */
function useIncomingUrl(): Delivery | null {
  const [delivery, setDelivery] = useState<Delivery | null>(null);

  useEffect(() => {
    let live = true;
    const deliver = (url: string) => {
      if (!live) return;
      const at = Date.now();
      setDelivery((prev) =>
        prev && prev.url === url && at - prev.at < REPEAT_DELIVERY_MS ? prev : { url, at },
      );
    };
    // Read once: an Android activity started afresh has a launch URL of its own.
    const forgotten = launchUrlForgotten;
    launchUrlForgotten = false;
    let sawEvent = false;
    const subscription = addEventListener('url', ({ url }) => {
      sawEvent = true;
      deliver(url);
    });
    getInitialURL().then(
      (url) => {
        // An event that got here first is the newer of the two.
        if (url && !sawEvent && !forgotten) deliver(url);
      },
      () => undefined,
    );
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);

  return delivery;
}

/**
 * Route files opened from outside the app into the import review screen.
 *
 * Mounted once, in the root layout. {@link useIncomingUrl} covers both entry
 * points — the cold-start intent and a URL delivered to an already running app
 * — so there is no separate initial-launch path to keep in sync.
 *
 * Navigation waits for `useRootNavigationState`: on a cold start this hook runs
 * before the navigator exists, and a `push` issued then is dropped.
 */
export function useIncomingFile(): void {
  const router = useRouter();
  const delivery = useIncomingUrl();
  const navigationState = useRootNavigationState();
  const ready = navigationState?.key != null;

  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  // One import per delivery. Without this a re-render (or the alert below
  // closing) would re-stage and re-push the same file.
  const handled = useRef<Delivery | null>(null);

  useEffect(() => {
    if (!ready || !delivery || handled.current === delivery) return;

    const incoming = classifyIncomingUrl(delivery.url);
    if (!incoming) return;
    const again = handled.current?.url === delivery.url;
    handled.current = delivery;

    let cancelled = false;
    stageIncomingFile(incoming)
      .then((staged) => {
        if (cancelled) return;
        const route = incomingImportRoute(staged);
        // The same file opened again over its own review: read it afresh in
        // that review's place, not in a second one on top.
        if (again && pathnameRef.current === route.pathname) router.replace(route);
        else router.push(route);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        Alert.alert(
          'Could not open that file',
          err instanceof Error ? err.message : 'The file could not be read.',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [ready, delivery, router]);
}

/**
 * Best-effort display name from a URL's last path segment.
 *
 * Percent-decoding can throw on a malformed sequence, and a name is a nicety —
 * so a failure yields `''` and the caller carries on with the sniff.
 */
function fileNameFromUrl(url: string): string {
  const withoutQuery = url.split(/[?#]/, 1)[0];
  const segment = withoutQuery.slice(withoutQuery.lastIndexOf('/') + 1);
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
