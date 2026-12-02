import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { validateBatch } from "../test/vendor/schemas";
import { flush, optIn, optOut } from "./index";
import { bootstrapSite } from "./site";

const siteBundle = readFileSync(new URL("../dist/site.iife.js", import.meta.url), "utf8");

describe("@periscopiq/web/site", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let beaconMock: ReturnType<typeof vi.fn>;
  let docListeners: Map<string, EventListener>;
  let winListeners: Map<string, EventListener>;
  let pathname: string;

  function installSiteGlobals(options: {
    dataset?: Record<string, string>;
    metas?: Record<string, string>;
  }): void {
    pathname = "/";
    docListeners = new Map();
    winListeners = new Map();
    fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 202 })));
    beaconMock = vi.fn(() => true);

    vi.stubGlobal("navigator", {
      language: "en-US",
      globalPrivacyControl: false,
      sendBeacon: beaconMock,
    });
    vi.stubGlobal("history", {
      pushState: vi.fn((_data: unknown, _unused: string, url?: string | URL | null) => {
        if (url !== undefined && url !== null) {
          pathname = new URL(String(url), "https://site.test").pathname;
        }
      }),
      replaceState: vi.fn(),
    });
    vi.stubGlobal("location", {
      get pathname() {
        return pathname;
      },
      search: "",
      hostname: "site.test",
    });
    vi.stubGlobal("document", {
      visibilityState: "visible",
      currentScript: options.dataset ? { dataset: options.dataset } : null,
      querySelector: (selector: string) => {
        const match = /^meta\[name="([^"]+)"\]$/.exec(selector);
        const value = match ? options.metas?.[match[1]!] : undefined;
        return value !== undefined ? { getAttribute: () => value } : null;
      },
      addEventListener: (type: string, listener: EventListener) => docListeners.set(type, listener),
      removeEventListener: (type: string) => docListeners.delete(type),
    });
    vi.stubGlobal("addEventListener", (type: string, listener: EventListener) =>
      winListeners.set(type, listener),
    );
    vi.stubGlobal("removeEventListener", (type: string) => winListeners.delete(type));
    vi.stubGlobal("fetch", fetchMock);
    optIn();
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    optOut();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("bootstraps from currentScript dataset, normalizes routes, and tracks declarative clicks", async () => {
    installSiteGlobals({
      dataset: {
        appId: "app_test000000000000000000000000",
        ingestKey: "pq_ing_production_123456789012345678901234",
        appVersion: "2.1.0",
        endpoint: "https://ingest.example.test/v1/ingest",
      },
    });

    const stop = bootstrapSite();
    expect(stop).toBeTypeOf("function");

    // Navigate to a route with a numeric ID and a static kebab-case segment
    (globalThis.history.pushState as (d: unknown, u: string, url: string) => void)(
      null,
      "",
      "/about-us/123456",
    );
    // Navigate to a route with a UUID
    (globalThis.history.pushState as (d: unknown, u: string, url: string) => void)(
      null,
      "",
      "/users/550e8400-e29b-41d4-a716-446655440000",
    );

    // Simulate declarative click on an <a> with data-pq-event and data-pq-param-*
    const attrs = [
      { name: "data-pq-event", value: "cta_clicked" },
      { name: "data-pq-param-button-location", value: "hero" },
      { name: "data-pq-param-plan-tier", value: "pro" },
    ];
    const anchorEl = {
      tagName: "A",
      attributes: attrs,
      getAttribute: (name: string) => (name === "data-pq-event" ? "cta_clicked" : null),
      closest: (selector: string) => (selector.includes("a") ? anchorEl : anchorEl),
    };
    docListeners.get("click")?.({ target: anchorEl } as unknown as Event);
    await Promise.resolve();

    // Anchor click triggers flush(true), which uses sendBeacon when available
    expect(beaconMock).toHaveBeenCalledTimes(1);
    const beaconArg = beaconMock.mock.calls[0]![1] as Blob | string;
    const payloadText =
      typeof beaconArg === "string" ? beaconArg : await beaconArg.text();
    const envelope = JSON.parse(payloadText.split("\n")[2]!) as {
      events: Array<{ type: string; name: string; params?: Record<string, string>; web?: { path: string } }>;
    };
    expect(validateBatch(envelope).ok).toBe(true);
    expect(envelope.events.map((e) => e.name)).toEqual([
      "page.home",
      "page.about_us.id",
      "page.users.id",
      "cta_clicked",
    ]);
    expect(envelope.events[0]?.web?.path).toBe("/");
    expect(envelope.events[3]?.params).toEqual({
      button_location: "hero",
      plan_tier: "pro",
    });

    stop?.();
    expect(docListeners.has("click")).toBe(false);
  });

  it("bootstraps from meta tags, respects pq-page, and defaults appVersion to 0.0.0", async () => {
    installSiteGlobals({
      metas: {
        "pq-app-id": "app_test000000000000000000000000",
        "pq-ingest-key": "pq_ing_production_123456789012345678901234",
        "pq-endpoint": "https://ingest.example.test/v1/ingest",
        "pq-page": "page.landing.pricing",
      },
    });

    const stop = bootstrapSite();
    const featureBtn = {
      tagName: "BUTTON",
      attributes: [{ name: "data-pq-feature", value: "annual_toggle" }],
      getAttribute: (name: string) => (name === "data-pq-feature" ? "annual_toggle" : null),
      closest: (selector: string) => (selector === "a" ? null : featureBtn),
    };
    docListeners.get("click")?.({ target: featureBtn } as unknown as Event);

    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestInit = fetchMock.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(requestInit.body as string) as {
      context: { appVersion: string };
      events: Array<{ type: string; name: string }>;
    };
    expect(validateBatch(body).ok).toBe(true);
    expect(body.context.appVersion).toBe("0.0.0");
    expect(body.events).toEqual([
      expect.objectContaining({ type: "view", name: "page.landing.pricing" }),
      expect.objectContaining({ type: "feature", name: "annual_toggle" }),
    ]);

    stop?.();
  });

  it("auto-runs the built site.iife.js bundle with zero inline JS", async () => {
    const iifeFetch = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve({ status: 202 }),
    );
    const docListenersMap = new Map<string, EventListener>();
    const context: Record<string, unknown> = {
      AbortController,
      Blob,
      TextEncoder,
      URL,
      URLSearchParams,
      crypto: webcrypto,
      navigator: {
        language: "en-US",
        globalPrivacyControl: false,
      },
      history: {
        pushState: () => undefined,
        replaceState: () => undefined,
      },
      location: {
        pathname: "/",
        search: "",
        hostname: "example.com",
      },
      document: {
        visibilityState: "visible",
        currentScript: {
          dataset: {
            appId: "app_test000000000000000000000000",
            ingestKey: "pq_ing_production_123456789012345678901234",
            endpoint: "https://ingest.example.test/v1/ingest",
          },
        },
        querySelector: () => null,
        addEventListener: (type: string, cb: EventListener) => docListenersMap.set(type, cb),
        removeEventListener: (type: string) => docListenersMap.delete(type),
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      fetch: iifeFetch,
      setInterval: () => 1,
      clearInterval: () => undefined,
      console,
    };

    runInNewContext(siteBundle, context);
    const siteSdk = context.PeriscopIQSite as { flush: () => Promise<void> };
    await siteSdk.flush();

    expect(iifeFetch).toHaveBeenCalledTimes(1);
    const iifeInit = iifeFetch.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(iifeInit.body as string) as {
      events: Array<{ type: string; name: string; web?: { path: string } }>;
    };
    expect(validateBatch(body).ok).toBe(true);
    expect(body.events[0]).toMatchObject({
      type: "view",
      name: "page.home",
      web: { path: "/" },
    });
  });
});
