import AsyncStorage from '@react-native-async-storage/async-storage';
import { describeValue, scrubStack, scrubText } from './scrub';

/**
 * Local diagnostic log: recent app errors, scrubbed (src/diagnostics/scrub.ts), kept in
 * AsyncStorage and only ever leaving the device when the user shares a report
 * (Settings → About → "Share diagnostic report"). No network.
 */

export type DiagnosticLevel = 'fatal' | 'error' | 'warning';
/** `js`: global error handler; `promise`: unhandled rejection; `console`: console.error/warn. */
export type DiagnosticSource = 'js' | 'promise' | 'console';

export type DiagnosticEvent = {
  /** Last time it happened (epoch ms). */
  at: number;
  level: DiagnosticLevel;
  source: DiagnosticSource;
  message: string;
  stack: string[];
  /** Screen (route name) at the time; never params. */
  route?: string;
  /** Times this same event happened in a row. */
  count: number;
};

export const DIAGNOSTICS_KEY = 'diagnostics.events';
export const MAX_EVENTS = 30;

let events: DiagnosticEvent[] | null = null;
let loading: Promise<DiagnosticEvent[]> | null = null;
let writes: Promise<void> = Promise.resolve();
let routeProvider: (() => string | undefined) | null = null;

/** Where the current screen name comes from (App.tsx passes the navigation ref). */
export function setDiagnosticRouteProvider(provider: (() => string | undefined) | null) {
  routeProvider = provider;
}

function isEvent(value: unknown): value is DiagnosticEvent {
  const e = value as DiagnosticEvent;
  return !!e && typeof e.at === 'number' && typeof e.message === 'string' && Array.isArray(e.stack);
}

function load(): Promise<DiagnosticEvent[]> {
  if (events) return Promise.resolve(events);
  if (!loading) {
    loading = AsyncStorage.getItem(DIAGNOSTICS_KEY)
      .then((raw) => {
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter(isEvent).slice(-MAX_EVENTS) : [];
      })
      .catch(() => [])
      .then((loaded) => {
        // Every writer awaits load(), so nothing was recorded in the meantime.
        events = loaded;
        return loaded;
      });
  }
  return loading;
}

let writeQueued = false;

/** Writes the list; a burst of events shares one queued write (it serializes the latest list). */
function persist(): Promise<void> {
  if (writeQueued) return writes;
  writeQueued = true;
  writes = writes
    .then(() => {
      writeQueued = false;
      return AsyncStorage.setItem(DIAGNOSTICS_KEY, JSON.stringify(events ?? []));
    })
    .catch(() => undefined);
  return writes;
}

/**
 * Records an error. Resolves once it is stored (the fatal handler waits for this
 * before letting the app crash). Never throws.
 */
export function recordDiagnostic(level: DiagnosticLevel, source: DiagnosticSource, value: unknown): Promise<void> {
  let event: DiagnosticEvent;
  try {
    let route: string | undefined;
    try {
      route = routeProvider?.() ?? undefined;
    } catch {
      route = undefined;
    }
    event = {
      at: Date.now(),
      level,
      source,
      message: scrubText(describeValue(value)) || '(no message)',
      stack: scrubStack(value instanceof Error ? value.stack : undefined),
      route: route && /^\w{1,40}$/.test(route) ? route : undefined,
      count: 1,
    };
  } catch {
    return Promise.resolve();
  }
  return load()
    .then((list) => {
      const last = list[list.length - 1];
      if (
        last &&
        last.level === event.level &&
        last.source === event.source &&
        last.message === event.message &&
        last.route === event.route
      ) {
        last.count += 1;
        last.at = event.at;
      } else {
        list.push(event);
        if (list.length > MAX_EVENTS) list.splice(0, list.length - MAX_EVENTS);
      }
      return persist();
    })
    .catch(() => undefined);
}

/** Stored events, oldest first. */
export async function getDiagnostics(): Promise<DiagnosticEvent[]> {
  return [...(await load())];
}

export async function clearDiagnostics(): Promise<void> {
  await load();
  events = [];
  await persist();
}

/** Test hook: forget the in-memory copy. */
export function resetDiagnosticsForTests() {
  events = null;
  loading = null;
  writes = Promise.resolve();
  writeQueued = false;
  routeProvider = null;
}
