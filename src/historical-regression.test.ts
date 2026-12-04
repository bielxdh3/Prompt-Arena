import { describe, expect, it } from "vitest";
import { buildHistoricalRegressionExport, compareHistoricalRuns, compareRepeatedHistoricalRuns, REPEATED_METRIC_CONFIDENCE_LEVEL } from "./historical-regression";
import { performanceEvidenceFromExecution } from "./performance-lab";
import type { SingleModelBenchmarkPayload } from "./single-model-benchmark";
import type { ArenaSummaryRecord, RoadmapRecord } from "./bridge";

const payload = (model: string, passed: boolean): SingleModelBenchmarkPayload => ({
  schemaVersion: 2, kind: "single_model_benchmark", runId: model, benchmarkVersionId: "logic@1", benchmarkContentHash: "a".repeat(64), taskId: "logic", caseId: "case-1",
  profileRevision: { profileRevisionId: `${model}@1`, model, runtime: "ollama", parameters: {} }, sourceRun: { environment: {} }, attempt: {}, objective: { passed },
  performance: performanceEvidenceFromExecution(null), hardware: null, createdAt: "2026-09-12T00:00:00Z",
});

const repeatedPayload = (runId: string, model: string, wallClockMs: number, passed = true): SingleModelBenchmarkPayload => {
  const base = payload(model, passed);
  return {
    ...base,
    runId,
    performance: {
      ...base.performance,
      metrics: {
        ...base.performance.metrics,
        wallClockMs: { ...base.performance.metrics.wallClockMs, value: wallClockMs, state: "observed", confidence: "high" },
      },
    },
  };
};

function singleRecord(runId: string, contentHash: string): RoadmapRecord {
  return {
    recordId: `record-${runId}`,
    kind: "single_model_benchmark",
    payload: { runId },
    contentHash,
    createdAt: "2026-09-12T00:00:00Z",
  };
}

const withWallClockMetadata = (
  sample: SingleModelBenchmarkPayload,
  metadata: Partial<SingleModelBenchmarkPayload["performance"]["metrics"]["wallClockMs"]>,
): SingleModelBenchmarkPayload => ({
  ...sample,
  performance: {
    ...sample.performance,
    metrics: {
      ...sample.performance.metrics,
      wallClockMs: { ...sample.performance.metrics.wallClockMs, ...metadata },
    },
  },
});

