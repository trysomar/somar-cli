// somar bridge — pair this machine with a Somar Code session, then run its
// tool calls on THIS repository instead of a cloud checkout.
//
// ── WHAT THIS FILE IS, AND WHAT IT DELIBERATELY IS NOT ──────────────────────
//
// `somar-sandbox/cmd/bridge` is the whole client: it dials the control plane,
// attaches with a pairing code, claims tool calls, runs them against ONE
// directory the human named, and posts results back. That program already
// enforces every safety property the local bridge has — the read-only command
// allow-list, path containment, no listening socket, no credential. Nothing
// about that belongs in JavaScript a second time.
//
// So this file does exactly two things: get that binary onto the machine, and
// exec it with the flags the human gave. It is a LAUNCHER, not a second
// implementation — the same relationship `mcp add` has to the MCP protocol
// itself, and for the same reason: re-implementing a security boundary in a
// second language is how the two drift and one of them becomes the one nobody
// audits.
//
// ⚠️ THE PAIRING CODE IS TYPED BY A HUMAN, NEVER READ FROM A FILE OR AN ENV
// VAR THIS COMMAND INVENTS ON ITS OWN. It is shown once, in Somar, when a
// session is started with "work locally" — the same one-time-secret shape as
// everything else in this pipeline (`pairingTTL` is minutes, not hours,
// because it is a secret that travels through a terminal and a clipboard).
// `SOMAR_PAIRING_CODE` is honoured because the bridge binary itself reads it —
// this file is not adding a second channel, it is passing the human's own
// environment through.

import { existsSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { homedir, platform, arch } from "node:os";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";

const c = {
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  amber: (s) => `\x1b[33m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
};
const ok = (s) => console.log(`  ${c.green("✓")} ${s}`);
const fail = (s) => console.log(`  ${c.red("✗")} ${s}`);
const warn = (s) => console.log(`  ${c.amber("!")} ${s}`);

// ── locating (or fetching) the binary ───────────────────────────────────────
//
// ⚠️ ONE RELEASE ARTEFACT PER PLATFORM, NAMED BY GOOS/GOARCH — not a universal
// binary, and not "download and hope". `somar-bridge` runs commands on the
// customer's own machine; a launcher that silently ran an x86 binary under
// Rosetta or, worse, downloaded whatever tag matched loosest, is exactly the
// kind of ambiguity a security-relevant download must not have.
function platformTarget() {
  const os = { darwin: "darwin", linux: "linux", win32: "windows" }[platform()];
  const cpu = { x64: "amd64", arm64: "arm64" }[arch()];
  if (!os || !cpu) return null;
  return { os, cpu, ext: os === "windows" ? ".exe" : "" };
}

function cacheDir() {
  const dir = join(homedir(), ".somar", "bin");
  mkdirSync(dir, { recursive: true });
  return dir;
}

// The GitHub Releases convention `somar-sandbox` already publishes its other
// binaries under — not invented here. If a given version has not been
// released for this platform, this 404s and the caller is told plainly rather
// than left with a truncated file.
function releaseURL(version, target) {
  const name = `somar-bridge-${target.os}-${target.cpu}${target.ext}`;
  return `https://github.com/trysomar/somar-sandbox/releases/download/${version}/${name}`;
}

/** Downloads once, into the user's cache, and never again for that version.
 *  Re-running `somar bridge` a second time must not re-fetch — the whole CLI's
 *  rule #2 is "never write the same thing twice". */
async function ensureBinary(version, target) {
  const dest = join(cacheDir(), `somar-bridge-${version}-${target.os}-${target.cpu}${target.ext}`);
  if (existsSync(dest)) return dest;

  const url = releaseURL(version, target);
  console.log(`  ${c.dim(`fetching ${url}`)}`);
  const res = await fetch(url);
  if (!res.ok) {
    // Named honestly rather than swallowed into a generic download failure —
    // the two causes need different fixes (wait for a release vs. file a bug
    // for an unsupported platform).
    throw new Error(
      res.status === 404
        ? `no somar-bridge build for ${target.os}/${target.cpu} at ${version} yet`
        : `download failed (${res.status}) from ${url}`,
    );
  }
  const tmp = dest + ".part";
  await pipeline(res.body, createWriteStream(tmp));
  // Executable bit BEFORE the rename, not after — a reader that lists the
  // cache directory between the two steps must never see a non-executable
  // file at the final name and conclude the cache is broken.
  chmodSync(tmp, 0o755);
  const { renameSync } = await import("node:fs");
  renameSync(tmp, dest);
  return dest;
}

// ── the command ──────────────────────────────────────────────────────────────

export async function bridge(args) {
  const target = platformTarget();
  if (!target) {
    fail(`unsupported platform: ${platform()}/${arch()}`);
    process.exitCode = 1;
    return;
  }

  const pairingCode =
    args.flags["pairing-code"] ? String(args.flags["pairing-code"])
    : process.env.SOMAR_PAIRING_CODE ?? "";
  if (!pairingCode) {
    fail("a pairing code is required — start a session in Somar and choose \"work locally\" to get one");
    console.log(`\n    ${c.cyan("npx @somar-labs/cli bridge --pairing-code=XXXXXX")}`);
    console.log(`    ${c.dim("or set SOMAR_PAIRING_CODE")}\n`);
    process.exitCode = 1;
    return;
  }

  const controlURL =
    args.flags["control-url"] ? String(args.flags["control-url"])
    : process.env.SOMAR_BRIDGE_URL ?? "";
  if (!controlURL) {
    // ⚠️ NO DEFAULT BAKED IN HERE. The control-plane host is the sandbox
    // fleet's own address, deployed and rotated independently of this CLI's
    // release cycle — hardcoding it is how a CLI ships pointed at a
    // decommissioned host eighteen months from now. It is passed through,
    // never invented.
    fail("--control-url or SOMAR_BRIDGE_URL is required (shown alongside your pairing code)");
    process.exitCode = 1;
    return;
  }

  const dir = args.flags["dir"] ? String(args.flags["dir"]) : process.cwd();
  const allowAnyCommand = args.flags["allow-any-command"] === true;
  // `--version` pins the binary, exactly like `npx @somar-labs/cli@1.2.3`
  // pins the CLI. A floating "latest" here would make one customer's bridge
  // silently different from another's on the same nominal Somar release.
  const version = args.flags["version"] ? String(args.flags["version"]) : "latest";

  if (version === "latest") {
    warn("no --version given — resolving the latest somar-sandbox release");
  }

  let resolvedVersion = version;
  if (version === "latest") {
    const res = await fetch("https://api.github.com/repos/trysomar/somar-sandbox/releases/latest");
    if (!res.ok) {
      fail(`could not resolve the latest release (${res.status}) — pass --version=vX.Y.Z instead`);
      process.exitCode = 1;
      return;
    }
    resolvedVersion = (await res.json()).tag_name;
  }

  let binPath;
  try {
    binPath = await ensureBinary(resolvedVersion, target);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    return;
  }
  ok(`somar-bridge ${resolvedVersion} (${target.os}/${target.cpu})`);

  if (allowAnyCommand) {
    // Said out loud, at the moment of the decision, because it is the one flag
    // that widens the blast radius from "read-only commands" to "anything" —
    // and this launcher is the last point a human sees before the binary
    // takes over.
    warn("--allow-any-command: the agent may run ANY command in this directory, not just the read-only allow-list");
  }

  const bridgeArgs = [
    "-control-url", controlURL,
    "-pairing-code", pairingCode,
    "-dir", dir,
  ];
  if (allowAnyCommand) bridgeArgs.push("-allow-any-command");

  // ── EXEC, NOT SPAWN-AND-FORGET ────────────────────────────────────────────
  // The bridge binary owns its own signal handling (SIGINT/SIGTERM detach the
  // session cleanly — see cmd/bridge/main.go), so this process's job is to
  // become it, not to babysit it. Inherited stdio means the human sees the
  // bridge's own banner and refusals exactly as it prints them, with no
  // second layer re-wording what the binary already says correctly.
  await new Promise((resolve) => {
    const child = spawn(binPath, bridgeArgs, { stdio: "inherit" });
    child.on("exit", (code) => {
      process.exitCode = code ?? 1;
      resolve();
    });
    child.on("error", (err) => {
      fail(`could not start somar-bridge: ${err.message}`);
      process.exitCode = 1;
      resolve();
    });
  });
}
