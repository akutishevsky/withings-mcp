/**
 * Tests for what the MCP tools send to Withings and what they hand back,
 * using payloads shaped like the Withings OpenAPI spec.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { makeToolHarness, ok } from "./helpers/tool-harness.js";

let harness: ReturnType<typeof makeToolHarness>;

beforeEach(() => {
  harness = makeToolHarness();
});

afterEach(() => {
  harness.restore();
});

const RANGE = { startdateymd: "2025-11-01", enddateymd: "2025-11-30" };

describe("get_workouts", () => {
  async function workout(fields: Record<string, unknown>) {
    harness.respondWith(() => ok({ series: [{ id: 1, ...fields }] }));
    return (await harness.call("get_workouts", RANGE)).data.series[0];
  }

  test.each([
    [1, "Walk"],
    [308, "Indoor cycling"],
    [456, "Padel"],
    [510, "Pickleball"],
    [540, "Seated Strength"],
    [560, "Breathing exercises"],
    [597, "Australian Rules Football"],
  ])("names workout category %d", async (category, label) => {
    expect((await workout({ category })).category).toBe(label);
  });

  test.each([
    [13, "Body+"],
    [93, "ScanWatch"],
    [94, "ScanWatch 2"],
    [95, "ScanWatch Light"],
    [1060, "Google Health Connect"],
    [1064, "Health Assistant"],
    [99999, "Unknown model 99999"],
  ])("names device model %d", async (model, label) => {
    expect((await workout({ model })).model).toBe(label);
  });

  test("keeps the ID of a category it does not know", async () => {
    expect((await workout({ category: 99999 })).category).toBe(
      "Unknown category 99999"
    );
  });
});
