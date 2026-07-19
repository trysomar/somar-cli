// Framework detection.
//
// The whole promise of `npx @somar-labs/cli` is that the user never answers a question
// they shouldn't have to. So detection has to be right far more often than it
// is convenient — a wrong guess writes init code into a file that never runs,
// and the customer's first experience of Somar is an empty dashboard.
//
// Rules:
//   · dependencies beat marker files (a file can be a leftover; a dependency
//     is a declaration)
//   · more specific beats more general (Next.js is React; Nuxt is Vue)
//   · when nothing matches we say so and ask, rather than guessing "react"

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Every framework we can install into, most specific first. */
export const FRAMEWORKS = [
  // ── JavaScript / TypeScript ───────────────────────────────────────────────
  { id: "nextjs",       label: "Next.js",       lang: "js", deps: ["next"],
    files: ["next.config.js", "next.config.mjs", "next.config.ts"] },
  { id: "remix",        label: "Remix",         lang: "js", deps: ["@remix-run/react"] },
  { id: "nuxt",         label: "Nuxt",          lang: "js", deps: ["nuxt"] },
  { id: "sveltekit",    label: "SvelteKit",     lang: "js", deps: ["@sveltejs/kit"] },
  { id: "astro",        label: "Astro",         lang: "js", deps: ["astro"] },
  { id: "angular",      label: "Angular",       lang: "js", deps: ["@angular/core"] },
  { id: "reactnative",  label: "React Native",  lang: "js", deps: ["react-native"] },
  { id: "vue",          label: "Vue",           lang: "js", deps: ["vue"] },
  { id: "svelte",       label: "Svelte",        lang: "js", deps: ["svelte"] },
  { id: "react",        label: "React",         lang: "js", deps: ["react"] },
  { id: "express",      label: "Express",       lang: "js", deps: ["express"], server: true },
  // ── Apple ─────────────────────────────────────────────────────────────────
  { id: "ios",          label: "iOS / macOS",   lang: "swift",
    files: ["Package.swift"], globs: [".xcodeproj", ".xcworkspace"] },
  // ── Other runtimes ────────────────────────────────────────────────────────
  { id: "flutter",      label: "Flutter",       lang: "dart",   files: ["pubspec.yaml"] },
  { id: "django",       label: "Django",        lang: "python", files: ["manage.py"], server: true },
  { id: "rails",        label: "Rails",         lang: "ruby",   files: ["Gemfile"],
    fileContains: { Gemfile: "rails" }, server: true },
  { id: "laravel",      label: "Laravel",       lang: "php",    files: ["artisan"], server: true },
  { id: "python",       label: "Python",        lang: "python",
    files: ["requirements.txt", "pyproject.toml"], server: true },
];

function readJSON(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

/** Every dependency a package.json declares, of any kind. */
export function dependenciesOf(pkg) {
  if (!pkg) return {};
  return {
    ...(pkg.dependencies ?? {}),
    ...(pkg.devDependencies ?? {}),
    ...(pkg.peerDependencies ?? {}),
  };
}

/**
 * What is this project? Returns `{ framework, lang, confidence, reason }`, or
 * `null` when nothing matches — the caller must ASK rather than assume.
 */
export function detectFramework(dir = process.cwd()) {
  const pkg = readJSON(join(dir, "package.json"));
  const deps = dependenciesOf(pkg);

  for (const fw of FRAMEWORKS) {
    // A declared dependency is the strongest signal.
    if (fw.deps?.some((d) => d in deps)) {
      return {
        framework: fw.id, label: fw.label, lang: fw.lang, server: !!fw.server,
        confidence: "high",
        reason: `${fw.deps.find((d) => d in deps)} is in package.json`,
      };
    }
  }

  for (const fw of FRAMEWORKS) {
    const hit = fw.files?.find((f) => existsSync(join(dir, f)));
    if (!hit) continue;
    // Some marker files need their contents checked — a Gemfile alone does
    // not mean Rails.
    if (fw.fileContains?.[hit]) {
      const body = (() => {
        try { return readFileSync(join(dir, hit), "utf8"); } catch { return ""; }
      })();
      if (!body.includes(fw.fileContains[hit])) continue;
    }
    return {
      framework: fw.id, label: fw.label, lang: fw.lang, server: !!fw.server,
      confidence: "medium", reason: `found ${hit}`,
    };
  }

  return null;
}

/** npm / yarn / pnpm / bun, from the lockfile that is actually present. */
export function detectPackageManager(dir = process.cwd()) {
  if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(dir, "yarn.lock"))) return "yarn";
  if (existsSync(join(dir, "bun.lockb"))) return "bun";
  return "npm";
}

export function installCommand(manager, pkg) {
  switch (manager) {
    case "pnpm": return `pnpm add ${pkg}`;
    case "yarn": return `yarn add ${pkg}`;
    case "bun":  return `bun add ${pkg}`;
    default:     return `npm install ${pkg}`;
  }
}

/** Is this project already instrumented? Re-running must never double-install. */
export function alreadyInstalled(dir = process.cwd()) {
  const deps = dependenciesOf(readJSON(join(dir, "package.json")));
  return "@somar-labs/sdk" in deps;
}
