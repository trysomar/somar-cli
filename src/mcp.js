// `somar mcp add` — install the Somar MCP server into whichever AI client the
// developer actually uses.
//
// Installed DURING setup, not sold separately: the agent that just wrote the
// instrumentation should be able to query the data it produced, in the same
// session. That is the whole point.
//
// The key goes in the client's own config, which lives outside the repo — so
// it is never at risk of being committed.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const MCP_URL =
  "https://dkdrkjndprldmthdkxxk.supabase.co/functions/v1/somar-mcp";

/** Where each supported client keeps its MCP config. */
export function clientTargets(home = homedir()) {
  return [
    { id: "claude-code",    label: "Claude Code",    path: join(home, ".claude.json") },
    { id: "claude-desktop", label: "Claude Desktop",
      path: join(home, "Library/Application Support/Claude/claude_desktop_config.json") },
    { id: "cursor",         label: "Cursor",         path: join(home, ".cursor/mcp.json") },
    { id: "windsurf",       label: "Windsurf",
      path: join(home, ".codeium/windsurf/mcp_config.json") },
    { id: "vscode",         label: "VS Code",        path: join(home, ".vscode/mcp.json") },
  ];
}

/** Which of them are actually present on this machine. */
export function installedClients(home = homedir()) {
  return clientTargets(home).filter((c) => existsSync(c.path) || existsSync(dirname(c.path)));
}

/** A read token, NOT the publishable ingest key. */
export const ACCESS_TOKEN_RE = /^somar_sk_[0-9a-f]{64}$/;

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Clients disagree about what an MCP server IS.
 *
 * Claude Code, Cursor, Windsurf and VS Code accept a REMOTE server: a url and
 * headers, spoken over HTTP. Claude Desktop accepts only a STDIO server — a
 * command it launches — and skips anything else with
 *
 *   "The following entries ... are not valid MCP server configurations"
 *
 * which is precisely what it said. So Desktop gets the same server through
 * `mcp-remote`, a small stdio-to-HTTP bridge run via npx.
 *
 * The token goes in `env`, not in the argument list. mcp-remote's --header
 * parsing splits on spaces, so "Authorization: Bearer sk_..." arrives mangled;
 * passing "Authorization:${TOKEN}" and putting "Bearer sk_..." in the
 * environment is the documented way around it. It also keeps the credential
 * out of the process argument list, where `ps` would show it to any other
 * program on the machine.
 */
export function serverEntry(accessToken, clientId = "remote") {
  if (clientId === "claude-desktop") {
    return {
      command: "npx",
      args: ["-y", "mcp-remote", MCP_URL, "--header", "Authorization:${SOMAR_AUTH}"],
      env: { SOMAR_AUTH: `Bearer ${accessToken}` },
    };
  }
  return {
    url: MCP_URL,
    headers: { Authorization: `Bearer ${accessToken}` },
  };
}

/**
 * Merge our server into an existing config without disturbing anything else.
 * Returns what happened — a config we could not parse is reported, never
 * overwritten, because clobbering someone's MCP setup is unforgivable.
 */
export function addToConfig(path, apiKey, { name = "Somar", clientId = "remote" } = {}) {
  let config = {};
  if (existsSync(path)) {
    const raw = readFileSync(path, "utf8");
    if (raw.trim()) {
      try {
        config = JSON.parse(raw);
      } catch {
        return { ok: false, reason: "existing config is not valid JSON — left untouched" };
      }
    }
  }
  // Claude Desktop ships `"mcpServers": []` — an ARRAY, not an object. Setting
  // a named property on an array works in JS and is then silently dropped by
  // JSON.stringify, so the old `?? {}` wrote the file back unchanged and
  // reported success. The entry never existed and nothing said so.
  if (!isPlainObject(config.mcpServers)) {
    // An array with entries would be a shape we do not understand; refuse
    // rather than discard whatever is in it.
    if (Array.isArray(config.mcpServers) && config.mcpServers.length > 0) {
      return { ok: false, reason: "mcpServers is a non-empty array, which we don't recognise — left untouched" };
    }
    config.mcpServers = {};
  }
  const existed = name in config.mcpServers;
  config.mcpServers[name] = serverEntry(apiKey, clientId);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(config, null, 2) + "\n");
  return { ok: true, updated: existed };
}

export function removeFromConfig(path, { name = "Somar" } = {}) {
  if (!existsSync(path)) return { ok: false, reason: "no config" };
  let config;
  try { config = JSON.parse(readFileSync(path, "utf8") || "{}"); }
  catch { return { ok: false, reason: "existing config is not valid JSON — left untouched" }; }
  if (!config.mcpServers?.[name]) return { ok: false, reason: "not installed" };
  delete config.mcpServers[name];
  writeFileSync(path, JSON.stringify(config, null, 2) + "\n");
  return { ok: true };
}
