import { MAX_BATCH_BYTES, MAX_EVENTS_PER_BATCH, sendBatch } from "./vendor/sdk-core.js";

export const VERSION = "0.1.0" as const;

const APP_ID = /^app_[A-Za-z0-9_-]{8,64}$/;
const NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const FLOW_NAME = /^[a-z][a-z0-9_-]{0,47}$/;
const LOCALE = /^[a-z]{2,3}(?:-[A-Za-z]{2,4}){0,3}$/;
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
const SENSITIVE_KEY =
  /^(?:id|user_?id|account_?id|customer_?id|visitor_?id|client_?id|session_?id|device_?id|email|phone|address|ip|ip_address|token|uuid|identifier)$/i;
const SENSITIVE_VALUE =
  /(?:[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\d{7,}|(?:\d{1,3}\.){3}\d{1,3}|(?:^|[\s\[])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:$|[\s\]])|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|https?:\/\/|www\.)/i;
const WEB_PATH = /^\/(?:[a-z0-9._~-]{1,64}(?:\/[a-z0-9._~-]{1,64})*)?$/;
const WEB_DOMAIN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/;
const WEB_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const WEB_KEYS = new Set(["path", "referrerDomain", "utmSource", "utmMedium", "utmCampaign"]);
const SESSION_KEYS = new Set([
  "type",
  "ts",
  "durationBucket",
  "viewsBucket",
  "entryPage",
  "exitPage",
]);
const SESSION_DURATIONS = new Set([
  "lt10s",
  "10-30s",
  "30s-1m",
  "1-3m",
  "3-10m",
  "10-30m",
  "30m+",
]);
const SESSION_VIEWS = new Set(["0", "1", "2-3", "4-6", "7-10", "11-20", "21+"]);
const ENVIRONMENTS = new Set(["production", "testflight", "debug"]);
const PLATFORMS = new Set(["web", "macos", "windows", "linux"]);
const DEVICE_CLASSES = new Set(["phone", "tablet", "desktop", "tv", "watch", "headset", "other"]);
const NON_ISO_REGIONS = new Set([
  "AC",
  "CP",
  "DG",
  "EA",
  "EU",
  "EZ",
  "IC",
  "QO",
  "TA",
  "UN",
  "XA",
  "XB",
  "XK",
  "ZZ",
]);
const INIT_OPTIONS = new Set([
  "appId",
  "ingestKey",
  "apiKey",
  "appVersion",
  "platform",
  "endpoint",
  "environment",
  "batchSize",
  "flushIntervalSeconds",
  "locale",
  "deviceClass",
  "osMajor",
  "debug",
  "dryRun",
  "allowWebdriver",
]);
const MAX_EVENTS = MAX_EVENTS_PER_BATCH;
const MAX_QUEUE_BATCHES = 10;
const MAX_PARAM_COUNT = 10;

type ParamValue = string | number | boolean;
export type WebPageContext = {
  path: string;
  referrerDomain?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
};
type EventOptions = { ts?: number; params?: Record<string, ParamValue>; web?: WebPageContext };
type WireEvent =
  | {
      type: "view" | "feature" | "event" | "value";
      name: string;
      ts: number;
      params?: Record<string, ParamValue>;
      value?: number;
      unit?: string;
      web?: WebPageContext;
    }
  | {
      type: "session";
      ts: number;
      durationBucket: "lt10s" | "10-30s" | "30s-1m" | "1-3m" | "3-10m" | "10-30m" | "30m+";
      viewsBucket: "0" | "1" | "2-3" | "4-6" | "7-10" | "11-20" | "21+";
      entryPage: string;
      exitPage: string;
    }
  | {
      type: "transition";
      ts: number;
      flow: string;
      from: string;
      to: string;
      stepIndex?: number;
      params?: Record<string, ParamValue>;
    };
export type WebSessionEvent = Extract<WireEvent, { type: "session" }>;
type DeviceClass = "phone" | "tablet" | "desktop" | "tv" | "watch" | "headset" | "other";
type Context = {
  platform: "web" | "macos" | "windows" | "linux";
  osMajor: number;
  deviceClass: DeviceClass;
  appVersion: string;
  locale: string;
};
type Drain = {
  done: Promise<void>;
  finish: () => void;
  pageExit: boolean;
  wake?: () => void;
  controller: AbortController;
};