describe("historical regression comparison", () => {
  it("reports changed model conditions and quality status", () => {
    const result = compareHistoricalRuns(payload("alpha", true), payload("beta", false), "2026-09-12T00:00:01Z");
    expect(result.compatibility.changedDimensions).toContain("model");
    expect(result.metrics.find((metric) => metric.metric === "quality")).toMatchObject({
      status: "regressed",
      evidence: "directional_only",
      uncertainty: null,
      percentDelta: -1,
    });
  });

  it("treats distinct context-window overrides as changed historical conditions", () => {
    const baseline = payload("alpha", true);
    const candidate = payload("alpha", true);
    baseline.profileRevision.parameters = { contextWindowTokens: 8_192 };
    candidate.profileRevision.parameters = { contextWindowTokens: 16_384 };

    expect(compareHistoricalRuns(baseline, candidate).compatibility.changedDimensions).toContain("context");
  });

  it("supports Arena summaries as sources and exports source IDs with content hashes", () => {
    const arena: ArenaSummaryRecord = {
      arenaId: "arena-1",
      benchmarkVersionId: "logic@1",
      taskId: "logic",
      caseId: "case-1",
      repetitions: 1,
      packId: null,
      materializationSeed: null,
      summary: { objectivePassRate: 1 },
      competitors: [{ competitorId: "alpha@1", runtime: "ollama", model: "alpha", objectivePassRate: 1 }],
      evidence: [{ competitorId: "alpha@1", competitorLabel: "alpha", repetition: 1, runId: "run-1", attemptId: "attempt-1", status: "completed", durationMs: 100, completionTokens: 10, objectivePassed: true }],
      contentHash: "b".repeat(64),
      createdAt: "2026-09-12T00:00:00Z",
    };
    const single = repeatedPayload("single-1", "alpha", 95);
    const comparison = compareHistoricalRuns(arena, single, "2026-09-12T00:00:01Z");
    const singleRecordHash = "c".repeat(64);
    const exported = buildHistoricalRegressionExport(comparison, [arena, single], [singleRecord(single.runId, singleRecordHash)]);

    expect(comparison.baselineSourceKind).toBe("arena_summary");
    expect(comparison.candidateSourceKind).toBe("single_model_benchmark");
    expect(exported).toMatchObject({ kind: "historical_regression_export", sources: [
      { role: "baseline", sourceId: "arena-1", contentHash: "b".repeat(64), runIds: ["run-1"] },
      { role: "candidate", sourceId: "single-1", contentHash: singleRecordHash },
    ] });
    expect(buildHistoricalRegressionExport(comparison, [single])).toBeNull();
  });

  it("exports distinct immutable record hashes for single runs sharing one benchmark", () => {
    const baseline = repeatedPayload("run-base", "alpha", 100);
    const candidate = repeatedPayload("run-candidate", "beta", 90);
    const baselineHash = "b".repeat(64);
    const candidateHash = "c".repeat(64);
    const records = [singleRecord(baseline.runId, baselineHash), singleRecord(candidate.runId, candidateHash)];
    const comparison = {
      ...compareHistoricalRuns(baseline, candidate),
      sourceReferences: [
        { sourceKind: "single_model_benchmark" as const, sourceId: baseline.runId, contentHash: baselineHash },
        { sourceKind: "single_model_benchmark" as const, sourceId: candidate.runId, contentHash: candidateHash },
      ],
    };

    expect(baseline.benchmarkContentHash).toBe(candidate.benchmarkContentHash);
    expect(buildHistoricalRegressionExport(comparison, [baseline, candidate], records)?.sources).toEqual([
      { role: "baseline", sourceId: baseline.runId, sourceKind: "single_model_benchmark", contentHash: baselineHash },
      { role: "candidate", sourceId: candidate.runId, sourceKind: "single_model_benchmark", contentHash: candidateHash },
    ]);
    expect(records.map((record) => record.contentHash)).toEqual([baselineHash, candidateHash]);
  });

  it("exports repeated-run hashes from references and local records without mutating them", () => {
    const samples = [
      ...Array.from({ length: 5 }, (_, index) => repeatedPayload(`base-${index}`, "alpha", 100 + index)),
      ...Array.from({ length: 5 }, (_, index) => repeatedPayload(`candidate-${index}`, "beta", 50 + index)),
    ].map((sample) => ({ ...sample, benchmarkContentHash: "f".repeat(64) }));
    const recordHashes = Array.from({ length: 10 }, (_, index) => (index + 1).toString(16).repeat(64));
    const records = samples.map((sample, index) => singleRecord(sample.runId, recordHashes[index]));
    const sourceReferences = samples.map((sample, index) => ({
      sourceKind: "single_model_benchmark" as const,
      sourceId: sample.runId,
      contentHash: recordHashes[index],
    }));
    const comparison = { ...compareRepeatedHistoricalRuns(samples.slice(0, 5), samples.slice(5)), sourceReferences };

    const exported = buildHistoricalRegressionExport(comparison, samples, records);

    expect((exported?.sources as Array<{ contentHash: string }>).map((source) => source.contentHash)).toEqual(recordHashes);
    expect(samples.every((sample) => sample.benchmarkContentHash === "f".repeat(64))).toBe(true);
    expect(records.map((record) => record.contentHash)).toEqual(recordHashes);
  });

  it("resolves legacy hashes from local records and represents missing hashes as unavailable", () => {
    const baseline = repeatedPayload("legacy-base", "alpha", 100);
    const candidate = repeatedPayload("legacy-candidate", "beta", 90);
    const comparison = compareHistoricalRuns(baseline, candidate);
    const baselineHash = "b".repeat(64);
    const records = [singleRecord(baseline.runId, baselineHash)];
    const exported = buildHistoricalRegressionExport(comparison, [baseline, candidate], records);

    expect(exported?.sources).toEqual([
      { role: "baseline", sourceId: baseline.runId, sourceKind: "single_model_benchmark", contentHash: baselineHash },
      { role: "candidate", sourceId: candidate.runId, sourceKind: "single_model_benchmark", contentHash: null },
    ]);
  });

  it("compares whole-Arena metrics independently of competitor and evidence order", () => {
    const base: ArenaSummaryRecord = {
      arenaId: "arena-base", benchmarkVersionId: "logic@1", taskId: "logic", caseId: "case-1", repetitions: 1, packId: null, materializationSeed: null,
      arenaWallTimeMs: 900,
      summary: { objectivePassRate: 0.5, objectiveUncertainty: 0.1 },
      competitors: [
        { competitorId: "alpha@1", runtime: "ollama", model: "alpha", objectivePassed: 1, objectiveChecked: 1 },
        { competitorId: "beta@1", runtime: "ollama", model: "beta", objectivePassed: 0, objectiveChecked: 1 },
      ],
      evidence: [
        { competitorId: "alpha@1", competitorLabel: "alpha", repetition: 1, runId: "a", attemptId: null, status: "completed", durationMs: 100, generationDurationMs: 1_000, ttftMs: 10, completionTokens: 10, objectivePassed: true },
        { competitorId: "beta@1", competitorLabel: "beta", repetition: 1, runId: "b", attemptId: null, status: "completed", durationMs: 120, generationDurationMs: 2_000, ttftMs: 20, completionTokens: 40, objectivePassed: false },
      ],
      contentHash: "b".repeat(64), createdAt: "2026-09-12T00:00:00Z",
    };
    const reordered: ArenaSummaryRecord = {
      ...base,
      arenaId: "arena-reordered",
      competitors: [...base.competitors].reverse(),
      evidence: [...base.evidence].reverse(),
      contentHash: "c".repeat(64),
    };

    const comparison = compareHistoricalRuns(base, reordered);
    expect(comparison.compatibility).toMatchObject({ compatible: true, changedDimensions: [] });
    expect(comparison.metrics.find((metric) => metric.metric === "wallClockMs")?.baseline).toBe(900);
    expect(comparison.metrics.find((metric) => metric.metric === "generationTokensPerSecond")?.baseline).toBeCloseTo(50 / 3);
    expect(comparison.metrics.find((metric) => metric.metric === "ttftMs")?.baseline).toBe(15);
    expect(comparison.metrics.find((metric) => metric.metric === "quality")?.baseline).toBe(0.5);
  });

  it("surfaces added or removed Arena competitors as changed whole-run conditions", () => {
    const baseline: ArenaSummaryRecord = {
      arenaId: "arena-two", benchmarkVersionId: "logic@1", taskId: "logic", caseId: "case-1", repetitions: 1, packId: null, materializationSeed: null,
      arenaWallTimeMs: 500, summary: { objectivePassRate: 1 },
      competitors: [{ competitorId: "alpha@1", runtime: "ollama", model: "alpha", objectivePassed: 1, objectiveChecked: 1 }, { competitorId: "beta@1", runtime: "ollama", model: "beta", objectivePassed: 1, objectiveChecked: 1 }],
      evidence: [], contentHash: "d".repeat(64), createdAt: "2026-09-12T00:00:00Z",
    };
    const candidate: ArenaSummaryRecord = { ...baseline, arenaId: "arena-three", arenaWallTimeMs: 250, competitors: [baseline.competitors[0]], contentHash: "e".repeat(64) };
    const comparison = compareHistoricalRuns(baseline, candidate);

    expect(comparison.compatibility.changedDimensions).toContain("competitors");
    expect(comparison.compatibility.changedDimensions).not.toContain("profileRevisionId");
    expect(comparison.metrics.find((metric) => metric.metric === "wallClockMs")).toMatchObject({ baseline: 500, candidate: 250, absoluteDelta: -250 });
    expect(comparison.compatibility.warnings.join(" ")).toContain("competitors differs");
  });
});

