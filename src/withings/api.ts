import { tokenStore, type TokenData } from "../auth/token-store.js";
import { refreshWithingsToken } from "../auth/oauth.js";
import { getOAuthConfig } from "../config.js";
import { createLogger } from "../utils/logger.js";
import {
  dateToUnixTimestamp,
  endDateToUnixTimestamp,
  endDateWithinOneDay,
} from "../utils/timestamp.js";
import { TokenRefreshError, WithingsApiError } from "./errors.js";
import type {
  ApiParams,
  SleepGetResponse,
  SleepSummaryResponse,
  MeasuresResponse,
  WorkoutsResponse,
  ActivityResponse,
  IntradayActivityResponse,
  DevicesResponse,
  GoalsResponse,
  HeartListResponse,
  HeartSignalResponse,
  StethoListResponse,
  StethoSignalResponse,
} from "../types/withings.js";

const logger = createLogger({ component: "withings-api" });
const WITHINGS_API_BASE = "https://wbsapi.withings.net";

// Refresh tokens if they expire within this buffer (5 minutes)
const EXPIRY_BUFFER_MS = 5 * 60 * 1000;

// Refreshes in progress, by MCP token
const refreshes = new Map<string, Promise<TokenData>>();

/**
 * Get new tokens to replace `held`, which has expired or was rejected.
 *
 * Tool calls often run in parallel and all notice at once, but Withings can
 * refuse a refresh token that was just used. So they share one refresh, and a
 * call that arrives after it has finished gets the tokens it stored.
 */
function refreshTokens(mcpToken: string, held: TokenData): Promise<TokenData> {
  const running = refreshes.get(mcpToken);
  if (running) {
    return running;
  }

  const refresh = replaceStoredTokens(mcpToken, held).finally(() =>
    refreshes.delete(mcpToken)
  );
  refreshes.set(mcpToken, refresh);
  return refresh;
}

async function replaceStoredTokens(
  mcpToken: string,
  held: TokenData
): Promise<TokenData> {
  const stored = await tokenStore.getTokens(mcpToken);
  if (!stored) {
    throw new Error("Invalid or expired token");
  }
  if (stored.withingsAccessToken !== held.withingsAccessToken) {
    return stored;
  }

  try {
    const now = Date.now();
    const refreshed = await refreshWithingsToken(
      stored.withingsRefreshToken,
      getOAuthConfig()
    );

    const updates = {
      withingsAccessToken: refreshed.accessToken,
      withingsRefreshToken: refreshed.refreshToken,
      expiresAt: now + refreshed.expiresIn * 1000,
    };
    await tokenStore.updateTokens(mcpToken, updates);

    logger.info("Token refresh successful");
    return { ...stored, ...updates };
  } catch (error) {
    logger.error("Token refresh failed", { error: String(error) });
    throw new TokenRefreshError(error);
  }
}

/**
 * Send one request to the Withings API
 * @throws WithingsApiError if Withings reports a status other than success
 */
async function sendRequest<T>(
  accessToken: string,
  endpoint: string,
  params: URLSearchParams
): Promise<T> {
  const response = await fetch(`${WITHINGS_API_BASE}${endpoint}`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${accessToken}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });

  const data = await response.json() as { status: number; body: T; error?: string };

  // Check Withings API status
  if (data.status !== 0) {
    throw new WithingsApiError(data.status, data.error);
  }

  return data.body;
}

/**
 * Make an authenticated request to the Withings API
 * Automatically refreshes expired tokens, and retries once with new tokens if
 * Withings rejects the access token before its expected expiry
 */