type UserAgentData = {
  mobile?: boolean;
  getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }>;
};

type BrowserGlobals = {
  navigator?: Navigator & {
    globalPrivacyControl?: boolean;
    userAgentData?: UserAgentData;
    maxTouchPoints?: number;
    userAgent?: string;
    webdriver?: boolean;
  };
  document?: {
    visibilityState?: string;
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  };
  matchMedia?: (query: string) => { matches: boolean };
  screen?: { width?: number; height?: number };
  innerWidth?: number;
  innerHeight?: number;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
  fetch?: typeof fetch;
};

export type InitOptions = {
  appId: string;
  appVersion: string;
  platform?: Context["platform"];
  endpoint?: string;
  environment?: "production" | "testflight" | "debug";
  batchSize?: number;
  flushIntervalSeconds?: number;
  locale?: string;
  deviceClass?: DeviceClass;
  osMajor?: number;
  debug?: boolean;
  dryRun?: boolean;
  allowWebdriver?: boolean;
} & ({ ingestKey: string; apiKey?: never } | { apiKey: string; ingestKey?: never });

type Config = Required<
  Pick<
    InitOptions,
    "appId" | "appVersion" | "endpoint" | "environment" | "batchSize" | "flushIntervalSeconds"
  >
> & { ingestKey: string; debug: boolean; dryRun: boolean; allowWebdriver: boolean };

let config: Config | undefined;
let context: Context | undefined;
let contextReady: Promise<void> | undefined;
let events: WireEvent[] = [];
let optedOut = false;
let stopped = false;
let drain: Drain | undefined;
let overflow = 0;
let retryAt = 0;
let generation = 0;
let interval: ReturnType<typeof setInterval> | undefined;
let removeListeners: (() => void) | undefined;
const browser = (): BrowserGlobals => globalThis;

const gpc = (): boolean => {
  if (browser().navigator?.globalPrivacyControl !== true) return false;
  optOut();
  return true;
};

const badNumber = (n: number): boolean =>
  !Number.isFinite(n) || (Number.isInteger(n) && Math.abs(n) >= 2 ** 24) || Math.abs(n) > 1e12;

function validWebContext(value: unknown): value is WebPageContext {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const web = value as Record<string, unknown>;
  if (Object.keys(web).some((key) => !WEB_KEYS.has(key))) {
    return false;
  }
  if (!validPagePath(web.path)) return false;
  if (
    web.referrerDomain !== undefined &&
    (typeof web.referrerDomain !== "string" ||
      !WEB_DOMAIN.test(web.referrerDomain) ||
      /^(?:\d{1,3}\.){3}\d{1,3}$/.test(web.referrerDomain))
  ) {
    return false;
  }
  return ["utmSource", "utmMedium", "utmCampaign"].every(
    (key) =>
      web[key] === undefined ||
      (typeof web[key] === "string" &&
        WEB_TOKEN.test(web[key]) &&
        !SENSITIVE_VALUE.test(web[key])),
  );
}

function validPagePath(value: unknown): value is string {
  return typeof value === "string" && WEB_PATH.test(value) && !SENSITIVE_VALUE.test(value);
}

function validSession(value: unknown): value is WebSessionEvent {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const session = value as Record<string, unknown>;
  return (
    Object.keys(session).every((key) => SESSION_KEYS.has(key)) &&
    session.type === "session" &&
    Number.isSafeInteger(session.ts) &&
    (session.ts as number) >= 0 &&
    (session.ts as number) <= 253_402_300_799 &&
    (session.ts as number) % 60 === 0 &&
    typeof session.durationBucket === "string" &&
    SESSION_DURATIONS.has(session.durationBucket) &&
    typeof session.viewsBucket === "string" &&
    SESSION_VIEWS.has(session.viewsBucket) &&
    validPagePath(session.entryPage) &&
    validPagePath(session.exitPage)
  );
}

