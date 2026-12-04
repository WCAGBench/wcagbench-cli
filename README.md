# WCAGBench CLI, engine and MCP server

The open parts of [WCAGBench](https://wcagbench.com): the browser engine that runs the checks, a command-line scanner and an MCP server for coding agents.

| Package | What it does |
| --- | --- |
| [`@wcagbench/cli`](packages/cli) | `npx @wcagbench/cli scan <url>`, with `--json` and `--fail-on` for CI |
| [`@wcagbench/engine`](packages/engine) | Runs WCAG 2.1 and 2.2 AA checks in real Chromium, including keyboard, zoom, reflow, text spacing and target size |
| [`@wcagbench/mcp`](packages/mcp) | Scan sites and export audits from Claude Code, Cursor or any MCP client |

Build: `pnpm install && pnpm build`

Licence: WCAGBench Source-Available Non-Commercial License v1.0. See LICENSE.
