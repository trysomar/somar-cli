// Code generation: where the init call goes, and what it looks like.
//
// Two rules, both learned from other people's install tools going wrong:
//
//   1. NEVER put the key in source. It goes in the env file, and the env file
//      goes in .gitignore. A public key is still a key the customer did not
//      choose to commit.
//   2. NEVER write into a file twice. Re-running `npx @somar-labs/cli` on an already-
//      instrumented project must be a no-op, not a second init that
//      double-counts every event.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** The env var each framework exposes to client code. */
export const ENV_VAR = {
  nextjs: "NEXT_PUBLIC_SOMAR_KEY",
  nuxt: "NUXT_PUBLIC_SOMAR_KEY",
  sveltekit: "PUBLIC_SOMAR_KEY",
  astro: "PUBLIC_SOMAR_KEY",
  vue: "VITE_SOMAR_KEY",
  svelte: "VITE_SOMAR_KEY",
  react: "VITE_SOMAR_KEY",
  remix: "SOMAR_KEY",
  angular: "SOMAR_KEY",
  reactnative: "EXPO_PUBLIC_SOMAR_KEY",
  express: "SOMAR_KEY",
  default: "SOMAR_KEY",
};

export function envVarFor(framework) {
  return ENV_VAR[framework] ?? ENV_VAR.default;
}

/** Which env file the framework reads. */
export function envFileFor(framework) {
  switch (framework) {
    case "nextjs": return ".env.local";
    case "reactnative": return ".env";
    default: return ".env";
  }
}

/**
 * The init snippet. `events` are the product-specific captures we propose —
 * they are written as commented examples next to the init so the developer
 * sees exactly what to call and where, rather than a bare `init()` and a
 * dashboard that stays empty.
 */
export function initSnippet(framework, { envVar, events = [] } = {}) {
  const key = envVar ?? envVarFor(framework);
  const examples = events.length
    ? "\n" + events.slice(0, 4).map((e) =>
        `// somar.capture(${JSON.stringify(e.name)}${e.props ? `, ${JSON.stringify(e.props)}` : ""});`
      ).join("\n")
    : "";

  switch (framework) {
    case "nextjs":
      return `"use client";

import { useEffect } from "react";
import somar from "@somar-labs/sdk";

/** Mounted once from the root layout. */
export function SomarProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    somar.init({ apiKey: process.env.${key}! });
  }, []);
  return <>{children}</>;
}
${examples}`;

    case "react":
    case "vue":
    case "svelte":
    case "sveltekit":
    case "astro":
      return `import somar from "@somar-labs/sdk";

somar.init({ apiKey: import.meta.env.${key} });
${examples}`;

    case "reactnative":
      return `import somar from "@somar-labs/sdk";

somar.init({ apiKey: process.env.${key} });
${examples}`;

    case "remix":
    case "angular":
    case "express":
      return `import somar from "@somar-labs/sdk";

somar.init({ apiKey: process.env.${key} });
${examples}`;

    case "ios":
      return `import SomarSDK

// Call once, as early as app launch.
Somar.initialize(apiKey: ProcessInfo.processInfo.environment["SOMAR_KEY"] ?? "")
${events.slice(0, 4).map((e) => `// Somar.capture(${JSON.stringify(e.name)})`).join("\n")}`;

    default:
      return `// Somar: initialise once at startup with your ${key}.`;
  }
}

/** Where the snippet should live for each framework. */
export function initFileFor(framework) {
  switch (framework) {
    case "nextjs": return "components/somar-provider.tsx";
    case "react": return "src/somar.ts";
    case "vue": return "src/somar.ts";
    case "svelte":
    case "sveltekit": return "src/lib/somar.ts";
    case "astro": return "src/somar.ts";
    case "reactnative": return "somar.ts";
    case "remix": return "app/somar.ts";
    case "angular": return "src/somar.ts";
    case "express": return "somar.js";
    case "ios": return "SomarSetup.swift";
    default: return "somar.js";
  }
}

/**
 * Write a file only if it does not exist. Returns what happened, so the CLI
 * can tell the truth about a re-run instead of claiming it wrote something.
 */
export function writeIfAbsent(path, contents) {
  if (existsSync(path)) return { written: false, reason: "already exists" };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents.endsWith("\n") ? contents : contents + "\n");
  return { written: true };
}

/**
 * Add `KEY=value` to an env file, creating it if needed. Never duplicates a
 * key, and never overwrites one that is already set — a customer who pasted a
 * real key by hand must not have it silently replaced.
 */
export function upsertEnv(path, key, value) {
  let body = "";
  if (existsSync(path)) body = readFileSync(path, "utf8");
  const pattern = new RegExp(`^${key}=`, "m");
  if (pattern.test(body)) return { written: false, reason: "already set" };
  const prefix = body.length && !body.endsWith("\n") ? "\n" : "";
  writeFileSync(path, `${body}${prefix}${key}=${value}\n`);
  return { written: true };
}

/** Make sure the env file is ignored. A key in git is the failure we prevent. */
export function ensureGitignored(dir, envFile) {
  const path = join(dir, ".gitignore");
  let body = existsSync(path) ? readFileSync(path, "utf8") : "";
  // Already covered by an exact line or a glob like `.env*`.
  const lines = body.split("\n").map((l) => l.trim());
  if (lines.includes(envFile) || lines.includes(".env*") || lines.includes("*.local")) {
    return { written: false, reason: "already ignored" };
  }
  const prefix = body.length && !body.endsWith("\n") ? "\n" : "";
  writeFileSync(path, `${body}${prefix}${envFile}\n`);
  return { written: true };
}
