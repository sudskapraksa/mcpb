// Copyright (c) 2026, Janoš Guljaš <janos@resenje.org>
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";

const pkg = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// Determine version: CLI arg --version=x > env.VERSION > package.json
let version = pkg.version || "0.0.0";
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("--version=")) {
    version = arg.split("=")[1];
  }
}
if (process.env.VERSION) {
  version = process.env.VERSION;
}

// Determine outfile: CLI arg --outfile=path or default to dist/server/index.js
let outfile = "dist/server/index.js";
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith("--outfile=")) {
    outfile = arg.split("=")[1];
  }
}

const outdir = path.dirname(outfile);
if (!fs.existsSync(outdir)) {
  fs.mkdirSync(outdir, { recursive: true });
}

console.log(`[Build] Bundling ${pkg.name} v${version} -> ${outfile}`);

esbuild
  .build({
    entryPoints: ["src/index.js"],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node18",
    define: {
      PACKAGE_VERSION: JSON.stringify(version),
    },
    outfile,
  })
  .then(() => {
    console.log("[Build] Success!");
  })
  .catch((err) => {
    console.error("[Build] Error:", err);
    process.exit(1);
  });
