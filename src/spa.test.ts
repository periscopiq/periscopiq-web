import { afterEach, describe, expect, it, vi } from "vitest";

import { startAutomaticViews, type RouteReporter } from "./spa";

describe("optional SPA view tracker", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reports each normalized History API route once without query strings", () => {
    let pathname = "/home";
    const historyApi = {
      pushState: vi.fn((_data: unknown, _unused: string, url?: string | URL | null) => {
        if (url !== undefined && url !== null) {
          pathname = new URL(String(url), "https://site.test").pathname;
        }
      }),
      replaceState: vi.fn((_data: unknown, _unused: string, url?: string | URL | null) => {
        if (url !== undefined && url !== null) {
          pathname = new URL(String(url), "https://site.test").pathname;
        }
      }),
    };
    const originalPushState = historyApi.pushState;
    vi.stubGlobal("history", historyApi);
    vi.stubGlobal("location", {
      get pathname() {
        return pathname;
      },
    });
    const handlers = new Map<string, EventListener>();
    vi.stubGlobal("addEventListener", (type: string, handler: EventListener) =>
      handlers.set(type, handler),
    );
    vi.stubGlobal("removeEventListener", (type: string) => handlers.delete(type));

    const normalizeRoute = vi.fn((path: string) =>
      path === "/orders/123456789" ? "page.orders.id" : `page${path.replaceAll("/", ".")}`,
    );
    const report = vi.fn<RouteReporter>();
    const stop = startAutomaticViews(report, normalizeRoute);
    historyApi.pushState(null, "", "/checkout?email=private@example.test");
    historyApi.replaceState(null, "", "/orders/123456789?token=private");
    historyApi.pushState(null, "", "/orders/123456789?token=another");

    expect(report.mock.calls.map(([name]) => name)).toEqual([
      "page.home",
      "page.checkout",
      "page.orders.id",
    ]);
    expect(report.mock.calls[0]?.[1]).toEqual({ web: { path: "/" } });
    expect(report.mock.calls[1]?.[1]).toEqual({ web: { path: "/checkout" } });
    expect(normalizeRoute.mock.calls.map(([path]) => path)).toEqual([
      "/home",
      "/checkout",
      "/orders/123456789",
      "/orders/123456789",
    ]);

    stop();
    expect(historyApi.pushState).toBe(originalPushState);
    expect(handlers.size).toBe(0);
  });

  it("uses conservative default route names and handles back/forward navigation", () => {
    let pathname = "/";
    const historyApi = {
      pushState: vi.fn(),
      replaceState: vi.fn(),
    };
    const handlers = new Map<string, EventListener>();
    vi.stubGlobal("history", historyApi);
    vi.stubGlobal("location", {
      get pathname() {
        return pathname;
      },
    });
    vi.stubGlobal("addEventListener", (type: string, handler: EventListener) =>
      handlers.set(type, handler),
    );
    vi.stubGlobal("removeEventListener", (type: string) => handlers.delete(type));

    const report = vi.fn<RouteReporter>();
    const stop = startAutomaticViews(report);
    pathname = "/jane-doe/settings";
    handlers.get("popstate")?.(new Event("popstate"));

    expect(report.mock.calls.map(([name]) => name)).toEqual(["page.home", "page.id.id"]);
    stop();
  });

  it("does not report IP-literal referrer domains", () => {
    const historyApi = { pushState: vi.fn(), replaceState: vi.fn() };
    vi.stubGlobal("history", historyApi);
    vi.stubGlobal("location", { pathname: "/pricing", search: "" });
    vi.stubGlobal("document", {
      referrer: "https://[2001:db8::1]:8443/private?token=secret",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("addEventListener", vi.fn());
    vi.stubGlobal("removeEventListener", vi.fn());

    const report = vi.fn<RouteReporter>();
    const stop = startAutomaticViews(report, () => "page.pricing");

    expect(report.mock.calls[0]?.[1]).toEqual({ web: { path: "/pricing" } });
    stop();
  });

  it("isolates reporter failures from History API navigation", () => {
    let pathname = "/home";
    const historyApi = {
      pushState: vi.fn((_data: unknown, _unused: string, _url?: string | URL | null) => {
        pathname = "/next";
      }),
      replaceState: vi.fn(),
    };
    vi.stubGlobal("history", historyApi);
    vi.stubGlobal("location", {
      get pathname() {
        return pathname;
      },
    });
    vi.stubGlobal("addEventListener", vi.fn());
    vi.stubGlobal("removeEventListener", vi.fn());
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const report = vi.fn(() => {
      throw new Error("report failed");
    });

    const stop = startAutomaticViews(report, (path) =>
      path === "/home" ? "page.home" : "page.next",
    );
    expect(() => historyApi.pushState(null, "", "/next")).not.toThrow();
    stop();
    expect(report).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledTimes(2);
  });

  it("maps page.home and page to '/', supports resolvePath, strips apex/www self-referrers, and resets on BFCache pageshow", () => {
    const historyApi = { pushState: vi.fn(), replaceState: vi.fn() };
    const handlers = new Map<string, EventListener>();
    vi.stubGlobal("history", historyApi);
    vi.stubGlobal("location", { pathname: "/", search: "", hostname: "www.buzzerbout.com" });
    vi.stubGlobal("document", {
      referrer: "https://buzzerbout.com/landing",
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("addEventListener", (type: string, handler: EventListener) =>
      handlers.set(type, handler),
    );
    vi.stubGlobal("removeEventListener", (type: string) => handlers.delete(type));

    const report = vi.fn<RouteReporter>();
    const reportSession = vi.fn();
    const stop = startAutomaticViews(report, () => "page.home", reportSession);
    expect(report.mock.calls[0]?.[1]).toEqual({ web: { path: "/" } });

    // End session on pagehide, then restore from BFCache
    handlers.get("pagehide")?.(new Event("pagehide"));
    expect(reportSession).toHaveBeenCalledTimes(1);

    const nonPersisted = Object.assign(new Event("pageshow"), { persisted: false });
    handlers.get("pageshow")?.(nonPersisted);
    expect(report).toHaveBeenCalledTimes(1);

    const persisted = Object.assign(new Event("pageshow"), { persisted: true });
    handlers.get("pageshow")?.(persisted);
    expect(report).toHaveBeenCalledTimes(2);
    expect(report.mock.calls[1]?.[1]).toEqual({ web: { path: "/" } });

    handlers.get("pagehide")?.(new Event("pagehide"));
    expect(reportSession).toHaveBeenCalledTimes(2);
    stop();
    expect(handlers.has("pageshow")).toBe(false);

    // Custom resolvePath (sanitized to start with '/') and external referrer preserved
    vi.stubGlobal("location", { pathname: "/shop/item", search: "", hostname: "buzzerbout.com" });
    vi.stubGlobal("document", {
      referrer: "https://google.com/search?q=buzzerbout",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const customReport = vi.fn<RouteReporter>();
    const stopCustom = startAutomaticViews(
      customReport,
      () => "page.shop.item",
      undefined,
      () => "shop/item",
    );
    expect(customReport.mock.calls[0]?.[1]).toEqual({
      web: { path: "/shop/item", referrerDomain: "google.com" },
    });
    stopCustom();
  });
});
