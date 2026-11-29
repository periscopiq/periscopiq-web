import type { WebPageContext, WebSessionEvent } from "./index";

export type RouteReporter = (name: string, options?: { web: WebPageContext }) => void;
export type RouteNormalizer = (pathname: string) => string;
type DurationBucket = "lt10s" | "10-30s" | "30s-1m" | "1-3m" | "3-10m" | "10-30m" | "30m+";
type ViewsBucket = "0" | "1" | "2-3" | "4-6" | "7-10" | "11-20" | "21+";
export type WebSessionReporter = (session: WebSessionEvent) => void;

const EVENT_NAME = /^[a-z][a-z0-9_.]{0,63}$/;

function warnCallbackFailure(name: string): void {
  console.warn(`[PeriscopIQ] ${name} callback failed`);
}

function defaultRouteName(pathname: string): string {
  const segments = pathname
    .split("/")
    .filter(Boolean)
    .map(() => "id");
  const name = ["page", ...(segments.length === 0 ? ["home"] : segments.slice(0, 5))].join(".");
  return EVENT_NAME.test(name) ? name : "page";
}

/**
 * Emit deduplicated route views for History API navigation.
 * The callback receives only a normalized event name, never a full URL.
 */
export function startAutomaticViews(
  report: RouteReporter,
  normalizeRoute: RouteNormalizer = defaultRouteName,
  reportSession?: WebSessionReporter,
): () => void {
  const history = globalThis.history;
  const location = globalThis.location;
  if (history === undefined || location === undefined) return () => undefined;

  let currentRoute: string | undefined;
  let firstPage = true;
  let sessionStartedAt: number | undefined;
  let entryPage: string | undefined;
  let exitPage: string | undefined;
  let sessionViews = 0;
  let sessionEnded = false;
  const recordRoute = () => {
    let name: string;
    try {
      name = normalizeRoute(location.pathname);
    } catch {
      warnCallbackFailure("SPA route normalizer");
      return;
    }
    if (typeof name !== "string" || !EVENT_NAME.test(name) || name === currentRoute) return;
    currentRoute = name;
    const web = pageContext(name, location.search, globalThis.document?.referrer, firstPage);
    firstPage = false;
    if (sessionStartedAt === undefined) {
      sessionStartedAt = Date.now();
      entryPage = web.path;
    }
    exitPage = web.path;
    sessionViews += 1;
    try {
      report(name, { web });
    } catch {
      warnCallbackFailure("SPA event reporter");
    }
  };
  const endSession = () => {
    if (
      sessionEnded ||
      sessionStartedAt === undefined ||
      entryPage === undefined ||
      exitPage === undefined
    ) {
      return;
    }
    sessionEnded = true;
    try {
      reportSession?.({
        type: "session",
        ts: Math.floor(Date.now() / 60_000) * 60,
        entryPage,
        exitPage,
        durationBucket: durationBucket((Date.now() - sessionStartedAt) / 1000),
        viewsBucket: viewsBucket(sessionViews),
      });
    } catch {
      warnCallbackFailure("SPA session reporter");
    }
  };
  const onVisibilityChange = () => {
    if (globalThis.document?.visibilityState === "hidden") endSession();
  };
  const onPageHide = () => endSession();
  // Keep exact references so cleanup restores the original History method identities.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalPushState = history.pushState;
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalReplaceState = history.replaceState;
  const callOriginalPushState = history.pushState.bind(history);
  const callOriginalReplaceState = history.replaceState.bind(history);
  const pushState: History["pushState"] = function (this: History, ...args) {
    callOriginalPushState(...args);
    recordRoute();
  };
  const replaceState: History["replaceState"] = function (this: History, ...args) {
    callOriginalReplaceState(...args);
    recordRoute();
  };
  const onPopState = () => recordRoute();

  history.pushState = pushState;
  history.replaceState = replaceState;
  globalThis.addEventListener("popstate", onPopState);
  globalThis.document?.addEventListener("visibilitychange", onVisibilityChange);
  globalThis.addEventListener("pagehide", onPageHide);
  recordRoute();

  return () => {
    if (history.pushState === pushState) history.pushState = originalPushState;
    if (history.replaceState === replaceState) history.replaceState = originalReplaceState;
    globalThis.removeEventListener("popstate", onPopState);
    globalThis.document?.removeEventListener("visibilitychange", onVisibilityChange);
    globalThis.removeEventListener("pagehide", onPageHide);
  };
}

function durationBucket(seconds: number): DurationBucket {
  if (seconds < 10) return "lt10s";
  if (seconds < 30) return "10-30s";
  if (seconds < 60) return "30s-1m";
  if (seconds < 180) return "1-3m";
  if (seconds < 600) return "3-10m";
  if (seconds < 1800) return "10-30m";
  return "30m+";
}

function viewsBucket(views: number): ViewsBucket {
  if (views === 0) return "0";
  if (views === 1) return "1";
  if (views <= 3) return "2-3";
  if (views <= 6) return "4-6";
  if (views <= 10) return "7-10";
  if (views <= 20) return "11-20";
  return "21+";
}

function pageContext(
  routeName: string,
  search: string,
  referrer: string | undefined,
  includeAttribution: boolean,
): WebPageContext {
  const path = routeName.startsWith("page.") ? `/${routeName.slice(5).replaceAll(".", "/")}` : "/";
  const web: WebPageContext = { path: path === "" ? "/" : path };
  if (!includeAttribution) return web;

  if (referrer) {
    try {
      const hostname = new URL(referrer).hostname.toLowerCase();
      if (hostname && !hostname.includes(":") && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
        web.referrerDomain = hostname;
      }
    } catch {
      // Invalid referrers are ignored; their raw value is never forwarded.
    }
  }

  const query = new URLSearchParams(search);
  const source = safeUtm(query.get("utm_source"));
  const medium = safeUtm(query.get("utm_medium"));
  const campaign = safeUtm(query.get("utm_campaign"));
  if (source !== undefined) web.utmSource = source;
  if (medium !== undefined) web.utmMedium = medium;
  if (campaign !== undefined) web.utmCampaign = campaign;
  return web;
}

function safeUtm(value: string | null): string | undefined {
  if (
    value === null ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value) ||
    /\d{7,}/.test(value) ||
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
  ) {
    return undefined;
  }
  return value;
}
