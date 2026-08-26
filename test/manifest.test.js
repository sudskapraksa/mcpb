// Copyright (c) 2026, Janoš Guljaš <janos@resenje.org>
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("manifest.json structure and required fields", () => {
  const manifestPath = path.resolve("manifest.json");
  assert.ok(fs.existsSync(manifestPath), "manifest.json exists");

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.ok(manifest.manifest_version, "has manifest_version");
  assert.ok(manifest.name, "has name");
  assert.ok(manifest.description, "has description");
  assert.ok(manifest.author, "has author object");
  assert.equal(manifest.license, "BSD-3-Clause");

  assert.ok(manifest.server, "has server definition");
  assert.equal(manifest.server.type, "node");
  assert.equal(manifest.server.entry_point, "server/index.js");
  assert.ok(manifest.server.mcp_config, "has mcp_config");
  assert.equal(manifest.server.mcp_config.command, "node");
  assert.deepEqual(manifest.server.mcp_config.args, ["${__dirname}/server/index.js"]);

  if (manifest.icon) {
    assert.ok(fs.existsSync(path.resolve(manifest.icon)), `Icon file exists at ${manifest.icon}`);
  }
});
