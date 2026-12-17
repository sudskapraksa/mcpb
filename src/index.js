// Copyright (c) 2026, Janoš Guljaš <janos@resenje.org>
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

// sudskapraksa-mcpb is a stdio↔HTTP bridge for the Sudska Praksa MCP server.
//
// It reads JSON-RPC messages from stdin (sent by the MCP client, e.g. Claude
// Desktop), forwards each one to the Sudska Praksa Streamable HTTP MCP server, and
// writes responses back to stdout.
//
// Configuration:
//   SUDSKAPRAKSA_MCP_URL  URL of the Sudska Praksa MCP endpoint
//                 (default: https://mcp.sudskapraksa.rs)

import { createServer } from "node:http";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { FileOAuthClientProvider } from "./oauth-provider.js";
import { establishConnection, extractClientInfo } from "./bridge.js";
import { version, defaultURL, defaultClientID } from "./config.js";


async function main() {
  const targetUrl = process.env.SUDSKAPRAKSA_MCP_URL || process.argv[2] || defaultURL;
  console.error(`[Bridge] Target URL: ${targetUrl}`);

  const stdio = new StdioServerTransport();

  const earlyMessages = [];
  const initMsg = await new Promise((resolve, reject) => {
    let resolved = false;
    stdio.onmessage = (msg) => {
      if (!resolved && msg && typeof msg.method === "string") {
        resolved = true;
        resolve(msg);
      } else if (resolved) {
        earlyMessages.push(msg);
      }
    };
    stdio.onerror = reject;
    stdio.start().catch(reject);
  });

  const clientInfo = extractClientInfo(initMsg);
  const clientName = clientInfo.name ?? "unknown";
  const clientVersion = clientInfo.version ?? "unknown";
  const userAgent = `sudskapraksa-mcpb/${version} (${clientName}/${clientVersion})`;
  const isProbe = /probe/i.test(clientName);

  console.error(`[Bridge] ${userAgent} → ${targetUrl}`);

  const callbackServer = createServer((req, res) => {
    if (req.url === "/favicon.ico") {
      res.writeHead(404);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || "", "http://127.0.0.1");
    const code = parsedUrl.searchParams.get("code");
    const error = parsedUrl.searchParams.get("error");

    if (code) {
      let settled = false;
      const respond = (success) => {
        if (settled) return;
        settled = true;
        clearTimeout(responseTimeout);
        res.writeHead(success ? 200 : 500, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Pragma": "no-cache",
        });
        if (success) {
          res.end(`
            <html>
              <body style="font-family: sans-serif; text-align: center; padding-top: 50px; background-color: #f7f9fa; color: #333;">
                <h1 style="color: #2ecc71;">Authorization successful!</h1>
                <p>You can close this window and return to the application.</p>
                <script>setTimeout(() => window.close(), 2000);</script>
              </body>
            </html>
          `);
        } else {
          res.end(`
            <html>
              <body style="font-family: sans-serif; text-align: center; padding-top: 50px; background-color: #f7f9fa; color: #333;">
                <h1 style="color: #e74c3c;">Authorization failed</h1>
                <p>Please restart the application and try again.</p>
              </body>
            </html>
          `);
        }
      };
      // Safety net: how long to wait for finishAuth.
      // If there is an active listener (waitForOAuthCallback), allow 30 s for the
      // token exchange.  If there is no listener yet (bridge is in transition between
      // retry states), give it 3 s for the listener to appear, then fail fast.
      const timeoutMs = callbackServer.listenerCount("code") > 0 ? 30_000 : 3_000;
      const responseTimeout = setTimeout(() => respond(false), timeoutMs);

      // Pass code + respond to the waiting bridge (or to a listener that
      // appears within the grace period above).
      callbackServer.emit("code", { code, respond });
    } else if (error) {
      res.writeHead(400, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Pragma": "no-cache",
      });
      res.end(`
        <html>
          <body style="font-family: sans-serif; text-align: center; padding-top: 50px; background-color: #f7f9fa; color: #333;">
            <h1 style="color: #e74c3c;">Authorization failed</h1>
            <p>Error: ${error}</p>
          </body>
        </html>
      `);
      callbackServer.emit("authError", new Error(`OAuth authorization failed: ${error}`));
    } else {
      res.writeHead(400, {
        "Cache-Control": "no-store",
        "Pragma": "no-cache",
      });
      res.end("Bad request");
      callbackServer.emit("authError", new Error("No authorization code provided"));
    }
  });

  const preferredPort = 33123;
  await new Promise((resolve) => {
    callbackServer.listen(preferredPort, "127.0.0.1", () => {
      resolve();
    });
    callbackServer.once("error", (err) => {
      if (err.code === "EADDRINUSE") {
        callbackServer.listen(0, "127.0.0.1", () => {
          resolve();
        });
      } else {
        throw err;
      }
    });
  });

  const actualPort = callbackServer.address().port;
  const callbackUrl = `http://127.0.0.1:${actualPort}/callback`;
  console.error(`[Bridge] OAuth callback server listening on ${callbackUrl}`);

  const clientMetadata = {
    client_name: "Sudska Praksa MCP Bridge",
    redirect_uris: [callbackUrl],
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };

  const authProvider = new FileOAuthClientProvider(callbackUrl, clientMetadata, undefined, {
    allowBrowser: !isProbe,
  });

  let clientId = defaultClientID;
  if (!isProbe && clientInfo.name && clientInfo.name.trim() !== "") {
    clientId = `${clientInfo.name.replace(/[^a-zA-Z0-9]/g, "_")}_mcpb`;
  }

  // Flush stale discovery on startup so RFC 9728 re-discovery runs fresh.
  authProvider.invalidateCredentials("discovery");

  // Pre-save client ID to bypass Dynamic Client Registration entirely.
  if (clientId) {
    if (!authProvider.clientInformation() || authProvider.clientInformation().client_id !== clientId) {
      authProvider.saveClientInformation({
        client_id: clientId,
      });
    }
  }

  let http;

  try {
    http = await establishConnection(targetUrl, userAgent, initMsg, authProvider, clientId, callbackServer, stdio);
    while (earlyMessages.length > 0) {
      const msg = earlyMessages.shift();
      http.send(msg).catch((err) => console.error("[Bridge] stdio→http:", err));
    }
  } catch (err) {
    console.error("[Bridge] Fatal:", err);
    callbackServer.close().catch(() => {});
    process.exit(1);
  }

  // Lifecycle: propagate close in both directions.
  stdio.onclose = () => {
    http.close().catch(() => {});
    callbackServer.close().catch(() => {});
    process.exit(0);
  };
  http.onclose = () => {
    stdio.close().catch(() => {});
    callbackServer.close().catch(() => {});
    process.exit(0);
  };
}

main();
