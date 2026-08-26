// Copyright (c) 2026, Janoš Guljaš <janos@resenje.org>
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import test from "node:test";
import assert from "node:assert/strict";
import { version, defaultURL, defaultClientID, debug } from "../src/config.js";

test("config defaults and debug logger", () => {
  assert.ok(typeof version === "string");
  assert.equal(defaultURL, "https://mcp.sudskapraksa.rs");
  assert.equal(defaultClientID, "sudska_praksa_mcpb");
  assert.equal(typeof debug, "function");

  // Call debug to ensure no runtime errors
  debug("Testing debug logger output");
});
