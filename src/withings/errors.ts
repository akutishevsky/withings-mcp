/**
 * Errors reported by the Withings API. Withings answers with a numeric `status`
 * in the body (0 is success) and sometimes a free-text `error`.
 */

// Codes where Withings documents something more useful than the family below.
// 343 is listed as "Invalid params" in the OpenAPI spec, but Withings' own
// integration notes (developer.withings.com/llms.md) describe it as below and
// say to refresh the token when it occurs.
const SPECIFIC_MESSAGES: Record<number, string> = {
  247: "The userid is either absent or invalid",
  250: "The provided userid and/or OAuth credentials do not match",
  286: "No such subscription was found",
  293: "The callback URL is either absent or incorrect",
  294: "No such subscription could be deleted",
  304: "The comment is either invalid or larger than 255 characters",
  305: "Too many notifications are already set",
  328: "The user is deactivated",
  342: "The signature (using OAuth) is invalid",
  343: "The access token is missing or invalid",
  522: "Timeout, please retry",
  601: "Too many requests",
  2554: "Unknown action",
};

const AUTHENTICATION_FAILED = new Set([100, 101, 102, 200, 401]);
const UNAUTHORIZED = new Set([214, 277, 2553, 2555]);

// Statuses that mean the access token itself was rejected
const REJECTED_TOKEN = new Set([343, 401]);

function describeStatus(status: number): string {
  if (AUTHENTICATION_FAILED.has(status)) return "Authentication failed";
  if (UNAUTHORIZED.has(status)) return "Not allowed to access this data";
  return SPECIFIC_MESSAGES[status] ?? "The request was rejected";
}

export class WithingsApiError extends Error {
  /**
   * @param status Status code from the response body
   * @param detail Free-text explanation from Withings, when it sent one
   */
  constructor(
    readonly status: number,
    detail?: unknown
  ) {
    const suffix = typeof detail === "string" && detail ? `: ${detail}` : "";
    super(`Withings API error ${status}: ${describeStatus(status)}${suffix}`);
    this.name = "WithingsApiError";
  }

  get isRejectedToken(): boolean {
    return REJECTED_TOKEN.has(this.status);
  }

  /** Analytics category, decided by status because the text is not reliable */
  get category(): string {
    if (this.status === 601) return "rate_limited";
    if (this.status === 522) return "network_error";
    if (this.isRejectedToken || AUTHENTICATION_FAILED.has(this.status)) {
      return "auth_expired";
    }
    return "withings_api_error";
  }
}

export class TokenRefreshError extends Error {
  /** @param cause What made the refresh fail, often a WithingsApiError */
  constructor(cause: unknown) {
    super(
      `Could not refresh the Withings access token (${cause instanceof Error ? cause.message : cause}). ` +
        "If this keeps happening, disconnect this server and connect it again to sign in to Withings.",
      { cause }
    );
    this.name = "TokenRefreshError";
  }

  /**
   * Withings refuses a dead refresh token with a general status such as 503, so
   * any refusal counts as lost access unless it is clearly temporary
   */
  get category(): string {
    const category = this.cause instanceof WithingsApiError ? this.cause.category : "";
    return ["rate_limited", "network_error"].includes(category)
      ? category
      : "auth_expired";
  }
}
