// Copyright (c) 2026, Janoš Guljaš <janos@resenje.org>
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { debug } from "./config.js";

export function extractClientInfo(msg) {
  return msg?.params?.clientInfo ?? msg?.params?._meta?.["io.modelcontextprotocol/clientInfo"] ?? {};
}

export function createMCP2Fetch(baseFetch = fetch) {
  return async (url, init = {}) => {
    if (init.method?.toUpperCase() === "POST" && typeof init.body === "string") {
      try {
        const body = JSON.parse(init.body);
        const protocolVersion = body?.params?._meta?.["io.modelcontextprotocol/protocolVersion"];
        if (typeof protocolVersion === "string" && protocolVersion >= "2026-07-28") {
          const headers = new Headers(init.headers);
          headers.set("MCP-Protocol-Version", protocolVersion);
          if (typeof body.method === "string") {
            headers.set("Mcp-Method", body.method);
            let name;
            if (body.method === "tools/call" || body.method === "prompts/get") {
              name = body.params?.name;
            } else if (
              body.method === "resources/read" ||
              body.method === "resources/subscribe" ||
              body.method === "resources/unsubscribe"
            ) {
              name = body.params?.uri;
            }
            if (typeof name === "string" && name !== "") {
              headers.set("Mcp-Name", name);
            }
          }
          return baseFetch(url, { ...init, headers });
        }
      } catch {
        // Non-JSON body; forward unmodified.
      }
    }
    return baseFetch(url, init);
  };
}

// Resolves with { type: "code", code, respond } or { type: "tokens", tokens }
export function waitForOAuthCallbackOrTokens(server, authProvider, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let pollInterval = null;
    let timeoutTimer = null;

    const cleanup = () => {
      settled = true;
      if (pollInterval) clearInterval(pollInterval);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (server) {
        server.off("code", onCode);
        server.off("authError", onError);
      }
    };

    const onCode = ({ code, respond }) => {
      if (settled) return;
      cleanup();
      resolve({ type: "code", code, respond });
    };

    const onError = (err) => {
      if (settled) return;
      cleanup();
      reject(err);
    };

    if (server) {
      server.on("code", onCode);
      server.on("authError", onError);
    }

    // Poll disk for tokens saved by another concurrent instance
    pollInterval = setInterval(() => {
      if (settled) return;
      const tokens = authProvider.tokens();
      if (tokens && (tokens.access_token || tokens.token)) {
        cleanup();
        resolve({ type: "tokens", tokens });
      }
    }, 400);

    timeoutTimer = setTimeout(() => {
      if (settled) return;
      cleanup();
      reject(new Error("OAuth authorization timed out"));
    }, timeoutMs);
  });
}

// Resolves with { code, respond } when the callback server receives an auth code.
export function waitForOAuthCallback(server) {
  return new Promise((resolve, reject) => {
    const onCode = ({ code, respond }) => {
      server.off("code", onCode);
      server.off("authError", onError);
      resolve({ code, respond });
    };
    const onError = (err) => {
      server.off("code", onCode);
      server.off("authError", onError);
      reject(err);
    };
    server.on("code", onCode);
    server.on("authError", onError);
  });
}

// Wires bidirectional message forwarding between the HTTP and stdio transports.
export function setupBridge(transport, stdio) {
  // Bridge stdio → HTTP.
  stdio.onmessage = (msg) => {
    debug("stdio → http:", msg);
    transport.send(msg).catch((err) => console.error("[Bridge] stdio→http:", err));
  };

  // Bridge HTTP → stdio.
  transport.onmessage = (msg) => {
    debug("http → stdio:", msg);
    stdio.send(msg).catch((err) => console.error("[Bridge] http→stdio:", err));
  };

  stdio.onerror = (err) => console.error("[Stdio Error]", err);
  transport.onerror = (err) => console.error("[HTTP Error]", err);
}

