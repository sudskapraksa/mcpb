// Copyright (c) 2026, Janoš Guljaš <janos@resenje.org>
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileOAuthClientProvider } from "../src/oauth-provider.js";

test("FileOAuthClientProvider state lifecycle", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcpb-test-"));

  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const redirectUrl = "http://127.0.0.1:12345/callback";
  const clientMetadata = {
    client_name: "Test Client",
    redirect_uris: [redirectUrl],
  };

  const provider = new FileOAuthClientProvider(redirectUrl, clientMetadata, tmpDir);

  assert.equal(provider.redirectUrl, redirectUrl);
  assert.deepEqual(provider.clientMetadata, clientMetadata);

  // Initial state
  assert.equal(provider.tokens(), undefined);
  assert.equal(provider.clientInformation(), undefined);
  assert.equal(provider.discoveryState(), undefined);
  assert.throws(() => provider.codeVerifier(), /No code verifier saved/);

  // Save tokens & verify
  const tokens = { access_token: "test_access", refresh_token: "test_refresh" };
  provider.saveTokens(tokens);
  assert.deepEqual(provider.tokens(), tokens);

  // Verify file was written
  assert.ok(fs.existsSync(provider._configFile));
  const fileContent = JSON.parse(fs.readFileSync(provider._configFile, "utf8"));
  assert.deepEqual(fileContent.tokens, tokens);

  // Check file permissions on POSIX
  if (process.platform !== "win32") {
    const stat = fs.statSync(provider._configFile);
    const mode = stat.mode & 0o777;
    assert.equal(mode, 0o600, `Expected 0o600 file mode, got 0o${mode.toString(8)}`);
  }

  // Save client info, verifier, discovery state
  provider.saveClientInformation({ client_id: "test_client_id" });
  assert.equal(provider.clientInformation().client_id, "test_client_id");

  provider.saveCodeVerifier("test_verifier_12345");
  assert.equal(provider.codeVerifier(), "test_verifier_12345");

  provider.saveDiscoveryState({ authorization_endpoint: "https://example.com/oauth/auth" });
  assert.equal(provider.discoveryState().authorization_endpoint, "https://example.com/oauth/auth");

  // Invalidate tokens scope
  provider.invalidateCredentials("tokens");
  assert.equal(provider.tokens(), undefined);
  assert.equal(provider.clientInformation().client_id, "test_client_id");

  // Invalidate discovery scope
  provider.invalidateCredentials("discovery");
  assert.equal(provider.discoveryState(), undefined);

  // Invalidate all
  provider.invalidateCredentials("all");
  assert.equal(provider.clientInformation(), undefined);
  assert.throws(() => provider.codeVerifier(), /No code verifier saved/);
});
