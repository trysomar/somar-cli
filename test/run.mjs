// CLI verification — builds real fixture projects in a temp directory and
// runs the REAL command against them, then asserts on the files that actually
// changed. Nothing is mocked: if `npx somar` would write the wrong thing, this
// fails.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import { detectFramework, detectPackageManager, alreadyInstalled } from "../src/detect.js";
import { envVarFor, envFileFor, initFileFor, initSnippet,
         writeIfAbsent, upsertEnv, ensureGitignored } from "../src/codegen.js";
import { productSignals, proposeEvents } from "../src/events.js";
import { auditEvents } from "../src/audit.js";
import { addToConfig, removeFromConfig, serverEntry, MCP_URL } from "../src/mcp.js";
import { bridge } from "../src/bridge.js";

let failures = 0;
const check = (label, cond, detail = "") => {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`); }
};
const group = (name) => console.log(`\n${name}`);

const root = mkdtempSync(join(tmpdir(), "somar-cli-"));
const project = (name, files) => {
  const dir = join(root, name);
  for (const [path, body] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, body);
  }
  return dir;
};
const KEY = "somar_pk_" + "a".repeat(48);

// ── Detection ────────────────────────────────────────────────────────────────
group("Framework detection");

const next = project("next-app", {
  "package.json": JSON.stringify({ dependencies: { next: "14.0.0", react: "18.0.0" } }),
  "next.config.js": "module.exports = {};",
  "package-lock.json": "{}",
});
check("Next.js beats React (more specific wins)",
      detectFramework(next)?.framework === "nextjs",
      detectFramework(next)?.framework);

const react = project("react-app", {
  "package.json": JSON.stringify({ dependencies: { react: "18.0.0" } }),
  "pnpm-lock.yaml": "",
});
check("plain React detected", detectFramework(react)?.framework === "react");
check("package manager read from the lockfile", detectPackageManager(react) === "pnpm");

const nuxt = project("nuxt-app", {
  "package.json": JSON.stringify({ devDependencies: { nuxt: "3", vue: "3" } }),
});
check("Nuxt beats Vue", detectFramework(nuxt)?.framework === "nuxt");

const rails = project("rails-app", { "Gemfile": "source 'https://rubygems.org'\ngem 'rails', '7.1'\n" });
check("Rails detected from Gemfile contents", detectFramework(rails)?.framework === "rails");

const notRails = project("ruby-lib", { "Gemfile": "source 'https://rubygems.org'\ngem 'rake'\n" });
check("a Gemfile without rails is NOT Rails", detectFramework(notRails)?.framework !== "rails");

const swift = project("ios-app", { "Package.swift": "// swift-tools-version:5.9" });
check("Swift package detected", detectFramework(swift)?.framework === "ios");

const empty = project("mystery", { "README.md": "# hello" });
check("an unknown project returns null rather than guessing",
      detectFramework(empty) === null);

// ── Code generation ──────────────────────────────────────────────────────────
group("Code generation");

check("Next.js uses the NEXT_PUBLIC_ prefix", envVarFor("nextjs") === "NEXT_PUBLIC_SOMAR_KEY");
check("Vite frameworks use VITE_", envVarFor("react") === "VITE_SOMAR_KEY");
check("server frameworks use a private var", envVarFor("express") === "SOMAR_KEY");
check("Next.js writes .env.local", envFileFor("nextjs") === ".env.local");

const snippet = initSnippet("nextjs", { events: [{ name: "signup_completed" }] });
check("the snippet reads the key from env, never inline",
      snippet.includes("process.env.NEXT_PUBLIC_SOMAR_KEY") && !snippet.includes("somar_pk_"));
check("proposed events appear as commented examples",
      snippet.includes('// somar.capture("signup_completed")'));

const target = join(next, initFileFor("nextjs"));
check("first write lands", writeIfAbsent(target, "one").written === true);
check("second write is refused — a re-run must not duplicate init",
      writeIfAbsent(target, "two").written === false);
check("the original file is untouched", readFileSync(target, "utf8").trim() === "one");

const envPath = join(next, ".env.local");
check("env var written", upsertEnv(envPath, "NEXT_PUBLIC_SOMAR_KEY", KEY).written === true);
check("env var not duplicated",
      upsertEnv(envPath, "NEXT_PUBLIC_SOMAR_KEY", "different").written === false);
check("an existing key is never overwritten",
      readFileSync(envPath, "utf8").includes(KEY));

check(".env.local added to .gitignore", ensureGitignored(next, ".env.local").written === true);
check("not added twice", ensureGitignored(next, ".env.local").written === false);
const globIgnored = project("glob-ignore", { ".gitignore": "node_modules\n.env*\n" });
check("an existing .env* glob is respected",
      ensureGitignored(globIgnored, ".env").written === false);

// ── Event proposal ───────────────────────────────────────────────────────────
group("Event proposal");

const shop = project("shop", {
  "package.json": JSON.stringify({ dependencies: { react: "18" } }),
  "src/pages/checkout.tsx": "export default function Checkout(){ const handleCheckout=()=>{}; return null; }",
  "src/pages/signup.tsx": "export default function Signup(){ const onSignupSubmit=()=>{}; return null; }",
});
const signals = productSignals(shop);
check("routes are read from the file tree",
      signals.routes.includes("checkout") && signals.routes.includes("signup"));
check("handler verbs are read from the code",
      signals.actions.some((a) => a.startsWith("Checkout")));
const proposed = proposeEvents(signals);
check("a plan is proposed", proposed.length > 0);
check("names are snake_case", proposed.every((e) => /^[a-z0-9_]+$/.test(e.name)),
      proposed.map((e) => e.name).join(", "));
check("every proposal explains itself", proposed.every((e) => e.why?.length > 0));
check("restraint: capped at 12", proposeEvents(signals, { max: 12 }).length <= 12);

// ── Audit ────────────────────────────────────────────────────────────────────
group("Audit");

const messy = project("messy", {
  "package.json": JSON.stringify({ dependencies: { react: "18" } }),
  "src/a.ts": `import somar from "@somar-labs/sdk";
somar.capture("$pageview");
somar.capture("signed_up");
somar.capture("Checkout Started");
somar.identify("u-1");`,
});
const messyAudit = auditEvents(messy);
const rules = messyAudit.findings.map((f) => f.rule);
check("a reserved $ name is reported as an error",
      messyAudit.findings.some((f) => f.rule === "reserved-name" && f.severity === "error"));
check("mixed naming conventions are caught", rules.includes("mixed-naming"));
check("identify() without reset() is an error",
      messyAudit.findings.some((f) => f.rule === "no-reset" && f.severity === "error"));
check("findings carry file:line", messyAudit.findings.some((f) => /:\d+$/.test(f.where)));

const bare = project("bare", {
  "package.json": JSON.stringify({ dependencies: { react: "18" } }),
  "src/a.ts": `import somar from "@somar-labs/sdk";\nsomar.init({ apiKey: "x" });`,
});
check("a project with no capture() is reported",
      auditEvents(bare).findings.some((f) => f.rule === "no-events"));

const clean = project("clean", {
  "package.json": JSON.stringify({ dependencies: { react: "18" } }),
  "src/a.ts": `import somar from "@somar-labs/sdk";
somar.capture("signed_up");
somar.capture("checkout_completed");
somar.identify("u-1");
somar.reset();`,
});
check("a well-instrumented project reports nothing",
      auditEvents(clean).findings.length === 0,
      JSON.stringify(auditEvents(clean).findings.map((f) => f.rule)));

// ── MCP ──────────────────────────────────────────────────────────────────────
group("MCP install");

const cfgDir = join(root, "cfg");
mkdirSync(cfgDir, { recursive: true });
const cfg = join(cfgDir, "client.json");

writeFileSync(cfg, JSON.stringify({ mcpServers: { other: { url: "https://other" } }, theme: "dark" }));
const added = addToConfig(cfg, KEY);
const parsed = JSON.parse(readFileSync(cfg, "utf8"));
check("our server is added", parsed.mcpServers.Somar?.headers?.Authorization === `Bearer ${KEY}`);
check("other servers are preserved", parsed.mcpServers.other?.url === "https://other");
check("unrelated settings are preserved", parsed.theme === "dark");
check("adding twice updates rather than duplicating", addToConfig(cfg, KEY).updated === true);

const broken = join(cfgDir, "broken.json");
writeFileSync(broken, "{ this is not json");
const brokenResult = addToConfig(broken, KEY);
check("a corrupt config is refused, not clobbered", brokenResult.ok === false);
check("the corrupt file is left exactly as it was",
      readFileSync(broken, "utf8") === "{ this is not json");

check("remove takes it out", removeFromConfig(cfg).ok === true &&
      !JSON.parse(readFileSync(cfg, "utf8")).mcpServers.Somar);

// ── The command itself ───────────────────────────────────────────────────────
group("The real command");

// fileURLToPath, not .pathname — this repo lives under a path with a
// space in it, and .pathname would hand node "MY%20APPLICATION".
const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const run = (args, cwd) => {
  try {
    return execFileSync("node", [cliPath, ...args], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, SOMAR_KEY: "" },
    });
  } catch (e) { return (e.stdout ?? "") + (e.stderr ?? ""); }
};

check("--help prints the real invocation", run(["--help"], root).includes("npx @somar-labs/cli"));
check("an unknown command fails clearly", run(["nonsense"], root).includes("unknown command"));

const auditOut = run(["audit"], messy);
check("audit runs end to end and names the reserved event",
      auditOut.includes("$pageview") && auditOut.includes("reserved"));

const setupDir = project("setup-target", {
  "package.json": JSON.stringify({ dependencies: { react: "18.0.0" } }),
});
const setupOut = run(["setup", `--api-key=${KEY}`, "--no-install", "--no-mcp"], setupDir);
check("setup identifies the framework", setupOut.includes("React"));
check("setup writes the init file", existsSync(join(setupDir, initFileFor("react"))));
check("setup writes the key to .env, not to source",
      readFileSync(join(setupDir, ".env"), "utf8").includes(KEY) &&
      !readFileSync(join(setupDir, initFileFor("react")), "utf8").includes(KEY));
check("setup gitignores the env file",
      readFileSync(join(setupDir, ".gitignore"), "utf8").includes(".env"));

const rerun = run(["setup", `--api-key=${KEY}`, "--no-install", "--no-mcp"], setupDir);
check("a re-run is a no-op, not a second install",
      rerun.includes("left alone") || rerun.includes("already"));

const badKey = run(["setup", "--api-key=nope", "--no-install", "--no-mcp"], setupDir);
check("a malformed key is rejected before anything is written",
      badKey.includes("doesn't look like a project key"));

// ── The MCP credential must be a READ token ────────────────────────────────
// Installing the publishable ingest key here is what shipped before: the
// config looked installed and failed on every call, because the ingest key is
// write-only. Refusing it by name is the difference between a clear error and
// an afternoon of debugging.
{
  const pk = "somar_pk_" + "a".repeat(48);
  const out = run(["mcp", "add", "--token=" + pk], root);
  check("an ingest key is refused as an MCP credential",
        /write-only|Access tokens/i.test(out), out.slice(0, 160));

  const junk = run(["mcp", "add", "--token=hello"], root);
  check("a malformed access token is refused",
        /does not look like an access token/i.test(junk), junk.slice(0, 160));
}


// ── An empty `mcpServers: []` must not swallow the entry ───────────────────
// Claude Desktop ships the key as an ARRAY. Assigning a named property to an
// array works, then JSON.stringify drops it — so the CLI wrote the file back
// unchanged and said "connected". Found on a real machine, not in a test.
{
  const dir = mkdtempSync(join(tmpdir(), "somar-arr-"));
  const cfg = join(dir, "claude_desktop_config.json");
  writeFileSync(cfg, JSON.stringify({ mcpServers: [], preferences: { keep: "me" } }, null, 2));
  const r = addToConfig(cfg, "somar_sk_" + "a".repeat(64));
  const after = JSON.parse(readFileSync(cfg, "utf8"));
  check("an array mcpServers is converted, not silently dropped",
        r.ok === true && after.mcpServers?.Somar?.url !== undefined,
        JSON.stringify(after.mcpServers));
  check("unrelated keys survive the conversion", after.preferences?.keep === "me");

  // A NON-EMPTY array is a shape we do not understand; refusing beats
  // discarding whatever a user had there.
  const cfg2 = join(dir, "weird.json");
  writeFileSync(cfg2, JSON.stringify({ mcpServers: [{ something: 1 }] }));
  const r2 = addToConfig(cfg2, "somar_sk_" + "a".repeat(64));
  check("a non-empty array is refused rather than discarded", r2.ok === false, r2.reason);
}


// ── Claude Desktop needs a STDIO server, not a remote one ──────────────────
// It rejects {url, headers} outright: "The following entries ... are not valid
// MCP server configurations and were skipped: somar". Found by reading that
// message on a real machine, after the entry was finally being written at all.
{
  const dir = mkdtempSync(join(tmpdir(), "somar-shapes-"));
  const TOKEN = "somar_sk_" + "a".repeat(64);

  const desktop = join(dir, "claude_desktop_config.json");
  writeFileSync(desktop, "{}");
  addToConfig(desktop, TOKEN, { clientId: "claude-desktop" });
  const d = JSON.parse(readFileSync(desktop, "utf8")).mcpServers.Somar;
  check("Claude Desktop gets a stdio command, not a url",
        d.command === "npx" && d.url === undefined, JSON.stringify(d));
  check("the bridge is mcp-remote pointed at our server",
        d.args.includes("mcp-remote") && d.args.includes(MCP_URL));

  // The credential must not sit in the argument list, where `ps` shows it to
  // every other process on the machine.
  check("the token is in env, never in argv",
        d.env?.SOMAR_AUTH === `Bearer ${TOKEN}`
          && !d.args.some((a) => a.includes(TOKEN)),
        JSON.stringify(d.args));

  const code = join(dir, "claude.json");
  writeFileSync(code, "{}");
  addToConfig(code, TOKEN, { clientId: "claude-code" });
  const c = JSON.parse(readFileSync(code, "utf8")).mcpServers.Somar;
  check("Claude Code still gets the remote shape",
        c.url === MCP_URL && c.command === undefined, JSON.stringify(c));
}

// ── Local bridge launcher ───────────────────────────────────────────────────
// `bridge()` is a thin launcher over the real `somar-bridge` Go binary
// (somar-sandbox/cmd/bridge) — the security boundary lives there and is tested
// there. What belongs to THIS suite is the contract every command in this CLI
// keeps: never a stack trace at the user, and no network call before the
// arguments are known to be usable. Both paths below exit before any fetch.
{
  group("Local bridge — argument validation, before any network call");

  // A missing pairing code is the most common way this command is run wrong
  // (copy-pasted the wrong line from the terminal), so it has to fail with
  // words a human wrote, not an unhandled rejection.
  await (async () => {
    let threw = false;
    const savedExit = process.exitCode;
    process.exitCode = undefined;
    try {
      await bridge({ _: ["bridge"], flags: {} });
    } catch {
      threw = true;
    }
    check("no pairing code fails cleanly, not with a thrown error",
          !threw && process.exitCode === 1);
    process.exitCode = savedExit;
  })();

  // A pairing code with no control-plane URL must fail the same clean way —
  // and must NOT have attempted a fetch in between (there is no code path
  // between these two checks and a network call, but the ordering matters:
  // catching a missing pairing code before touching the network is what makes
  // "pasted a stray flag" fail in under a second instead of after a timeout).
  await (async () => {
    let threw = false;
    const savedExit = process.exitCode;
    process.exitCode = undefined;
    try {
      await bridge({ _: ["bridge"], flags: { "pairing-code": "ABC123" } });
    } catch {
      threw = true;
    }
    check("a pairing code with no control-url fails cleanly, not with a thrown error",
          !threw && process.exitCode === 1);
    process.exitCode = savedExit;
  })();
}

rmSync(root, { recursive: true, force: true });


console.log(failures === 0
  ? "\n✅ CLI VERIFIED — detection, codegen, audit and MCP all behave.\n"
  : `\n❌ ${failures} CLI check(s) failed.\n`);
process.exit(failures === 0 ? 0 : 1);
