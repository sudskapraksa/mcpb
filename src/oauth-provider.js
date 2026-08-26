// Copyright (c) 2026, Janoš Guljaš <janos@resenje.org>
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";

// Return the path where configuration files should be saved.
function getConfigDir() {
  const platform = process.platform;
  const homedir = os.homedir();

  if (platform === "win32") {
    return path.join(process.env.APPDATA || path.join(homedir, "AppData", "Roaming"), "Sudska Praksa MCPB");
  }

  if (platform === "darwin") {
    return path.join(homedir, "Library", "Application Support", "Sudska Praksa MCPB");
  }

  // Linux and other POSIX systems (XDG Base Directory Specification)
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(homedir, ".config");
  return path.join(xdgConfig, "sudskapraksa-mcpb");
}

// FileOAuthClientProvider persists OAuth client state (tokens, client info,
// PKCE verifier, discovery metadata) to a JSON file in the OS config directory
// and opens the system browser for the authorization redirect.
export class FileOAuthClientProvider {
  constructor(redirectUrl, clientMetadata, configDir, options = {}) {
    this._redirectUrl = redirectUrl;
    this._clientMetadata = clientMetadata;
    this._configDir = configDir || getConfigDir();
    this._allowBrowser = options.allowBrowser !== false;
    this._configFile = path.join(this._configDir, "auth.json");
    this._data = {
      clientInformation: null,
      tokens: null,
      codeVerifier: null,
      discoveryState: null,
    };
    this._lastRedirectUrl = null;
    this._lastRedirectTime = 0;
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this._configFile)) {
        const content = fs.readFileSync(this._configFile, "utf8");
        this._data = { ...this._data, ...JSON.parse(content) };
      }
    } catch (err) {
      console.error("[Bridge] Failed to load auth config:", err);
    }
  }

  save() {
    try {
      if (!fs.existsSync(this._configDir)) {
        fs.mkdirSync(this._configDir, { recursive: true, mode: 0o700 });
      }
      fs.writeFileSync(this._configFile, JSON.stringify(this._data, null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      try {
        fs.chmodSync(this._configFile, 0o600);
      } catch {
        // chmod might fail on Windows or some filesystems; ignore
      }
    } catch (err) {
      console.error("[Bridge] Failed to save auth config:", err);
    }
  }

  get redirectUrl() {
    return this._redirectUrl;
  }

  get clientMetadata() {
    return this._clientMetadata;
  }

  clientInformation() {
    return this._data.clientInformation || undefined;
  }

  saveClientInformation(clientInformation) {
    this._data.clientInformation = clientInformation;
    this.save();
  }

  tokens() {
    this.load();
    return this._data.tokens || undefined;
  }

  saveTokens(tokens) {
    this._data.tokens = tokens;
    this.save();
    // Clean up lock file once tokens are saved
    try {
      const lockFile = path.join(this._configDir, "auth.lock");
      if (fs.existsSync(lockFile)) {
        fs.unlinkSync(lockFile);
      }
    } catch {
      // Ignore cleanup error
    }
  }

  redirectToAuthorization(authorizationUrl) {
    if (!this._allowBrowser) {
      console.error("[Bridge] Non-interactive / probe process; skipping browser open.");
      return;
    }
    const url = authorizationUrl.toString();
    const now = Date.now();

    // 1. In-process debounce: prevent opening another browser tab within 10 seconds
    if (this._lastRedirectTime && (now - this._lastRedirectTime < 10000)) {
      console.error("[Bridge] Authorization already in progress, skipping duplicate browser open.");
      return;
    }
    this._lastRedirectTime = now;

    // 2. Cross-process check: if another process is currently authorizing, avoid opening duplicate tab
    const lockFile = path.join(this._configDir, "auth.lock");
    try {
      if (fs.existsSync(lockFile)) {
        const lockContent = fs.readFileSync(lockFile, "utf8");
        const lockData = JSON.parse(lockContent);
        if (lockData.timestamp && (now - lockData.timestamp < 45000) && lockData.pid !== process.pid) {
          console.error(`[Bridge] Another process (PID ${lockData.pid}) is already authorizing, waiting for shared tokens.`);
          return;
        }
      }
      fs.mkdirSync(this._configDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, timestamp: now }), { mode: 0o600 });
    } catch (err) {
      console.error("[Bridge] Lock check notice:", err.message);
    }

    console.error(`[Bridge] Please open this URL to authorize:\n  ${url}`);

    let child;
    if (process.platform === "win32") {
      child = spawn("cmd.exe", ["/c", "start", '""', url], { detached: true, stdio: "ignore" });
    } else if (process.platform === "darwin") {
      child = spawn("open", [url], { detached: true, stdio: "ignore" });
    } else {
      child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    }

    child.on("error", (err) => {
      console.error("[Bridge] Failed to open browser:", err);
    });
    child.unref();
  }

  saveCodeVerifier(codeVerifier) {
    this._data.codeVerifier = codeVerifier;
    this.save();
  }

  codeVerifier() {
    if (!this._data.codeVerifier) {
      throw new Error("No code verifier saved");
    }
    return this._data.codeVerifier;
  }

  saveDiscoveryState(state) {
    this._data.discoveryState = state;
    this.save();
  }

  discoveryState() {
    return this._data.discoveryState || undefined;
  }

  invalidateCredentials(scope) {
    if (scope === "all" || scope === "client") {
      this._data.clientInformation = null;
    }
    if (scope === "all" || scope === "tokens") {
      this._data.tokens = null;
    }
    if (scope === "all" || scope === "verifier") {
      this._data.codeVerifier = null;
    }
    if (scope === "all" || scope === "discovery") {
      this._data.discoveryState = null;
    }
    this.save();
  }
}
