// Copyright (c) 2026, Janoš Guljaš <janos@resenje.org>
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

// PACKAGE_VERSION is replaced at bundle time by esbuild (--define:PACKAGE_VERSION='"x.y.z"').
// The typeof guard prevents a ReferenceError when running the source directly.
export const version =
  typeof PACKAGE_VERSION !== "undefined" ? PACKAGE_VERSION : "0.0.0"; // eslint-disable-line no-undef

export const defaultURL = process.env.SUDSKAPRAKSA_MCP_URL || "https://mcp.sudskapraksa.rs";

// Default client ID to bypass dynamic client registration.
export const defaultClientID = process.env.SUDSKAPRAKSA_CLIENT_ID || "sudska_praksa_mcpb";

export const isDebug =
  process.env.DEBUG === "1" ||
  process.env.SUDSKAPRAKSA_DEBUG === "1" ||
  process.env.DEBUG === "true" ||
  process.env.SUDSKAPRAKSA_DEBUG === "true";

export function debug(...args) {
  if (isDebug) {
    console.error("[Debug]", ...args);
  }
}
