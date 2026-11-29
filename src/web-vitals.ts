export type WebVitalName = "web_vitals.lcp" | "web_vitals.inp" | "web_vitals.cls";
export type WebVitalUnit = "ms" | "score";

export type WebVitalReporter = (name: WebVitalName, value: number, unit: WebVitalUnit) => void;

type VitalBucket = { upperBound: number; representative: number };
const MAX_INTERACTIONS = 1_000;

const VITAL_BUCKETS: Record<
  Exclude<WebVitalName, "web_vitals.cls"> | "web_vitals.cls",
  VitalBucket[]
> = {
  "web_vitals.lcp": [
    { upperBound: 1000, representative: 500 },
    { upperBound: 2500, representative: 1750 },
    { upperBound: 4000, representative: 3250 },
    { upperBound: 6000, representative: 5000 },
    { upperBound: 10000, representative: 8000 },
    { upperBound: Number.POSITIVE_INFINITY, representative: 12000 },
  ],
  "web_vitals.inp": [
    { upperBound: 100, representative: 50 },
    { upperBound: 200, representative: 150 },
    { upperBound: 500, representative: 350 },
    { upperBound: 1000, representative: 750 },
    { upperBound: 2000, representative: 1500 },
    { upperBound: 4000, representative: 3000 },
    { upperBound: Number.POSITIVE_INFINITY, representative: 5000 },
  ],
  "web_vitals.cls": [
    { upperBound: 0.05, representative: 0.025 },
    { upperBound: 0.1, representative: 0.075 },
    { upperBound: 0.25, representative: 0.175 },
    { upperBound: 0.5, representative: 0.375 },
    { upperBound: 1, representative: 0.75 },
    { upperBound: Number.POSITIVE_INFINITY, representative: 1.5 },
  ],
};

function bucket(name: WebVitalName, value: number): number | undefined {
  if (!Number.isFinite(value) || value < 0) return undefined;
  return VITAL_BUCKETS[name].find(({ upperBound }) => value < upperBound)?.representative;
}

/**
 * Observe Core Web Vitals and report fixed bucket representatives on page hide.
 * The callback receives no raw timing or layout-shift measurement. INP is omitted
 * when the per-page interaction cap is reached rather than reporting an inaccurate percentile.
 */
export function startWebVitals(report: WebVitalReporter): () => void {
  const observerType = globalThis.PerformanceObserver;
  const doc = globalThis.document;
  if (observerType === undefined || doc === undefined) return () => undefined;

  const supported = new Set(observerType.supportedEntryTypes);
  const observed: Partial<Record<WebVitalName, number>> = {};
  const interactionDurations = new Map<number, number>();
  const observers: PerformanceObserver[] = [];
  let finished = false;
  let interactionOverflowed = false;
  let clsSessionStart: number | undefined;
  let clsLastShift: number | undefined;
  let clsSessionValue = 0;
  if (supported.has("layout-shift")) observed["web_vitals.cls"] = 0;

  const observer = (entryType: string, callback: (entry: PerformanceEntry) => void) => {
    if (!supported.has(entryType)) return;
    let instance: PerformanceObserver | undefined;
    try {
      instance = new observerType((list) => {
        for (const entry of list.getEntries()) callback(entry);
      });
      instance.observe({
        type: entryType,
        buffered: true,
        ...(entryType === "event" ? { durationThreshold: 16 } : {}),
      });
      observers.push(instance);
    } catch {
      try {
        instance?.disconnect();
      } catch {
        // Observer cleanup must not escape into the host application.
      }
      console.warn("[PeriscopIQ] Web Vitals observer unavailable");
    }
  };

  observer("largest-contentful-paint", (entry) => {
    observed["web_vitals.lcp"] = Math.max(observed["web_vitals.lcp"] ?? 0, entry.startTime);
  });
  observer("event", (entry) => {
    const interaction = entry as PerformanceEntry & { interactionId?: number };
    if (typeof interaction.interactionId === "number" && interaction.interactionId > 0) {
      if (interactionDurations.has(interaction.interactionId)) {
        interactionDurations.set(
          interaction.interactionId,
          Math.max(interactionDurations.get(interaction.interactionId) ?? 0, entry.duration),
        );
      } else if (interactionDurations.size < MAX_INTERACTIONS) {
        interactionDurations.set(interaction.interactionId, entry.duration);
      } else {
        interactionOverflowed = true;
      }
    }
  });
  observer("layout-shift", (entry) => {
    const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
    if (shift.hadRecentInput === false && typeof shift.value === "number") {
      if (
        clsLastShift === undefined ||
        clsSessionStart === undefined ||
        shift.startTime - clsLastShift > 1000 ||
        shift.startTime - clsSessionStart > 5000
      ) {
        clsSessionStart = shift.startTime;
        clsSessionValue = shift.value;
      } else {
        clsSessionValue += shift.value;
      }
      clsLastShift = shift.startTime;
      observed["web_vitals.cls"] = Math.max(observed["web_vitals.cls"] ?? 0, clsSessionValue);
    }
  });

  const finish = () => {
    if (finished) return;
    finished = true;
    for (const instance of observers) {
      try {
        instance.disconnect();
      } catch {
        console.warn("[PeriscopIQ] Web Vitals observer cleanup failed");
      }
    }
    if (interactionDurations.size > 0 && !interactionOverflowed) {
      const sorted = [...interactionDurations.values()].sort((left, right) => left - right);
      observed["web_vitals.inp"] =
        sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))]!;
    }
    interactionDurations.clear();
    for (const name of ["web_vitals.lcp", "web_vitals.inp", "web_vitals.cls"] as const) {
      const sample = observed[name];
      if (sample === undefined) continue;
      const value = bucket(name, sample);
      if (value !== undefined) {
        try {
          report(name, value, name === "web_vitals.cls" ? "score" : "ms");
        } catch {
          console.warn("[PeriscopIQ] Web Vitals reporter failed");
        }
      }
    }
  };
  const onVisibilityChange = () => {
    if (doc.visibilityState === "hidden") finish();
  };
  doc.addEventListener("visibilitychange", onVisibilityChange);
  globalThis.addEventListener("pagehide", finish);

  return () => {
    finish();
    doc.removeEventListener("visibilitychange", onVisibilityChange);
    globalThis.removeEventListener("pagehide", finish);
  };
}
