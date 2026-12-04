#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BASE_URL = (process.env.WCAGBENCH_URL || process.env.FIXA11Y_URL || "https://wcagbench.com").replace(/\/+$/, "");
const API_KEY = process.env.WCAGBENCH_API_KEY || process.env.FIXA11Y_API_KEY || "";
const AGENT_KEY = process.env.WCAGBENCH_AGENT_KEY || "";
const DEFAULT_EMAIL = process.env.WCAGBENCH_EMAIL || "";

async function apiFetch(path: string, init: RequestInit = {}) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init.headers as Record<string, string>),
  };
  if (API_KEY) {
    headers.Authorization = `Bearer ${API_KEY}`;
  }
  if (AGENT_KEY) {
    headers["X-WCAGBench-Agent-Key"] = AGENT_KEY;
  }
  const res = await fetch(`${BASE_URL}${path}`, { ...init, headers });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`WCAGBench API (${res.status}): ${text.slice(0, 300)}`);
  }
  return JSON.parse(text);
}

const server = new McpServer({
  name: "wcagbench",
  version: "2.0.0",
});

server.tool(
  "scan_public_url",
  "Run an immediate WCAG 2.2 AA accessibility scan on any public URL. Requires the user's email (or WCAGBENCH_EMAIL env var). Element-level detail (selectors, HTML, screenshots) is returned when WCAGBENCH_API_KEY (fa_...) or WCAGBENCH_AGENT_KEY (wba_...) is set; without a key the result is the score, severity counts and failing rule names plus a link to unlock the rest.",
  {
    url: z.string().url(),
    email: z.string().email().optional(),
    stack: z.enum(["auto", "html", "react", "shopify", "wordpress"]).optional(),
  },
  async ({ url, email, stack }) => {
    const resolvedEmail = email || DEFAULT_EMAIL;
    if (!resolvedEmail) {
      throw new Error(
        "Pass the user's email parameter (or set WCAGBENCH_EMAIL) so WCAGBench can deliver scan results."
      );
    }
    const data = await apiFetch("/api/public/scan", {
      method: "POST",
      body: JSON.stringify({
        url,
        email: resolvedEmail,
        stack: stack || "auto",
        source: "agent-api",
      }),
    });
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "list_monitored_sites",
  "List monitored websites and latest WCAG scores in the authenticated WCAGBench workspace.",
  {},
  async () => {
    const data = await apiFetch("/api/v1/sites");
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "add_monitored_site",
  "Add a website to continuous WCAG monitoring.",
  {
    name: z.string().min(1),
    url: z.string().url(),
    stack: z.enum(["auto", "html", "react", "shopify", "wordpress"]).optional(),
    maxPages: z.number().int().min(1).max(50).optional(),
  },
  async (params) => {
    const data = await apiFetch("/api/v1/sites", {
      method: "POST",
      body: JSON.stringify(params),
    });
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "crawl_site",
  "Queue an asynchronous multi-page Playwright + axe-core WCAG crawl with regression diffing for a monitored site.",
  {
    siteId: z.string().min(1),
  },
  async ({ siteId }) => {
    const data = await apiFetch(`/api/v1/sites/${encodeURIComponent(siteId)}/scan`, {
      method: "POST",
      body: JSON.stringify({ async: true }),
    });
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "get_site_issues",
  "Fetch latest scan history and WCAG violations for a monitored site.",
  {
    siteId: z.string().min(1),
  },
  async ({ siteId }) => {
    const data = await apiFetch(`/api/v1/sites/${encodeURIComponent(siteId)}`);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }
);

server.tool(
  "export_audit",
  "Export a completed scan as an agent-ready work order: every failing element grouped by rule and ordered by severity, with WCAG criterion, page URL, viewport, selector, HTML snippet, failure summary, what a correct fix looks like and a checkbox. Work through the Markdown top to bottom, fix the source, then rescan (crawl_site) to verify. Get the scanId from get_site_issues (latestScan.id) or scan_public_url (scan.id). Needs WCAGBENCH_API_KEY (or WCAGBENCH_AGENT_KEY for public scans).",
  {
    scanId: z.string().min(1),
    format: z.enum(["md", "json", "csv"]).optional(),
  },
  async ({ scanId, format }) => {
    const headers: Record<string, string> = {};
    if (API_KEY) headers.Authorization = `Bearer ${API_KEY}`;
    if (AGENT_KEY) headers["X-WCAGBench-Agent-Key"] = AGENT_KEY;
    const res = await fetch(
      `${BASE_URL}/api/v1/scans/${encodeURIComponent(scanId)}/export?format=${format || "md"}`,
      { headers }
    );
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`WCAGBench API (${res.status}): ${text.slice(0, 300)}`);
    }
    return { content: [{ type: "text", text }] };
  }
);

async function run() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

run().catch((err) => {
  console.error("WCAGBench MCP failed:", err);
  process.exit(1);
});