function copyParams(value: unknown, max = MAX_PARAM_COUNT): Record<string, ParamValue> | undefined | null {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > max) return null;
  const params: Record<string, ParamValue> = {};
  for (const [key, item] of entries) {
    if (!PARAM_KEY.test(key) || key.trim() !== key || SENSITIVE_KEY.test(key)) return null;
    if (typeof item === "string") {
      if (item.length > 100 || SENSITIVE_VALUE.test(item)) return null;
      params[key] = item;
    } else if (typeof item === "number" && !badNumber(item)) {
      params[key] = item;
    } else if (typeof item === "boolean") {
      params[key] = item;
    } else {
      return null;
    }
  }
  return params;
}

function queueEvent(event: WireEvent, batchSize: number): void {
  events.push(event);
  const queueLimit = batchSize * MAX_QUEUE_BATCHES;
  if (events.length > queueLimit) {
    overflow += events.length - queueLimit;
    events.splice(0, events.length - queueLimit);
  }
}

function diagnostic(message: string): void {
  if (config?.debug) console.warn(`[PeriscopIQ] ${message}`);
}

function cleanup(): void {
  if (interval !== undefined) clearInterval(interval);
  interval = undefined;
  removeListeners?.();
  removeListeners = undefined;
}

const webdriverSuppressed = (): boolean =>
  config !== undefined && browser().navigator?.webdriver === true && !config.allowWebdriver;

function formatUuidV4(bytes: Uint8Array): string {
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function createIdempotencyKey(): string {
  try {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
    if (typeof cryptoApi?.getRandomValues === "function") {
      return formatUuidV4(cryptoApi.getRandomValues(new Uint8Array(16)));
    }
  } catch {
    // fall through to the non-crypto generator
  }
  const bytes = new Uint8Array(16);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256);
  }
  return formatUuidV4(bytes);
}

function isIsoRegion(region: string | undefined): region is string {
  if (region === undefined || !/^[A-Z]{2}$/.test(region) || NON_ISO_REGIONS.has(region)) {
    return false;
  }
  try {
    const name = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }).of(region);
    return name !== undefined && name !== region && name !== "Unknown Region";
  } catch {
    return false;
  }
}

function detectDeviceClass(
  options: InitOptions,
  nav: BrowserGlobals["navigator"],
  ua: UserAgentData | undefined,
): DeviceClass {
  if (options.deviceClass !== undefined) return options.deviceClass;
  if (ua?.mobile === true) return "phone";
  const uaStr = nav?.userAgent ?? "";
  if (
    /\b(?:smart-?tv|appletv|web0s|tizen|crkey|googletv|android\s+tv|bravia|roku|firetv|aft[a-z0-9]+)\b/i.test(
      uaStr,
    )
  ) {
    return "tv";
  }
  const b = browser();
  const coarse =
    b.matchMedia?.("(pointer: coarse)")?.matches === true || (nav?.maxTouchPoints ?? 0) > 0;
  const minSide = Math.min(
    b.screen?.width || b.innerWidth || 0,
    b.screen?.height || b.innerHeight || 0,
  );
  if (coarse) {
    if (
      (minSide > 0 && minSide < 768) ||
      /\b(?:iphone|ipod|android.*mobile|mobile)\b/i.test(uaStr)
    ) {
      return "phone";
    }
    if (minSide >= 768 || /\b(?:ipad|tablet)\b/i.test(uaStr)) return "tablet";
    return "phone";
  }
  return "desktop";
}

function normalizeLocale(raw: string): string | undefined {
  const cleaned = raw.trim().replaceAll("_", "-");
  if (!cleaned) return undefined;
  try {
    const loc = new Intl.Locale(cleaned);
    const parts = [loc.language.toLowerCase()];
    if (loc.script) {
      parts.push(loc.script[0]!.toUpperCase() + loc.script.slice(1).toLowerCase());
    }
    const region = loc.region?.toUpperCase();
    if (isIsoRegion(region)) {
      parts.push(region);
    }
    const candidate = parts.join("-");
    return LOCALE.test(candidate) ? candidate : undefined;
  } catch {
    const stripped = cleaned.split(/-(?:u|t|x)(?:-|$)/i)[0] ?? "";
    const candidate = stripped.split("-").filter(Boolean).slice(0, 3).join("-");
    return LOCALE.test(candidate) ? candidate : undefined;
  }
}

