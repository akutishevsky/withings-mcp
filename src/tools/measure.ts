import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import {
  getMeasures,
  getWorkouts,
  getActivity,
  getIntradayActivity,
} from "../withings/api.js";
import { addReadableTimestamps } from "../utils/timestamp.js";
import {
  AFIB_RESULT_MAP,
  DEVICE_MODEL_MAP,
  MEASURE_TYPE_MAP,
  POSITION_MAP,
  WORKOUT_CATEGORY_MAP,
} from "../withings/reference.js";
import { withAnalytics, TOOL_ANNOTATIONS, toolResponse } from "./index.js";
import type { MeasureGroup, Measure, Workout } from "../types/withings.js";

const MEASURE_TYPES_DESCRIPTION = Object.entries(MEASURE_TYPE_MAP)
  .map(([id, label]) => `${id}=${label}`)
  .join(", ");

const AFIB_RESULT_TYPE = 130;

export function registerMeasureTools(server: McpServer, mcpAccessToken: string) {
  // Register get_measures tool
  server.registerTool(
    "get_measures",
    {
      title: "Health Measures",
      description:
        "Get health measures including weight, height, body composition, blood pressure, heart rate, temperature, blood glucose, urine biomarkers, and more. Supports single or multiple measure types. IMPORTANT: Before executing this tool, if the user's request references relative dates (like 'today', 'yesterday', 'last week', 'this month'), check if there is a date/time MCP tool available to detect the current date and time first.",
      inputSchema: z.object({
        meastype: z
          .number()
          .optional()
          .describe(
            "Single measure type ID. See meastypes for the list of available IDs."
          ),
        meastypes: z
          .string()
          .optional()
          .describe(
            `Comma-separated list of measure type IDs (e.g., '1,9,10' for weight and blood pressure). SpO2 is 54 or 302 and pulse is 11 or 303, depending on the device, so request both. Available types: ${MEASURE_TYPES_DESCRIPTION}`
          ),
        startdate: z
          .string()
          .optional()
          .describe(
            "Start date in YYYY-MM-DD format (e.g., '2025-11-01'). The date represents midnight UTC of that day."
          ),
        enddate: z
          .string()
          .optional()
          .describe(
            "End date in YYYY-MM-DD format (e.g., '2025-11-30'). Includes that whole day, in UTC."
          ),
        lastupdate: z
          .number()
          .optional()
          .describe(
            "Unix timestamp for requesting data updated/created after this date. Use for synchronization instead of startdate/enddate"
          ),
        offset: z
          .number()
          .optional()
          .describe(
            "Pagination offset. Use value from previous response when more=1"
          ),
      }),
      annotations: TOOL_ANNOTATIONS,
    },
    (args) => {
      return withAnalytics(
        "get_measures",
        async () => {
          const measures = await getMeasures(
            mcpAccessToken,
            args.meastype,
            args.meastypes,
            args.startdate,
            args.enddate,
            args.lastupdate,
            args.offset
          );

          // Add type descriptions and calculated values to each measure
          // Remove deprecated fields (algo, fm)
          if (measures?.measuregrps) {
            measures.measuregrps = measures.measuregrps.map((grp: MeasureGroup) => {
              if (grp.measures) {
                grp.measures = grp.measures.map((measure: Measure) => {
                  const calculatedValue =
                    measure.value * Math.pow(10, measure.unit);
                  // Destructure to remove deprecated fields
                  const { algo: _algo, fm: _fm, ...cleanMeasure } = measure;
                  return {
                    ...cleanMeasure,
                    type_description:
                      MEASURE_TYPE_MAP[measure.type] ||
                      `Unknown type ${measure.type}`,
                    calculated_value: calculatedValue,
                    ...(measure.position !== undefined &&
                      POSITION_MAP[measure.position] && {
                        position_description: POSITION_MAP[measure.position],
                      }),
                    ...(measure.type === AFIB_RESULT_TYPE && {
                      value_description:
                        AFIB_RESULT_MAP[calculatedValue] ||
                        `Unknown result ${calculatedValue}`,
                    }),
                  };
                });
              }
              return grp;
            });
          }

          // Add readable datetime fields for timestamps
          const processedData = addReadableTimestamps(measures);

          return toolResponse(processedData);
        },
        { mcpAccessToken },
        args
      );
    }
  );

  // Register get_workouts tool
  server.registerTool(
    "get_workouts",
    {
      title: "Workouts",
      description:
        "Get workout summaries including calories burned, heart rate data, distance, steps, elevation, and swimming metrics. Returns aggregated data for each workout session. By default returns ALL available data fields. IMPORTANT: Before executing this tool, if the user's request references relative dates (like 'today', 'yesterday', 'last week', 'this month'), check if there is a date/time MCP tool available to detect the current date and time first.",
      inputSchema: z.object({
        startdateymd: z
          .string()
          .optional()
          .describe(
            "Start date in YYYY-MM-DD format (e.g., '2024-01-15'). Required if lastupdate not provided."
          ),
        enddateymd: z
          .string()
          .optional()
          .describe(
            "End date in YYYY-MM-DD format (e.g., '2024-01-20'). Required if startdateymd is provided."
          ),
        lastupdate: z
          .number()
          .optional()
          .describe(
            "Unix timestamp (seconds since epoch) for requesting data updated or created after this date. Use this instead of date range for synchronization. IMPORTANT: Convert dates carefully."
          ),
        offset: z
          .number()
          .optional()
          .describe(
            "Pagination offset. Use value from previous response when more=true"
          ),
        data_fields: z
          .string()
          .optional()
          .default(
            "calories,intensity,manual_intensity,manual_distance,manual_calories,hr_average,hr_min,hr_max,hr_zone_0,hr_zone_1,hr_zone_2,hr_zone_3,pause_duration,algo_pause_duration,spo2_average,core_body_temperature_avg,core_body_temperature_min,core_body_temperature_max,core_body_temperature_status,steps,distance,elevation,pool_laps,strokes,pool_length"
          )
          .describe(
            "Comma-separated list of data fields to return. Available fields: calories=Active calories(Kcal), intensity=Workout intensity entered by the user(0-100, 0 when the user gave none), manual_intensity=Same as intensity, manual_distance=User-entered distance(m), manual_calories=User-entered calories(Kcal), hr_average=Average heart rate(bpm), hr_min=Min heart rate(bpm), hr_max=Max heart rate(bpm), hr_zone_0=Light zone duration(sec), hr_zone_1=Moderate zone duration(sec), hr_zone_2=Intense zone duration(sec), hr_zone_3=Maximal zone duration(sec), pause_duration=User pause time(sec), algo_pause_duration=Device-detected pause time(sec), spo2_average=Average SpO2(%), core_body_temperature_avg/core_body_temperature_min/core_body_temperature_max=Core body temperature(celsius), core_body_temperature_status='unknown', 'usual' or 'elevated', steps=Step count, distance=Distance(m), elevation=Floors climbed, pool_laps=Pool lap count, strokes=Stroke count, pool_length=Pool length(m). Defaults to all fields."
          ),
      }),
      annotations: TOOL_ANNOTATIONS,
    },
    (args) => {
      return withAnalytics(
        "get_workouts",
        async () => {
          const workouts = await getWorkouts(
            mcpAccessToken,
            args.startdateymd,
            args.enddateymd,
            args.lastupdate,
            args.offset,
            args.data_fields
          );

          // Replace category and model field values with descriptions
          if (workouts?.series) {
            workouts.series = workouts.series.map((workout: Workout) => {
              const updatedWorkout = { ...workout };

              // Replace category ID with description
              if (typeof updatedWorkout.category === "number") {
                updatedWorkout.category =
                  WORKOUT_CATEGORY_MAP[updatedWorkout.category] ||
                  `Unknown category ${updatedWorkout.category}`;
              }

              // Replace model ID with device name
              if (typeof updatedWorkout.model === "number") {
                updatedWorkout.model =
                  DEVICE_MODEL_MAP[updatedWorkout.model] ||
                  `Unknown model ${updatedWorkout.model}`;
              }

              return updatedWorkout;
            });
          }

          // Add readable datetime fields for timestamps
          const processedData = addReadableTimestamps(workouts);

          return toolResponse(processedData);
        },
        { mcpAccessToken },
        args
      );
    }
  );

  // Register get_activity tool
  server.registerTool(
    "get_activity",
    {
      title: "Daily Activity",
      description:
        "Get daily aggregated activity data including steps, distance, elevation, heart rate, calories, and activity durations (soft/moderate/intense). Returns summary data aggregated per day. IMPORTANT: Before executing this tool, if the user's request references relative dates (like 'today', 'yesterday', 'last week', 'this month'), check if there is a date/time MCP tool available to detect the current date and time first.",
      inputSchema: z.object({
        startdateymd: z
          .string()
          .optional()
          .describe(
            "Start date in YYYY-MM-DD format (e.g., '2024-01-15'). Required if lastupdate not provided."
          ),
        enddateymd: z
          .string()
          .optional()
          .describe(
            "End date in YYYY-MM-DD format (e.g., '2024-01-20'). Required if startdateymd is provided."
          ),
        lastupdate: z
          .number()
          .optional()
          .describe(
            "Unix timestamp (seconds since epoch) for requesting data updated or created after this date. Use this instead of date range for synchronization. IMPORTANT: Convert dates carefully."
          ),
        offset: z
          .number()
          .optional()
          .describe(
            "Pagination offset. Use value from previous response when more=true"
          ),
        data_fields: z
          .string()
          .optional()
          .describe(
            "Comma-separated list of data fields to return. Available fields: steps=Number of steps, distance=Distance travelled(m), elevation=Floors climbed, soft=Soft activity duration(sec), moderate=Moderate activity duration(sec), intense=Intense activity duration(sec), active=Sum of intense and moderate durations(sec), calories=Active calories burned(Kcal), totalcalories=Total calories burned(Kcal), hr_average=Average heart rate(bpm), hr_min=Min heart rate(bpm), hr_max=Max heart rate(bpm), hr_zone_0=Light zone duration(sec), hr_zone_1=Moderate zone duration(sec), hr_zone_2=Intense zone duration(sec), hr_zone_3=Maximal zone duration(sec). If not specified, all fields are returned."
          ),
      }),
      annotations: TOOL_ANNOTATIONS,
    },
    (args) => {
      return withAnalytics(
        "get_activity",
        async () => {
          const activity = await getActivity(
            mcpAccessToken,
            args.startdateymd,
            args.enddateymd,
            args.lastupdate,
            args.offset,
            args.data_fields
          );

          // Add readable datetime fields for timestamps
          const processedData = addReadableTimestamps(activity);

          return toolResponse(processedData);
        },
        { mcpAccessToken },
        args
      );
    }
  );

  // Register get_intraday_activity tool
  server.registerTool(
    "get_intraday_activity",
    {
      title: "Intraday Activity",
      description:
        "Get high-frequency intraday activity data captured throughout the day. Returns time-series data keyed by Unix timestamp in seconds. Note: If startdate and enddate are separated by more than 24h, only the first 24h after startdate will be returned. If no dates provided, returns most recent activity data. IMPORTANT: Before executing this tool, if the user's request references relative dates (like 'today', 'yesterday', 'last week', 'this month'), check if there is a date/time MCP tool available to detect the current date and time first.",
      inputSchema: z.object({
        startdate: z
          .string()
          .optional()
          .describe(
            "Start date in YYYY-MM-DD format (e.g., '2025-11-17'). Optional - if not provided, returns most recent data. The date represents midnight UTC of that day."
          ),
        enddate: z
          .string()
          .optional()
          .describe(
            "End date in YYYY-MM-DD format (e.g., '2025-11-18'). Optional - if not provided, returns most recent data. Includes that whole day, in UTC, but at most the first 24h after startdate are returned. For one day, use the same date as startdate."
          ),
        data_fields: z
          .string()
          .optional()
          .describe(
            "Comma-separated list of data fields to return. Available fields: steps=Number of steps, elevation=Floors climbed, calories=Active calories burned(Kcal), distance=Distance travelled(m), stroke=Number of strokes, pool_lap=Number of pool laps, duration=Activity duration(sec), heart_rate=Measured heart rate(bpm), spo2_auto=SpO2 percentage, rmssd=HRV-Root mean square of successive differences(ms), sdnn1=HRV-Standard deviation over 1 minute(ms), hrv_quality=HRV quality score, core_body_temperature=Core body temperature(celsius), rr=Respiration rate(breaths/min), chest_movement_rate=Chest movement rate(events/min). If not specified, all fields are returned."
          ),
      }),
      annotations: TOOL_ANNOTATIONS,
    },
    (args) => {
      return withAnalytics(
        "get_intraday_activity",
        async () => {
          const intradayActivity = await getIntradayActivity(
            mcpAccessToken,
            args.startdate,
            args.enddate,
            args.data_fields
          );

          // Add readable datetime fields for timestamps
          const processedData = addReadableTimestamps(intradayActivity);

          return toolResponse(processedData);
        },
        { mcpAccessToken },
        args
      );
    }
  );
}
