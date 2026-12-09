// Write dist/version.json after `vite build`.
//
// The pinned release runner compares the served bytes and this file with the
// candidate pins before it sends a deploy. Keep the pinned fields deterministic:
// no timestamps here (timestamps belong in evidence).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(webDir, "..");
const dist = join(webDir, "dist");

function git(args, fallback) {
  try {
    return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  } catch {
    return fallback;
  }
}

const sourceSha =
  process.env.RPRINT_BUILD_SHA?.trim() || git(["rev-parse", "HEAD"], "unknown");
const status = git(["status", "--porcelain"], "unknown");
const dirty = status !== "unknown" && status.length > 0;
const build =
  sourceSha === "unknown"
    ? "unknown"
    : `${sourceSha.slice(0, 7)}${dirty ? "-dirty" : ""}`;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const index = await readFile(join(dist, "index.html"));
let wasmSha256;
try {
  wasmSha256 = sha256(await readFile(join(dist, "wasm", "rprint_wasm_bg.wasm")));
} catch {
  // A fixture-only build has no WASM. The release runner requires it separately.
}

const document = {
  schema: "rprint.build/v1",
  sourceSha,
  build,
  dirty,
  indexHtmlSha256: sha256(index),
  ...(wasmSha256 ? { wasmSha256 } : {}),
};
await writeFile(join(dist, "version.json"), JSON.stringify(document, null, 2) + "\n");
