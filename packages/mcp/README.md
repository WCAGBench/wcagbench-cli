# @wcagbench/mcp

MCP server for [WCAGBench](https://wcagbench.com). It lets your coding agent run accessibility scans and pull an audit as a work order it can fix from.

```json
{
  "mcpServers": {
    "wcagbench": {
      "command": "npx",
      "args": ["-y", "@wcagbench/mcp"],
      "env": { "WCAGBENCH_API_KEY": "fa_..." }
    }
  }
}
```

Environment:

- `WCAGBENCH_API_KEY` (fa_...) from your WCAGBench account, for full element detail and exports
- `WCAGBENCH_AGENT_KEY` (wba_...) for public scans
- `WCAGBENCH_EMAIL` sets the email used for scans if the tool call doesn't pass one
- `WCAGBENCH_URL` changes the server (default https://wcagbench.com)

Tools include `scan_public_url`, `get_site_issues`, `crawl_site` and `export_audit`. `export_audit` returns every failing element grouped by rule and ordered by severity, with the selector, HTML, failure summary and the fix to make. Your agent works through it top to bottom, then rescans to check.

Licence: WCAGBench Source-Available Non-Commercial License. See LICENSE.
