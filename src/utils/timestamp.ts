/**
 * Utility functions for converting between Unix timestamps and human-readable datetime strings
 */

/**
 * List of field names that contain Unix timestamps in Withings API responses
 */
const TIMESTAMP_FIELDS = [
  "startdate",
  "enddate",
  "date",
  "created",
  "modified",
  "timestamp",
  "first_session_date",
  "last_session_date",
  "birthdate",
  "lastupdate",
];

/**
 * Converts a date string in YYYY-MM-DD format to a Unix timestamp (seconds since epoch)
 * The timestamp represents the start of the day in UTC (00:00:00)
 *
 * @param dateString Date string in YYYY-MM-DD format (e.g., "2025-11-17")
 * @returns Unix timestamp in seconds since epoch
 * @throws Error if the date string is invalid or in wrong format
 */
export function dateToUnixTimestamp(dateString: string): number {
  // Validate format YYYY-MM-DD
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(dateString)) {
    throw new Error(`Invalid date format: ${dateString}. Expected YYYY-MM-DD format.`);
  }

  const [year, month, day] = dateString.split('-').map(Number);

  // Validate date components
  if (month < 1 || month > 12) {
    throw new Error(`Invalid month: ${month}. Must be between 1 and 12.`);
  }

  if (day < 1 || day > 31) {
    throw new Error(`Invalid day: ${day}. Must be between 1 and 31.`);
  }

  // Create UTC date at midnight (00:00:00)
  const date = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));

  // Date.UTC() turns a day the month does not have into one in the next month
  // (2025-02-30 becomes 2025-03-02), so check that the date is still the same
  if (!date.toISOString().startsWith(dateString)) {
    throw new Error(`Invalid date: ${dateString} does not exist.`);
  }

  // Return Unix timestamp in seconds
  return Math.floor(date.getTime() / 1000);
}

const SECONDS_PER_DAY = 24 * 60 * 60;

/**
 * Converts a date string in YYYY-MM-DD format to the Unix timestamp of the last
 * second of that day in UTC, so a range ending on that date includes the day
 *
 * @param dateString Date string in YYYY-MM-DD format (e.g., "2025-11-17")
 * @returns Unix timestamp in seconds since epoch
 * @throws Error if the date string is invalid or in wrong format
 */
export function endDateToUnixTimestamp(dateString: string): number {
  return dateToUnixTimestamp(dateString) + SECONDS_PER_DAY - 1;
}

/**
 * Like endDateToUnixTimestamp(), for endpoints that return at most 24 hours:
 * the result is never more than 24 hours after the start date
 */
export function endDateWithinOneDay(startDate: string, endDate: string): number {
  return Math.min(
    endDateToUnixTimestamp(endDate),
    dateToUnixTimestamp(startDate) + SECONDS_PER_DAY
  );
}

/**
 * Converts a Unix timestamp to an ISO 8601 datetime string in UTC
 * @param timestamp Unix timestamp (seconds since epoch)
 * @returns ISO 8601 formatted datetime string (e.g., "2024-01-15T10:30:00.000Z")
 */
export function formatTimestamp(timestamp: number): string {
  return new Date(timestamp * 1000).toISOString();
}

/**
 * Converts a Unix timestamp to a localized datetime string in the specified timezone
 * @param timestamp Unix timestamp (seconds since epoch)
 * @param timezone IANA timezone string (e.g., "Europe/Paris", "America/New_York")
 * @returns Localized datetime string (e.g., "2024-01-15 11:30:00 Europe/Paris")
 */
export function formatTimestampWithTimezone(
  timestamp: number,
  timezone: string
): string {
  try {
    const date = new Date(timestamp * 1000);

    // Format the date in the specified timezone
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });

    const parts = formatter.formatToParts(date);
    const dateParts: Record<string, string> = {};

    for (const part of parts) {
      if (part.type !== "literal") {
        dateParts[part.type] = part.value;
      }
    }

    // Build formatted string: YYYY-MM-DD HH:MM:SS timezone
    return `${dateParts.year}-${dateParts.month}-${dateParts.day} ${dateParts.hour}:${dateParts.minute}:${dateParts.second} ${timezone}`;
  } catch {
    // If timezone is invalid or conversion fails, fall back to UTC
    return formatTimestamp(timestamp);
  }
}

