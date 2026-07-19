// Proposing the event plan.
//
// This is the part that makes `npx @somar-labs/cli` worth running rather than pasting a
// script tag: the first screen after install should have data shaped like the
// product, not an empty "no events yet".
//
// Two deliberate constraints:
//
//   · **Restraint is the feature.** We propose 10–15 events, not everything.
//     Every event costs the customer money forever, and a tracking plan nobody
//     curated becomes noise within a month. Capping is cost protection and we
//     say so out loud.
//   · **Local heuristics first, AI second.** Route and component names already
//     describe the product. We read those without sending anything anywhere,
//     and only ask the model to name and prioritise. A tool that uploads your
//     source by default is a tool people uninstall.

import { readdirSync, statSync, readFileSync } from "node:fs";
import { join, extname, basename } from "node:path";

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next", ".nuxt", ".svelte-kit",
  "coverage", "vendor", "Pods", ".venv", "venv", "__pycache__", ".turbo",
]);
const CODE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".vue", ".svelte", ".astro", ".swift"]);

/** Walk the project, bounded, collecting candidate source files. */
export function sourceFiles(dir, { limit = 400 } = {}) {
  const out = [];
  const walk = (d, depth) => {
    if (out.length >= limit || depth > 6) return;
    let entries = [];
    try { entries = readdirSync(d); } catch { return; }
    for (const name of entries) {
      if (out.length >= limit) return;
      if (name.startsWith(".") && name !== ".") continue;
      if (SKIP_DIRS.has(name)) continue;
      const full = join(d, name);
      let s;
      try { s = statSync(full); } catch { continue; }
      if (s.isDirectory()) walk(full, depth + 1);
      else if (CODE_EXT.has(extname(name))) out.push(full);
    }
  };
  walk(dir, 0);
  return out;
}

/**
 * The signals a product's own code gives away about what matters: route
 * names, page components, and the verbs already in the codebase.
 */
export function productSignals(dir) {
  const files = sourceFiles(dir);
  const routes = new Set();
  const actions = new Set();

  const ROUTE_HINTS = /(?:app|pages|routes|views|screens)\/([a-z0-9-_[\]]+)/i;
  // Handlers are where the product's verbs live: onCheckout, handleSignup…
  const ACTION_HINTS = /\b(?:on|handle)([A-Z][A-Za-z0-9]{2,20})\b/g;

  for (const file of files) {
    const rel = file.slice(dir.length + 1);
    const routeMatch = rel.match(ROUTE_HINTS);
    if (routeMatch) {
      const seg = routeMatch[1].replace(/\[|\]/g, "").toLowerCase();
      if (seg && !["index", "layout", "_app", "page"].includes(seg)) routes.add(seg);
    }
    const base = basename(file, extname(file)).toLowerCase();
    if (!["index", "layout", "app", "main", "page"].includes(base)) routes.add(base);

    let body = "";
    try { body = readFileSync(file, "utf8").slice(0, 40_000); } catch { continue; }
    for (const m of body.matchAll(ACTION_HINTS)) {
      const verb = m[1];
      if (verb.length > 2) actions.add(verb);
    }
  }
  return {
    routes: [...routes].slice(0, 40),
    actions: [...actions].slice(0, 40),
    fileCount: files.length,
  };
}

/** snake_case, the convention the docs recommend. */
function toEventName(raw) {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
}

/**
 * A starter plan derived purely from local signals — no network, no upload.
 * The AI step (when the customer opts in) refines this; without it the plan is
 * still usable, which matters because the offline path must not be a dead end.
 */
export function proposeEvents(signals, { max = 12 } = {}) {
  const events = [];
  const seen = new Set();
  const add = (name, why) => {
    const clean = toEventName(name);
    if (!clean || seen.has(clean) || events.length >= max) return;
    seen.add(clean);
    events.push({ name: clean, why });
  };

  // Verbs the product already names are the highest-signal events there are.
  for (const action of signals.actions) {
    add(`${action}_clicked`, `there is a handle${action}/on${action} in your code`);
  }
  // Then the routes that look like a funnel, in the order a funnel runs.
  const FUNNEL_ORDER = ["signup", "register", "onboarding", "checkout", "payment",
                        "subscribe", "upgrade", "invite", "share", "export"];
  for (const key of FUNNEL_ORDER) {
    const hit = signals.routes.find((r) => r.includes(key));
    if (hit) add(`${key}_completed`, `you have a ${hit} route`);
  }
  return events.slice(0, max);
}
