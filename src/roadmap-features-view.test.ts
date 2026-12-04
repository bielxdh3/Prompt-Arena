import { describe, expect, it } from "vitest";
import { summarizeRatingHistory } from "./roadmap-features-view";
import { computeGlobalAndCategoryRatings } from "./model-ratings";
import type { RatingRuleVersion, RatingSet } from "./model-ratings";

const disconnectedOutcomes = [
  { matchId: "a-b", competitorAId: "a", competitorBId: "b", winnerId: "a", category: "reasoning" },
  { matchId: "c-d", competitorAId: "c", competitorBId: "d", winnerId: "c", category: "reasoning" },
] as const;

const connectedOutcomes = [
  { matchId: "a-b", competitorAId: "a", competitorBId: "b", winnerId: "a", category: "reasoning" },
  { matchId: "a-c", competitorAId: "a", competitorBId: "c", winnerId: "a", category: "reasoning" },
  { matchId: "a-d", competitorAId: "a", competitorBId: "d", winnerId: "a", category: "reasoning" },
] as const;

function ratingSet(ruleVersion: RatingRuleVersion, connected: boolean): RatingSet {
  return computeGlobalAndCategoryRatings(
    connected ? connectedOutcomes : disconnectedOutcomes,
    "2026-12-03T00:00:00Z",
    ruleVersion,
  );
}

describe("persisted rating history summary", () => {
  it("counts distinct models and withholds a global leader for disconnected Bradley-Terry groups", () => {
    const snapshot = ratingSet("bradley-terry-v1", false);
    const before = structuredClone(snapshot.ratings);
    expect(snapshot.ratings).toHaveLength(8);
    expect(new Set(snapshot.ratings.map((rating) => rating.competitorId)).size).toBe(4);
    expect(summarizeRatingHistory(snapshot)).toEqual({ modelCount: 4, topModelId: null });
    expect(snapshot.ratings).toEqual(before);
  });

  it("keeps the global leader for a connected Bradley-Terry group and Elo", () => {
    const connected = ratingSet("bradley-terry-v1", true);
    const elo = ratingSet("elo-v1", true);
    expect(summarizeRatingHistory(connected)).toEqual({ modelCount: 4, topModelId: "a" });
    expect(summarizeRatingHistory(elo)).toEqual({ modelCount: 4, topModelId: "a" });
  });
});
