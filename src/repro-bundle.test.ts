import { describe, expect, it } from "vitest";
import { canonicalJson, recordArrayLimitAtPath, sanitizeRecord } from "./roadmap-records";
import {
  canReproRunWithLocalIdentity,
  compareReproLocalIdentity,
  decodeReproBenchmarkDocumentChunks,
  encodeReproBenchmarkDocumentChunks,
  exportReproBundle,
  importReproBundle,
  MAX_REPRO_BUNDLE_BYTES,
  MAX_REPRO_RESPONSE_OUTPUT_BYTES,
  matchesReproSource,
  reproModelArtifactFromProfile,
  reproRunRequest,
  REPRO_BUNDLE_SCHEMA_VERSION,
  verifyReproBenchmarkSnapshot,
} from "./repro-bundle";

const modelDigest = `sha256:${"b".repeat(64)}`;
const benchmarkDocument = {
  schemaVersion: 1,
  kind: "benchmark",
  pack: { packId: "pack-alpha", name: "Pack Alpha", categories: [] },
  benchmark: { benchmarkId: "logic", name: "Logic" },
  benchmarkVersion: {
    versionId: "logic@1",
    versionNumber: 1,
    defaultRepetitions: 1,
    tasks: [{
      taskId: "reasoning",
      name: "Reasoning",
      prompt: "Solve the problem.",
      cases: [{ caseId: "case-1", prompt: null, expected: "42", artifacts: [] }],
    }],
    rubrics: [],
  },
};

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sourcePayload() {
  const benchmarkContentHash = await sha256(canonicalJson(benchmarkDocument));
  const profileRevision = {
    profileId: "profile-alpha",
    profileRevisionId: "profile-alpha@2",
    revision: 2,
    model: "alpha",
    runtime: "ollama",
    backend: "ollama",
    modelId: "model-alpha",
    sourceId: "source-alpha",
    modelDigest,
    modelContentHash: null,
    quantizationLevel: "Q4_K_M",
    runtimeVersion: null,
    systemPrompt: "Answer carefully.",
    parameters: { temperature: 0.2, maxTokens: 128 },
  };
  return {
    schemaVersion: 2,
    kind: "single_model_benchmark",
    runId: "run-alpha",
    benchmarkVersionId: "logic@1",
    benchmarkContentHash,
    taskId: "reasoning",
    caseId: "case-1",
    profileRevision,
    reproductionSnapshot: {
      schemaVersion: 1,
      benchmark: { versionId: "logic@1", contentHash: benchmarkContentHash, documentJsonBase64Chunks: encodeReproBenchmarkDocumentChunks(canonicalJson(benchmarkDocument)) },
      modelArtifact: {
        modelId: "model-alpha",
        sourceId: "source-alpha",
        backend: "ollama",
        model: "alpha",
        runtime: "ollama",
        digest: modelDigest,
        contentHash: null,
        quantizationLevel: "Q4_K_M",
        runtimeVersion: null,
      },
      executionControls: { seed: null, randomnessControl: "runtime_default_unseeded" },
    },
  };
}

async function privacyMarkerPayload() {
  const payload = await sourcePayload() as Record<string, any>;
  const markers = {
    profilePrompt: "PA41_PROFILE_PROMPT_CANARY",
    response: "PA41_RESPONSE_CANARY",
    benchmark: "PA41_BENCHMARK_PROMPT_CANARY",
    telemetry: "PA41_TELEMETRY_CANARY",
    nestedPrompt: "PA41_NESTED_PROMPT_CANARY",
    nestedResponse: "PA41_NESTED_RESPONSE_CANARY",
  };
  (payload.profileRevision as Record<string, unknown>).systemPrompt = markers.profilePrompt;
  const privateBenchmark = structuredClone(benchmarkDocument) as Record<string, any>;
  privateBenchmark.benchmarkVersion.tasks[0].prompt = markers.benchmark;
  privateBenchmark.benchmarkVersion.tasks[0].cases[0].prompt = markers.benchmark;
  const benchmarkContentHash = await sha256(canonicalJson(privateBenchmark));
  payload.benchmarkContentHash = benchmarkContentHash;
  const snapshot = payload.reproductionSnapshot as { benchmark: { contentHash: string; documentJsonBase64Chunks: string[] } };
  snapshot.benchmark.contentHash = benchmarkContentHash;
  snapshot.benchmark.documentJsonBase64Chunks = encodeReproBenchmarkDocumentChunks(canonicalJson(privateBenchmark));
  payload.sourceRun = { runId: "run-alpha" };
  payload.attempt = {
    attemptId: "attempt-alpha",
    hostHardwareTelemetry: {
      scope: "host",
      platform: "windows",
      rawSamples: [[0, markers.telemetry, null, 2_048]],
      samplesTruncated: false,
    },
  };
  payload.responseOutput = {
    runId: "run-alpha",
    attemptId: "attempt-alpha",
    byteCount: new TextEncoder().encode(markers.response).byteLength,
    sha256: await sha256(markers.response),
    text: markers.response,
  };
  payload.additionalContent = {
    promptText: markers.nestedPrompt,
    nested: { responseText: markers.nestedResponse },
  };
  return { payload, markers };
}