function makeContext(options: InitOptions, ua: UserAgentData | undefined): Context {
  const nav = browser().navigator;
  let locale: string;
  if (options.locale !== undefined) {
    if (typeof options.locale !== "string") throw new TypeError("invalid locale");
    const normalized = normalizeLocale(options.locale);
    if (normalized === undefined) throw new TypeError("invalid locale");
    locale = normalized;
  } else {
    const normalized = typeof nav?.language === "string" ? normalizeLocale(nav.language) : undefined;
    locale = normalized ?? "und";
  }
  const osMajor = options.osMajor ?? 0;
  if (!Number.isSafeInteger(osMajor) || osMajor < 0 || osMajor > 999) {
    throw new TypeError("invalid osMajor");
  }
  return {
    platform: options.platform ?? "web",
    osMajor,
    deviceClass: detectDeviceClass(options, nav, ua),
    appVersion: options.appVersion,
    locale,
  };
}

export function init(options: InitOptions): void {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("invalid options");
  }
  if (Object.keys(options).some((key) => !INIT_OPTIONS.has(key))) {
    throw new TypeError("bad init option");
  }
  if ("privacyMode" in options) throw new TypeError("bad init option");
  if (typeof options.appId !== "string" || !APP_ID.test(options.appId)) {
    throw new TypeError("invalid appId");
  }
  const ingestKey = options.ingestKey ?? options.apiKey;
  if (typeof ingestKey !== "string" || ingestKey.length === 0) {
    throw new TypeError("ingestKey required");
  }
  if (/[\u0000-\u0020\u007f]/.test(ingestKey)) {
    throw new TypeError("invalid ingestKey");
  }
  if (
    typeof options.appVersion !== "string" ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(
      options.appVersion,
    )
  ) {
    throw new TypeError("invalid appVersion");
  }
  const endpoint = options.endpoint ?? "https://ingest.periscopiq.com/v1/ingest";
  if (typeof endpoint !== "string") throw new TypeError("invalid endpoint");
  const endpointUrl = new URL(endpoint);
  if (
    endpointUrl.protocol !== "https:" ||
    endpointUrl.username ||
    endpointUrl.password ||
    endpointUrl.pathname !== "/v1/ingest" ||
    endpointUrl.search !== "" ||
    endpointUrl.hash !== ""
  ) {
    throw new TypeError("invalid endpoint");
  }
  if (options.environment !== undefined && !ENVIRONMENTS.has(options.environment)) {
    throw new TypeError("invalid environment");
  }
  if (options.platform !== undefined && !PLATFORMS.has(options.platform)) {
    throw new TypeError("invalid platform");
  }
  if (options.deviceClass !== undefined && !DEVICE_CLASSES.has(options.deviceClass)) {
    throw new TypeError("invalid deviceClass");
  }
  if (options.debug !== undefined && typeof options.debug !== "boolean") {
    throw new TypeError("invalid debug");
  }
  if (options.dryRun !== undefined && typeof options.dryRun !== "boolean") {
    throw new TypeError("invalid dryRun");
  }
  if (options.allowWebdriver !== undefined && typeof options.allowWebdriver !== "boolean") {
    throw new TypeError("invalid allowWebdriver");
  }
  const batchSize = options.batchSize ?? 25;
  const flushIntervalSeconds = options.flushIntervalSeconds ?? 30;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_EVENTS) {
    throw new TypeError("invalid batchSize");
  }
  if (
    !Number.isInteger(flushIntervalSeconds) ||
    flushIntervalSeconds < 1 ||
    flushIntervalSeconds > 600
  ) {
    throw new TypeError("invalid flushIntervalSeconds");
  }
  const nav = browser().navigator;
  const ua = nav?.userAgentData;
  const nextContext = makeContext(options, ua);

  generation += 1;
  discardQueue();
  cleanup();
  config = {
    appId: options.appId,
    ingestKey,
    appVersion: options.appVersion,
    endpoint,
    environment: options.environment ?? "production",
    batchSize,
    flushIntervalSeconds,
    debug: options.debug ?? false,
    dryRun: options.dryRun ?? false,
    allowWebdriver: options.allowWebdriver ?? false,
  };
  if (nav?.webdriver === true && !config.allowWebdriver) {
    diagnostic("webdriver suppressed");
  }
  context = nextContext;
  optedOut ||= nav?.globalPrivacyControl === true;
  stopped = false;
  if (options.osMajor === undefined && ua?.getHighEntropyValues !== undefined) {
    const activeGeneration = generation;
    contextReady = ua
      .getHighEntropyValues(["platformVersion"])
      .then(({ platformVersion }) => {
        if (generation !== activeGeneration) return;
        const major = Number.parseInt(platformVersion ?? "", 10);
        if (Number.isSafeInteger(major) && major >= 0 && major <= 999) context!.osMajor = major;
      })
      .catch(() => diagnostic("client hints unavailable"))
      .finally(() => {
        if (generation === activeGeneration) contextReady = undefined;
      });
  } else {
    contextReady = undefined;
  }
  const doc = browser().document;
  const win = browser();
  if (doc !== undefined && win.addEventListener !== undefined) {
    const onHidden = () => {
      if (doc.visibilityState === "hidden") queueMicrotask(() => void flush(true));
    };
    const onPageHide = () => queueMicrotask(() => void flush(true));
    doc.addEventListener("visibilitychange", onHidden);
    win.addEventListener("pagehide", onPageHide);
    removeListeners = () => {
      doc.removeEventListener("visibilitychange", onHidden);
      win.removeEventListener?.("pagehide", onPageHide);
    };
  }
  interval = setInterval(() => void flush(), flushIntervalSeconds * 1000);
}

