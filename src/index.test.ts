import { readFileSync } from "node:fs";
import { createHash, webcrypto } from "node:crypto";
import { runInNewContext } from "node:vm";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import { validateBatch } from "@periscopiq/schemas";
import { sendFirstEvent } from "../examples/quickstart";
import { VERSION, event, flush, init, optIn, optOut, recordWebSession, view } from "./index";
import { assignCohortVariant, chooseWeightedVariant, variant } from "./experiments";
import { startAutomaticViews } from "./spa";

const fixture = JSON.parse(
  readFileSync(new URL("../../schemas/fixtures/valid/zero-id-basic.json", import.meta.url), "utf8"),
) as Record<string, unknown>;
const experimentVectors = JSON.parse(
  readFileSync(new URL("../../schemas/fixtures/experiment-variants.json", import.meta.url), "utf8"),
) as {
  experimentKey: string;
  variants: { name: string; weight: number }[];
  vectors: { clientCohortHash: string; digest: string; variant: string }[];
};
const browserBundle = readFileSync(new URL("../dist/index.iife.js", import.meta.url), "utf8");
const spaBundle = readFileSync(new URL("../dist/spa.iife.js", import.meta.url), "utf8");
const webQuickstart = readFileSync(
  new URL("../../../apps/docs/src/content/docs/get-started/web-quickstart.mdx", import.meta.url),
  "utf8",
);
const cdnIntegrity = JSON.parse(
  readFileSync(new URL("../cdn-integrity.json", import.meta.url), "utf8"),
) as { version: string; scripts: Record<string, string> };

const config = {
  appId: "app_test000000000000000000000000",
  apiKey: "pq_ing_production_123456789012345678901234",
  appVersion: "1.2.3",
  endpoint: "https://ingest.example.test/v1/ingest",
};

const handlers = new Map<string, () => void>();
const cookies: string[] = [];
const storageWrites = vi.fn();
const beacon = vi.fn((_url: string, _body: BodyInit) => true);
const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
  Promise.resolve(new Response(null, { status: 202 })),
);

function installBrowser(gpc = false): void {
  handlers.clear();
  vi.stubGlobal("navigator", {
    language: "en-US",
    globalPrivacyControl: gpc,
    userAgentData: {
      mobile: true,
      getHighEntropyValues: vi.fn(() => Promise.resolve({ platformVersion: "17.3.0" })),
    },
    sendBeacon: beacon,
  });
  vi.stubGlobal("document", {
    visibilityState: "visible",
    addEventListener: (type: string, handler: () => void) => handlers.set(type, handler),
    removeEventListener: (type: string) => handlers.delete(type),
    get cookie() {
      return cookies.join("; ");
    },
    set cookie(value: string) {
      cookies.push(value);
    },
  });
  vi.stubGlobal("addEventListener", (type: string, handler: () => void) =>
    handlers.set(type, handler),
  );
  vi.stubGlobal("removeEventListener", (type: string) => handlers.delete(type));
  vi.stubGlobal("localStorage", { setItem: storageWrites });
  vi.stubGlobal("sessionStorage", { setItem: storageWrites });
  vi.stubGlobal("indexedDB", { open: storageWrites });
  vi.stubGlobal("fetch", fetchMock);
}

