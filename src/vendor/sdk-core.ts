// Vendored from the PeriscopIQ monorepo (@periscopiq/sdk-core). MIT License, Copyright (c) 2026 PeriscopIQ.
export const MAX_EVENTS_PER_BATCH = 100;
export const MAX_BATCH_BYTES = 64 * 1024;
const EVENT_NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
const MAX_SEND_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RETRY_WAIT_MS = 30_000;

export function isValidEventName(name: string): boolean {
  return EVENT_NAME.test(name);
}

export function isValidNumber(value: number): boolean {
  return (
    Number.isFinite(value) &&
    !(Number.isInteger(value) && Math.abs(value) >= 2 ** 24) &&
    Math.abs(value) <= 1e12
  );
}

export function isValidParams(
  params: unknown,
): params is Record<string, string | number | boolean> {
  if (params === undefined) return true;
  if (params === null || typeof params !== "object" || Array.isArray(params)) return false;
  const entries = Object.entries(params);
  return (
    entries.length <= 10 &&
    entries.every(
      ([key, item]) =>
        PARAM_KEY.test(key) &&
        key.trim() === key &&
        (typeof item === "string"
          ? item.length <= 100
          : typeof item === "number"
            ? isValidNumber(item)
            : typeof item === "boolean"),
    )
  );
}

export type TransportResponse = {
  status: number;
  headers: { get(name: string): string | null };
};

export type TransportRequest = {
  url: string;
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    keepalive: true;
    redirect: "error";
    signal: AbortSignal;
  };
};

export type BatchSendResult = "accepted" | "unauthorized" | "dropped" | "cancelled";

export function utf8ByteLength(value: string): number {
  let length = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0)!;
    length += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return length;
}

export function fitBatch<T>(
  events: readonly T[],
  maxEvents: number,
  createPayload: (batchEvents: T[]) => string,
): { events: T[]; payload: string } | undefined {
  let batchEvents = events.slice(0, maxEvents);
  while (batchEvents.length > 0) {
    const payload = createPayload(batchEvents);
    if (utf8ByteLength(payload) <= MAX_BATCH_BYTES) return { events: batchEvents, payload };
    batchEvents = batchEvents.slice(0, -1);
  }
  return undefined;
}

export function retryDelay(attempt: number, random = Math.random): number {
  const maximum = Math.min(500 * 2 ** (attempt - 1), 30_000);
  return Math.floor(random() * maximum);
}

export function retryAfterMs(
  headers: { get(name: string): string | null },
  now = Date.now(),
): number | undefined {
  const value = headers.get("retry-after");
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_WAIT_MS);
  const date = Date.parse(value);
  return Number.isNaN(date)
    ? undefined
    : Math.min(Math.max(0, date - now), MAX_RETRY_WAIT_MS);
}

export async function sendBatch(options: {
  url: string;
  apiKey: string;
  idempotencyKey: string;
  body: string;
  transport: (request: TransportRequest) => Promise<TransportResponse>;
  wait?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  shouldContinue?: () => boolean;
  signal?: AbortSignal;
}): Promise<BatchSendResult> {
  const wait =
    options.wait ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const random = options.random ?? Math.random;

  for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
    if (options.signal?.aborted) return "cancelled";
    if (options.shouldContinue?.() === false) return "cancelled";
    try {
      const controller = new AbortController();
      const abort = () => controller.abort();
      options.signal?.addEventListener("abort", abort, { once: true });
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let response: TransportResponse;
      try {
        response = await Promise.race([
          options.transport({
            url: options.url,
            init: {
              method: "POST",
              headers: {
                authorization: `Bearer ${options.apiKey}`,
                "content-type": "application/json",
                "idempotency-key": options.idempotencyKey,
              },
              body: options.body,
              keepalive: true,
              redirect: "error",
              signal: controller.signal,
            },
          }),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => {
              controller.abort();
              reject(new Error("request timed out"));
            }, REQUEST_TIMEOUT_MS);
          }),
        ]);
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
        options.signal?.removeEventListener("abort", abort);
      }
      if (options.signal?.aborted) return "cancelled";
      if (response.status === 202) return "accepted";
      if (response.status === 401) return "unauthorized";
      if (attempt === MAX_SEND_ATTEMPTS || (response.status !== 429 && response.status < 500)) {
        return "dropped";
      }
      const delay =
        response.status === 429
          ? (retryAfterMs(response.headers) ?? retryDelay(attempt, random))
          : retryDelay(attempt, random);
      await wait(delay);
    } catch {
      if (options.signal?.aborted) return "cancelled";
      if (attempt === MAX_SEND_ATTEMPTS) return "dropped";
      await wait(retryDelay(attempt, random));
    }
  }
  return "dropped";
}

