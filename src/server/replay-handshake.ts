import {
  LATEST_PROTOCOL_VERSION,
  type WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";

/**
 * Perform the MCP handshake on a transport that is being rebuilt for a client
 * which already did it, in a process that no longer remembers.
 *
 * A session transport refuses every request until it has handled an
 * `initialize`. The client will not send another one, so the server sends it on
 * the client's behalf. The transport takes its session id from its
 * `sessionIdGenerator` at this point, so that must return the client's id.
 *
 * The client's real capabilities and protocol version are not stored, so
 * neutral ones are sent. Nothing here depends on them: the server only offers
 * tools, and never sends requests to the client.
 *
 * The transport must already be connected to its server.
 */
export async function replayHandshake(
  transport: WebStandardStreamableHTTPServerTransport
): Promise<void> {
  const send = async (message: Record<string, unknown>) => {
    // The URL is never dispatched anywhere; Request just requires one
    const response = await transport.handleRequest(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(transport.sessionId && { "Mcp-Session-Id": transport.sessionId }),
        },
      }),
      { parsedBody: { jsonrpc: "2.0", ...message } }
    );
    // Reading to the end waits for the reply and releases its stream
    await response.text();

    if (!response.ok) {
      throw new Error(`MCP handshake replay failed with HTTP ${response.status}`);
    }
  };

  await send({
    id: "replayed-handshake",
    method: "initialize",
    params: {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "rehydrated-session", version: "0" },
    },
  });
  await send({ method: "notifications/initialized" });
}
