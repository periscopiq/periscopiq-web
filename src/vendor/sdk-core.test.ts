import { afterEach, describe, expect, it, vi } from "vitest";

import { retryAfterMs, sendBatch } from "./sdk-core";

afterEach(() => {
  vi.useRealTimers();
});

describe("shared browser transport", () => {
  const options = {
    url: "https://ingest.example.test/v1/ingest",
    apiKey: "test-key",
    idempotencyKey: "00000000-0000-4000-8000-000000000000",
    body: "{}",
  };

  it("limits Retry-After delays to the maximum retry wait", () => {
    expect(retryAfterMs({ get: () => "3600" })).toBe(30_000);
    expect(retryAfterMs({ get: () => "invalid" })).toBeUndefined();
  });

  it("aborts stalled requests and stops after the bounded attempt count", async () => {
    vi.useFakeTimers();
    const requests: AbortSignal[] = [];
    const transport = vi.fn(({ init }: { init: { signal: AbortSignal } }) => {
      requests.push(init.signal);
      return new Promise<never>(() => undefined);
    });

    const sending = sendBatch({
      ...options,
      transport,
      wait: async () => undefined,
    });
    await vi.advanceTimersByTimeAsync(50_000);

    await expect(sending).resolves.toBe("dropped");
    expect(transport).toHaveBeenCalledTimes(5);
    expect(requests.every((signal) => signal.aborted)).toBe(true);
  });

  it("does not retry unauthorized or permanent client errors", async () => {
    const transport = vi
      .fn()
      .mockResolvedValueOnce({ status: 401, headers: { get: () => null } })
      .mockResolvedValueOnce({ status: 400, headers: { get: () => null } });

    await expect(sendBatch({ ...options, transport })).resolves.toBe("unauthorized");
    await expect(sendBatch({ ...options, transport })).resolves.toBe("dropped");
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
