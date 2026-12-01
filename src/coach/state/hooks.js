import { useCallback, useEffect, useRef, useState } from "react";
import { api, readCache, subscribeContext, writeCache } from "../../services/apiClient.js";
import { trackProductEvent } from "../../services/observability.js";

/**
 * Tenant/pack-scoped query. Cached by tenantId + packId + key so a context switch never shows
 * another tenant's data; a switch cancels in-flight requests (apiClient.setApiContext).
 */
export function useApiQuery(key, path, { query, enabled = true } = {}) {
  const [state, setState] = useState(() => ({ data: enabled ? readCache(key) ?? null : null, error: null, loading: enabled }));
  const [version, setVersion] = useState(0);
  const queryString = JSON.stringify(query ?? {});

  useEffect(() => subscribeContext(() => setVersion((value) => value + 1)), []);

  useEffect(() => {
    if (!enabled) { setState({ data: null, error: null, loading: false }); return undefined; }
    let cancelled = false;
    const controller = new AbortController();
    setState((current) => ({ data: readCache(key) ?? current.data ?? null, error: null, loading: true }));
    api.get(path, { query: JSON.parse(queryString), signal: controller.signal })
      .then((response) => {
        if (cancelled) return;
        writeCache(key, response.data);
        setState({ data: response.data, meta: response.meta, error: null, loading: false });
      })
      .catch((error) => {
        if (cancelled || error.code === "ABORTED") return;
        setState((current) => ({ ...current, error, loading: false }));
      });
    return () => { cancelled = true; controller.abort(); };
  }, [key, path, queryString, enabled, version]);

  const refetch = useCallback(() => setVersion((value) => value + 1), []);
  const setData = useCallback((updater) => setState((current) => ({ ...current, data: typeof updater === "function" ? updater(current.data) : updater })), []);
  return { ...state, refetch, setData };
}

/** Write helper: disables duplicate submits and keeps the idempotency key stable for retries. */
export function useMutation(fn) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const pendingRef = useRef(false);
  const run = useCallback(async (...args) => {
    if (pendingRef.current) return undefined;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      return await fn(...args);
    } catch (caught) {
      setError(caught);
      throw caught;
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, [fn]);
  return { run, pending, error, setError };
}

export function useOnline() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  useEffect(() => {
    const up = () => { setOnline(true); trackProductEvent("offline_recovered", {}); };
    const down = () => { setOnline(false); trackProductEvent("offline_entered", {}); };
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return online;
}

/** Countdown used for Retry-After and timers; returns remaining whole seconds. */
export function useCountdown(seconds) {
  const [remaining, setRemaining] = useState(seconds ?? 0);
  useEffect(() => {
    setRemaining(seconds ?? 0);
    if (!seconds) return undefined;
    const started = Date.now();
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil(seconds - (Date.now() - started) / 1000));
      setRemaining(left);
      if (left === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [seconds]);
  return remaining;
}

export function useDocumentTitle(title) {
  useEffect(() => {
    if (title) document.title = `${title} · Vidhwan Learning`;
    trackProductEvent("page_view", { route: typeof location !== "undefined" ? location.pathname.replace(/[0-9a-f-]{36}/gi, ":id") : null });
  }, [title]);
}
