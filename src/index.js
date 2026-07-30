#!/usr/bin/env node
// somar — set up product analytics in one command.
//
//   npx @somar-labs/cli                 detect, install, instrument, verify
//   npx @somar-labs/cli audit           what is wrong with the instrumentation you have
//   npx @somar-labs/cli mcp add         connect your AI client to your Somar data
//
// Design rules, in priority order:
//   1. Never write a key into source.
//   2. Never write the same thing twice — a re-run is a no-op, not a duplicate.
//   3. Never send source anywhere without the developer saying yes.
//   4. Say exactly what was done, including what was skipped and why.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { homedir } from "node:os";

import {
  detectFramework, detectPackageManager, installCommand, alreadyInstalled,
} from "./detect.js";
import {
  envVarFor, envFileFor, initSnippet, initFileFor,
  writeIfAbsent, upsertEnv, ensureGitignored,
} from "./codegen.js";
import { productSignals, proposeEvents } from "./events.js";
import { auditEvents } from "./audit.js";
import { installedClients, addToConfig, removeFromConfig, MCP_URL, ACCESS_TOKEN_RE } from "./mcp.js";
import { bridge } from "./bridge.js";

const c = {
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  amber: (s) => `\x1b[33m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
};
const ok = (s) => console.log(`  ${c.green("✓")} ${s}`);
const skip = (s) => console.log(`  ${c.dim("–")} ${c.dim(s)}`);
const warn = (s) => console.log(`  ${c.amber("!")} ${s}`);
const fail = (s) => console.log(`  ${c.red("✗")} ${s}`);

function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (const a of argv) {
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=");
      args.flags[k] = v ?? true;
    } else args._.push(a);
  }
  return args;
}

async function ask(question, { fallback = "" } = {}) {
  if (!process.stdin.isTTY) return fallback;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim() || fallback; }
  finally { rl.close(); }
}

// ── setup ────────────────────────────────────────────────────────────────────

async function setup(args) {
  const dir = args.flags["install-dir"] ? String(args.flags["install-dir"]) : process.cwd();
  console.log(`\n${c.bold("Somar")} ${c.dim("· setting up product analytics")}\n`);

  // 1. What is this?
  const detected = detectFramework(dir);
  if (!detected) {
    fail("Couldn't tell what this project is.");
    console.log(`    Run this from your app's root directory, or see ${c.cyan("https://somar.app/docs/install")}\n`);
    process.exitCode = 1;
    return;
  }
  ok(`${c.bold(detected.label)} ${c.dim(`(${detected.reason})`)}`);

  // 2. The key. Never invented, never written into source.
  let apiKey = args.flags["api-key"] ? String(args.flags["api-key"]) : process.env.SOMAR_KEY ?? "";
  if (!apiKey) {
    apiKey = await ask(`  ${c.bold("Paste your project key")} ${c.dim("(somar_pk_… from Settings → Product SDK)")}: `);
  }
  if (!/^somar_pk_[0-9a-f]{48}$/.test(apiKey)) {
    if (!apiKey) {
      warn("No key yet — writing the setup anyway; add the key to your env file when you have it.");
    } else {
      fail("That doesn't look like a project key (expected somar_pk_ followed by 48 hex characters).");
      process.exitCode = 1;
      return;
    }
  }

  // 3. Install the SDK.
  const manager = detectPackageManager(dir);
  if (detected.lang === "js") {
    if (alreadyInstalled(dir)) {
      skip("@somar-labs/sdk is already a dependency");
    } else if (args.flags["no-install"]) {
      skip(`skipped install — run ${c.cyan(installCommand(manager, "@somar-labs/sdk"))} yourself`);
    } else {
      const cmd = installCommand(manager, "@somar-labs/sdk");
      try {
        execSync(cmd, { cwd: dir, stdio: "ignore" });
        ok(`installed @somar-labs/sdk ${c.dim(`(${manager})`)}`);
      } catch {
        warn(`couldn't run ${cmd} — install it yourself and re-run`);
      }
    }
  } else if (detected.lang === "swift") {
    skip("add the SomarSDK Swift package in Xcode: https://github.com/trysomar/somar-sdk-swift");
  }

  // 4. Read the product and propose the events.
  const signals = productSignals(dir);
  const events = proposeEvents(signals);
  if (events.length) {
    console.log(`\n  ${c.bold("Events to track")} ${c.dim(`— read from ${signals.fileCount} files, nothing left your machine`)}`);
    for (const e of events) console.log(`    ${c.cyan(e.name)} ${c.dim(`— ${e.why}`)}`);
    console.log(c.dim(`    Deliberately ${events.length}, not everything: each event costs you money forever.\n`));
  }

  // 5. Write the init, the env var, and the gitignore line.
  const envVar = envVarFor(detected.framework);
  const envFile = envFileFor(detected.framework);
  const initPath = join(dir, initFileFor(detected.framework));

  const initResult = writeIfAbsent(initPath, initSnippet(detected.framework, { envVar, events }));
  initResult.written
    ? ok(`wrote ${c.bold(initFileFor(detected.framework))}`)
    : skip(`${initFileFor(detected.framework)} ${initResult.reason} — left alone`);

  if (apiKey) {
    const envResult = upsertEnv(join(dir, envFile), envVar, apiKey);
    envResult.written
      ? ok(`added ${envVar} to ${c.bold(envFile)} ${c.dim("(never into your source)")}`)
      : skip(`${envVar} ${envResult.reason} in ${envFile}`);
  }
  const ignoreResult = ensureGitignored(dir, envFile);
  if (ignoreResult.written) ok(`added ${envFile} to .gitignore`);

  // 6. MCP, in the same run — the agent that wrote this should be able to
  //    query what it produces.
  // MCP needs a READ token (somar_sk_), and the key used for setup is the
  // publishable ingest key, which is write-only by design. Installing it here
  // would write a config that authenticates against nothing — which is exactly
  // what shipped before. Point at the real step instead.
  if (apiKey && !args.flags["no-mcp"] && installedClients().length) {
    skip(`to let your AI read this data, run ${c.cyan("npx @somar-labs/cli mcp add")} with an access token from Somar (Settings \u203a Access tokens)`);
  }

  console.log(`\n${c.bold("Next")}`);
  console.log(`  1. Import the setup file where your app starts.`);
  if (events.length) console.log(`  2. Uncomment the capture() lines as you wire each one up.`);
  console.log(`  ${events.length ? 3 : 2}. Run your app — then ${c.cyan("npx @somar-labs/cli audit")} to check the instrumentation.\n`);
}