export async function makeWithingsRequest<T = unknown>(
  mcpToken: string,
  endpoint: string,
  action: string,
  additionalParams: ApiParams = {}
): Promise<T> {
  // Get Withings access token from MCP token
  let tokenData = await tokenStore.getTokens(mcpToken);
  if (!tokenData) {
    throw new Error("Invalid or expired token");
  }

  // Check if token is expired or about to expire
  const isExpiringSoon = tokenData.expiresAt - Date.now() < EXPIRY_BUFFER_MS;
  if (isExpiringSoon) {
    logger.info("Access token expired or expiring soon, refreshing");
    tokenData = await refreshTokens(mcpToken, tokenData);
  }

  // Build request parameters
  const params = new URLSearchParams({
    action,
    ...additionalParams,
  });

  try {
    return await sendRequest<T>(tokenData.withingsAccessToken, endpoint, params);
  } catch (error) {
    const canRetry =
      error instanceof WithingsApiError && error.isRejectedToken && !isExpiringSoon;
    if (!canRetry) {
      throw error;
    }

    logger.warn("Withings rejected the access token, refreshing and retrying");
    tokenData = await refreshTokens(mcpToken, tokenData);
    return await sendRequest<T>(tokenData.withingsAccessToken, endpoint, params);
  }
}

/**
 * Get high-frequency sleep data with timestamps
 */
export async function getSleep(
  mcpToken: string,
  startDate: string,
  endDate: string,
  dataFields?: string
): Promise<SleepGetResponse> {
  const params: ApiParams = {
    startdate: dateToUnixTimestamp(startDate),
    enddate: endDateWithinOneDay(startDate, endDate),
  };

  if (dataFields) {
    params.data_fields = dataFields;
  }

  return await makeWithingsRequest<SleepGetResponse>(mcpToken, "/v2/sleep", "get", params);
}

/**
 * Get sleep summary data (aggregated metrics)
 */
export async function getSleepSummary(
  mcpToken: string,
  startDateYmd?: string,
  endDateYmd?: string,
  lastUpdate?: number,
  offset?: number,
  dataFields?: string
): Promise<SleepSummaryResponse> {
  const params: ApiParams = {};

  if (lastUpdate) {
    params.lastupdate = lastUpdate;
  } else if (startDateYmd && endDateYmd) {
    params.startdateymd = startDateYmd;
    params.enddateymd = endDateYmd;
  } else {
    throw new Error("Either lastupdate or both startdateymd and enddateymd are required");
  }

  if (offset !== undefined) {
    params.offset = offset;
  }

  if (dataFields) {
    params.data_fields = dataFields;
  }

  return await makeWithingsRequest<SleepSummaryResponse>(mcpToken, "/v2/sleep", "getsummary", params);
}

/**
 * Get measures (weight, height, blood pressure, heart rate, etc.)
 */
export async function getMeasures(
  mcpToken: string,
  meastype?: number,
  meastypes?: string,
  startdate?: string,
  enddate?: string,
  lastupdate?: number,
  offset?: number
): Promise<MeasuresResponse> {
  const params: ApiParams = {};

  if (meastype !== undefined) {
    params.meastype = meastype;
  }

  if (meastypes) {
    params.meastypes = meastypes;
  }

  if (startdate !== undefined) {
    params.startdate = dateToUnixTimestamp(startdate);
  }

  if (enddate !== undefined) {
    params.enddate = endDateToUnixTimestamp(enddate);
  }

  if (lastupdate !== undefined) {
    params.lastupdate = lastupdate;
  }

  if (offset !== undefined) {
    params.offset = offset;
  }

  return await makeWithingsRequest<MeasuresResponse>(mcpToken, "/measure", "getmeas", params);
}

/**
 * Get workout summaries
 */
export async function getWorkouts(
  mcpToken: string,
  startDateYmd?: string,
  endDateYmd?: string,
  lastUpdate?: number,
  offset?: number,
  dataFields?: string
): Promise<WorkoutsResponse> {
  const params: ApiParams = {};

  if (lastUpdate) {
    params.lastupdate = lastUpdate;
  } else if (startDateYmd && endDateYmd) {
    params.startdateymd = startDateYmd;
    params.enddateymd = endDateYmd;
  } else {
    throw new Error("Either lastupdate or both startdateymd and enddateymd are required");
  }

  if (offset !== undefined) {
    params.offset = offset;
  }

  if (dataFields) {
    params.data_fields = dataFields;
  }

  return await makeWithingsRequest<WorkoutsResponse>(mcpToken, "/v2/measure", "getworkouts", params);
}

/**
 * Get daily aggregated activity data
 */