describe("repeated historical regression inference", () => {
  const compare = (baselineValues: number[], candidateValues: number[]) => compareRepeatedHistoricalRuns(
    baselineValues.map((value, index) => repeatedPayload(`base-${index}`, "alpha", value)),
    candidateValues.map((value, index) => repeatedPayload(`candidate-${index}`, "beta", value)),
    "2026-09-12T00:00:01Z",
  );

  it("rejects repeated groups with different configured context windows", () => {
    const baseline = Array.from({ length: 5 }, (_, index) => repeatedPayload(`context-base-${index}`, "alpha", 100));
    const candidate = Array.from({ length: 5 }, (_, index) => repeatedPayload(`context-candidate-${index}`, "alpha", 100));
    for (const sample of baseline) sample.profileRevision.parameters = { contextWindowTokens: 8_192 };
    for (const sample of candidate) sample.profileRevision.parameters = { contextWindowTokens: 16_384 };

    const result = compareRepeatedHistoricalRuns(baseline, candidate);
    expect(result.compatibility.compatible).toBe(false);
    expect(result.compatibility.changedDimensions).toContain("context");
  });

  it("reports no detected change for identical run distributions without mutating source records", () => {
    const baseline = [98, 100, 102, 99, 101].map((value, index) => repeatedPayload(`base-${index}`, "alpha", value));
    const candidate = [98, 100, 102, 99, 101].map((value, index) => repeatedPayload(`candidate-${index}`, "beta", value));
    const originalRunIds = baseline.map((sample) => sample.runId);
    const result = compareRepeatedHistoricalRuns(Object.freeze(baseline), Object.freeze(candidate));
    const wallClock = result.metrics.find((metric) => metric.metric === "wallClockMs");
    const quality = result.metrics.find((metric) => metric.metric === "quality");

    expect(result.compatibility.compatible).toBe(true);
    expect(result.confidenceLevel).toBe(0.95);
    expect(wallClock).toMatchObject({ status: "no_detected_change", baselineMean: 100, candidateMean: 100, meanDelta: 0, evidence: "bonferroni_welch_t_familywise_ci" });
    expect(wallClock?.confidenceInterval?.lower).toBeLessThan(0);
    expect(wallClock?.confidenceInterval?.upper).toBeGreaterThan(0);
    expect(wallClock?.confidenceInterval?.level).toBe(REPEATED_METRIC_CONFIDENCE_LEVEL);
    expect(quality).toMatchObject({ status: "no_detected_change", evidence: "bonferroni_wilson_familywise_ci", meanDelta: 0 });
    expect(quality?.confidenceInterval?.lower).toBeLessThan(0);
    expect(quality?.confidenceInterval?.upper).toBeGreaterThan(0);
    expect(baseline.map((sample) => sample.runId)).toEqual(originalRunIds);
  });

  it("counts a valid source-backed runtime wall-clock observation", () => {
    const result = compareRepeatedHistoricalRuns(
      [98, 100, 102, 99, 101].map((value, index) => repeatedPayload(`valid-base-${index}`, "alpha", value)),
      [48, 50, 52, 49, 51].map((value, index) => repeatedPayload(`valid-candidate-${index}`, "beta", value)),
    );
    const wallClock = result.metrics.find((metric) => metric.metric === "wallClockMs");

    expect(result.compatibility.compatible).toBe(true);
    expect(wallClock).toMatchObject({ status: "improved", baselineSampleCount: 5, candidateSampleCount: 5, baselineMean: 100, candidateMean: 50 });
  });

  it("applies the seven-metric Bonferroni correction to Welch intervals", () => {
    const result = compare([0, 10, 20, 30, 40], [25, 35, 45, 55, 65]);
    const wallClock = result.metrics.find((metric) => metric.metric === "wallClockMs");

    expect(result.metrics).toHaveLength(7);
    expect(REPEATED_METRIC_CONFIDENCE_LEVEL).toBeCloseTo(1 - 0.05 / 7, 12);
    expect(wallClock).toMatchObject({ meanDelta: 25, evidence: "bonferroni_welch_t_familywise_ci", status: "no_detected_change" });
    expect(wallClock?.confidenceInterval?.lower).toBeCloseTo(-10.8435686203, 8);
    expect(wallClock?.confidenceInterval?.upper).toBeCloseTo(60.8435686203, 8);
  });

  it("uses the family-wise Wilson critical value for binary quality", () => {
    const baseline = Array.from({ length: 5 }, (_, index) => repeatedPayload(`quality-base-${index}`, "alpha", 100, true));
    const candidate = Array.from({ length: 5 }, (_, index) => repeatedPayload(`quality-candidate-${index}`, "beta", 100, false));
    const result = compareRepeatedHistoricalRuns(baseline, candidate);
    const quality = result.metrics.find((metric) => metric.metric === "quality");

    expect(quality).toMatchObject({ meanDelta: -1, evidence: "bonferroni_wilson_familywise_ci", status: "no_detected_change" });
    expect(quality?.confidenceInterval?.upper).toBeCloseTo(0.25869922344, 8);
    expect(quality?.confidenceInterval?.level).toBe(REPEATED_METRIC_CONFIDENCE_LEVEL);
  });

  it("classifies a clear reduction in latency as an improvement", () => {
    const result = compare([98, 100, 102, 99, 101], [48, 50, 52, 49, 51]);
    const wallClock = result.metrics.find((metric) => metric.metric === "wallClockMs");

    expect(result.compatibility.compatible).toBe(true);
    expect(result.compatibility.unverifiedDimensions).toEqual(expect.arrayContaining(["context", "seed", "promptArenaVersion", "hardware", "temperature"]));
    expect(result.compatibility.warnings.some((warning) => warning.includes("equality across groups is unverified"))).toBe(true);
    expect(result.compatibility.changedDimensions).toContain("profile.model");
    expect(wallClock).toMatchObject({ status: "improved", baselineMean: 100, candidateMean: 50, meanDelta: -50, baselineSampleCount: 5, candidateSampleCount: 5 });
    expect(wallClock?.confidenceInterval?.upper).toBeLessThan(0);
  });

  it("does not classify a small shift when run-to-run variance is high", () => {
    const result = compare([0, 10, 20, 30, 40], [5, 15, 25, 35, 45]);
    const wallClock = result.metrics.find((metric) => metric.metric === "wallClockMs");

    expect(wallClock?.meanDelta).toBe(5);
    expect(wallClock?.status).toBe("no_detected_change");
    expect(wallClock?.confidenceInterval?.lower).toBeLessThan(0);
    expect(wallClock?.confidenceInterval?.upper).toBeGreaterThan(0);
    expect(wallClock?.uncertainty).toBeGreaterThan(5);
  });

  it("returns explicit insufficient data below the minimum repeated-run count", () => {
    const result = compare([98, 100, 102, 99], [48, 50, 52, 49]);
    const wallClock = result.metrics.find((metric) => metric.metric === "wallClockMs");

    expect(result.minimumSamplesPerGroup).toBe(5);
    expect(wallClock).toMatchObject({ status: "insufficient_data", evidence: "insufficient_data", baselineSampleCount: 4, candidateSampleCount: 4, confidenceInterval: null });
  });

  it("fails closed when a fixed execution condition differs between groups", () => {
    const baseline = [98, 100, 102, 99, 101].map((value, index) => repeatedPayload(`base-${index}`, "alpha", value));
    const candidate = [48, 50, 52, 49, 51].map((value, index) => {
      const sample = repeatedPayload(`candidate-${index}`, "beta", value);
      return { ...sample, profileRevision: { ...sample.profileRevision, parameters: { seed: 42 } } };
    });
    const result = compareRepeatedHistoricalRuns(baseline, candidate);

    expect(result.compatibility.compatible).toBe(false);
    expect(result.compatibility.changedDimensions).toContain("seed");
    expect(result.metrics.find((metric) => metric.metric === "wallClockMs")?.status).toBe("insufficient_data");
  });

  it("rejects overlapping source runs and records a readable incompatibility reason", () => {
    const baseline = Array.from({ length: 5 }, (_, index) => repeatedPayload(`shared-${index}`, "alpha", 100 + index));
    const candidate = [baseline[0], ...Array.from({ length: 4 }, (_, index) => repeatedPayload(`candidate-${index}`, "beta", 50 + index))];
    const result = compareRepeatedHistoricalRuns(baseline, candidate);

    expect(result.compatibility.compatible).toBe(false);
    expect(result.compatibility.incompatibilityReasons).toContain("sample runIds are duplicated");
    expect(result.metrics.find((metric) => metric.metric === "wallClockMs")).toMatchObject({
      status: "insufficient_data",
      baselineSampleCount: 4,
      candidateSampleCount: 4,
    });
  });

  it("excludes samples with missing source-run identities from metric counts", () => {
    const baseline = Array.from({ length: 5 }, (_, index) => repeatedPayload(`missing-id-base-${index}`, "alpha", 100 + index));
    const candidate = Array.from({ length: 5 }, (_, index) => repeatedPayload(`missing-id-candidate-${index}`, "beta", 50 + index));
    baseline[0] = { ...baseline[0], runId: " \t " };
    const result = compareRepeatedHistoricalRuns(baseline, candidate);

    expect(result.compatibility.compatible).toBe(false);
    expect(result.compatibility.incompatibilityReasons).toContain("a sample has no runId");
    expect(result.metrics.find((metric) => metric.metric === "wallClockMs")).toMatchObject({
      status: "insufficient_data",
      baselineSampleCount: 4,
      candidateSampleCount: 5,
    });
  });

  it.each([
    ["absent provenance", { source: "" }],
    ["invalid state", { state: "unavailable" }],
    ["unknown provenance", { source: "unsupported.metric.source" }],
    ["invalid sampling method", { samplingMethod: "derived" }],
    ["unexpected sampling interval", { samplingIntervalMs: 1 }],
  ] as const)("excludes a wall-clock value with %s metadata", (_label, metadata) => {
    const baseline = Array.from({ length: 5 }, (_, index) => repeatedPayload(`invalid-metadata-base-${index}`, "alpha", 100 + index));
    const candidate = Array.from({ length: 5 }, (_, index) => repeatedPayload(`invalid-metadata-candidate-${index}`, "beta", 50 + index));
    baseline[0] = withWallClockMetadata(baseline[0], metadata);
    const result = compareRepeatedHistoricalRuns(baseline, candidate);

    expect(result.compatibility.compatible).toBe(true);
    expect(result.metrics.find((metric) => metric.metric === "wallClockMs")).toMatchObject({
      status: "insufficient_data",
      baselineSampleCount: 4,
      candidateSampleCount: 5,
    });
  });

  it("excludes wall-clock observations with an incompatible unit", () => {
    const baseline = Array.from({ length: 5 }, (_, index) => repeatedPayload(`unit-base-${index}`, "alpha", 100 + index));
    const candidate = Array.from({ length: 5 }, (_, index) => repeatedPayload(`unit-candidate-${index}`, "beta", 50 + index));
    baseline[0] = withWallClockMetadata(baseline[0], { unit: "seconds" });
    const result = compareRepeatedHistoricalRuns(baseline, candidate);

    expect(result.compatibility.compatible).toBe(true);
    expect(result.metrics.find((metric) => metric.metric === "wallClockMs")).toMatchObject({
      status: "insufficient_data",
      baselineSampleCount: 4,
      candidateSampleCount: 5,
    });
  });
});
