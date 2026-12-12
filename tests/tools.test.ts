/**
 * Tests for what the MCP tools send to Withings and what they hand back,
 * using payloads shaped like the Withings OpenAPI spec.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { makeToolHarness, ok } from "./helpers/tool-harness.js";
import { MEASURE_TYPE_MAP } from "../src/withings/reference.js";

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

describe("get_workouts data_fields", () => {
  test("requests every field in the Withings spec by default", async () => {
    await harness.call("get_workouts", RANGE);

    expect(harness.requests[0].params.data_fields.split(",").sort()).toEqual(
      [
        "algo_pause_duration",
        "calories",
        "core_body_temperature_avg",
        "core_body_temperature_max",
        "core_body_temperature_min",
        "core_body_temperature_status",
        "distance",
        "elevation",
        "hr_average",
        "hr_max",
        "hr_min",
        "hr_zone_0",
        "hr_zone_1",
        "hr_zone_2",
        "hr_zone_3",
        "intensity",
        "manual_calories",
        "manual_distance",
        "manual_intensity",
        "pause_duration",
        "pool_laps",
        "pool_length",
        "spo2_average",
        "steps",
        "strokes",
      ]
    );
  });
});

describe("get_measures", () => {
  async function measure(fields: Record<string, unknown>) {
    harness.respondWith(() =>
      ok({ measuregrps: [{ grpid: 1, measures: [{ value: 1, unit: 0, ...fields }] }] })
    );
    return (await harness.call("get_measures")).data.measuregrps[0].measures[0];
  }

  test.each([
    [147, "Urinary pH"],
    [182, "Blood Glucose (mg/dL) - only for Smart Meter glucometers"],
    [196, "Nerve Response Score (NRS), formerly Electrodermal activity feet"],
    [302, "SpO2 (%) - only for Smart Meter pulse oximeters"],
    [99999, "Unknown type 99999"],
  ])("names measure type %d", async (type, label) => {
    expect((await measure({ type })).type_description).toBe(label);
  });

  test.each([
    [0, "Negative"],
    [9, "Negative, normal heart rate"],
    [11, "Positive, normal heart rate"],
    [42, "Unknown result 42"],
  ])("explains atrial fibrillation result %d", async (value, label) => {
    expect((await measure({ type: 130, value })).value_description).toBe(label);
  });

  test("does not explain values of other types", async () => {
    expect(await measure({ type: 139, value: 1 })).not.toHaveProperty("value_description");
  });

  test.each([
    [7235, -2, 72.35],
    [40032, -3, 40.032],
    [120, 0, 120],
    [5, 2, 500],
  ])("scales %d by 10^%d exactly", async (value, unit, expected) => {
    expect((await measure({ type: 1, value, unit })).calculated_value).toBe(expected);
  });

  test("names the body position when it is known", async () => {
    expect((await measure({ type: 173, position: 0 })).position_description).toBe("Right wrist");
    expect((await measure({ type: 173, position: 10 })).position_description).toBe("Left leg");
    expect(await measure({ type: 173, position: 99 })).not.toHaveProperty("position_description");
    expect(await measure({ type: 1 })).not.toHaveProperty("position_description");
  });

  test("dates a reading in the timezone of the response", async () => {
    harness.respondWith(() =>
      ok({ timezone: "Europe/Paris", measuregrps: [{ date: 1705359600, measures: [] }] })
    );

    const { data } = await harness.call("get_measures");
    // 23:00 UTC on the 15th is already the 16th in Paris
    expect(data.measuregrps[0].date).toMatch(/^2024-01-16 .* Europe\/Paris$/);
  });

  test("advertises every known measure type to the client", () => {
    const text = harness.paramDescription("get_measures", "meastypes");
    for (const [id, label] of Object.entries(MEASURE_TYPE_MAP)) {
      expect(text).toContain(`${id}=${label}`);
    }
  });
});

describe("get_sleep_summary", () => {
  test("passes the pagination offset on, and only when given", async () => {
    await harness.call("get_sleep_summary", { ...RANGE, offset: 300, data_fields: "hr_min" });
    await harness.call("get_sleep_summary", RANGE);

    expect(harness.requests[0].params).toMatchObject({ offset: "300", data_fields: "hr_min" });
    expect(harness.requests[1].params).not.toHaveProperty("offset");
  });

  test("returns night_events as local times", async () => {
    harness.respondWith(() =>
      ok({
        series: [
          {
            timezone: "Europe/Paris",
            startdate: 1758000000,
            data: { sleep_score: 80, night_events: { "4": [4860, 11640] } },
          },
        ],
      })
    );

    const { data } = await harness.call("get_sleep_summary", RANGE);

    expect(data.series[0]).toEqual({
      timezone: "Europe/Paris",
      startdate: "2025-09-16 07:20:00 Europe/Paris",
      data: {
        sleep_score: 80,
        night_events: {
          "4": ["2025-09-16 08:41:00 Europe/Paris", "2025-09-16 11:55:00 Europe/Paris"],
        },
      },
    });
  });
});

describe("enddate", () => {
  const NOV_17 = 1763337600; // 2025-11-17T00:00:00Z
  const DAY = 86400;

  test.each(["get_measures", "list_heart_records", "list_stetho_records"])(
    "%s includes the whole end day",
    async (tool) => {
      await harness.call(tool, { startdate: "2025-11-17", enddate: "2025-11-18" });

      const { startdate, enddate } = harness.requests[0].params;
      expect(Number(startdate)).toBe(NOV_17);
      expect(Number(enddate)).toBe(NOV_17 + 2 * DAY - 1);
    }
  );

  describe.each(["get_sleep", "get_hrv", "get_intraday_activity"])("%s", (tool) => {
    test.each([
      ["2025-11-17", NOV_17 + DAY - 1],
      ["2025-11-18", NOV_17 + DAY],
      ["2025-11-30", NOV_17 + DAY],
    ])("covers at most 24h up to %s", async (enddate, expected) => {
      await harness.call(tool, { startdate: "2025-11-17", enddate });
      expect(Number(harness.requests[0].params.enddate)).toBe(expected);
    });
  });
});

test.each(["get_sleep", "get_hrv"])("%s explains the sleep state codes", (tool) => {
  expect(harness.description(tool)).toContain("3=REM sleep");
});

describe("get_user_goals", () => {
  test("adds the weight goal in kilograms", async () => {
    harness.respondWith(() =>
      ok({ goals: { steps: 10000, sleep: 28800, weight: { value: 70500, unit: -3 } } })
    );

    const { data } = await harness.call("get_user_goals");
    expect(data.goals.weight).toEqual({ value: 70500, unit: -3, calculated_value: 70.5 });
  });

  test.each([[{ steps: 10000 }], [{ weight: null }], [{ weight: [] }]])(
    "passes %j through when there is no weight goal",
    async (goals) => {
      harness.respondWith(() => ok({ goals }));
      expect((await harness.call("get_user_goals")).data).toEqual({ goals });
    }
  );
});

describe("heart tools", () => {
  test("list_heart_records explains the detailed AFib codes", () => {
    expect(harness.description("list_heart_records")).toContain(
      "9=negative with normal heart rate"
    );
  });

  test("get_heart_signal returns a readable heart rate date and intact samples", async () => {
    harness.respondWith(() =>
      ok({ signal: [1, -2, 3], heart_rate: { value: 60, date: 1758000000 } })
    );

    const { data } = await harness.call("get_heart_signal", { signalid: "5" });
    expect(data).toEqual({
      signal: [1, -2, 3],
      heart_rate: { value: 60, date: "2025-09-16T05:20:00.000Z" },
    });
  });
});

describe("Withings errors", () => {
  async function failWith(response: unknown): Promise<string> {
    harness.respondWith(() => response);
    const result = await harness.call("get_user_devices");
    expect(result.isError).toBe(true);
    return result.text;
  }

  test.each([
    [100, "Error: Withings API error 100: Authentication failed"],
    [601, "Error: Withings API error 601: Too many requests"],
    [2555, "Error: Withings API error 2555: Not allowed to access this data"],
    [503, "Error: Withings API error 503: The request was rejected"],
  ])("status %d is reported with its code", async (status, expected) => {
    expect(await failWith({ status })).toBe(expected);
  });

  test("passes on the explanation Withings gives", async () => {
    expect(await failWith({ status: 503, error: "Invalid Params: bad startdate" })).toBe(
      "Error: Withings API error 503: The request was rejected: Invalid Params: bad startdate"
    );
  });

  const isRefresh = (url: string) => url.endsWith("/v2/oauth2");
  const newTokens = ok({
    access_token: "access-2",
    refresh_token: "refresh-2",
    userid: "1",
    expires_in: 10800,
  });

  test.each([401, 343])("status %d refreshes the token and retries once", async (status) => {
    harness.respondWith(({ url, accessToken }) => {
      if (isRefresh(url)) return newTokens;
      return accessToken === "access-2" ? ok({ devices: [] }) : { status };
    });

    const result = await harness.call("get_user_devices");

    expect(result.data).toEqual({ devices: [] });
    expect(harness.requests.map((r) => r.accessToken)).toEqual(["access-1", null, "access-2"]);
    expect(harness.requests[1].params.refresh_token).toBe("refresh-1");
  });

  test.each([
    [401, "Authentication failed"],
    [343, "The access token is missing or invalid"],
  ])("gives up when status %d persists with the new token", async (status, meaning) => {
    harness.respondWith(({ url }) => (isRefresh(url) ? newTokens : { status }));

    const result = await harness.call("get_user_devices");

    expect(result.text).toBe(`Error: Withings API error ${status}: ${meaning}`);
    expect(harness.requests).toHaveLength(3);
  });

  test("does not refresh for other errors", async () => {
    await failWith({ status: 601 });
    expect(harness.requests).toHaveLength(1);
  });

  test("uses tokens another call has already refreshed", async () => {
    harness.respondWith(({ accessToken }) => {
      if (accessToken === "access-2") return ok({ devices: [] });
      harness.setTokens({ withingsAccessToken: "access-2" });
      return { status: 401 };
    });

    const result = await harness.call("get_user_devices");

    expect(result.isError).toBe(false);
    expect(harness.requests.map((r) => r.accessToken)).toEqual(["access-1", "access-2"]);
  });

  const accessTokens = () => harness.requests.map((r) => r.accessToken);
  const expiresSoon = () => harness.setTokens({ expiresAt: Date.now() + 60_000 });

  // Like Withings, refuse a refresh token that was already used
  function singleUseRefresh() {
    let used = false;
    harness.respondWith(({ url, accessToken }) => {
      if (!isRefresh(url)) {
        return accessToken === "access-2" ? ok({ devices: [] }) : { status: 401 };
      }
      const response = used ? { status: 503 } : newTokens;
      used = true;
      return response;
    });
  }

  test("saves the new tokens for later calls", async () => {
    singleUseRefresh();

    await harness.call("get_user_devices");
    await harness.call("get_user_devices");

    expect(accessTokens()).toEqual(["access-1", null, "access-2", "access-2"]);
  });

  test("refreshes before the request when the token is about to expire", async () => {
    expiresSoon();
    singleUseRefresh();

    await harness.call("get_user_devices");

    expect(accessTokens()).toEqual([null, "access-2"]);
  });

  test("does not refresh twice when a token fresh from a refresh is rejected", async () => {
    expiresSoon();
    harness.respondWith(({ url }) => (isRefresh(url) ? newTokens : { status: 401 }));

    await harness.call("get_user_devices");

    expect(harness.requests).toHaveLength(2);
  });

  test.each([
    ["rejected", () => {}],
    ["about to expire", expiresSoon],
  ])("parallel calls share one refresh when the token is %s", async (_name, arrange) => {
    arrange();
    singleUseRefresh();

    const results = await Promise.all(
      [1, 2, 3].map(() => harness.call("get_user_devices"))
    );

    expect(results.map((r) => r.isError)).toEqual([false, false, false]);
    expect(harness.requests.filter((r) => isRefresh(r.url))).toHaveLength(1);
  });

  test("tells the user to reconnect when the refresh is refused", async () => {
    harness.respondWith(() => ({ status: 401 }));

    const { text } = await harness.call("get_user_devices");

    expect(text).toContain("Withings API error 401");
    expect(text).toContain("disconnect this server and connect it again");
  });
});

describe("a date that does not exist", () => {
  test.each([
    ["get_sleep", "startdate", "enddate"],
    ["get_hrv", "startdate", "enddate"],
    ["get_measures", "startdate", "enddate"],
    ["get_intraday_activity", "startdate", "enddate"],
    ["list_heart_records", "startdate", "enddate"],
    ["list_stetho_records", "startdate", "enddate"],
    ["get_sleep_summary", "startdateymd", "enddateymd"],
    ["get_workouts", "startdateymd", "enddateymd"],
    ["get_activity", "startdateymd", "enddateymd"],
  ])("%s refuses it instead of using another month", async (name, start, end) => {
    const ranges = [
      { [start]: "2025-02-01", [end]: "2025-02-30" },
      { [start]: "2025-02-30", [end]: "2025-03-01" },
    ];

    for (const range of ranges) {
      const result = await harness.call(name, range);
      expect(result.isError).toBe(true);
      expect(result.text).toContain("2025-02-30 does not exist");
    }
    expect(harness.requests).toHaveLength(0);
  });

  test.each(["get_sleep_summary", "get_workouts", "get_activity"])(
    "%s still sends valid dates as text",
    async (name) => {
      harness.respondWith(() => ok({ series: [], activities: [] }));
      const range = { startdateymd: "2024-02-01", enddateymd: "2024-02-29" };

      expect((await harness.call(name, range)).isError).toBe(false);
      expect(harness.requests[0].params).toMatchObject(range);
    }
  );
});
