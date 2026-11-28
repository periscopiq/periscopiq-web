// Vendored from the PeriscopIQ monorepo (@periscopiq/sdk-core). MIT License, Copyright (c) 2026 PeriscopIQ.
export const MAX_EVENTS_PER_BATCH = 100;
export const MAX_BATCH_BYTES = 64 * 1024;
const EVENT_NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
const MAX_SEND_ATTEMPTS = 5;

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
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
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
}): Promise<BatchSendResult> {
  const wait =
    options.wait ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const random = options.random ?? Math.random;

  for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
    if (options.shouldContinue?.() === false) return "cancelled";
    try {
      const response = await options.transport({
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
        },
      });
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
      if (attempt === MAX_SEND_ATTEMPTS) return "dropped";
      await wait(retryDelay(attempt, random));
    }
  }
  return "dropped";
}