// ── audit ────────────────────────────────────────────────────────────────────

function audit(args) {
  const dir = process.cwd();
  const { captures, distinct, findings } = auditEvents(dir);
  console.log(`\n${c.bold("Somar audit")} ${c.dim(`· ${captures.length} capture calls, ${distinct.length} distinct events`)}\n`);

  if (!findings.length) {
    ok("nothing to fix");
    console.log();
    return;
  }
  for (const f of findings) {
    const line = `${c.dim(f.where)} — ${f.message}`;
    f.severity === "error" ? fail(line) : warn(line);
  }
  const errors = findings.filter((f) => f.severity === "error").length;
  console.log(`\n  ${errors ? c.red(`${errors} to fix`) : c.amber("worth a look")}\n`);
  if (errors) process.exitCode = 1;
}

// ── mcp ──────────────────────────────────────────────────────────────────────

async function mcp(args) {
  const sub = args._[1] ?? "add";
  if (sub === "remove") {
    for (const client of installedClients()) {
      const r = removeFromConfig(client.path);
      r.ok ? ok(`removed from ${client.label}`) : skip(`${client.label}: ${r.reason}`);
    }
    return;
  }
  let token = args.flags["token"] ? String(args.flags["token"]) : process.env.SOMAR_ACCESS_TOKEN ?? "";
  if (!token) {
    token = await ask(`  ${c.bold("Access token")} ${c.dim("(somar_sk_\u2026 from Settings \u203a Access tokens)")}: `);
  }
  if (!token) { fail("an access token is required"); process.exitCode = 1; return; }
  // Refused rather than written: an ingest key here produces a config that
  // looks installed and fails on every call.
  if (/^somar_pk_/.test(token)) {
    fail("that is your publishable ingest key, which is write-only and cannot read your data.\n     Create a read token in Somar under Settings \u203a Access tokens.");
    process.exitCode = 1;
    return;
  }
  if (!ACCESS_TOKEN_RE.test(token)) {
    fail("that does not look like an access token (expected somar_sk_ followed by 64 hex characters)");
    process.exitCode = 1;
    return;
  }
  const apiKey = token;

  const clients = installedClients();
  if (!clients.length) {
    fail("no supported AI client found (Claude Code, Claude Desktop, Cursor, Windsurf, VS Code)");
    process.exitCode = 1;
    return;
  }
  for (const client of clients) {
    const r = addToConfig(client.path, apiKey, { clientId: client.id });
    r.ok ? ok(`${r.updated ? "updated" : "connected"} ${c.bold(client.label)}`) : skip(`${client.label}: ${r.reason}`);
  }
  console.log(`\n  ${c.dim(MCP_URL)}\n`);
}

// ── main ─────────────────────────────────────────────────────────────────────

const HELP = `
${c.bold("somar")} — product analytics, set up in one command

  ${c.cyan("npx @somar-labs/cli")}                 detect your framework, install the SDK, propose events
  ${c.cyan("npx @somar-labs/cli audit")}           check the instrumentation you already have
  ${c.cyan("npx @somar-labs/cli mcp add")}         connect your AI client to your Somar data
  ${c.cyan("npx @somar-labs/cli mcp remove")}      disconnect it
  ${c.cyan("npx @somar-labs/cli bridge")}          run a Somar Code session's tools on THIS machine

Options
  --api-key=somar_pk_…    use this key instead of asking
  --install-dir=path      set up a different directory
  --no-install            don't run the package manager
  --no-mcp                don't touch AI client configs

bridge options
  --pairing-code=XXXXXX   the one-time code shown when you start a local session (or SOMAR_PAIRING_CODE)
  --control-url=…         the Somar sandbox control plane (or SOMAR_BRIDGE_URL)
  --dir=path              which directory to share (default: the current one)
  --allow-any-command     let the agent run commands outside the read-only allow-list
  --version=vX.Y.Z        pin the bridge binary (default: latest somar-sandbox release)
`;

const args = parseArgs(process.argv.slice(2));
const command = args._[0] ?? "setup";

try {
  if (args.flags.help || command === "help") console.log(HELP);
  else if (command === "setup") await setup(args);
  else if (command === "audit") audit(args);
  else if (command === "mcp") await mcp(args);
  else if (command === "bridge") await bridge(args);
  else {
    fail(`unknown command: ${command}`);
    console.log(HELP);
    process.exitCode = 1;
  }
} catch (err) {
  // Never a stack trace at the user. The CLI failing must not look like their
  // app failing.
  fail(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
