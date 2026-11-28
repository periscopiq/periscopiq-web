export const VERSION = "0.1.0" as const;

const APP_ID = /^app_[A-Za-z0-9_-]{8,64}$/;
const NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const LOCALE = /^[a-z]{2,3}(?:-[A-Za-z]{2,4}){0,3}$/;
const MAX_EVENTS = 100;
const MAX_QUEUE_BATCHES = 10;
const MAX_PARAM_COUNT = 10;
const MAX_BATCH_BYTES = 64 * 1024;
const MAX_SEND_ATTEMPTS = 5;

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
type DeviceClass = "phone" | "tablet" | "desktop" | "tv" | "watch" | "headset";
type Context = {
  platform: "web";
  osMajor: number;
  deviceClass: DeviceClass;
  appVersion: string;
  locale: string;
};
type PendingBatch = {
  payload: string;
  idempotencyKey: string;
};

type UserAgentData = {
  mobile?: boolean;
  getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }>;
};

type BrowserGlobals = {
  navigator?: Navigator & {
    globalPrivacyControl?: boolean;
    userAgentData?: UserAgentData;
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
  appVersion: string;
  endpoint?: string;
  environment?: "production" | "testflight" | "debug";
  batchSize?: number;
  flushIntervalSeconds?: number;
  locale?: string;
  deviceClass?: DeviceClass;
  osMajor?: number;
  debug?: boolean;
} & ({ ingestKey: string; apiKey?: never } | { apiKey: string; ingestKey?: never });

type Config = Required<
  Pick<
    InitOptions,
    "appId" | "appVersion" | "endpoint" | "environment" | "batchSize" | "flushIntervalSeconds"
  >
> & { apiKey: string; debug: boolean };

let config: Config | undefined;
let context: Context | undefined;
let contextReady: Promise<void> = Promise.resolve();
let events: WireEvent[] = [];
let optedOut = false;
let stopped = false;
let flushing = false;
let pendingBatch: PendingBatch | undefined;
let interval: ReturnType<typeof setInterval> | undefined;
let removeListeners: (() => void) | undefined;

const browser = (): BrowserGlobals => globalThis;

const gpc = (): boolean => {
  if (browser().navigator?.globalPrivacyControl !== true) return false;
  optedOut = true;
  events = [];
  pendingBatch = undefined;
  return true;
};

const badNumber = (n: number): boolean =>
  !Number.isFinite(n) || (Number.isInteger(n) && Math.abs(n) >= 2 ** 24) || Math.abs(n) > 1e12;

function diagnostic(message: string): void {
  if (config?.debug) console.warn(`[PeriscopIQ] ${message}`);
}

function cleanup(): void {
  if (interval !== undefined) clearInterval(interval);
  interval = undefined;
  removeListeners?.();
  removeListeners = undefined;
}

function retryDelay(attempt: number): number {
  const maximum = Math.min(500 * 2 ** (attempt - 1), 30_000);
  return Math.floor(Math.random() * maximum);
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get("retry-after");
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeContext(options: InitOptions, ua: UserAgentData | undefined): Context {
  const nav = browser().navigator;
  const locale = options.locale ?? nav?.language;
  if (locale === undefined || !LOCALE.test(locale)) {
    throw new TypeError("invalid locale");
  }
  const osMajor = options.osMajor ?? 0;
  if (!Number.isSafeInteger(osMajor) || osMajor < 0 || osMajor > 999) {
    throw new TypeError("invalid osMajor");
  }
  return {
    platform: "web",
    osMajor,
    deviceClass: options.deviceClass ?? (ua?.mobile === true ? "phone" : "desktop"),
    appVersion: options.appVersion,
    locale,
  };
}

export function init(options: InitOptions): void {
  if ("privacyMode" in options) throw new TypeError("bad init option");
  if (!APP_ID.test(options.appId)) throw new TypeError("invalid appId");
  const ingestKey = options.ingestKey ?? options.apiKey;
  if (ingestKey === undefined || ingestKey.length === 0) {
    throw new TypeError("ingestKey required");
  }
  if (
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(
      options.appVersion,
    )
  ) {
    throw new TypeError("invalid appVersion");
  }
  const endpoint = options.endpoint ?? "https://ingest.periscopiq.com/v1/ingest";
  const endpointUrl = new URL(endpoint);
  if (endpointUrl.protocol !== "https:" || endpointUrl.username || endpointUrl.password) {
    throw new TypeError("invalid endpoint");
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

  cleanup();
  config = {
    appId: options.appId,
    apiKey: ingestKey,
    appVersion: options.appVersion,
    endpoint,
    environment: options.environment ?? "production",
    batchSize,
    flushIntervalSeconds,
    debug: options.debug ?? false,
  };
  const nav = browser().navigator;
  const ua = nav?.userAgentData;
  context = makeContext(options, ua);
  optedOut = nav?.globalPrivacyControl === true;
  stopped = false;
  events = [];
  pendingBatch = undefined;
  flushing = false;
  if (options.osMajor === undefined && ua?.getHighEntropyValues !== undefined) {
    contextReady = ua
      .getHighEntropyValues(["platformVersion"])
      .then(({ platformVersion }) => {
        const major = Number.parseInt(platformVersion ?? "", 10);
        if (Number.isSafeInteger(major) && major >= 0 && major <= 999) context!.osMajor = major;
      })
      .catch(() => diagnostic("client hints unavailable"));
  } else {
    contextReady = Promise.resolve();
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
  if (gpc()) return;
  if (stopped || optedOut) return;
  if (!NAME.test(name) || name.startsWith("app.")) {
    diagnostic("bad name");
    return;
  }
  const ts = options.ts ?? Math.floor(Date.now() / 60_000) * 60;
  if (!Number.isSafeInteger(ts) || ts < 0 || ts > 253_402_300_799 || ts % 60 !== 0) {
    diagnostic("bad ts");
    return;
  }
  const params = options.params;
  if (
    params !== undefined &&
    (params === null ||
      typeof params !== "object" ||
      Array.isArray(params) ||
      Object.keys(params).length > MAX_PARAM_COUNT ||
      Object.entries(params).some(
        ([key, item]) =>
          !/^[A-Za-z][A-Za-z0-9_.-]{0,31}$/.test(key) ||
          key.trim() !== key ||
          (typeof item === "string" && item.length > 100) ||
          (typeof item === "number" && badNumber(item)) ||
          (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean"),
      ))
  ) {
    diagnostic("bad params");
    return;
  }
  if (type === "value" && (value === undefined || badNumber(value))) {
    diagnostic("bad value");
    return;
  }
  const event: WireEvent = { type, name, ts };
  if (params !== undefined) event.params = params;
  if (options.web !== undefined && type === "view") event.web = options.web;
  if (value !== undefined) event.value = value;
  if (unit !== undefined) {
    if (!/^[a-z][a-z0-9_]{0,15}$/.test(unit)) {
      diagnostic("bad unit");
      return;
    }
    event.unit = unit;
  }
  events.push(event);
  const queueLimit = config.batchSize * MAX_QUEUE_BATCHES;
  if (events.length > queueLimit) events.splice(0, events.length - queueLimit);
  if (events.length >= config.batchSize) void flush();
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
  enqueue("value", name, options, value, options?.unit);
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
  flushing = true;
  if (!pageExit) await contextReady;
  if (optedOut || stopped || gpc()) {
    optedOut = true;
    events = [];
    pendingBatch = undefined;
    flushing = false;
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
      flushing = false;
      diagnostic("too large");
      return;
    }
    events.splice(0, batchEvents.length);
    pendingBatch = { payload, idempotencyKey: crypto.randomUUID() };
  }
  const batch = pendingBatch;
  const { payload, idempotencyKey } = batch;
  const nav = browser().navigator;
  try {
    if (pageExit && typeof nav?.sendBeacon === "function") {
      const body = `${active.apiKey}\n${idempotencyKey}\n${payload}`;
      if (
        nav.sendBeacon(
          active.endpoint.replace(/\/v1\/ingest\/?$/, "/v1/ingest/beacon"),
          new Blob([body], { type: "text/plain" }),
        )
      ) {
        pendingBatch = undefined;
        return;
      }
    }
    for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
      if (pendingBatch !== batch || optedOut || stopped) break;
      try {
        const response = await browser().fetch?.(active.endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${active.apiKey}`,
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
          },
          body: payload,
          keepalive: true,
        });
        if (response === undefined) throw new Error("no fetch");
        if (response.status === 202) {
          pendingBatch = undefined;
          break;
        }
        if (response.status === 401) {
          stopped = true;
          events = [];
          diagnostic("bad key");
          break;
        }
        if (attempt < MAX_SEND_ATTEMPTS && (response.status === 429 || response.status >= 500)) {
          await wait(
            response.status === 429
              ? (retryAfterMs(response) ?? retryDelay(attempt))
              : retryDelay(attempt),
          );
          continue;
        }
        diagnostic("dropped");
        break;
      } catch {
        if (attempt < MAX_SEND_ATTEMPTS) {
          await wait(retryDelay(attempt));
          continue;
        }
        diagnostic("dropped");
      }
    }
    if (pendingBatch === batch) pendingBatch = undefined;
  } finally {
    flushing = false;
    if (pendingBatch === undefined && events.length > 0 && !stopped && !optedOut && !active.debug) {
      void flush(pageExit);
    }
  }
}

export function optOut(): void {
  optedOut = true;
  events = [];
  pendingBatch = undefined;
}

/** Internal hook used by the optional SPA tracker to enqueue an aggregate boundary event. */
export function recordWebSession(session: WebSessionEvent): void {
  if (config === undefined || stopped || optedOut) return;
  events.push(session);
  void flush(true);
}

export function optIn(): void {
  if (browser().navigator?.globalPrivacyControl !== true) optedOut = false;
}

export default { init, configure, view, feature, event, value, flush, optOut, optIn };