// Starts the HTTP transport and handles the full OAuth flow, including browser
// redirect and stale-token retry, before returning the active transport.
// Retries at most maxRetries times to prevent infinite loops on persistent auth failures.
export async function establishConnection(targetUrl, userAgent, initMsg, authProvider, clientId, callbackServer, stdio, maxRetries = 10) {
  // Buffer stdio messages while the initial auth flow and handshake are pending.
  // This prevents concurrent client requests (e.g. notifications/initialized or tools/list)
  // from triggering duplicate OAuth authorization flows and multiple browser tabs.
  const pendingStdioMessages = [];
  let isReady = false;

  if (stdio) {
    stdio.onmessage = (msg) => {
      if (!isReady) {
        debug("stdio (queued):", msg);
        pendingStdioMessages.push(msg);
        return;
      }
      http?.send(msg).catch((err) => console.error("[Bridge] stdio→http:", err));
    };
    stdio.onerror = (err) => console.error("[Stdio Error]", err);
  }

  let http;

  async function startTransport(transport, retries = 0) {
    if (retries >= maxRetries) {
      throw new Error(`[Bridge] Auth retry limit (${maxRetries}) reached. Giving up.`);
    }

    // Connect HTTP -> Stdio so responses during connection (e.g. initialize) reach the client
    if (stdio) {
      transport.onmessage = (msg) => {
        debug("http → stdio:", msg);
        stdio.send(msg).catch((err) => console.error("[Bridge] http→stdio:", err));
      };
      transport.onerror = (err) => console.error("[HTTP Error]", err);
    }

    try {
      await transport.start();
      await transport.send(initMsg);
      return transport;
    } catch (err) {
      // UnauthorizedError = auth() opened the browser (startAuthorization ran).
      // StreamableHTTPError with code 401 = auth() returned 'AUTHORIZED' with a stale
      // token, the SDK retried, got 401 again, and set _hasCompletedAuthFlow=true.
      // In the stale-token case the browser was never opened.
      const isNormalAuth = err instanceof UnauthorizedError ||
        err.constructor.name === "UnauthorizedError";
      const isStaleToken = !isNormalAuth && (
        err.code === 401 ||
        err.message?.includes("401 after successful"));

      if (isNormalAuth) {
        // Browser was opened by startAuthorization() inside send().
        // Discovery state and codeVerifier are already saved in memory.
        // Do NOT clear discovery — finishAuth needs it to skip re-discovery.
        await authProvider.invalidateCredentials("tokens");
        if (clientId) {
          authProvider.saveClientInformation({ client_id: clientId });
        }

        const server = typeof callbackServer === "function"
          ? await callbackServer()
          : callbackServer;

        console.error("[Bridge] Waiting for OAuth callback...");
        const result = await waitForOAuthCallbackOrTokens(server, authProvider);

        if (result.type === "code") {
          console.error("[Bridge] Authorization code received. Exchanging...");
          try {
            await transport.finishAuth(result.code);
            result.respond(true);
            console.error("[Bridge] Token exchange successful. Reconnecting...");
          } catch (finishErr) {
            result.respond(false);
            throw finishErr;
          } finally {
            if (server && typeof server.close === "function") {
              server.close();
            }
          }
        } else {
          console.error("[Bridge] Tokens obtained from shared session. Reconnecting...");
          if (server && typeof server.close === "function") {
            server.close();
          }
        }

        await transport.close().catch(() => {});
        const nextHttp = new StreamableHTTPClientTransport(new URL(targetUrl), {
          authProvider,
          fetch: createMCP2Fetch(),
          requestInit: { headers: { "User-Agent": userAgent } },
        });
        http = nextHttp;
        return startTransport(nextHttp, retries + 1);

      } else if (isStaleToken) {
        // Stale token: auth() returned 'AUTHORIZED' without opening the browser.
        // Clear tokens + discovery so the fresh transport will do a full auth flow.
        console.error("[Bridge] Stale token detected. Clearing credentials and retrying...");
        await authProvider.invalidateCredentials("tokens");
        await authProvider.invalidateCredentials("discovery");
        if (clientId) {
          authProvider.saveClientInformation({ client_id: clientId });
        }
        await transport.close().catch(() => {});
        const retryHttp = new StreamableHTTPClientTransport(new URL(targetUrl), {
          authProvider,
          fetch: createMCP2Fetch(),
          requestInit: { headers: { "User-Agent": userAgent } },
        });
        http = retryHttp;
        return startTransport(retryHttp, retries + 1);

      } else {
        throw err;
      }
    }
  }

  const initialHttp = new StreamableHTTPClientTransport(new URL(targetUrl), {
    authProvider,
    fetch: createMCP2Fetch(),
    requestInit: {
      headers: { "User-Agent": userAgent },
    },
  });
  http = initialHttp;

  const connectedTransport = await startTransport(initialHttp);
  isReady = true;

  if (stdio) {
    setupBridge(connectedTransport, stdio);

    // Flush any pending stdio messages queued while authenticating
    while (pendingStdioMessages.length > 0) {
      const msg = pendingStdioMessages.shift();
      debug("stdio (flushing):", msg);
      connectedTransport.send(msg).catch((err) => console.error("[Bridge] stdio→http:", err));
    }
  }

  return connectedTransport;
}
