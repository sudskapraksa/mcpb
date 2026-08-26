// Copyright (c) 2026, Janoš Guljaš <janos@resenje.org>
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setupBridge, waitForOAuthCallback } from "../src/bridge.js";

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