export const configure = init;

function enqueue(
  type: "view" | "feature" | "event" | "value",
  name: string,
  options: EventOptions = {},
  value?: number,
  unit?: string,
): void {
  if (config === undefined) throw new Error("init() required");
  try {
    if (gpc()) return;
    if (stopped || optedOut || webdriverSuppressed()) return;
    if (
      typeof name !== "string" ||
      !NAME.test(name) ||
      name.startsWith("app.") ||
      SENSITIVE_VALUE.test(name)
    ) {
      diagnostic("bad name");
      return;
    }
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      diagnostic("bad options");
      return;
    }
    const allowed = type === "value" ? ["ts", "params", "unit"] : ["ts", "params"];
    if (type === "view") allowed.push("web");
    if (Object.keys(options).some((key) => !allowed.includes(key))) {
      diagnostic("bad options");
      return;
    }
    const ts = options.ts ?? Math.floor(Date.now() / 60_000) * 60;
    if (!Number.isSafeInteger(ts) || ts < 0 || ts > 253_402_300_799 || ts % 60 !== 0) {
      diagnostic("bad ts");
      return;
    }
    const params = copyParams(options.params);
    if (params === null) {
      diagnostic("bad params");
      return;
    }
    if (type === "value" && (value === undefined || badNumber(value))) {
      diagnostic("bad value");
      return;
    }
    let web: WebPageContext | undefined;
    if (options.web !== undefined) {
      if (type !== "view" || !validWebContext(options.web)) {
        diagnostic("bad web");
        return;
      }
      web = {
        path: options.web.path,
        ...(options.web.referrerDomain === undefined
          ? {}
          : { referrerDomain: options.web.referrerDomain }),
        ...(options.web.utmSource === undefined ? {} : { utmSource: options.web.utmSource }),
        ...(options.web.utmMedium === undefined ? {} : { utmMedium: options.web.utmMedium }),
        ...(options.web.utmCampaign === undefined ? {} : { utmCampaign: options.web.utmCampaign }),
      };
    }
    if (type === "value" && unit !== undefined && !/^[a-z][a-z0-9_]{0,15}$/.test(unit)) {
      diagnostic("bad unit");
      return;
    }
    const event: WireEvent = { type, name, ts };
    if (params !== undefined) event.params = params;
    if (web !== undefined) event.web = web;
    if (value !== undefined) event.value = value;
    if (unit !== undefined) event.unit = unit;
    queueEvent(event, config.batchSize);
    if (events.length >= config.batchSize) void flush();
  } catch {
    diagnostic("invalid event");
  }
}

