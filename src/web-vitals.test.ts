import { afterEach, describe, expect, it, vi } from "vitest";

import { startWebVitals } from "./web-vitals";

describe("optional web vitals module", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reports only fixed LCP, INP and CLS bucket representatives on page exit", () => {
    const observers: FakeObserver[] = [];
    class FakeObserver {
      static supportedEntryTypes = ["largest-contentful-paint", "event", "layout-shift"];

      observe = vi.fn();
      disconnect = vi.fn();

      constructor(private readonly callback: PerformanceObserverCallback) {
        observers.push(this);
      }

      emit(entries: PerformanceEntry[]): void {
        this.callback(
          { getEntries: () => entries } as PerformanceObserverEntryList,
          this as unknown as PerformanceObserver,
        );
      }
    }

    const documentHandlers = new Map<string, EventListener>();
    const windowHandlers = new Map<string, EventListener>();
    vi.stubGlobal("PerformanceObserver", FakeObserver);
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: (type: string, handler: EventListener) =>
        documentHandlers.set(type, handler),
      removeEventListener: (type: string) => documentHandlers.delete(type),
    });
    vi.stubGlobal("addEventListener", (type: string, handler: EventListener) =>
      windowHandlers.set(type, handler),
    );
    vi.stubGlobal("removeEventListener", (type: string) => windowHandlers.delete(type));

    const report = vi.fn();
    const stop = startWebVitals(report);
    observers[0]!.emit([{ startTime: 3300 } as PerformanceEntry]);
    observers[1]!.emit([
      { duration: 250, interactionId: 1 } as PerformanceEntry & { interactionId: number },
      { duration: 900, interactionId: 0 } as PerformanceEntry & { interactionId: number },
    ]);
    observers[2]!.emit([
      { startTime: 100, hadRecentInput: false, value: 0.06 } as PerformanceEntry & {
        startTime: number;
        hadRecentInput: boolean;
        value: number;
      },
      { startTime: 200, hadRecentInput: false, value: 0.03 } as PerformanceEntry & {
        startTime: number;
        hadRecentInput: boolean;
        value: number;
      },
      { startTime: 250, hadRecentInput: true, value: 0.5 } as PerformanceEntry & {
        startTime: number;
        hadRecentInput: boolean;
        value: number;
      },
    ]);

    windowHandlers.get("pagehide")?.(new Event("pagehide"));
    documentHandlers.get("visibilitychange")?.(new Event("visibilitychange"));
    stop();

    expect(report.mock.calls).toEqual([
      ["web_vitals.lcp", 3250, "ms"],
      ["web_vitals.inp", 350, "ms"],
      ["web_vitals.cls", 0.075, "score"],
    ]);
    expect(observers.every((observer) => observer.disconnect.mock.calls.length === 1)).toBe(true);
    expect(documentHandlers.size).toBe(0);
    expect(windowHandlers.size).toBe(0);
  });

  it("does nothing when PerformanceObserver is unavailable", () => {
    vi.stubGlobal("PerformanceObserver", undefined);
    const report = vi.fn();
    const stop = startWebVitals(report);
    stop();
    expect(report).not.toHaveBeenCalled();
  });

  it("omits INP when the bounded interaction buffer overflows", () => {
    const observers: FakeObserver[] = [];
    class FakeObserver {
      static supportedEntryTypes = ["event"];

      observe = vi.fn();
      disconnect = vi.fn();

      constructor(private readonly callback: PerformanceObserverCallback) {
        observers.push(this);
      }

      emit(entries: PerformanceEntry[]): void {
        this.callback(
          { getEntries: () => entries } as PerformanceObserverEntryList,
          this as unknown as PerformanceObserver,
        );
      }
    }

    const windowHandlers = new Map<string, EventListener>();
    vi.stubGlobal("PerformanceObserver", FakeObserver);
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("addEventListener", (type: string, handler: EventListener) =>
      windowHandlers.set(type, handler),
    );
    vi.stubGlobal("removeEventListener", vi.fn());

    const report = vi.fn();
    startWebVitals(report);
    observers[0]!.emit(
      Array.from(
        { length: 1_001 },
        (_, index) =>
          ({ duration: 100, interactionId: index + 1 }) as PerformanceEntry & {
            duration: number;
            interactionId: number;
          },
      ),
    );
    windowHandlers.get("pagehide")?.(new Event("pagehide"));

    expect(report).not.toHaveBeenCalled();
  });

  it("isolates reporter failures from the host application", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    class FakeObserver {
      static supportedEntryTypes = ["largest-contentful-paint"];

      observe = vi.fn();
      disconnect = vi.fn();

      constructor(private readonly callback: PerformanceObserverCallback) {
        this.callback(
          { getEntries: () => [{ startTime: 3_300 } as PerformanceEntry] } as PerformanceObserverEntryList,
          this as unknown as PerformanceObserver,
        );
      }
    }

    const documentHandlers = new Map<string, EventListener>();
    vi.stubGlobal("PerformanceObserver", FakeObserver);
    vi.stubGlobal("document", {
      visibilityState: "hidden",
      addEventListener: (type: string, handler: EventListener) =>
        documentHandlers.set(type, handler),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("addEventListener", vi.fn());
    vi.stubGlobal("removeEventListener", vi.fn());
    const report = vi.fn(() => {
      throw new Error("report failed");
    });

    expect(() => startWebVitals(report)).not.toThrow();
    expect(() =>
      documentHandlers.get("visibilitychange")?.(new Event("visibilitychange")),
    ).not.toThrow();
    expect(report).toHaveBeenCalledOnce();
    expect(console.warn).toHaveBeenCalledWith("[PeriscopIQ] Web Vitals reporter failed");
  });

  it("continues when a browser observer rejects observation", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    class FakeObserver {
      static supportedEntryTypes = ["event"];

      observe = vi.fn(() => {
        throw new Error("unsupported");
      });
      disconnect = vi.fn();

      constructor(_callback: PerformanceObserverCallback) {}
    }

    vi.stubGlobal("PerformanceObserver", FakeObserver);
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("addEventListener", vi.fn());
    vi.stubGlobal("removeEventListener", vi.fn());

    expect(() => startWebVitals(vi.fn())).not.toThrow();
    expect(console.warn).toHaveBeenCalledWith("[PeriscopIQ] Web Vitals observer unavailable");
  });
});