/** Flow namespace grammar: lowercase letter then up to 47 chars of `[a-z0-9_-]` (1-48 chars). */
export const FLOW_NAME_REGEX = /^[a-z][a-z0-9_-]{0,47}$/;
/** Transition stage-name grammar: same bounded vocabulary as an event name. */
export const STAGE_NAME_REGEX = /^[a-z][a-z0-9_.]{0,63}$/;
/** Maximum step index on a transition event. */
export const MAX_STEP_INDEX = 20;
/** Maximum params on a transition event — only low-cardinality segmentation keys. */
export const MAX_TRANSITION_PARAMS = 2;

export type TransitionParamValue = string | number | boolean;
export type TransitionEvent = {
  type: "transition";
  ts: number;
  flow: string;
  from: string;
  to: string;
  stepIndex?: number;
  params?: Record<string, TransitionParamValue>;
};

export function isValidFlowName(flow: string): boolean {
  return FLOW_NAME_REGEX.test(flow);
}

export function isValidStageName(stage: string): boolean {
  // The reserved `app.*` namespace is the server's; ordinary event paths reject it.
  return STAGE_NAME_REGEX.test(stage) && !stage.startsWith("app.");
}

export function isValidStepIndex(stepIndex: unknown): stepIndex is number {
  return (
    typeof stepIndex === "number" &&
    Number.isInteger(stepIndex) &&
    stepIndex >= 1 &&
    stepIndex <= MAX_STEP_INDEX
  );
}

export function isValidTransitionParams(
  params: unknown,
): params is Record<string, TransitionParamValue> {
  if (params === undefined) return true;
  if (params === null || typeof params !== "object" || Array.isArray(params)) return false;
  const entries = Object.entries(params);
  return (
    entries.length <= MAX_TRANSITION_PARAMS &&
    entries.every(
      ([key, item]) =>
        PARAM_KEY.test(key) &&
        key.trim() === key &&
        (typeof item === "string"
          ? item.length <= 100
          : typeof item === "number"
            ? isValidNumber(item)
            : typeof item === "boolean"),
    )
  );
}

/**
 * Build a wire-valid transition event, or undefined when the caller's input is invalid
 * (the caller drops, never crashes — matching the SDK contract for malformed events).
 * `ts` is quantized to the minute unless an explicit multiple-of-60 value is supplied.
 */
export function buildTransitionEvent(options: {
  flow: string;
  from: string;
  to: string;
  stepIndex?: number;
  params?: Record<string, TransitionParamValue>;
  ts?: number;
}): TransitionEvent | undefined {
  const { flow, from, to } = options;
  if (!isValidFlowName(flow)) return undefined;
  if (!isValidStageName(from) || !isValidStageName(to)) return undefined;
  if (options.stepIndex !== undefined && !isValidStepIndex(options.stepIndex)) return undefined;
  if (!isValidTransitionParams(options.params)) return undefined;
  const ts = options.ts ?? Math.floor(Date.now() / 60_000) * 60;
  if (!Number.isSafeInteger(ts) || ts < 0 || ts > 253_402_300_799 || ts % 60 !== 0) {
    return undefined;
  }
  const event: TransitionEvent = { type: "transition", ts, flow, from, to };
  if (options.stepIndex !== undefined) event.stepIndex = options.stepIndex;
  if (options.params !== undefined) {
    event.params = { ...options.params };
  }
  return event;
}