function decodedEmbeddedContent(value: unknown, key = "", output: string[] = []): string[] {
  if (typeof value === "string" && /(base64|encoded|chunks)/iu.test(key)) {
    try {
      const binary = atob(value);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      output.push(new TextDecoder("utf-8", { fatal: false }).decode(bytes));
    } catch {
      // Invalid or non-base64 values are not embedded text.
    }
  } else if (Array.isArray(value)) {
    for (const child of value) decodedEmbeddedContent(child, key, output);
  } else if (value && typeof value === "object") {
    for (const [childKey, child] of Object.entries(value)) decodedEmbeddedContent(child, childKey, output);
  }
  return output;
}

async function bundleWithSchema(schemaVersion: 1 | 2 | 3, payload: Record<string, unknown>): Promise<string> {
  const body = { schemaVersion, kind: "prompt_arena_repro_bundle", payload };
  const canonical = canonicalJson(body);
  return JSON.stringify({
    ...body,
    integrity: { schemaVersion, files: [{ path: "bundle.json", sha256: await sha256(canonical), bytes: new TextEncoder().encode(canonical).byteLength }] },
  });
}

async function legacyV1Bundle(payload: Record<string, unknown>): Promise<string> {
  return bundleWithSchema(1, payload);
}

describe("repro bundle", () => {
  it("projects approved benchmark fields and discards unknown nested and array content without echoing keys", async () => {
    const markerValues = [
      "PA41_UNKNOWN_PROMPT_CANARY",
      "PA41_UNKNOWN_RESPONSE_CANARY",
      "PA41_UNKNOWN_DOCUMENT_CANARY",
      "PA41_RAW_SAMPLE_CANARY",
      "PA41_RESPONSE_OUTPUT_CANARY",
    ];
    const hostileKey = `attacker__${markerValues[0]}__key`;
    const base = await sourcePayload();
    const payload = {
      ...base,
      benchmarkContentHash: "a".repeat(64),
      hardware: null,
      profileRevision: {
        ...base.profileRevision,
        systemPrompt: markerValues[0],
        extraSettings: { arbitrary: markerValues[1] },
      },
      sourceRun: { runId: "run-alpha", status: "completed", unexpected: markerValues[2] },
      attempt: {
        attemptId: "attempt-alpha",
        status: "completed",
        responseSummary: {
          responseTextByteCount: markerValues[4].length,
          toolCallCount: 1,
          usage: { promptTokens: 11, completionTokens: 7, totalTokens: 18, note: markerValues[1] },
          timing: { totalDurationNs: 1_000, evalDurationNs: 700, arbitrary: markerValues[2] },
        },
        hostHardwareTelemetry: {
          scope: "host",
          platform: "windows",
          rawSamples: [[0, markerValues[3], null, 2_048]],
          samplesTruncated: false,
          cpuUtilizationPercent: { value: 42, status: "available", sampleCount: 3, intervalCount: 2, source: markerValues[1] },
          surprise: [{ nested: [markerValues[2]] }],
        },
        [hostileKey]: [{ nested: { text: markerValues[0] } }],
      },
      responseOutput: { runId: "run-alpha", attemptId: "attempt-alpha", byteCount: markerValues[4].length, sha256: "0".repeat(64), text: markerValues[4] },
      unknownObject: { nested: [{ blob: markerValues[2] }, { payload: [markerValues[1]] }] },
    };
    const sourceBefore = structuredClone(payload);

    const serialized = await exportReproBundle(payload);
    const exported = JSON.parse(serialized) as { payload: Record<string, any>; integrity: { files: Array<{ sha256: string; bytes: number }> } };
    const disclosure = exported.payload.safeExportDisclosure as { mode: string; omittedFields: string[]; missingReproductionInputs: string[] };

    for (const marker of markerValues) expect(serialized).not.toContain(marker);
    expect(serialized).not.toContain(hostileKey);
    expect(exported.payload).toHaveProperty("kind", "single_model_benchmark");
    expect(exported.payload).toHaveProperty("runId", "run-alpha");
    expect(exported.payload).toHaveProperty("benchmarkContentHash", "a".repeat(64));
    expect(exported.payload.hardware).toBeNull();
    expect(exported.payload).toHaveProperty("attempt.responseSummary.usage.promptTokens", 11);
    expect(exported.payload).toHaveProperty("attempt.responseSummary.timing.totalDurationNs", 1_000);
    expect(exported.payload).not.toHaveProperty("profileRevision.systemPrompt");
    expect(exported.payload).not.toHaveProperty("attempt.hostHardwareTelemetry.rawSamples");
    expect(Object.hasOwn(exported.payload.attempt, hostileKey)).toBe(false);
    expect(disclosure.mode).toBe("safe_non_exact");
    expect(disclosure.omittedFields).toContain("unknown_fields");
    expect(disclosure.omittedFields).not.toContain(hostileKey);
    expect(disclosure.omittedFields.every((field) => [
      "unknown_fields",
      "invalid_fields",
      "profileRevision.model",
      "profileRevision.systemPrompt",
      "attempt.hostHardwareTelemetry.rawSamples",
      "responseOutput",
      "reproductionSnapshot",
    ].includes(field))).toBe(true);
    expect(payload).toEqual(sourceBefore);

    const imported = await importReproBundle(serialized);
    expect(imported.integrityVerified).toBe(true);
    expect(imported.safeExportDisclosure?.mode).toBe("safe_non_exact");
    expect(imported.safeExportDisclosure?.missingReproductionInputs).toContain("reproductionSnapshot");
  });

  it("drops unrecognized payload kinds without reflecting their data or kind string", async () => {
    const unrecognizedKind = "attacker-kind-PA41_PRIVATE_CANARY";
    const hostileKey = "arbitrary-untrusted-key-PA41_PRIVATE_CANARY";
    const serialized = await exportReproBundle({
      schemaVersion: 2,
      kind: unrecognizedKind,
      runId: "run-alpha",
      [hostileKey]: { nested: ["PA41_PRIVATE_CANARY"] },
      safeExportDisclosure: { mode: "safe_non_exact", omittedFields: [hostileKey], missingReproductionInputs: [hostileKey] },
    });
    const exported = JSON.parse(serialized) as { payload: Record<string, unknown> };

    expect(serialized).not.toContain("PA41_PRIVATE_CANARY");
    expect(serialized).not.toContain(unrecognizedKind);
    expect(serialized).not.toContain(hostileKey);
    expect(exported.payload).not.toHaveProperty("kind");
    expect(exported.payload).not.toHaveProperty("runId");
    expect(exported.payload).toMatchObject({ safeExportDisclosure: { mode: "safe_non_exact" } });
  });

  it("drops malformed known values and invalid digests instead of trusting their field names", async () => {
    const payload = {
      ...await sourcePayload(),
      benchmarkContentHash: "PA41_INVALID_HASH_CANARY",
      anotherHash: "PA41_INVALID_OTHER_HASH_CANARY",
      attempt: {
        attemptId: "attempt-alpha",
        responseSummary: {
          usage: { promptTokens: "PA41_INVALID_COUNT_CANARY", completionTokens: 2, totalTokens: 3 },
        },
      },
    };
    const serialized = await exportReproBundle(payload);
    const exported = JSON.parse(serialized) as { payload: Record<string, any> };

    expect(serialized).not.toContain("PA41_INVALID_HASH_CANARY");
    expect(serialized).not.toContain("PA41_INVALID_OTHER_HASH_CANARY");
    expect(serialized).not.toContain("PA41_INVALID_COUNT_CANARY");
    expect(exported.payload).not.toHaveProperty("benchmarkContentHash");
    expect(exported.payload).not.toHaveProperty("anotherHash");
    expect(exported.payload).not.toHaveProperty("attempt.responseSummary.usage.promptTokens");
    expect(exported.payload.safeExportDisclosure.omittedFields).toContain("invalid_fields");
  });

  it("omits arbitrary private text from the safe profile model field", async () => {
    const payload = await sourcePayload() as Record<string, any>;
    const canary = "PA41_PRIVATE_MODEL_FIELD_CANARY - synthetic text only";
    payload.profileRevision.model = canary;

    const serialized = await exportReproBundle(payload);
    const exported = JSON.parse(serialized) as { payload: Record<string, any> };

    expect(serialized).not.toContain(canary);
    expect(exported.payload).not.toHaveProperty("profileRevision.model");
    expect(exported.payload.profileRevision).toHaveProperty("profileRevisionId", "profile-alpha@2");
    expect(exported.payload.profileRevision).toHaveProperty("runtime", "ollama");
    expect(exported.payload.profileRevision).toHaveProperty("modelId", "model-alpha");
    expect(exported.payload.safeExportDisclosure.mode).toBe("safe_non_exact");
    expect(exported.payload.safeExportDisclosure.omittedFields).toContain("profileRevision.model");
    expect(exported.payload.safeExportDisclosure.missingReproductionInputs).toEqual(expect.arrayContaining([
      "profileRevision.model",
      "reproductionSnapshot",
    ]));
    expect((await importReproBundle(serialized)).integrityVerified).toBe(true);
  });

  it("safe exports remove private content recursively and report the exact reproduction gap", async () => {
    const { payload, markers } = await privacyMarkerPayload();
    const serialized = await exportReproBundle(payload);
    const exported = JSON.parse(serialized) as { schemaVersion: number; kind: string; payload: Record<string, any>; integrity: { files: Array<{ path: string; sha256: string; bytes: number }> } };

    for (const marker of Object.values(markers)) expect(serialized).not.toContain(marker);
    expect(decodedEmbeddedContent(exported)).not.toContain(markers.benchmark);
    expect(exported.payload).not.toHaveProperty("profileRevision.systemPrompt");
    expect(exported.payload).not.toHaveProperty("responseOutput");
    expect(exported.payload).not.toHaveProperty("reproductionSnapshot");
    expect(exported.payload).not.toHaveProperty("attempt.hostHardwareTelemetry.rawSamples");
    expect(exported.payload).not.toHaveProperty("additionalContent.promptText");
    expect(exported.payload).not.toHaveProperty("additionalContent.nested.responseText");

    const canonical = canonicalJson({ schemaVersion: exported.schemaVersion, kind: exported.kind, payload: exported.payload });
    expect(exported.integrity.files[0]).toEqual({
      path: "bundle.json",
      sha256: await sha256(canonical),
      bytes: new TextEncoder().encode(canonical).byteLength,
    });

    const imported = await importReproBundle(serialized);
    expect(imported.integrityVerified).toBe(true);
    expect(imported.reproductionSnapshotVerified).toBe(false);
    expect(await reproRunRequest(imported.payload)).toBeNull();
    expect(imported.safeExportDisclosure).toEqual({
      mode: "safe_non_exact",
      omittedFields: [
        "attempt.hostHardwareTelemetry.rawSamples",
        "profileRevision.model",
        "profileRevision.systemPrompt",
        "reproductionSnapshot",
        "responseOutput",
        "unknown_fields",
      ],
      missingReproductionInputs: [
        "profileRevision.model",
        "profileRevision.systemPrompt",
        "reproductionSnapshot",
      ],
    });
    expect(imported.payload.profileRevision).not.toHaveProperty("systemPrompt");
    expect(imported.payload).not.toHaveProperty("responseOutput");
    expect(imported.payload).not.toHaveProperty("reproductionSnapshot");
    expect((imported.payload.attempt as Record<string, any>).hostHardwareTelemetry).not.toHaveProperty("rawSamples");
    expect(imported.payload).not.toHaveProperty("hardware");
  });

  it("does not mutate the source run or stored source record while creating a safe export", async () => {
    const { payload } = await privacyMarkerPayload();
    const sourceRun = payload.sourceRun;
    const sourceRecord = { recordId: "benchmark-run-alpha", kind: "single_model_benchmark", payload };
    const sourceRunBefore = structuredClone(sourceRun);
    const sourceRecordBefore = structuredClone(sourceRecord);

    await exportReproBundle(payload);

    expect(sourceRun).toEqual(sourceRunBefore);
    expect(sourceRecord).toEqual(sourceRecordBefore);
  });

  it("filters unknown credential fields and omits private profile prompts from the safe export", async () => {
    const payload = await sourcePayload() as Record<string, any>;
    payload.profileRevision.systemPrompt = "PA41_PROFILE_PROMPT_CANARY";
    payload.apiKey = "PA41_API_KEY_CANARY";
    payload.nested = { password: "PA41_PASSWORD_CANARY" };
    const bundle = await exportReproBundle(payload);
    expect(bundle).not.toContain("PA41_API_KEY_CANARY");
    expect(bundle).not.toContain("PA41_PASSWORD_CANARY");
    expect(bundle).not.toContain("PA41_PROFILE_PROMPT_CANARY");
    expect(JSON.parse(bundle).schemaVersion).toBe(REPRO_BUNDLE_SCHEMA_VERSION);
    const imported = await importReproBundle(bundle);
    expect(imported.integrityVerified).toBe(true);
    expect(imported.reproductionSnapshotVerified).toBe(false);
    expect(imported.payload.runId).toBe("run-alpha");
    expect(imported.safeExportDisclosure?.mode).toBe("safe_non_exact");
    expect(imported.safeExportDisclosure?.omittedFields).toEqual(expect.arrayContaining(["unknown_fields", "profileRevision.systemPrompt"]));
    expect(imported.safeExportDisclosure?.missingReproductionInputs).toEqual(["profileRevision.model", "profileRevision.systemPrompt", "reproductionSnapshot"]);
  });

  it("omits saved response output and verifies the safe bundle integrity", async () => {
    const payload = {
      ...await sourcePayload(),
      sourceRun: { runId: "run-alpha" },
      attempt: { attemptId: "attempt-alpha" },
    };
    const text = "PA41_RESPONSE_OUTPUT_CANARY";
    const responseOutput = {
      runId: "run-alpha",
      attemptId: "attempt-alpha",
      byteCount: new TextEncoder().encode(text).byteLength,
      sha256: await sha256(text),
      text,
    };

    const serialized = await exportReproBundle({ ...payload, responseOutput, apiKey: "must-not-export" });
    const imported = await importReproBundle(serialized);

    expect(serialized).not.toContain("must-not-export");
    expect(serialized).not.toContain(text);
    expect(imported.payload).not.toHaveProperty("responseOutput");
    expect(imported.safeExportDisclosure?.omittedFields).toContain("responseOutput");
    expect(imported.integrityVerified).toBe(true);
  });

  it.each([4_096, 4_097, 8_192])("omits %i raw host samples while retaining aggregate counts", async (sampleCount) => {
    const rawSamples = Array.from({ length: sampleCount }, (_, index) => [index, "1000", "900", 2048 + index] as [number, string, string, number]);
    const payload = {
      ...await sourcePayload(),
      sourceRun: { runId: "run-alpha" },
      attempt: {
        attemptId: "attempt-alpha",
        hostHardwareTelemetry: {
          scope: "host",
          platform: "windows",
          windowDurationMs: sampleCount * 1_000,
          targetSamplingIntervalMs: 1_000,
          rawSamples,
          samplesTruncated: false,
          cpuUtilizationPercent: { value: 50, status: "available", source: "host.windows.kernel32.GetSystemTimes", samplingMethod: "os_counter", method: "counter_delta_weighted_host_busy_percent", samplingIntervalMs: 1_000, sampleCount, intervalCount: sampleCount - 1 },
          ramAverageBytes: { value: 3_000, status: "available", source: "host.windows.kernel32.GlobalMemoryStatusEx", samplingMethod: "os_sample", method: "sampled_host_physical_used_mean", samplingIntervalMs: 1_000, sampleCount, intervalCount: sampleCount - 1 },
          ramPeakBytes: { value: 4_000, status: "available", source: "host.windows.kernel32.GlobalMemoryStatusEx", samplingMethod: "os_sample", method: "sampled_host_physical_used_peak", samplingIntervalMs: 1_000, sampleCount, intervalCount: sampleCount - 1 },
        },
      },
    };

    const serialized = await exportReproBundle(payload);
    const reloaded = await importReproBundle(serialized);
    const attempt = reloaded.payload.attempt as { hostHardwareTelemetry: Record<string, unknown> };
    const telemetry = attempt.hostHardwareTelemetry;
    const cpu = telemetry.cpuUtilizationPercent as { sampleCount: number };

    expect(telemetry).not.toHaveProperty("rawSamples");
    expect(cpu.sampleCount).toBe(sampleCount);
    expect(telemetry.samplesTruncated).toBe(false);
    expect(reloaded.safeExportDisclosure?.omittedFields).toContain("attempt.hostHardwareTelemetry.rawSamples");
    expect(reloaded.integrityVerified).toBe(true);
  });

  it("keeps generic array limits inside a host telemetry sample", () => {
    const nestedValues = Array.from({ length: 4_097 }, (_, index) => index);
    const sanitized = sanitizeRecord({
      attempt: {
        hostHardwareTelemetry: {
          rawSamples: [[0, "1000", "900", nestedValues]],
        },
      },
    });
    const telemetry = (sanitized.attempt as { hostHardwareTelemetry: { rawSamples: unknown[][] } }).hostHardwareTelemetry;

    expect(telemetry.rawSamples).toHaveLength(1);
    expect(telemetry.rawSamples[0]).toHaveLength(4);
    expect(telemetry.rawSamples[0][3]).toHaveLength(4_096);
  });

  it("selects the larger array cap only for the outer host telemetry samples node", () => {
    const samplesPath = ["payload", "attempt", "hostHardwareTelemetry", "rawSamples"];

    expect(recordArrayLimitAtPath(samplesPath)).toBe(8_192);
    expect(recordArrayLimitAtPath([...samplesPath, "[]"])).toBe(4_096);
    expect(recordArrayLimitAtPath([...samplesPath, "[]", "values"])).toBe(4_096);
  });

  it("rejects an oversized, mismatched, or tampered legacy response output snapshot on import", async () => {
    const payload = { ...await sourcePayload(), attempt: { attemptId: "attempt-alpha" } };
    const text = "saved response";
    const validOutput = {
      runId: "run-alpha",
      attemptId: "attempt-alpha",
      byteCount: new TextEncoder().encode(text).byteLength,
      sha256: await sha256(text),
      text,
    };

    const tampered = { ...payload, responseOutput: { ...validOutput, sha256: "c".repeat(64) } };
    await expect(importReproBundle(await bundleWithSchema(3, tampered)))
      .rejects.toMatchObject({ name: "ReproBundleImportError", code: "invalid_response_output" });

    const oversizedText = "x".repeat(MAX_REPRO_RESPONSE_OUTPUT_BYTES + 1);
    const oversized = {
      ...payload,
      responseOutput: {
        runId: "run-alpha",
        attemptId: "attempt-alpha",
        byteCount: new TextEncoder().encode(oversizedText).byteLength,
        sha256: await sha256(oversizedText),
        text: oversizedText,
      },
    };
    await expect(importReproBundle(await bundleWithSchema(3, oversized)))
      .rejects.toMatchObject({ name: "ReproBundleImportError", code: "invalid_response_output" });
  });

  it("continues to import older bundles that have no response output snapshot", async () => {
    const payload = { schemaVersion: 1, kind: "single_model_benchmark", runId: "run-alpha", benchmarkVersionId: "logic@1", taskId: "reasoning", caseId: "case-1", profileRevision: { profileRevisionId: "profile-alpha@2" } };
    const imported = await importReproBundle(await legacyV1Bundle(payload));

    expect(imported.integrityVerified).toBe(true);
    expect(imported.payload).toEqual(payload);
  });

  it("requires a hash-matching full benchmark snapshot and exact selected task/case", async () => {
    const payload = await sourcePayload();
    const request = await reproRunRequest(payload);
    expect(request).toMatchObject({
      sourceRunId: "run-alpha",
      benchmarkVersionId: "logic@1",
      benchmarkContentHash: payload.benchmarkContentHash,
      taskId: "reasoning",
      caseId: "case-1",
      profileRevisionId: "profile-alpha@2",
      benchmarkSnapshot: { versionId: "logic@1", contentHash: payload.benchmarkContentHash },
      modelArtifact: { modelId: "model-alpha", digest: modelDigest, quantizationLevel: "Q4_K_M" },
    });
    expect(request && decodeReproBenchmarkDocumentChunks(request.benchmarkSnapshot.documentJsonBase64Chunks)).toBe(canonicalJson(benchmarkDocument));
    expect(request && matchesReproSource(request, payload)).toBe(true);
    expect(request && matchesReproSource(request, { ...payload, taskId: "other-task" })).toBe(false);
    expect(request && await verifyReproBenchmarkSnapshot(request.benchmarkSnapshot, { ...request, taskId: "other-task" })).toBe(false);
    expect(await reproRunRequest({ ...payload, schemaVersion: 1 })).toBeNull();
    expect(await reproRunRequest({ ...payload, taskId: "missing-task" })).toBeNull();
    expect(await reproRunRequest({ ...payload, caseId: "missing-case" })).toBeNull();

    const profile = payload.profileRevision as Record<string, unknown>;
    const comparison = request && compareReproLocalIdentity(request, {
      benchmarkVersionId: "logic@1",
      benchmarkContentHash: "a".repeat(64),
      profileRevision: { ...profile, parameters: { temperature: 0.8 } },
      modelArtifact: reproModelArtifactFromProfile(profile),
    });
    expect(comparison).toEqual({ matches: false, differences: ["benchmark_content_differs", "profile_configuration_differs"] });
  });

  it("produces identical verified rerun inputs from repeated imports", async () => {
    const payload = await sourcePayload();
    const serialized = await bundleWithSchema(3, payload);
    const firstImport = await importReproBundle(serialized);
    const secondImport = await importReproBundle(serialized);
    const firstRequest = await reproRunRequest(firstImport.payload);
    const secondRequest = await reproRunRequest(secondImport.payload);

    expect(firstImport.reproductionSnapshotVerified).toBe(true);
    expect(secondImport.reproductionSnapshotVerified).toBe(true);
    expect(secondRequest).toEqual(firstRequest);
    expect(firstRequest && await verifyReproBenchmarkSnapshot(firstRequest.benchmarkSnapshot, firstRequest)).toBe(true);
  });

  it("verifies and preserves Rust-canonical integral floats such as 1.0", async () => {
    const payload = await sourcePayload();
    const document = {
      ...benchmarkDocument,
      benchmarkVersion: {
        ...benchmarkDocument.benchmarkVersion,
        rubrics: [{ rubricId: "rubric-1", name: "Correctness", criteria: [{ criterionId: "correct", name: "Correct", description: null, weight: 1 }] }],
      },
    };
    const rustCanonicalDocument = canonicalJson(document).replace('"weight":1}', '"weight":1.0}');
    const benchmarkContentHash = await sha256(rustCanonicalDocument);
    payload.benchmarkContentHash = benchmarkContentHash;
    const snapshot = payload.reproductionSnapshot as { benchmark: { contentHash: string; documentJsonBase64Chunks: string[] } };
    snapshot.benchmark.contentHash = benchmarkContentHash;
    snapshot.benchmark.documentJsonBase64Chunks = encodeReproBenchmarkDocumentChunks(rustCanonicalDocument);

    const exported = await bundleWithSchema(3, payload);
    const imported = await importReproBundle(exported);
    const request = await reproRunRequest(imported.payload);

    expect(imported.reproductionSnapshotVerified).toBe(true);
    expect(request && decodeReproBenchmarkDocumentChunks(request.benchmarkSnapshot.documentJsonBase64Chunks)).toBe(rustCanonicalDocument);
  });

  it("records unseeded randomness explicitly and marks unsupported seeded bundles", async () => {
    const payload = await sourcePayload();
    const unseeded = await reproRunRequest(payload);
    expect(unseeded?.executionControls).toEqual({ seed: null, randomnessControl: "runtime_default_unseeded" });

    const seededPayload = structuredClone(payload);
    const snapshot = seededPayload.reproductionSnapshot as { executionControls: { seed: number | null; randomnessControl: string } };
    snapshot.executionControls = { seed: 42, randomnessControl: "seeded" };
    const imported = await importReproBundle(await bundleWithSchema(3, seededPayload));
    expect(imported.reproductionSnapshotVerified).toBe(true);
    expect(imported.differences).toContainEqual({ kind: "seed_control_unsupported" });
    expect((await reproRunRequest(imported.payload))?.executionControls).toEqual({ seed: 42, randomnessControl: "seeded" });
  });

  it("blocks reruns when the bundle or local profile has no verifiable model artifact hash", async () => {
    const payload = await sourcePayload();
    const request = await reproRunRequest(payload);
    expect(request).not.toBeNull();
    if (!request) return;
    const noHashArtifact = { ...request.modelArtifact!, digest: null, contentHash: null };
    const missingBundleHash = compareReproLocalIdentity({ ...request, modelArtifact: noHashArtifact }, {
      benchmarkVersionId: "logic@1",
      benchmarkContentHash: request.benchmarkContentHash,
      profileRevision: request.profileRevision,
      modelArtifact: noHashArtifact,
    });
    expect(missingBundleHash.matches).toBe(false);
    expect(missingBundleHash.differences).toContain("model_artifact_hash_unavailable");
    expect(missingBundleHash.differences).toContain("local_model_artifact_hash_unavailable");

    const missingLocalIdentity = compareReproLocalIdentity(request, {
      benchmarkVersionId: "logic@1",
      benchmarkContentHash: request.benchmarkContentHash,
      profileRevision: request.profileRevision,
      modelArtifact: null,
    });
    expect(missingLocalIdentity.matches).toBe(false);
    expect(missingLocalIdentity.differences).toContain("local_model_artifact_unavailable");
  });

  it("compares local model artifact identity and hash, not just the profile label", async () => {
    const payload = await sourcePayload();
    const request = await reproRunRequest(payload);
    expect(request).not.toBeNull();
    if (!request) return;
    const comparison = compareReproLocalIdentity(request, {
      benchmarkVersionId: request.benchmarkVersionId,
      benchmarkContentHash: request.benchmarkContentHash,
      profileRevision: request.profileRevision,
      modelArtifact: { ...request.modelArtifact!, digest: `sha256:${"c".repeat(64)}` },
    });
    expect(comparison.matches).toBe(false);
    expect(comparison.differences).toContain("model_artifact_hash_differs");
  });

  it("allows reconstruction only for a missing local benchmark with matching local profile and artifact", async () => {
    const payload = await sourcePayload();
    const request = await reproRunRequest(payload);
    expect(request).not.toBeNull();
    if (!request) return;
    const profile = request.profileRevision;
    const matchingArtifact = reproModelArtifactFromProfile(profile);
    const missingVersion = compareReproLocalIdentity(request, {
      benchmarkVersionId: null,
      benchmarkContentHash: null,
      profileRevision: profile,
      modelArtifact: matchingArtifact,
    });
    expect(canReproRunWithLocalIdentity(missingVersion, false)).toBe(true);
    expect(canReproRunWithLocalIdentity(missingVersion, true)).toBe(false);

    const differentProfile = compareReproLocalIdentity(request, {
      benchmarkVersionId: null,
      benchmarkContentHash: null,
      profileRevision: { ...profile, parameters: { temperature: 0.9 } },
      modelArtifact: matchingArtifact,
    });
    expect(canReproRunWithLocalIdentity(differentProfile, false)).toBe(false);
  });

  it("imports integrity-verified v1 evidence as read-only without inventing identity proof", async () => {
    const payload = { schemaVersion: 1, kind: "single_model_benchmark", runId: "run-alpha", benchmarkVersionId: "logic@1", taskId: "reasoning", caseId: "case-1", profileRevision: { profileRevisionId: "profile-alpha@2" } };
    const imported = await importReproBundle(await legacyV1Bundle(payload));
    expect(imported.integrityVerified).toBe(true);
    expect(imported.bundleSchemaVersion).toBe(3);
    expect(imported.schemaMigration).toEqual({
      sourceSchemaVersion: 1,
      targetSchemaVersion: 3,
      status: "envelope_migrated_only",
      payloadPreserved: true,
      legacySingleModelReadOnlyReason: "legacy_payload_has_no_v2_identity_proof",
    });
    expect(imported.payload).toEqual(payload);
    expect(imported.reproductionSnapshotVerified).toBe(false);
    expect(await reproRunRequest(imported.payload)).toBeNull();
  });

  it("imports v2 single-model records read-only when they lack portable definitions", async () => {
    const payload = { schemaVersion: 2, kind: "single_model_benchmark", runId: "run-alpha", benchmarkVersionId: "logic@1", benchmarkContentHash: "a".repeat(64), taskId: "reasoning", caseId: "case-1", profileRevision: { profileRevisionId: "profile-alpha@2" } };
    const imported = await importReproBundle(await bundleWithSchema(2, payload));
    expect(imported.schemaMigration).toEqual({
      sourceSchemaVersion: 2,
      targetSchemaVersion: 3,
      status: "envelope_migrated_only",
      payloadPreserved: true,
      legacySingleModelReadOnlyReason: "legacy_payload_has_no_portable_snapshot",
    });
    expect(imported.reproductionSnapshotVerified).toBe(false);
    expect(await reproRunRequest(imported.payload)).toBeNull();
  });

  it("rejects a changed benchmark snapshot even when the outer bundle manifest is recomputed", async () => {
    const payload = await sourcePayload();
    const tampered = structuredClone(payload);
    const snapshot = tampered.reproductionSnapshot as { benchmark: { documentJsonBase64Chunks: string[] } };
    snapshot.benchmark.documentJsonBase64Chunks[0] = "invalid";
    await expect(importReproBundle(await bundleWithSchema(3, tampered)))
      .rejects.toMatchObject({ name: "ReproBundleImportError", code: "invalid_reproduction_snapshot" });
  });

  it("discards an oversized unknown field before serializing the bundle", async () => {
    const oversizedValue = "x".repeat(MAX_REPRO_BUNDLE_BYTES + 1);
    const serialized = await exportReproBundle({ schemaVersion: 2, kind: "unrecognized_kind", oversizedValue });

    expect(serialized).not.toContain(oversizedValue);
    expect(new TextEncoder().encode(serialized).byteLength).toBeLessThan(MAX_REPRO_BUNDLE_BYTES);
  });

  it("omits a maximum-size response before enforcing the total bundle limit", async () => {
    const payload = {
      ...await sourcePayload(),
      attempt: { attemptId: "attempt-alpha" },
      evidenceChunks: Array.from({ length: 17 }, () => "p".repeat(256 * 1024)),
    };
    const text = "r".repeat(MAX_REPRO_RESPONSE_OUTPUT_BYTES);
    const responseOutput = {
      runId: "run-alpha",
      attemptId: "attempt-alpha",
      byteCount: new TextEncoder().encode(text).byteLength,
      sha256: await sha256(text),
      text,
    };

    const serialized = await exportReproBundle({ ...payload, responseOutput });
    expect(serialized).not.toContain(text);
    expect(new TextEncoder().encode(serialized).byteLength).toBeLessThan(MAX_REPRO_BUNDLE_BYTES);
    expect((await importReproBundle(serialized)).safeExportDisclosure?.omittedFields).toContain("responseOutput");
  });

  it("checks the original manifest before applying v1 envelope migration", async () => {
    const exported = JSON.parse(await legacyV1Bundle({
      schemaVersion: 1,
      kind: "single_model_benchmark",
      runId: "run-alpha",
      profileRevision: { profileRevisionId: "profile-alpha@2" },
    })) as Record<string, any>;
    exported.payload.runId = "run-omega";

    await expect(importReproBundle(JSON.stringify(exported)))
      .rejects.toMatchObject({ name: "ReproBundleImportError", code: "integrity_mismatch" });
  });

  it("labels legacy evidence as safe and non-exact when re-exported inside a v3 envelope", async () => {
    const payload = { schemaVersion: 1, kind: "single_model_benchmark", runId: "run-alpha", benchmarkVersionId: "logic@1", taskId: "reasoning", caseId: "case-1", profileRevision: { profileRevisionId: "profile-alpha@2" } };
    const importedV1 = await importReproBundle(await legacyV1Bundle(payload));
    const importedV3 = await importReproBundle(await exportReproBundle(importedV1.payload));

    expect(importedV3.bundleSchemaVersion).toBe(3);
    expect(importedV3.schemaMigration).toEqual({
      sourceSchemaVersion: 3,
      targetSchemaVersion: 3,
      status: "already_current",
      payloadPreserved: true,
      legacySingleModelReadOnlyReason: "legacy_payload_has_no_v2_identity_proof",
    });
    expect(importedV3.payload).toMatchObject(importedV1.payload);
    expect(importedV3.safeExportDisclosure).toMatchObject({
      mode: "safe_non_exact",
      omittedFields: [],
      missingReproductionInputs: ["reproductionSnapshot"],
    });
    expect(await reproRunRequest(importedV3.payload)).toBeNull();
  });

  it("returns typed environment and missing-artifact differences", async () => {
    const source = await sourcePayload();
    const payload = { ...source, hardware: { platform: "windows" } };
    const imported = await importReproBundle(await bundleWithSchema(3, payload), { availableRuntimes: [], availableModels: [], platform: "linux" });
    expect(imported.differences).toEqual([
      { kind: "runtime_unavailable", value: "ollama" },
      { kind: "model_unavailable", value: "alpha" },
      { kind: "runtime_version_unavailable" },
      { kind: "hardware_platform_differs", source: "windows", current: "linux" },
    ]);

    const noHash = structuredClone(source);
    const snapshot = noHash.reproductionSnapshot as { modelArtifact: Record<string, unknown> };
    snapshot.modelArtifact.digest = null;
    const profile = noHash.profileRevision as Record<string, unknown>;
    profile.modelDigest = null;
    const noHashImported = await importReproBundle(await bundleWithSchema(3, noHash));
    expect(noHashImported.differences).toContainEqual({ kind: "model_artifact_hash_unavailable" });
  });

  it("classifies malformed JSON with a stable import error code", async () => {
    await expect(importReproBundle("{"))
      .rejects.toMatchObject({ name: "ReproBundleImportError", code: "malformed_json" });
  });

  it("rejects a manifest byte count that does not match its canonical bundle body", async () => {
    const exported = JSON.parse(await exportReproBundle({ runId: "run-alpha" })) as Record<string, any>;
    exported.integrity.files[0].bytes += 1;
    await expect(importReproBundle(JSON.stringify(exported)))
      .rejects.toMatchObject({ name: "ReproBundleImportError", code: "invalid_byte_count" });
  });
});