describe("@periscopiq/web", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    installBrowser();
  });

  afterEach(() => {
    optOut();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("publishes versioned CDN hashes matching each browser bundle", () => {
    expect(cdnIntegrity.version).toBe(VERSION);
    for (const [filename, expected] of Object.entries(cdnIntegrity.scripts)) {
      const bundle = readFileSync(new URL(`../dist/${filename}`, import.meta.url));
      const actual = `sha384-${createHash("sha384").update(bundle).digest("base64")}`;
      expect(actual).toBe(expected);
    }
  });

  it("builds Zero-ID batches accepted by the shared schema and fixture contract", async () => {
    init(config);
    view("checkout", { params: { source: "email" } });
    await flush();

    expect(validateBatch(fixture).ok).toBe(true);
    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected a JSON request body");
    const body = JSON.parse(requestBody) as Record<string, unknown>;
    expect(validateBatch(body).ok).toBe(true);
    expect(body).toMatchObject({
      ...fixture,
      appId: config.appId,
      sdk: { name: "@periscopiq/web", version: "0.1.0" },
      context: {
        platform: "web",
        osMajor: 17,
        deviceClass: "phone",
        appVersion: "1.2.3",
        locale: "en-US",
      },
      events: [{ type: "view", name: "checkout", params: { source: "email" } }],
    });
  });

  it("uses the shared Cohort bucketing vectors and preserves weighted splits at 100k samples", async () => {
    for (const vector of experimentVectors.vectors) {
      await expect(
        assignCohortVariant(
          vector.clientCohortHash,
          experimentVectors.experimentKey,
          experimentVectors.variants,
        ),
      ).resolves.toBe(vector.variant);
    }

    const names = experimentVectors.variants.map(({ name }) => name);
    const weights = experimentVectors.variants.map(({ weight }) => weight);
    const counts = new Map(names.map((name) => [name, 0]));
    let state = 0x12345678;
    for (let index = 0; index < 100_000; index += 1) {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      const selected = chooseWeightedVariant(state / 2 ** 32, names, weights);
      counts.set(selected, counts.get(selected)! + 1);
    }
    for (const { name, weight } of experimentVectors.variants) {
      const observed = counts.get(name)!;
      const expected = 100_000 * weight;
      const tolerance = 5 * Math.sqrt(100_000 * weight * (1 - weight));
      expect(Math.abs(observed - expected)).toBeLessThan(tolerance);
    }
  });

  it("assigns once per Zero-ID launch and sends one parameterized exposure", async () => {
    init(config);
    const variants = ["control", "treatment"];
    const first = variant("checkout_redesign", variants, [1, 1]);
    expect(variant("checkout_redesign", variants, [1, 1])).toBe(first);
    await flush();

    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected a JSON request body");
    const body = JSON.parse(requestBody) as { events: Array<Record<string, unknown>> };
    expect(body.events).toEqual([
      {
        type: "event",
        name: "experiment.exposure",
        ts: expect.any(Number) as unknown,
        params: { experiment: "checkout_redesign", variant: first },
      },
    ]);
  });

  it("transmits only a referrer hostname and the three allow-listed UTM values", async () => {
    vi.stubGlobal("location", {
      pathname: "/pricing",
      search:
        "?utm_source=launch&utm_medium=email&utm_campaign=fall&email=private%40example.test&token=secret",
    });
    vi.stubGlobal("history", { pushState: vi.fn(), replaceState: vi.fn() });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      referrer: "https://referrer.example.test/path?email=private%40example.test&token=secret",
      addEventListener: (type: string, handler: () => void) => handlers.set(type, handler),
      removeEventListener: (type: string) => handlers.delete(type),
    });
    init(config);
    const stop = startAutomaticViews(
      (name, options) => view(name, options),
      (pathname) => (pathname === "/pricing" ? "page.pricing" : "page.id"),
    );
    await flush();
    stop();

    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected a JSON request body");
    const serialized = requestBody;
    const body = JSON.parse(serialized) as {
      events: Array<{ web?: Record<string, unknown> }>;
    };
    expect(validateBatch(body).ok).toBe(true);
    expect(body.events[0]?.web).toEqual({
      path: "/pricing",
      referrerDomain: "referrer.example.test",
      utmSource: "launch",
      utmMedium: "email",
      utmCampaign: "fall",
    });
    expect(serialized).not.toContain("private@example.test");
    expect(serialized).not.toContain("token");
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("/path");
  });

  it("keeps entry and exit paths in memory and emits only aggregate session buckets", async () => {
    let pathname = "/home";
    vi.stubGlobal("location", {
      get pathname() {
        return pathname;
      },
      search: "",
    });
    vi.stubGlobal("history", {
      pushState: (_data: unknown, _unused: string, url?: string | URL | null) => {
        if (url !== undefined && url !== null)
          pathname = new URL(String(url), "https://site.test").pathname;
      },
      replaceState: vi.fn(),
    });
    init(config);
    const stop = startAutomaticViews(
      (name, options) => view(name, options),
      (path) => (path === "/home" ? "page.home" : "page.about"),
      recordWebSession,
    );
    history.pushState(null, "", "/about");
    handlers.get("pagehide")?.();
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
    stop();

    const requestBody = beacon.mock.calls[0]?.[1];
    if (!(requestBody instanceof Blob)) throw new TypeError("expected a beacon Blob");
    const lines = (await requestBody.text()).split("\n");
    const body = JSON.parse(lines.slice(2).join("\n")) as {
      events: Array<Record<string, unknown>>;
    };
    expect(validateBatch(body).ok).toBe(true);
    expect(body.events).toContainEqual(
      expect.objectContaining({
        type: "session",
        entryPage: "/home",
        exitPage: "/about",
        durationBucket: "lt10s",
        viewsBucket: "2-3",
      }),
    );
    expect(JSON.stringify(body)).not.toContain("sessionId");
    expect(cookies).toEqual([]);
    expect(storageWrites).not.toHaveBeenCalled();
  });

  it("executes the Web quickstart sample and sends its first event", async () => {
    await sendFirstEvent(config);

    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected a JSON request body");
    const body = JSON.parse(requestBody) as Record<string, unknown>;
    expect(validateBatch(body).ok).toBe(true);
    expect(body).toMatchObject({
      appId: config.appId,
      env: "production",
      events: [{ type: "view", name: "quickstart_home" }],
    });
  });

  it("executes the documented script-tag and SPA snippets in browser globals", async () => {
    const htmlExamples = [...webQuickstart.matchAll(/```html\n([\s\S]*?)```/g)].map(
      (match) => match[1] ?? "",
    );
    const inlineScripts = htmlExamples.map((example) =>
      [...example.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1] ?? ""),
    );
    expect(inlineScripts).toHaveLength(2);
    expect(inlineScripts[0]).toHaveLength(1);
    expect(inlineScripts[1]).toHaveLength(1);

    const location = { pathname: "/" };
    const history = {
      pushState: (_data: unknown, _unused: string, url?: string | URL | null) => {
        if (url !== undefined && url !== null)
          location.pathname = new URL(url, "https://app.test").pathname;
      },
      replaceState: (_data: unknown, _unused: string, url?: string | URL | null) => {
        if (url !== undefined && url !== null)
          location.pathname = new URL(url, "https://app.test").pathname;
      },
    };
    const context: Record<string, unknown> = {
      Blob,
      TextEncoder,
      URL,
      URLSearchParams,
      crypto: webcrypto,
      navigator: { language: "en-US", globalPrivacyControl: false },
      document: {
        visibilityState: "visible",
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
      history,
      location,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      fetch: fetchMock,
      setInterval: () => 1,
      clearInterval: () => undefined,
      console,
    };

    runInNewContext(browserBundle, context);
    await runInNewContext(inlineScripts[0]![0]!, context);
    runInNewContext(spaBundle, context);
    runInNewContext(inlineScripts[1]![0]!, context);
    const sdk = context.PeriscopIQ as { flush: () => Promise<void> };
    await sdk.flush();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = fetchMock.mock.calls[0]?.[1]?.body;
    const spaBody = fetchMock.mock.calls[1]?.[1]?.body;
    if (typeof firstBody !== "string" || typeof spaBody !== "string") {
      throw new TypeError("expected JSON request bodies");
    }
    expect(validateBatch(JSON.parse(firstBody)).ok).toBe(true);
    expect(JSON.parse(firstBody)).toMatchObject({
      events: [{ type: "view", name: "quickstart_home" }],
    });
    expect(validateBatch(JSON.parse(spaBody)).ok).toBe(true);
    expect(JSON.parse(spaBody)).toMatchObject({
      events: [{ type: "view", name: "page.home" }],
    });
  });

  it("does not create cookies or use durable browser storage in Zero-ID mode", async () => {
    init(config);
    event("checkout");
    await flush();

    expect(cookies).toEqual([]);
    expect(storageWrites).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("flushes hidden-page events through the authenticated beacon transport", async () => {
    init(config);
    view("checkout");
    Object.defineProperty(document, "visibilityState", { value: "hidden" });
    handlers.get("visibilitychange")?.();
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
    expect(beacon).toHaveBeenCalledOnce();

    const [url, body] = beacon.mock.calls[0]!;
    expect(url).toBe("https://ingest.example.test/v1/ingest/beacon");
    expect(body).toBeInstanceOf(Blob);
    if (!(body instanceof Blob)) throw new TypeError("expected a beacon Blob");
    const lines = (await body.text()).split("\n");
    expect(lines[0]).toBe(config.apiKey);
    expect(lines[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(validateBatch(JSON.parse(lines.slice(2).join("\n"))).ok).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    view("thank_you");
    handlers.get("pagehide")?.();
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
    expect(beacon).toHaveBeenCalledTimes(2);
  });

  it("honors GPC even if the app calls optIn", async () => {
    installBrowser(true);
    init(config);
    optIn();
    view("checkout");
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
  });

  it("discards queued events when the app opts out", async () => {
    init(config);
    view("checkout");
    optOut();
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to keepalive fetch when sendBeacon refuses the payload", async () => {
    beacon.mockReturnValue(false);
    init(config);
    view("checkout");
    await flush(true);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ keepalive: true });
  });

  it("keeps every transmitted batch within the shared wire byte limit", async () => {
    init({ ...config, batchSize: 100 });
    const params = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [`p${index}`, "x".repeat(100)]),
    );
    for (let index = 0; index < 80; index += 1) view(`screen${index}`, { params });
    await flush();

    const body = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string") throw new TypeError("expected a JSON request body");
    expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(64 * 1024);
    expect(validateBatch(JSON.parse(body)).ok).toBe(true);
  });

  it("keeps debug mode capture-only", async () => {
    init({ ...config, debug: true });
    view("checkout");
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
  });

  it("reuses the same idempotency key and payload after a transient failure", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    init({ ...config, batchSize: 2 });
    view("checkout");
    const sending = flush();
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await sending;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = fetchMock.mock.calls[0]![1]!;
    const second = fetchMock.mock.calls[1]![1]!;
    expect(new Headers(first.headers).get("idempotency-key")).toBe(
      new Headers(second.headers).get("idempotency-key"),
    );
    expect(first.body).toBe(second.body);
  });

  it("runs the built IIFE in browser globals without creating storage or cookies", async () => {
    const storage = new Map<string, string>();
    let storageReads = 0;
    let cookieWrites = 0;
    const browserStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    };
    const window = {};
    for (const target of [window]) {
      for (const property of ["localStorage", "sessionStorage", "indexedDB"]) {
        Object.defineProperty(target, property, {
          get: () => {
            storageReads += 1;
            return browserStorage;
          },
        });
      }
    }
    const document = {
      visibilityState: "visible",
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    Object.defineProperty(document, "cookie", {
      get: () => "",
      set: () => {
        cookieWrites += 1;
      },
    });
    const iifeFetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
      Promise.resolve({ status: 202 }),
    );
    const context: Record<string, unknown> = {
      Blob,
      TextEncoder,
      URL,
      crypto: webcrypto,
      navigator: {
        language: "en-US",
        globalPrivacyControl: false,
        userAgentData: {
          mobile: false,
          getHighEntropyValues: () => Promise.resolve({ platformVersion: "17.0.0" }),
        },
        sendBeacon: beacon,
      },
      document,
      window,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      fetch: iifeFetch,
      setInterval: () => 1,
      clearInterval: () => undefined,
      console,
    };
    for (const property of ["localStorage", "sessionStorage", "indexedDB"]) {
      Object.defineProperty(context, property, {
        get: () => {
          storageReads += 1;
          return browserStorage;
        },
      });
    }
    runInNewContext(browserBundle, context);

    const sdk = context.PeriscopIQ as {
      init: (options: Record<string, unknown>) => void;
      view: (name: string) => void;
      flush: () => Promise<void>;
    };
    sdk.init({ ...config, osMajor: 14 });
    sdk.view("checkout");
    await sdk.flush();

    expect(storageReads).toBe(0);
    expect(storage.size).toBe(0);
    expect(cookieWrites).toBe(0);
    const requestBody = iifeFetch.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected a JSON request body");
    expect(validateBatch(JSON.parse(requestBody)).ok).toBe(true);
  });
});