export function view(name: string, options?: EventOptions): void {
  enqueue("view", name, options);
}

export function feature(name: string, options?: EventOptions): void {
  enqueue("feature", name, options);
}

export function event(name: string, options?: EventOptions): void {
  enqueue("event", name, options);
}

export function value(
  name: string,
  value: number,
  options?: EventOptions & { unit?: string },
): void {
  try {
    enqueue("value", name, options, value, options?.unit);
  } catch {
    diagnostic("invalid event");
  }
}

export type TransitionOptions = {
  stepIndex?: number;
  params?: Record<string, ParamValue>;
  ts?: number;
};

/**
 * Send a Zero-ID transition event: an aggregate-only stage→stage edge inside one named flow.
 * Never carries cohortHash (aggregate-only by design). Malformed input is dropped with a
 * debug diagnostic, never sent.
 */
export function transition(
  flow: string,
  from: string,
  to: string,
  options: TransitionOptions = {},
): void {
  if (config === undefined) throw new Error("init() required");
  try {
    if (gpc()) return;
    if (stopped || optedOut || webdriverSuppressed()) return;
    if (typeof flow !== "string" || !FLOW_NAME.test(flow) || SENSITIVE_VALUE.test(flow)) {
      diagnostic("bad flow name");
      return;
    }
    if (
      typeof from !== "string" ||
      !NAME.test(from) ||
      from.startsWith("app.") ||
      SENSITIVE_VALUE.test(from) ||
      typeof to !== "string" ||
      !NAME.test(to) ||
      to.startsWith("app.") ||
      SENSITIVE_VALUE.test(to)
    ) {
      diagnostic("bad stage");
      return;
    }
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      diagnostic("bad options");
      return;
    }
    if (Object.keys(options).some((key) => key !== "stepIndex" && key !== "params" && key !== "ts")) {
      diagnostic("bad options");
      return;
    }
    if (
      options.stepIndex !== undefined &&
      (!Number.isInteger(options.stepIndex) || options.stepIndex < 1 || options.stepIndex > 20)
    ) {
      diagnostic("bad stepIndex");
      return;
    }
    const params = copyParams(options.params, 2);
    if (params === null) {
      diagnostic("bad params");
      return;
    }
    const ts = options.ts ?? Math.floor(Date.now() / 60_000) * 60;
    if (!Number.isSafeInteger(ts) || ts < 0 || ts > 253_402_300_799 || ts % 60 !== 0) {
      diagnostic("bad ts");
      return;
    }
    const event: WireEvent = { type: "transition", ts, flow, from, to };
    if (options.stepIndex !== undefined) event.stepIndex = options.stepIndex;
    if (params !== undefined) event.params = params;
    queueEvent(event, config.batchSize);
    if (events.length >= config.batchSize) void flush();
  } catch {
    diagnostic("invalid event");
  }
}

function makePayload(active: Config, batchEvents: WireEvent[]): string {
  return JSON.stringify({
    v: 1,
    appId: active.appId,
    env: active.environment,
    sdk: { name: "@periscopiq/web", version: VERSION },
    privacyMode: "zero_id",
    context,
    events: batchEvents,
  });
}

/** Number of events evicted by the memory cap since init or opt-out. */
export function getQueueOverflowCount(): number {
  return gpc() ? 0 : overflow;
}

function discardQueue(): void {
  events = [];
  overflow = 0;
  retryAt = 0;
  const previous = drain;
  drain = undefined;
  previous?.wake?.();
  previous?.controller?.abort();
  previous?.finish();
}

/** Join the current drain, including automatic sends and subsequent queued batches. */
export function flush(pageExit = false): Promise<void> {
  const active = config;
  if (!active || gpc() || stopped || optedOut || active.dryRun || webdriverSuppressed()) {
    return Promise.resolve();
  }
  if (drain) {
    if (pageExit) drain.pageExit = true;
    return drain.done;
  }
  if (!events.length) return Promise.resolve();
  // Install ownership before invoking browser APIs. A synchronous callback may
  // enqueue more events or ask to flush while the first request is starting.
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  drain = { done, finish, pageExit, controller: new AbortController() };
  void drainQueue(active, drain);
  return done;
}

