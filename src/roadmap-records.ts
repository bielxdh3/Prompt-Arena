/** Shared immutable roadmap-record contracts and bounded sanitization helpers. */
export const ROADMAP_FEATURE_KINDS = [
  "single_model_benchmark",
  "single_model_suite",
  "performance_lab",
  "historical_regression",
  "model_ratings",
  "robustness_arena",
  "repro_bundle",
] as const;
export type RoadmapFeatureKind = (typeof ROADMAP_FEATURE_KINDS)[number];

export type RoadmapRecord = {
  recordId: string;
  kind: RoadmapFeatureKind;
  payload: Record<string, unknown>;
  contentHash?: string;
  createdAt?: string;
};

export type RoadmapRecordRequest = {
  recordId: string;
  kind: RoadmapFeatureKind;
  payload: Record<string, unknown>;
};

const MAX_RECORD_BYTES = 1_048_576;
export const MAX_HOST_TELEMETRY_SAMPLES = 8_192;
const MAX_RECORD_ARRAY_ITEMS = 4_096;
const HOST_TELEMETRY_SAMPLE_PATHS = [
  ["hostHardwareTelemetry", "rawSamples"],
  ["attempt", "hostHardwareTelemetry", "rawSamples"],
  ["payload", "attempt", "hostHardwareTelemetry", "rawSamples"],
] as const;
const SENSITIVE_KEY = /(api.?key|authorization|cookie|secret|password|private.?key|credential|auth.?header|access.?token|refresh.?token|session.?token|bearer)/iu;
const SAFE_ENVIRONMENT_KEYS = new Set(["promptArenaVersion", "platform", "runtimeVersion", "hardware", "os", "arch"]);

export function sanitizeRecord(value: Record<string, unknown>, depth = 0): Record<string, unknown> {
  return sanitizeRecordAtPath(value, depth, []);
}

function sanitizeRecordAtPath(value: Record<string, unknown>, depth: number, path: readonly string[]): Record<string, unknown> {
  if (depth > 16) throw new Error("Record is too deeply nested.");
  const output: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "environment" || key === "env") {
      if (child && typeof child === "object" && !Array.isArray(child)) {
        const safeEnvironment: Record<string, unknown> = {};
        for (const [environmentKey, environmentValue] of Object.entries(child as Record<string, unknown>)) {
          if (SAFE_ENVIRONMENT_KEYS.has(environmentKey)) safeEnvironment[environmentKey] = sanitizeValue(environmentValue, depth + 1, [...path, key, environmentKey]);
        }
        output[key] = safeEnvironment;
      }
      continue;
    }
    if (SENSITIVE_KEY.test(key)) continue;
    output[key] = sanitizeValue(child, depth + 1, [...path, key]);
  }
  return output;
}

export function recordArrayLimitAtPath(path: readonly string[]): number {
  return HOST_TELEMETRY_SAMPLE_PATHS.some((samplePath) =>
    samplePath.length === path.length && samplePath.every((segment, index) => segment === path[index]))
    ? MAX_HOST_TELEMETRY_SAMPLES
    : MAX_RECORD_ARRAY_ITEMS;
}

function sanitizeValue(value: unknown, depth: number, path: readonly string[]): unknown {
  if (depth > 16) return null;
  if (Array.isArray(value)) {
    return value.slice(0, recordArrayLimitAtPath(path)).map((child) => sanitizeValue(child, depth + 1, [...path, "[]"]));
  }
  if (value && typeof value === "object") return sanitizeRecordAtPath(value as Record<string, unknown>, depth, path);
  if (typeof value === "string") return value.replace(/[\u0000-\u001F\u007F]/gu, " ").slice(0, 256 * 1024);
  return value;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
}

export function roadmapRecordSize(request: RoadmapRecordRequest): number {
  return new TextEncoder().encode(canonicalJson(request.payload)).byteLength;
}

export function assertRoadmapRecord(request: RoadmapRecordRequest): void {
  if (!/^[A-Za-z0-9._-]{1,128}$/u.test(request.recordId)) throw new Error("Roadmap record ID is invalid.");
  if (!ROADMAP_FEATURE_KINDS.includes(request.kind)) throw new Error("Roadmap record kind is unsupported.");
  if (roadmapRecordSize(request) > MAX_RECORD_BYTES) throw new Error("Roadmap record exceeds the local metadata limit.");
}
