import { recordDiagnostic } from './log';

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;
type ErrorUtilsLike = { getGlobalHandler(): GlobalHandler; setGlobalHandler(handler: GlobalHandler): void };
type HermesLike = {
  enablePromiseRejectionTracker?: (options: {
    allRejections: boolean;
    onUnhandled: (id: number, rejection: unknown) => void;
    onHandled: (id: number) => void;
  }) => void;
};

/** How long a fatal error waits for the log write before the app is allowed to crash. */
export const FATAL_WRITE_TIMEOUT_MS = 800;

let installed = false;

/**
 * Hooks the local diagnostic log (src/diagnostics/log.ts) into:
 * - the global JS error handler (fatal and non-fatal errors); a fatal error is stored
 *   first (up to FATAL_WRITE_TIMEOUT_MS), then handed to React Native as before, so the
 *   crash still reaches Play Console / Xcode crash reports;
 * - unhandled promise rejections (release builds; in dev React Native shows them itself);
 * - console.error / console.warn, which the app uses for failures it handles (toasts).
 * Call once, before the app renders.
 */
export function installDiagnostics(): void {
  if (installed) return;
  installed = true;
  const g = globalThis as typeof globalThis & { ErrorUtils?: ErrorUtilsLike; HermesInternal?: HermesLike };

  const errorUtils = g.ErrorUtils;
  if (errorUtils) {
    const previous = errorUtils.getGlobalHandler();
    errorUtils.setGlobalHandler((error, isFatal) => {
      const stored = recordDiagnostic(isFatal ? 'fatal' : 'error', 'js', error);
      if (!isFatal) {
        previous(error, isFatal);
        return;
      }
      const timeout = new Promise<void>((resolve) => setTimeout(resolve, FATAL_WRITE_TIMEOUT_MS));
      void Promise.race([stored, timeout]).then(() => previous(error, isFatal));
    });
  }

  if (!__DEV__) {
    try {
      g.HermesInternal?.enablePromiseRejectionTracker?.({
        allRejections: true,
        onUnhandled: (_id, rejection) => {
          void recordDiagnostic('error', 'promise', rejection);
        },
        onHandled: () => undefined,
      });
    } catch {
      // Not Hermes (or an old runtime): rejections just aren't logged.
    }
  }

  let inConsoleHook = false;
  const hook = (method: 'error' | 'warn') => {
    const original = console[method];
    console[method] = (...args: unknown[]) => {
      if (!inConsoleHook) {
        inConsoleHook = true;
        try {
          const error = args.find((arg) => arg instanceof Error);
          const text = args
            .filter((arg) => typeof arg === 'string' || arg instanceof Error)
            .map((arg) => (arg instanceof Error ? `${arg.name}: ${arg.message}` : (arg as string)))
            .join(' ');
          // Keep the stack of a logged Error, with the log line as the message.
          const value = error ? Object.assign(new Error(text), { name: '', stack: error.stack }) : text;
          void recordDiagnostic(method === 'error' ? 'error' : 'warning', 'console', value);
        } catch {
          // Logging must never break the app.
        } finally {
          inConsoleHook = false;
        }
      }
      original.apply(console, args);
    };
  };
  hook('error');
  hook('warn');
}
