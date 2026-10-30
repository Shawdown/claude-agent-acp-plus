import { describe, it, expect } from "vitest";
import type { SDKControlGetUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import { planUsageFromResponse, withRejectedLimit } from "../usage-markdown.js";

const response = (
  rateLimits: SDKControlGetUsageResponse["rate_limits"],
  rateLimitsAvailable = true,
): SDKControlGetUsageResponse =>
  ({
    session: {
      total_cost_usd: 0,
      total_api_duration_ms: 0,
      total_duration_ms: 0,
      model_usage: {},
    },
    subscription_type: "max",
    rate_limits_available: rateLimitsAvailable,
    rate_limits: rateLimits,
    behaviors: null,
  }) as SDKControlGetUsageResponse;

describe("planUsageFromResponse", () => {
  it("lists the session, weekly and model-scoped limits", () => {
    const planUsage = planUsageFromResponse(
      response({
        five_hour: { utilization: 35, resets_at: "2026-10-23T15:00:00Z" },
        seven_day: { utilization: 96, resets_at: "2026-10-24T10:00:00Z" },
        seven_day_opus: { utilization: 50, resets_at: null },
        model_scoped: [{ display_name: "Fable", utilization: 12, resets_at: null }],
        extra_usage: {
          is_enabled: true,
          monthly_limit: 100,
          used_credits: 5,
          utilization: 5,
        },
      } as SDKControlGetUsageResponse["rate_limits"]),
    );

    expect(planUsage).toEqual({
      subscriptionType: "max",
      limits: [
        { label: "Session limit", utilization: 35, resetsAt: "2026-10-23T15:00:00Z" },
        { label: "Weekly · all models", utilization: 96, resetsAt: "2026-10-24T10:00:00Z" },
        { label: "Weekly · Fable", utilization: 12, resetsAt: null },
      ],
    });
  });

  it("falls back to the Opus and Sonnet windows", () => {
    const planUsage = planUsageFromResponse(
      response({
        five_hour: { utilization: null, resets_at: null },
        seven_day_opus: { utilization: 40, resets_at: null },
        seven_day_sonnet: { utilization: 20, resets_at: null },
      } as SDKControlGetUsageResponse["rate_limits"]),
    );

    expect(planUsage?.limits.map((limit) => limit.label)).toEqual([
      "Weekly · Opus",
      "Weekly · Sonnet",
    ]);
  });

  it("is null without rate limits", () => {
    expect(planUsageFromResponse(response(null))).toBeNull();
    expect(
      planUsageFromResponse(
        response({ five_hour: { utilization: 10, resets_at: null } } as never, false),
      ),
    ).toBeNull();
    expect(planUsageFromResponse(response({} as never))).toBeNull();
  });
});

describe("withRejectedLimit", () => {
  const planUsage = {
    subscriptionType: "team",
    limits: [
      { label: "Session limit", utilization: 99, resetsAt: null },
      { label: "Weekly · all models", utilization: 90, resetsAt: null },
      { label: "Weekly · Opus 5.5", utilization: 40, resetsAt: null },
    ],
  };

  it("shows the rejected limit as full", () => {
    expect(
      withRejectedLimit(planUsage, "five_hour").limits.map((limit) => limit.utilization),
    ).toEqual([100, 90, 40]);
    expect(
      withRejectedLimit(planUsage, "seven_day_opus").limits.map((limit) => limit.utilization),
    ).toEqual([99, 90, 100]);
  });

  it("leaves the limits alone for a limit it does not list", () => {
    expect(withRejectedLimit(planUsage, "overage")).toEqual(planUsage);
  });
});
