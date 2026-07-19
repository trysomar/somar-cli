// `somar audit` — the reason this is a tool and not a one-shot installer.
//
// Install is a moment; instrumentation rots. Event names drift, identify()
// gets forgotten on a new login path, someone captures a $-prefixed name that
// the SDK silently refuses. The audit reads the code that exists and reports
// what is actually wrong, with file:line, so it can be fixed.

import { readFileSync } from "node:fs";
import { sourceFiles } from "./events.js";

/** Every capture()/identify()/group() call the codebase makes. */
export function scanCalls(dir) {
  const files = sourceFiles(dir, { limit: 800 });
  const calls = [];
  // Two shapes, because reset()/flush() take NO arguments — matching only
  // calls with a quoted first argument made them invisible, which then fired
  // the "no reset" rule on code that resets correctly.
  const NAMED = /\b(?:somar\s*\.\s*)?(capture|track|identify|group|setPersonProperties)\s*\(\s*(["'`])([^"'`]*)\2/gi;
  const BARE  = /\b(?:somar|Somar)\s*\.\s*(reset|flush)\s*\(/g;

  for (const file of files) {
    let body = "";
    try { body = readFileSync(file, "utf8"); } catch { continue; }
    if (!/somar/i.test(body)) continue;          // cheap pre-filter
    const lines = body.split("\n");
    lines.forEach((line, i) => {
      for (const m of line.matchAll(NAMED)) {
        calls.push({ file: file.slice(dir.length + 1), line: i + 1,
                     method: m[1].toLowerCase(), name: m[3] });
      }
      for (const m of line.matchAll(BARE)) {
        calls.push({ file: file.slice(dir.length + 1), line: i + 1,
                     method: m[1].toLowerCase(), name: "" });
      }
    });
  }
  return calls;
}

/**
 * Findings, ordered by how much they cost the customer. Each is something we
 * can prove from the code — no "consider adding" advice.
 */
export function auditEvents(dir) {
  const calls = scanCalls(dir);
  const findings = [];
  const captures = calls.filter((c) => c.method === "capture" || c.method === "track");

  // 1. Reserved names are silently refused by the SDK — the developer will
  //    never see these events and has no way to know why.
  for (const c of captures.filter((c) => c.name.startsWith("$"))) {
    findings.push({
      severity: "error",
      rule: "reserved-name",
      where: `${c.file}:${c.line}`,
      message: `capture(${JSON.stringify(c.name)}) is refused — the $ prefix is reserved for Somar. This event is never sent.`,
    });
  }

  // 2. Inconsistent naming makes two events out of one behaviour, which
  //    quietly halves every count built on it.
  const styles = { snake: 0, camel: 0, spaced: 0 };
  for (const c of captures) {
    if (/\s/.test(c.name)) styles.spaced++;
    else if (/[A-Z]/.test(c.name)) styles.camel++;
    else if (c.name.includes("_")) styles.snake++;
  }
  const used = Object.entries(styles).filter(([, n]) => n > 0);
  if (used.length > 1) {
    findings.push({
      severity: "warn",
      rule: "mixed-naming",
      where: `${captures.length} capture calls`,
      message: `Event names mix ${used.map(([s, n]) => `${s} (${n})`).join(" and ")}. Names are case- and separator-sensitive, so "signed_up" and "Signed Up" are two different events.`,
    });
  }

  // 3. No identify() means every number is per-device: the same human on a
  //    laptop and a phone counts twice, forever.
  if (!calls.some((c) => c.method === "identify")) {
    findings.push({
      severity: "warn",
      rule: "no-identify",
      where: "project",
      message: "Nothing calls identify(). Until it does, one person on two devices counts as two users in every metric.",
    });
  }

  // 4. identify() without reset() leaks one account's activity into the next
  //    on shared devices.
  if (calls.some((c) => c.method === "identify") && !calls.some((c) => c.method === "reset")) {
    findings.push({
      severity: "error",
      rule: "no-reset",
      where: "project",
      message: "identify() is called but reset() never is. Call reset() on logout, or the next person to sign in on that device inherits the last one's identity.",
    });
  }

  // 5. Nothing captured at all.
  if (captures.length === 0) {
    findings.push({
      severity: "error",
      rule: "no-events",
      where: "project",
      message: "No capture() calls found. Somar will show sessions and pageviews but nothing about what people actually do.",
    });
  }

  // 6. Volume: the cost warning, stated as a number rather than a vibe.
  const distinct = new Set(captures.map((c) => c.name));
  if (distinct.size > 40) {
    findings.push({
      severity: "warn",
      rule: "too-many-events",
      where: `${distinct.size} distinct events`,
      message: `${distinct.size} distinct event names. Every one costs money forever and dilutes the dashboards — most products need 10–20.`,
    });
  }

  return { calls, captures, distinct: [...distinct].sort(), findings };
}