// Retry-After is a minimum, independent of the backoff cap. Split delays
// exceeding the browser timer range, and wake immediately after cancellation.
async function waitForRetry(owner: Drain, delay = 0): Promise<void> {
  const until = Math.max(retryAt, Date.now() + delay);
  while (drain === owner && Date.now() < until) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(2147483647, until - Date.now()));
      owner.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

async function drainQueue(active: Config, owner: Drain): Promise<void> {
  try {
    if (!owner.pageExit && contextReady) await contextReady;
    while (
      drain === owner &&
      events.length &&
      !stopped &&
      !optedOut &&
      !webdriverSuppressed() &&
      !gpc()
    ) {
      // Also honor a 429 received on the final attempt of the previous batch.
      if (retryAt > Date.now()) {
        await waitForRetry(owner);
        continue;
      }
      let dequeued = false;
      try {
        let batchEvents = events.slice(0, active.batchSize);
        let payload = makePayload(active, batchEvents);
        while (
          batchEvents.length > 1 &&
          new TextEncoder().encode(payload).byteLength > MAX_BATCH_BYTES
        ) {
          batchEvents = batchEvents.slice(0, -1);
          payload = makePayload(active, batchEvents);
        }
        if (new TextEncoder().encode(payload).byteLength > MAX_BATCH_BYTES) {
          events.shift();
          diagnostic("too large");
          continue;
        }
        const idempotencyKey = createIdempotencyKey();
        events.splice(0, batchEvents.length);
        dequeued = true;
        const nav = browser().navigator;
        if (owner.pageExit && typeof nav?.sendBeacon === "function") {
          try {
            const body = `${active.ingestKey}\n${idempotencyKey}\n${payload}`;
            if (
              nav.sendBeacon(
                active.endpoint.replace(/\/v1\/ingest\/?$/, "/v1/ingest/beacon"),
                new Blob([body], { type: "text/plain" }),
              )
            )
              continue;
          } catch {
            diagnostic("beacon unavailable");
          }
        }
        const result = await sendBatch({
          url: active.endpoint,
          apiKey: active.ingestKey,
          idempotencyKey,
          body: payload,
          wait: (ms) => waitForRetry(owner, ms),
          signal: owner.controller.signal,
          transport: async ({ url, init }) => {
            const response = await browser().fetch?.(url, init);
            if (response === undefined) throw new Error("fetch unavailable");
            if (response.status === 429 && drain === owner) {
              const value = response.headers.get("retry-after");
              if (value !== null) {
                const delay = Number(value);
                retryAt =
                  Number.isFinite(delay) && delay >= 0
                    ? Date.now() + 1000 * delay
                    : Date.parse(value) || 0;
              }
            }
            return response;
          },
          shouldContinue: () => drain === owner && !optedOut && !stopped && !gpc(),
        });
        if (drain !== owner) return;
        if (result === "unauthorized") {
          stopped = true;
          events = [];
          diagnostic("bad key");
        } else if (result === "dropped") {
          diagnostic("dropped");
        }
      } catch {
        if (drain !== owner) return;
        if (!dequeued) events.shift();
        diagnostic("flush failed");
      }
    }
  } finally {
    if (drain === owner) drain = undefined;
    owner.finish();
  }
}

export function optOut(): void {
  optedOut = true;
  discardQueue();
}

/** Internal hook used by the optional SPA tracker to enqueue an aggregate boundary event. */
export function recordWebSession(session: WebSessionEvent): void {
  if (config === undefined || stopped || optedOut || gpc() || webdriverSuppressed()) return;
  if (!validSession(session)) {
    diagnostic("bad session");
    return;
  }
  queueEvent({ ...session }, config.batchSize);
  void flush(true);
}

export function optIn(): void {
  if (!gpc()) optedOut = false;
}

export default {
  init,
  configure,
  view,
  feature,
  event,
  value,
  transition,
  flush,
  getQueueOverflowCount,
  optOut,
  optIn,
};
