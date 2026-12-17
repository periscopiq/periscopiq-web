import { existsSync, readFileSync } from "node:fs";
import { createHash, webcrypto } from "node:crypto";
import { runInNewContext } from "node:vm";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import { validateBatch } from "../test/vendor/schemas";
import { sendFirstEvent } from "../examples/quickstart";
import {
  VERSION,
  event,
  flush,
  getQueueOverflowCount,
  init,
  optIn,
  optOut,
  recordWebSession,
  transition,
  view,
} from "./index";
import { chooseWeightedVariant, variant } from "./experiments";
import { startAutomaticViews } from "./spa";

const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/valid/zero-id-basic.json", import.meta.url), "utf8"),
) as Record<string, unknown>;
const browserBundle = readFileSync(new URL("../dist/index.iife.js", import.meta.url), "utf8");
const spaBundle = readFileSync(new URL("../dist/spa.iife.js", import.meta.url), "utf8");
const webQuickstart = readFileSync(
  new URL("../docs/web-quickstart.mdx", import.meta.url),
  "utf8",
);
const cdnIntegrity = JSON.parse(
  readFileSync(new URL("../cdn-integrity.json", import.meta.url), "utf8"),
) as { version: string; scripts: Record<string, string> };

const config = {
  appId: "app_test000000000000000000000000",
  ingestKey: "pq_ing_production_123456789012345678901234",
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
const highEntropyHints = vi.fn(() => Promise.resolve({ platformVersion: "17.3.0" }));

function installBrowser(gpc = false): void {
  handlers.clear();
  vi.stubGlobal("navigator", {
    language: "en-US",
    globalPrivacyControl: gpc,
    userAgentData: {
      mobile: true,
      getHighEntropyValues: highEntropyHints,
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
    optIn();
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
    expect(webQuickstart).toContain(`integrity="${cdnIntegrity.scripts["index.iife.js"]}"`);
    expect(webQuickstart).toContain(`integrity="${cdnIntegrity.scripts["spa.iife.js"]}"`);
    expect(webQuickstart).toContain(`integrity="${cdnIntegrity.scripts["site.iife.js"]}"`);
  });

  it("builds declaration files for every public entry point", () => {
    for (const filename of [
      "index.d.ts",
      "spa.d.ts",
      "web-vitals.d.ts",
      "experiments.d.ts",
    ]) {
      expect(existsSync(new URL(`../dist/${filename}`, import.meta.url))).toBe(true);
    }
  });

  it("builds Zero-ID batches accepted by the shared schema and fixture contract", async () => {
    init(config);
    view("checkout", { params: { source: "email" } });
    await flush();

    expect(validateBatch(fixture).ok).toBe(true);
    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected a JSON request body");
    expect(fetchMock.mock.calls[0]?.[1]?.redirect).toBe("error");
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

  it.each([
    ["zh-Hant-TW", "zh-Hant-TW"],
    ["sr-Latn-RS", "sr-Latn-RS"],
    ["en-UK", "en-GB"],
    ["en-u-ca-gregory", "en"],
    ["en-419", "en"],
    ["en-ZZ", "en"],
    ["en-EU", "en"],
    ["zh_Hans_CN-u-ca-gregory", "zh-Hans-CN"],
  ])("normalizes locale %s cleanly", async (locale, expected) => {
    init({ ...config, locale });
    view("locale_check");
    await flush();
    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as {
      context: { locale: string };
    };
    expect(body.context.locale).toBe(expected);
  });

  it("rejects unsafe endpoints and unknown init options", () => {
    expect(() => init({ ...config, endpoint: "http://ingest.example.test/v1/ingest" })).toThrow(
      "invalid endpoint",
    );
    expect(() => init({ ...config, endpoint: "https://ingest.example.test/v1/ingest?token=x" })).toThrow(
      "invalid endpoint",
    );
    expect(() =>
      init({ ...config, extra: true } as Parameters<typeof init>[0]),
    ).toThrow("bad init option");
  });

  it("validates weighted assignment inputs and preserves splits at 100k samples", () => {
    const names = ["control", "treatment"];
    const weights = [0.8, 0.2];
    expect(chooseWeightedVariant(0, names, weights)).toBe("control");
    expect(chooseWeightedVariant(1, names, weights)).toBe("treatment");
    expect(() => chooseWeightedVariant(Number.NaN, names, weights)).toThrow(RangeError);
    expect(() => chooseWeightedVariant(0.5, names, [Number.MAX_VALUE, Number.MAX_VALUE])).toThrow(
      "invalid variant weights",
    );
    const counts = new Map(names.map((name) => [name, 0]));
    let state = 0x12345678;
    for (let index = 0; index < 100_000; index += 1) {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      const selected = chooseWeightedVariant(state / 2 ** 32, names, weights);
      counts.set(selected, counts.get(selected)! + 1);
    }
    for (const [index, name] of names.entries()) {
      const weight = weights[index]!;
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

  it("bounds per-page experiment assignment memory", () => {
    init({ ...config, debug: true });
    let overflowed = false;
    for (let index = 0; index < 1_001; index += 1) {
      try {
        variant(`bounded_${index}`, ["control", "treatment"], [1, 1]);
      } catch (error) {
        overflowed = error instanceof RangeError;
        break;
      }
    }
    expect(overflowed).toBe(true);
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
        entryPage: "/",
        exitPage: "/about",
        durationBucket: "lt10s",
        viewsBucket: "2-3",
      }),
    );
    expect(JSON.stringify(body)).not.toContain("sessionId");
    expect(cookies).toEqual([]);
    expect(storageWrites).not.toHaveBeenCalled();
  });

  it("bounds aggregate-session buffering while a request is stalled", async () => {
    beacon.mockReturnValue(false);
    let resolveFirst!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    init({ ...config, batchSize: 1 });
    const session = {
      type: "session" as const,
      ts: 1_764_145_200,
      durationBucket: "lt10s" as const,
      viewsBucket: "1" as const,
      entryPage: "/home",
      exitPage: "/home",
    };
    recordWebSession(session);
    for (let index = 0; index < 1_000; index += 1) recordWebSession(session);

    resolveFirst(new Response(null, { status: 202 }));
    await flush();
    expect(getQueueOverflowCount()).toBe(990);

    expect(fetchMock).toHaveBeenCalledTimes(11);
  });

  it("drops identifier-like params, unsafe web context and unknown event options", async () => {
    init(config);
    view("safe_view");
    event("unsafe", { params: { email: "person@example.test" } });
    event("unsafe_ip", { params: { source: "2001:db8::1" } });
    view("unsafe_path", { web: { path: "/orders/12345678" } });
    event("unknown_option", { unit: "item" } as Parameters<typeof event>[1]);
    await flush();

    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected a JSON request body");
    const body = JSON.parse(requestBody) as { events: Array<{ name: string }> };
    expect(body.events.map(({ name }) => name)).toEqual(["safe_view"]);
    expect(requestBody).not.toContain("person@example.test");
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
    expect(inlineScripts).toHaveLength(3);
    expect(inlineScripts[0]).toHaveLength(1);
    expect(inlineScripts[1]).toHaveLength(1);
    expect(inlineScripts[2]).toHaveLength(0);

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
      AbortController,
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
      setTimeout,
      clearTimeout,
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
    expect(lines[0]).toBe(config.ingestKey);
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

  it("preserves opt-out across reinitialization until explicit opt-in", async () => {
    init(config);
    optOut();
    init(config);
    view("blocked");
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();

    optIn();
    view("allowed");
    await flush();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      events: [{ name: "allowed" }],
    });
  });

  it("falls back to keepalive fetch when sendBeacon refuses the payload", async () => {
    beacon.mockReturnValue(false);
    init(config);
    view("checkout");
    await flush(true);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ keepalive: true });
  });

  it("falls back to fetch when sendBeacon throws", async () => {
    beacon.mockImplementationOnce(() => {
      throw new Error("beacon rejected");
    });
    init(config);
    view("checkout");
    await expect(flush(true)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("mints a v4 idempotency key when crypto is unavailable", async () => {
    const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    vi.stubGlobal("crypto", undefined);
    init(config);
    view("checkout");
    await expect(flush()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(new Headers(fetchMock.mock.calls[0]![1]!.headers).get("idempotency-key")).toMatch(v4);
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      events: [{ name: "checkout" }],
    });
  });

  it("mints a v4 idempotency key from getRandomValues when randomUUID is missing", async () => {
    const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    vi.stubGlobal("crypto", { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
    init(config);
    view("checkout");
    await flush();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(new Headers(fetchMock.mock.calls[0]![1]!.headers).get("idempotency-key")).toMatch(v4);

    view("thank_you");
    Object.defineProperty(document, "visibilityState", { value: "hidden" });
    handlers.get("visibilitychange")?.();
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
    const body = beacon.mock.calls[0]![1] as Blob;
    expect((await body.text()).split("\n")[1]).toMatch(v4);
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

  it("keeps dryRun mode capture-only", async () => {
    init({ ...config, dryRun: true });
    view("checkout");
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
  });

  it("logs diagnostics in debug mode while still flushing valid events", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    init({ ...config, debug: true });
    view("Bad Name!");
    view("checkout");
    await flush();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("bad name"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends a valid transition event through the same batching path", async () => {
    init(config);
    transition("onboarding", "signup", "welcome", {
      stepIndex: 1,
      params: { source: "email" },
      ts: Math.floor(Date.now() / 60_000) * 60,
    });
    await flush();

    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new TypeError("expected a JSON request body");
    const body = JSON.parse(requestBody) as Record<string, unknown>;
    expect(validateBatch(body).ok).toBe(true);
    const event0 = (body.events as Array<Record<string, unknown>>)[0]!;
    expect(event0).toMatchObject({
      type: "transition",
      flow: "onboarding",
      from: "signup",
      to: "welcome",
      stepIndex: 1,
      params: { source: "email" },
    });
    expect(JSON.stringify(body)).not.toContain("cohortHash");
  });

  it("drops malformed transition events with a debug diagnostic, never sending them", async () => {
    init({ ...config, debug: true });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    transition("Bad Flow!", "signup", "welcome");
    transition("onboarding", "Bad Stage!", "welcome");
    transition("onboarding", "signup", "Bad To!");
    transition("onboarding", "app.launch", "welcome");
    transition("onboarding", "signup", "app.launch");
    transition("onboarding", "signup", "welcome", { stepIndex: 0 });
    transition("onboarding", "signup", "welcome", { stepIndex: 21 });
    transition("onboarding", "signup", "welcome", { params: { a: "1", b: "2", c: "3" } });
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(8);
  });

  it("detects coarse deviceClass safely without transmitting userAgent", async () => {
    const checkDevice = async (
      navExtra: Record<string, unknown>,
      winExtra: Record<string, unknown> = {},
      initExtra: Record<string, unknown> = {},
    ) => {
      fetchMock.mockClear();
      installBrowser();
      vi.stubGlobal("matchMedia", undefined);
      vi.stubGlobal("screen", undefined);
      vi.stubGlobal("innerWidth", undefined);
      vi.stubGlobal("innerHeight", undefined);
      vi.stubGlobal("navigator", {
        language: "en-US",
        globalPrivacyControl: false,
        sendBeacon: beacon,
        ...navExtra,
      });
      for (const [k, v] of Object.entries(winExtra)) vi.stubGlobal(k, v);
      init({ ...config, ...initExtra });
      view("checkout");
      await flush();
      const raw = fetchMock.mock.calls[0]![1]!.body as string;
      const body = JSON.parse(raw) as { context: { deviceClass: string } };
      return { deviceClass: body.context.deviceClass, raw };
    };

    expect((await checkDevice({}, {}, { deviceClass: "watch" })).deviceClass).toBe("watch");
    expect((await checkDevice({ userAgentData: { mobile: true } })).deviceClass).toBe("phone");

    const tv = await checkDevice({
      userAgent: "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/537.36",
    });
    expect(tv.deviceClass).toBe("tv");
    expect(tv.raw).not.toContain("SMART-TV");

    const ipad = await checkDevice(
      {
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        maxTouchPoints: 5,
      },
      { screen: { width: 1024, height: 1366 } },
    );
    expect(ipad.deviceClass).toBe("tablet");

    const iphone = await checkDevice(
      { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" },
      {
        matchMedia: () => ({ matches: true }),
        screen: { width: 390, height: 844 },
      },
    );
    expect(iphone.deviceClass).toBe("phone");

    const desktop = await checkDevice({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      maxTouchPoints: 0,
    });
    expect(desktop.deviceClass).toBe("desktop");
  });

  it("normalizes BCP-47 locales and falls back to und for invalid browser locales", async () => {
    const readLocale = () =>
      (JSON.parse(fetchMock.mock.calls[0]![1]!.body as string) as { context: { locale: string } })
        .context.locale;

    init({ ...config, locale: "zh_Hans_CN-u-ca-gregory" });
    view("checkout");
    await flush();
    expect(readLocale()).toBe("zh-Hans-CN");

    expect(() => init({ ...config, locale: "invalid!" })).toThrow(TypeError);

    fetchMock.mockClear();
    vi.stubGlobal("navigator", {
      language: "en_US-u-hc-h23",
      globalPrivacyControl: false,
      sendBeacon: beacon,
    });
    init(config);
    view("checkout");
    await flush();
    expect(readLocale()).toBe("en-US");

    fetchMock.mockClear();
    vi.stubGlobal("navigator", {
      language: "C",
      globalPrivacyControl: false,
      sendBeacon: beacon,
    });
    init(config);
    view("checkout");
    await flush();
    expect(readLocale()).toBe("und");
  });

  it("suppresses events and flushing when navigator.webdriver is true unless allowWebdriver is set", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("navigator", {
      language: "en-US",
      globalPrivacyControl: false,
      webdriver: true,
      sendBeacon: beacon,
    });
    init({ ...config, debug: true });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("webdriver suppressed"));

    view("checkout");
    transition("onboarding", "start", "done");
    recordWebSession({
      type: "session",
      ts: Math.floor(Date.now() / 60_000) * 60,
      entryPage: "/",
      exitPage: "/",
      durationBucket: "lt10s",
      viewsBucket: "1",
    });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();

    init({ ...config, allowWebdriver: true });
    view("checkout");
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  function deliveredEvents(): string[] {
    return fetchMock.mock.calls.flatMap(([, init]) => {
      const body = JSON.parse(init!.body as string) as { events: { name: string }[] };
      expect(body.events.length).toBeLessThanOrEqual(100);
      return body.events.map((row) => row.name);
    });
  }

  it("awaits the automatic send and every queued batch across concurrent flushes", async () => {
    const pending: ((response: Response) => void)[] = [];
    fetchMock.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    init({ ...config, batchSize: 2, osMajor: 0 });
    event("first");
    event("second");
    const automatic = flush();
    event("third");
    event("fourth");
    const joined = flush();
    expect(joined).toBe(automatic);
    expect(pending).toHaveLength(1);
    let settled = false;
    void joined.then(() => {
      settled = true;
    });
    pending[0]!(new Response(null, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    expect(pending).toHaveLength(2);
    pending[1]!(new Response(null, { status: 202 }));
    await Promise.all([automatic, joined]);
    expect(settled).toBe(true);
    expect(deliveredEvents()).toEqual(["first", "second", "third", "fourth"]);
    expect(getQueueOverflowCount()).toBe(0);
    expect(storageWrites).not.toHaveBeenCalled();
  });

  it("paces repeated awaited flushes without losing starts to automatic sends", async () => {
    init({ ...config, osMajor: 0 });
    for (let i = 0; i < 1000; i++) {
      event("export_started");
      if (i < 30) event("export_failed");
      if (i % 20 === 19) await flush();
    }
    await flush();
    const events = deliveredEvents();
    expect(events.filter((name) => name === "export_started")).toHaveLength(1000);
    expect(events.filter((name) => name === "export_failed")).toHaveLength(30);
    expect(getQueueOverflowCount()).toBe(0);
  });

  it("counts evicted events without retaining a history or exposing event data", async () => {
    init({ ...config, osMajor: 0 });
    for (let i = 0; i < 1000; i++) {
      event("export_started");
      if (i < 30) event("export_failed");
    }
    // 25 in flight, 250 waiting. Oldest waiting events leave first.
    expect(getQueueOverflowCount()).toBe(755);
    await flush();
    const events = deliveredEvents();
    expect(events.filter((name) => name === "export_started")).toHaveLength(263);
    expect(events.filter((name) => name === "export_failed")).toHaveLength(12);
    expect(events.length + getQueueOverflowCount()).toBe(1030);
    expect(storageWrites).not.toHaveBeenCalled();
    init(config);
    expect(getQueueOverflowCount()).toBe(0);
  });

  it("discards queued work and cancels all waiters on opt-out", async () => {
    let release!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    init({ ...config, batchSize: 1, osMajor: 0 });
    for (let i = 0; i < 20; i++) event("pending");
    expect(getQueueOverflowCount()).toBe(9);
    const old = flush();
    const joined = flush();
    optOut();
    await Promise.all([old, joined]);
    expect(fetchMock.mock.calls[0]![1]!.signal?.aborted).toBe(true);
    expect(getQueueOverflowCount()).toBe(0);
    event("suppressed");
    optIn();
    release(new Response(null, { status: 401 }));
    await vi.advanceTimersByTimeAsync(0);
    event("resumed");
    await flush();
    expect(deliveredEvents()).toEqual(["pending", "resumed"]);
  });

  it("keeps the same body and key across five bounded rate-limit attempts", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(null, { status: 429, headers: { "retry-after": "0" } })),
    );
    init({ ...config, batchSize: 1, osMajor: 0 });
    event("limited");
    const done = flush();
    await vi.advanceTimersByTimeAsync(10);
    await done;
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(new Set(fetchMock.mock.calls.map(([, init]) => init!.body)).size).toBe(1);
    const keys = fetchMock.mock.calls.map(([, init]) =>
      new Headers(init!.headers).get("idempotency-key"),
    );
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
    expect(getQueueOverflowCount()).toBe(0);
  });

  it.each(["seconds", "date"])(
    "honors a long Retry-After in %s without sending early",
    async (format) => {
      vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
      const value = format === "date" ? new Date(Date.now() + 61000).toUTCString() : "61";
      fetchMock.mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "retry-after": value } }),
      );
      init({ ...config, osMajor: 0, batchSize: 1 });
      event("limited");
      const joined = flush();
      await vi.advanceTimersByTimeAsync(60999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await joined;
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[0]![1]!.body).toBe(fetchMock.mock.calls[1]![1]!.body);
    },
  );

  it("applies the final rate limit to the next batch after exhausting retries", async () => {
    for (let i = 0; i < 5; i++)
      fetchMock.mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { "retry-after": i === 4 ? "75" : "0" } }),
      );
    init({ ...config, osMajor: 0, batchSize: 1 });
    event("limited");
    event("next_batch");
    const done = flush();
    await vi.advanceTimersByTimeAsync(74999);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(deliveredEvents()).toEqual([...Array<string>(5).fill("limited"), "next_batch"]);
  });

  it.each(["opt-out", "GPC"])("cancels the delay, queue and counter on %s", async (mode) => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "retry-after": "3600" } }),
    );
    init({ ...config, osMajor: 0, batchSize: 1 });
    for (let i = 0; i < 15; i++) event("limited");
    const done = flush();
    await vi.advanceTimersByTimeAsync(1);
    expect(getQueueOverflowCount()).toBe(4);
    if (mode === "GPC") {
      installBrowser(true);
      await flush();
    } else optOut();
    await done;
    expect(getQueueOverflowCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(1); // Only the SDK's regular flush interval.
    installBrowser(false);
    event("still_suppressed");
    optIn();
    event("resumed");
    await flush();
    expect(deliveredEvents()).toEqual(["limited", "resumed"]);
  });

  it("prevents stale retries after replacement while new events continue", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "retry-after": "1" } }),
    );
    init({ ...config, osMajor: 0 });
    event("old");
    const done = flush();
    await vi.advanceTimersByTimeAsync(1);
    init({ ...config, osMajor: 0, endpoint: "https://next.example.test/v1/ingest" });
    await done;
    event("replacement");
    await flush();
    await vi.advanceTimersByTimeAsync(2000);
    expect(deliveredEvents()).toEqual(["old", "replacement"]);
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

  it("isolates concurrent flushes when init replaces an in-flight configuration", async () => {
    const pending: {
      resolve: (response: Response) => void;
      signal: AbortSignal | null | undefined;
      body: string;
    }[] = [];
    fetchMock.mockImplementation((_input, request) =>
      new Promise((resolve) => {
        pending.push({
          resolve,
          signal: request?.signal,
          body: request?.body as string,
        });
      }),
    );
    init({ ...config, osMajor: 0 });
    view("old_config");
    const oldFlush = flush();

    const nextConfig = {
      ...config,
      osMajor: 0,
      endpoint: "https://next.example.test/v1/ingest",
    };
    init(nextConfig);
    view("new_config");
    const newFlush = flush();
    event("queued_after_new_flush");

    expect(pending).toHaveLength(2);
    expect(pending[0]?.signal?.aborted).toBe(true);
    pending[0]!.resolve(new Response(null, { status: 202 }));
    await oldFlush;
    const joined = flush();
    expect(joined).toBe(newFlush);
    expect(pending).toHaveLength(2);

    pending[1]!.resolve(new Response(null, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(pending).toHaveLength(3);
    pending[2]!.resolve(new Response(null, { status: 202 }));
    await Promise.all([joined, newFlush]);
    expect(JSON.parse(pending[1]!.body)).toMatchObject({
      events: [{ name: "new_config" }],
    });
    expect(JSON.parse(pending[2]!.body)).toMatchObject({
      events: [{ name: "queued_after_new_flush" }],
    });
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
      AbortController,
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
      setTimeout,
      clearTimeout,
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