/** Localized datetime string, or UTC ISO 8601 when no timezone is known */
function readableTime(timestamp: number, timezone?: string): string {
  return timezone
    ? formatTimestampWithTimezone(timestamp, timezone)
    : formatTimestamp(timestamp);
}

function isTimestampField(key: string, value: unknown): value is number {
  return TIMESTAMP_FIELDS.includes(key) && typeof value === "number" && value > 0;
}

/**
 * Recursively processes an object and converts Unix timestamp fields to
 * human-readable datetime strings. Timestamps are converted to the timezone of
 * the same object, or else of the nearest parent that has one (get_measures
 * puts it on the body, above the measure groups). Otherwise, UTC is used.
 *
 * For each timestamp field (e.g., "startdate"), the Unix timestamp is replaced
 * with a localized datetime string (e.g., "2024-01-15 11:30:00 Europe/Paris")
 * or UTC ISO 8601 string if no timezone is available.
 *
 * @param obj The object to process (can be nested)
 * @param parentTimezone Timezone to use when the object has none of its own
 * @returns The processed object with timestamps replaced by readable datetime strings
 */
// deno-lint-ignore no-explicit-any
export function addReadableTimestamps(obj: any, parentTimezone?: string): any {
  if (obj === null || obj === undefined) {
    return obj;
  }

  // Handle arrays
  if (Array.isArray(obj)) {
    return obj.map((item) => addReadableTimestamps(item, parentTimezone));
  }

  // Handle objects
  if (typeof obj === "object") {
    // deno-lint-ignore no-explicit-any
    const processed: any = {};

    // First pass: collect timezone if present
    let timezone = parentTimezone;
    if (typeof obj.timezone === "string" && obj.timezone.length > 0) {
      timezone = obj.timezone;
    }

    // Second pass: process all fields
    for (const [key, value] of Object.entries(obj)) {
      processed[key] = isTimestampField(key, value)
        ? readableTime(value, timezone)
        : addReadableTimestamps(value, timezone);
    }

    return processed;
  }

  // Return primitive values as-is
  return obj;
}

/**
 * Converts the night_events of a raw sleep summary into datetime strings.
 *
 * Withings nests night_events under `data` and encodes it as a dictionary of
 * event type to an array of offsets in seconds. Within one array the first
 * offset counts from the summary's startdate and each later one counts from the
 * previous event of the same type, so `"4": [4860, 11640]` means startdate+4860
 * and startdate+16500. The dictionary may also arrive as a JSON string.
 *
 * Must run BEFORE addReadableTimestamps(), which replaces the numeric startdate
 * that the offsets are counted from.
 *
 * @param summary One raw item of a sleep summary `series`
 * @returns The summary with readable night_events, or the input unchanged if
 *   there is nothing that can be converted
 */
// deno-lint-ignore no-explicit-any
export function addReadableNightEvents(summary: any): any {
  const start = summary?.startdate;
  const events = parseNightEvents(summary?.data?.night_events);
  if (typeof start !== "number" || !events) {
    return summary;
  }

  const timezone =
    typeof summary.timezone === "string" && summary.timezone.length > 0
      ? summary.timezone
      : undefined;

  const readable: Record<string, unknown> = {};
  for (const [eventType, offsets] of Object.entries(events)) {
    // Leave anything unexpected as it came rather than inventing a time for it
    if (!Array.isArray(offsets) || !offsets.every((o) => typeof o === "number")) {
      readable[eventType] = offsets;
      continue;
    }

    let time = start;
    readable[eventType] = offsets.map((offset: number) => {
      time += offset;
      return readableTime(time, timezone);
    });
  }

  return { ...summary, data: { ...summary.data, night_events: readable } };
}

function parseNightEvents(value: unknown): Record<string, unknown> | undefined {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return undefined;
    }
  }

  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : undefined;
}
