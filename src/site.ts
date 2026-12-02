import {
  event,
  feature,
  flush,
  init,
  optIn,
  optOut,
  recordWebSession,
  transition,
  value,
  view,
} from "./index";
import { startAutomaticViews } from "./spa";
import { startWebVitals } from "./web-vitals";

export {
  event,
  feature,
  flush,
  init,
  optIn,
  optOut,
  recordWebSession,
  transition,
  value,
  view,
};

const ROUTE_NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const STATIC_SEGMENT = /^[a-z][a-z0-9_-]{0,31}$/;
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_ID_SEGMENT = /^\d{6,}$/;
const PARAM_PREFIX = "data-pq-param-";

function readMeta(doc: Document, name: string): string | undefined {
  const el = doc.querySelector?.(`meta[name="${name}"]`);
  const content = el?.getAttribute?.("content");
  return content !== null && content !== undefined && content.length > 0 ? content : undefined;
}

function readOption(
  dataset: Record<string, string | undefined> | undefined,
  doc: Document,
  datasetKey: string,
  metaName: string,
): string | undefined {
  const fromDataset = dataset?.[datasetKey];
  if (fromDataset !== undefined && fromDataset.length > 0) return fromDataset;
  return readMeta(doc, metaName);
}

function readBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "") return true;
  if (normalized === "false" || normalized === "0") return false;
  return fallback;
}

function normalizeSiteRoute(doc: Document, pathname: string): string {
  const explicitPage = readMeta(doc, "pq-page");
  if (explicitPage !== undefined && ROUTE_NAME.test(explicitPage)) return explicitPage;
  const rawSegments = pathname.split("/").filter(Boolean).slice(0, 5);
  if (rawSegments.length === 0) return "page.home";
  const segments = rawSegments.map((segment) => {
    const lower = segment.toLowerCase();
    if (
      UUID_SEGMENT.test(lower) ||
      NUMERIC_ID_SEGMENT.test(lower) ||
      !STATIC_SEGMENT.test(lower)
    ) {
      return "id";
    }
    return lower.replaceAll("-", "_");
  });
  const candidate = `page.${segments.join(".")}`;
  return ROUTE_NAME.test(candidate) ? candidate : "page";
}

function extractClickParams(el: Element): Record<string, string> | undefined {
  const attrs = el.attributes;
  if (attrs === undefined) return undefined;
  const params: Record<string, string> = {};
  let count = 0;
  for (let i = 0; i < attrs.length && count < 10; i += 1) {
    const attr = attrs[i];
    if (!attr || !attr.name.startsWith(PARAM_PREFIX)) continue;
    const key = attr.name.slice(PARAM_PREFIX.length).replaceAll("-", "_");
    if (!key) continue;
    params[key] = attr.value;
    count += 1;
  }
  return count > 0 ? params : undefined;
}

/**
 * Initialize PeriscopIQ from `<script data-*>` or `<meta name="pq-*">` tags with zero inline JS.
 */
export function bootstrapSite(): (() => void) | undefined {
  const doc = globalThis.document;
  if (doc === undefined) return undefined;

  const currentScript = doc.currentScript as { dataset?: Record<string, string | undefined> } | null;
  const dataset = currentScript?.dataset;
  const appId = readOption(dataset, doc, "appId", "pq-app-id");
  const ingestKey = readOption(dataset, doc, "ingestKey", "pq-ingest-key");
  if (!appId || !ingestKey) return undefined;

  const appVersion = readOption(dataset, doc, "appVersion", "pq-app-version") ?? "0.0.0";
  const endpoint = readOption(dataset, doc, "endpoint", "pq-endpoint");
  const rawEnv = readOption(dataset, doc, "environment", "pq-environment");
  const environment =
    rawEnv === "production" || rawEnv === "testflight" || rawEnv === "debug" ? rawEnv : undefined;

  init({
    appId,
    ingestKey,
    appVersion,
    ...(endpoint !== undefined ? { endpoint } : {}),
    ...(environment !== undefined ? { environment } : {}),
    debug: readBool(readOption(dataset, doc, "debug", "pq-debug"), false),
    dryRun: readBool(readOption(dataset, doc, "dryRun", "pq-dry-run"), false),
    allowWebdriver: readBool(
      readOption(dataset, doc, "allowWebdriver", "pq-allow-webdriver"),
      false,
    ),
  });

  const autoViews = readBool(readOption(dataset, doc, "autoViews", "pq-auto-views"), true);
  const webVitals = readBool(readOption(dataset, doc, "webVitals", "pq-web-vitals"), false);

  const stopViews = autoViews
    ? startAutomaticViews(
        view,
        (pathname) => normalizeSiteRoute(doc, pathname),
        recordWebSession,
      )
    : undefined;
  const stopVitals = webVitals
    ? startWebVitals((name, bucketedValue, unit) => value(name, bucketedValue, { unit }))
    : undefined;

  const onClick = (ev: Event) => {
    const target = ev.target as Element | null;
    const el = target?.closest?.("[data-pq-event],[data-pq-feature]") ?? null;
    if (el === null) return;
    const eventName = el.getAttribute("data-pq-event");
    const featureName = el.getAttribute("data-pq-feature");
    const params = extractClickParams(el);
    if (eventName) {
      event(eventName, params !== undefined ? { params } : undefined);
    } else if (featureName) {
      feature(featureName, params !== undefined ? { params } : undefined);
    }
    if (el.tagName === "A" || el.closest?.("a") !== null) {
      void flush(true);
    }
  };
  doc.addEventListener("click", onClick, true);

  return () => {
    doc.removeEventListener("click", onClick, true);
    stopViews?.();
    stopVitals?.();
  };
}

if (typeof document !== "undefined") {
  bootstrapSite();
}
