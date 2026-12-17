// Copyright (c) 2026, Janoš Guljaš <janos@resenje.org>
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setupBridge, waitForOAuthCallback, extractClientInfo, createMCP2Fetch } from "../src/bridge.js";

test("setupBridge forwards messages bidirectionally", async () => {
  const stdioSent = [];
  const httpSent = [];

  const mockStdio = {
    send: async (msg) => {
      stdioSent.push(msg);
    },
    onmessage: null,
    onerror: null,
  };

  const mockTransport = {
    send: async (msg) => {
      httpSent.push(msg);
    },
    onmessage: null,
    onerror: null,
  };

  setupBridge(mockTransport, mockStdio);

  // Stdio -> HTTP
  const clientMsg = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
  await mockStdio.onmessage(clientMsg);
  assert.deepEqual(httpSent, [clientMsg]);

  // HTTP -> Stdio
  const serverMsg = { jsonrpc: "2.0", id: 1, result: { tools: [] } };
  await mockTransport.onmessage(serverMsg);
  assert.deepEqual(stdioSent, [serverMsg]);
});

test("waitForOAuthCallback resolves on code event", async () => {
  const server = new EventEmitter();
  const promise = waitForOAuthCallback(server);

  const mockRespond = (success) => success;
  server.emit("code", { code: "sample_auth_code_123", respond: mockRespond });

  const result = await promise;
  assert.equal(result.code, "sample_auth_code_123");
  assert.equal(typeof result.respond, "function");
  assert.equal(server.listenerCount("code"), 0);
  assert.equal(server.listenerCount("authError"), 0);
});

test("waitForOAuthCallback rejects on authError event", async () => {
  const server = new EventEmitter();
  const promise = waitForOAuthCallback(server);

  const error = new Error("OAuth access denied");
  server.emit("authError", error);

  await assert.rejects(promise, /OAuth access denied/);
  assert.equal(server.listenerCount("code"), 0);
  assert.equal(server.listenerCount("authError"), 0);
});

test("extractClientInfo supports legacy initialize and MCP 2.0 _meta", () => {
  assert.deepEqual(
    extractClientInfo({
      method: "initialize",
      params: { clientInfo: { name: "Claude Desktop", version: "1.2.3" } },
    }),
    { name: "Claude Desktop", version: "1.2.3" },
  );

  assert.deepEqual(
    extractClientInfo({
      method: "server/discover",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "ModernClient", version: "2.0.0" },
        },
      },
    }),
    { name: "ModernClient", version: "2.0.0" },
  );

  assert.deepEqual(extractClientInfo({ method: "tools/list", params: {} }), {});
});

test("createMCP2Fetch injects 2026-07-28 headers and skips legacy requests", async () => {
  const calls = [];
  const mockFetch = createMCP2Fetch(async (url, init) => {
    calls.push({ url, headers: new Headers(init.headers) });
    return new Response("{}", { status: 200 });
  });

  // 1. server/discover (2026-07-28)
  await mockFetch("https://mcp.sudskapraksa.rs/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "server/discover",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  assert.equal(calls[0].headers.get("MCP-Protocol-Version"), "2026-07-28");
  assert.equal(calls[0].headers.get("Mcp-Method"), "server/discover");
  assert.equal(calls[0].headers.get("Mcp-Name"), null);

  // 2. tools/call (2026-07-28) sets Mcp-Name from params.name
  await mockFetch("https://mcp.sudskapraksa.rs/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "search_case_law",
        arguments: { query: "ugovor" },
        _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
      },
    }),
  });
  assert.equal(calls[1].headers.get("Mcp-Method"), "tools/call");
  assert.equal(calls[1].headers.get("Mcp-Name"), "search_case_law");

  // 3. resources/read (2026-07-28) sets Mcp-Name from params.uri
  await mockFetch("https://mcp.sudskapraksa.rs/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "resources/read",
      params: {
        uri: "case://slug-abc",
        _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
      },
    }),
  });
  assert.equal(calls[2].headers.get("Mcp-Method"), "resources/read");
  assert.equal(calls[2].headers.get("Mcp-Name"), "case://slug-abc");

  // 4. Legacy initialize does not inject Mcp-Method or Mcp-Name
  await mockFetch("https://mcp.sudskapraksa.rs/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    }),
  });
  assert.equal(calls[3].headers.get("Mcp-Method"), null);
  assert.equal(calls[3].headers.get("Mcp-Name"), null);
});
