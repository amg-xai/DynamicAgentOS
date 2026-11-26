import { useCallback, useEffect, useRef, useState } from "react";
import { useFeedback } from "@/lib/feedback";

export interface Loaded<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
}

/** Load (and optionally poll) an API call. Errors keep the last good data. */
export function useApi<T>(load: () => Promise<T>, deps: unknown[], pollMs?: number): Loaded<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loader = useRef(load);
  loader.current = load;

  const reload = useCallback(async () => {
    try {
      const value = await loader.current();
      setData(value);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void reload();
    if (!pollMs) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, pollMs);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, pollMs, reload]);

  return { data, error, loading, reload };
}

type Success<T> = string | ((value: T) => string | { title: string; body?: string; action?: { label: string; run: () => void } });

/**
 * Run an async action, tracking busy state. Every outcome answers the user: failures show
 * the API's message (inline and as a toast); successes toast when a message is given.
 */
export function useAction() {
  const notify = useFeedback();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, success?: Success<T>): Promise<T | undefined> => {
      setBusy(true);
      setError(null);
      try {
        const value = await fn();
        if (success) {
          const message = typeof success === "string" ? success : success(value);
          notify(typeof message === "string" ? { kind: "ok", title: message } : { kind: "ok", ...message });
        }
        return value;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        setError(message);
        notify({ kind: "error", title: "That didn't work", body: message });
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [notify],
  );
  return { busy, error, run, setError };
}

export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return debounced;
}
