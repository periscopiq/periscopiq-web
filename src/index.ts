import { MAX_BATCH_BYTES, MAX_EVENTS_PER_BATCH, sendBatch } from "./vendor/sdk-core.js";

export const VERSION = "0.1.0" as const;

const APP_ID = /^app_[A-Za-z0-9_-]{8,64}$/;
const NAME = /^[a-z][a-z0-9_.]{0,63}$/;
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
type PendingBatch = {
  payload: string;
  idempotencyKey: string;
};

type BrowserGlobals = {
  navigator?: Navigator & {
    globalPrivacyControl?: boolean;
  };
  document?: {
    visibilityState?: string;
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  };
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
  fetch?: typeof fetch;
};

export type InitOptions = {
  appId: string;
  ingestKey: string;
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
};

type Config = Required<
  Pick<
    InitOptions,
    "appId" | "appVersion" | "endpoint" | "environment" | "batchSize" | "flushIntervalSeconds"
  >
> & { ingestKey: string; debug: boolean };

let config: Config | undefined;
let context: Context | undefined;
let events: WireEvent[] = [];
let optedOut = false;
let stopped = false;
let flushing = false;
let generation = 0;
let flushAbortController: AbortController | undefined;
let pendingBatch: PendingBatch | undefined;
let interval: ReturnType<typeof setInterval> | undefined;
let removeListeners: (() => void) | undefined;
const browser = (): BrowserGlobals => globalThis;

const gpc = (): boolean => {
  if (browser().navigator?.globalPrivacyControl !== true) return false;
  optedOut = true;
  events = [];
  pendingBatch = undefined;
  flushAbortController?.abort();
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

function copyParams(value: unknown): Record<string, ParamValue> | undefined | null {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_PARAM_COUNT) return null;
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
  if (events.length > queueLimit) events.splice(0, events.length - queueLimit);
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

function makeContext(options: InitOptions): Context {
  const nav = browser().navigator;
  const locale = options.locale ?? nav?.language ?? "und";
  let normalizedLocale: string;
  try {
    const parsed = new Intl.Locale(locale);
    const language = parsed.language.toLowerCase();
    const region = parsed.region?.toUpperCase();
    normalizedLocale = isIsoRegion(region) ? `${language}-${region}` : language;
  } catch {
    throw new TypeError("invalid locale");
  }
  if (!LOCALE.test(normalizedLocale)) throw new TypeError("invalid locale");
  const osMajor = options.osMajor ?? 0;
  if (!Number.isSafeInteger(osMajor) || osMajor < 0 || osMajor > 999) {
    throw new TypeError("invalid osMajor");
  }
  return {
    platform: options.platform ?? "web",
    osMajor,
    deviceClass: options.deviceClass ?? "other",
    appVersion: options.appVersion,
    locale: normalizedLocale,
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
  if (typeof options.ingestKey !== "string" || options.ingestKey.length === 0) {
    throw new TypeError("ingestKey required");
  }
  if (/[\u0000-\u0020\u007f]/.test(options.ingestKey)) {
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
  const nextContext = makeContext(options);

  flushAbortController?.abort();
  flushAbortController = undefined;
  generation += 1;
  cleanup();
  config = {
    appId: options.appId,
    ingestKey: options.ingestKey,
    appVersion: options.appVersion,
    endpoint,
    environment: options.environment ?? "production",
    batchSize,
    flushIntervalSeconds,
    debug: options.debug ?? false,
  };
  const nav = browser().navigator;
  context = nextContext;
  optedOut ||= nav?.globalPrivacyControl === true;
  stopped = false;
  events = [];
  pendingBatch = undefined;
  flushing = false;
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
    if (stopped || optedOut) return;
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

export async function flush(pageExit = false): Promise<void> {
  const active = config;
  if (
    active === undefined ||
    stopped ||
    optedOut ||
    active.debug ||
    flushing ||
    (events.length === 0 && pendingBatch === undefined)
  ) {
    return;
  }
  if (gpc()) return;
  const activeGeneration = generation;
  flushing = true;
  try {
    if (optedOut || stopped || gpc()) {
      optedOut = true;
      events = [];
      pendingBatch = undefined;
      return;
    }
    if (pendingBatch === undefined) {
      let batchEvents = events.slice(0, Math.min(events.length, active.batchSize));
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
        return;
      }
      const idempotencyKey = createIdempotencyKey();
      events.splice(0, batchEvents.length);
      pendingBatch = { payload, idempotencyKey };
    }
    const batch = pendingBatch;
    const { payload, idempotencyKey } = batch;
    const nav = browser().navigator;
    if (pageExit && typeof nav?.sendBeacon === "function") {
      try {
        const body = `${active.ingestKey}\n${idempotencyKey}\n${payload}`;
        if (
          nav.sendBeacon(
            active.endpoint.replace(/\/v1\/ingest\/?$/, "/v1/ingest/beacon"),
            new Blob([body], { type: "text/plain" }),
          )
        ) {
          pendingBatch = undefined;
          return;
        }
      } catch {
        diagnostic("beacon unavailable");
      }
    }
    const controller = new AbortController();
    flushAbortController = controller;
    const result = await sendBatch({
      url: active.endpoint,
      apiKey: active.ingestKey,
      idempotencyKey,
      body: payload,
      transport: async ({ url, init }) => {
        const response = await browser().fetch?.(url, init);
        if (response === undefined) throw new Error("fetch unavailable");
        return response;
      },
      signal: controller.signal,
      shouldContinue: () =>
        generation === activeGeneration && pendingBatch === batch && !optedOut && !stopped,
    });
    if (generation !== activeGeneration) return;
    if (result === "accepted") pendingBatch = undefined;
    if (result === "unauthorized") {
      stopped = true;
      events = [];
      diagnostic("bad key");
    } else if (result === "dropped") {
      diagnostic("dropped");
    }
    if (pendingBatch === batch) pendingBatch = undefined;
  } catch {
    if (generation === activeGeneration) {
      if (pendingBatch !== undefined) pendingBatch = undefined;
      else if (events.length > 0) events.shift();
      diagnostic("flush failed");
    }
  } finally {
    if (generation === activeGeneration) {
      flushAbortController = undefined;
      flushing = false;
      if (
        pendingBatch === undefined &&
        events.length > 0 &&
        !stopped &&
        !optedOut &&
        !active.debug
      ) {
        void flush(pageExit);
      }
    }
  }
}

export function optOut(): void {
  optedOut = true;
  events = [];
  pendingBatch = undefined;
  flushAbortController?.abort();
}

/** Internal hook used by the optional SPA tracker to enqueue an aggregate boundary event. */
export function recordWebSession(session: WebSessionEvent): void {
  if (config === undefined || stopped || optedOut || gpc()) return;
  if (!validSession(session)) {
    diagnostic("bad session");
    return;
  }
  queueEvent({ ...session }, config.batchSize);
  void flush(true);
}

export function optIn(): void {
  if (browser().navigator?.globalPrivacyControl !== true) optedOut = false;
}

export default {
  init,
  configure,
  view,
  feature,
  event,
  value,
  flush,
  optOut,
  optIn,
};
