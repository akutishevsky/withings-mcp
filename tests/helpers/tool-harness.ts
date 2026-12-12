/**
 * Runs the real tool handlers and the real Withings client against a scripted
 * `fetch`, so a test can assert both what is sent to Withings and what the MCP
 * client gets back.
 *
 * Tools are captured from `registerAllTools()` with a stand-in server, and the
 * arguments are parsed with each tool's own input schema first, so schema
 * defaults and validation behave as they do in production.
 */

import { spyOn } from "bun:test";
import type { McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import { tokenStore, type TokenData } from "../../src/auth/token-store.js";
import { setOAuthConfig } from "../../src/config.js";
import { registerAllTools } from "../../src/tools/index.js";

export interface WithingsRequest {
  url: string;
  params: Record<string, string>;
  accessToken: string | null;
}

export interface ToolResult {
  isError: boolean;
  text: string;
  // deno-lint-ignore no-explicit-any
  data: any;
}

interface RegisteredTool {
  config: { description: string; inputSchema: z.ZodObject };
  handler: (args: unknown) => Promise<{
    content: { text: string }[];
    isError?: boolean;
  }>;
}

type Responder = (request: WithingsRequest) => unknown;

/** Wrap a payload the way Withings does on success. */
export const ok = (body: unknown) => ({ status: 0, body });

export function makeToolHarness() {
  setOAuthConfig({
    clientId: "client-id",
    clientSecret: "client-secret",
    redirectUri: "http://localhost/callback",
  });

  const tools = new Map<string, RegisteredTool>();
  registerAllTools(
    {
      registerTool: (
        name: string,
        config: RegisteredTool["config"],
        handler: RegisteredTool["handler"]
      ) => tools.set(name, { config, handler }),
    } as unknown as McpServer,
    "mcp-token"
  );

  const requests: WithingsRequest[] = [];
  let responder: Responder = () => ok({});
  // No user id, so withAnalytics() skips its database write.
  let tokens: TokenData = {
    withingsAccessToken: "access-1",
    withingsRefreshToken: "refresh-1",
    withingsUserId: "",
    expiresAt: Date.now() + 60 * 60 * 1000,
  };

  const spies = [
    spyOn(console, "log").mockImplementation(() => {}),
    spyOn(console, "warn").mockImplementation(() => {}),
    spyOn(console, "error").mockImplementation(() => {}),
    spyOn(tokenStore, "getTokens").mockImplementation(async () => ({ ...tokens })),
    spyOn(tokenStore, "updateTokens").mockImplementation(async (_token, updates) => {
      tokens = { ...tokens, ...updates };
    }),
    spyOn(globalThis, "fetch").mockImplementation((async (
      url: string,
      init: RequestInit
    ) => {
      const request: WithingsRequest = {
        url: String(url),
        params: Object.fromEntries(new URLSearchParams(String(init.body))),
        accessToken:
          new Headers(init.headers).get("Authorization")?.replace("Bearer ", "") ?? null,
      };
      requests.push(request);
      return Response.json(responder(request));
    }) as unknown as typeof fetch),
  ];

  function tool(name: string): RegisteredTool {
    const found = tools.get(name);
    if (!found) throw new Error(`Tool not registered: ${name}`);
    return found;
  }

  return {
    requests,
    respondWith(next: Responder) {
      responder = next;
    },
    setTokens(updates: Partial<TokenData>) {
      tokens = { ...tokens, ...updates };
    },
    description: (name: string) => tool(name).config.description,
    paramDescription: (name: string, param: string): string =>
      tool(name).config.inputSchema.shape[param]?.description ?? "",
    async call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
      const { config, handler } = tool(name);
      const result = await handler(config.inputSchema.parse(args));
      const text = result.content[0].text;
      const isError = result.isError === true;
      return { isError, text, data: isError ? undefined : JSON.parse(text) };
    },
    restore() {
      for (const spy of spies) spy.mockRestore();
    },
  };
}