export async function getActivity(
  mcpToken: string,
  startDateYmd?: string,
  endDateYmd?: string,
  lastUpdate?: number,
  offset?: number,
  dataFields?: string
): Promise<ActivityResponse> {
  const params: ApiParams = {};

  if (lastUpdate) {
    params.lastupdate = lastUpdate;
  } else if (startDateYmd && endDateYmd) {
    params.startdateymd = startDateYmd;
    params.enddateymd = endDateYmd;
  } else {
    throw new Error("Either lastupdate or both startdateymd and enddateymd are required");
  }

  if (offset !== undefined) {
    params.offset = offset;
  }

  if (dataFields) {
    params.data_fields = dataFields;
  }

  return await makeWithingsRequest<ActivityResponse>(mcpToken, "/v2/measure", "getactivity", params);
}

/**
 * Get high-frequency intraday activity data
 * Note: If startdate and enddate are separated by more than 24h, only the first 24h after startdate will be returned
 */
export async function getIntradayActivity(
  mcpToken: string,
  startDate?: string,
  endDate?: string,
  dataFields?: string
): Promise<IntradayActivityResponse> {
  const params: ApiParams = {};

  if (startDate !== undefined) {
    params.startdate = dateToUnixTimestamp(startDate);
  }

  if (endDate !== undefined) {
    params.enddate =
      startDate === undefined
        ? endDateToUnixTimestamp(endDate)
        : endDateWithinOneDay(startDate, endDate);
  }

  if (dataFields) {
    params.data_fields = dataFields;
  }

  return await makeWithingsRequest<IntradayActivityResponse>(mcpToken, "/v2/measure", "getintradayactivity", params);
}

/**
 * Get list of user's linked devices
 */
export async function getUserDevices(mcpToken: string): Promise<DevicesResponse> {
  return await makeWithingsRequest<DevicesResponse>(mcpToken, "/v2/user", "getdevice", {});
}

/**
 * Get user's goals
 */
export async function getUserGoals(mcpToken: string): Promise<GoalsResponse> {
  return await makeWithingsRequest<GoalsResponse>(mcpToken, "/v2/user", "getgoals", {});
}

/**
 * List ECG records with Afib classification
 */
export async function listHeartRecords(
  mcpToken: string,
  startDate?: string,
  endDate?: string,
  offset?: number
): Promise<HeartListResponse> {
  const params: ApiParams = {};

  if (startDate !== undefined) {
    params.startdate = dateToUnixTimestamp(startDate);
  }

  if (endDate !== undefined) {
    params.enddate = endDateToUnixTimestamp(endDate);
  }

  if (offset !== undefined) {
    params.offset = offset;
  }

  return await makeWithingsRequest<HeartListResponse>(mcpToken, "/v2/heart", "list", params);
}

/**
 * Get detailed ECG signal data
 */
export async function getHeartSignal(
  mcpToken: string,
  signalId: string,
  withFiltered?: boolean,
  withIntervals?: boolean
): Promise<HeartSignalResponse> {
  const params: ApiParams = {
    signalid: signalId,
  };

  if (withFiltered !== undefined) {
    params.with_filtered = withFiltered;
  }

  if (withIntervals !== undefined) {
    params.with_intervals = withIntervals;
  }

  return await makeWithingsRequest<HeartSignalResponse>(mcpToken, "/v2/heart", "get", params);
}

/**
 * List stethoscope recordings
 */
export async function listStethoRecords(
  mcpToken: string,
  startDate?: string,
  endDate?: string,
  offset?: number
): Promise<StethoListResponse> {
  const params: ApiParams = {};

  if (startDate !== undefined) {
    params.startdate = dateToUnixTimestamp(startDate);
  }

  if (endDate !== undefined) {
    params.enddate = endDateToUnixTimestamp(endDate);
  }

  if (offset !== undefined) {
    params.offset = offset;
  }

  return await makeWithingsRequest<StethoListResponse>(mcpToken, "/v2/stetho", "list", params);
}

/**
 * Get detailed stethoscope signal data
 */
export async function getStethoSignal(
  mcpToken: string,
  signalId: string
): Promise<StethoSignalResponse> {
  const params: ApiParams = {
    signalid: signalId,
  };

  return await makeWithingsRequest<StethoSignalResponse>(mcpToken, "/v2/stetho", "get", params);
}
