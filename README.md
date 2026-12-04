<p align="center">
  <a href="https://wcagbench.com"><img src=".github/assets/banner.png" alt="WCAGBench: real-browser WCAG 2.2 AA checks" width="100%"></a>
</p>

<p align="center">
  <a href="https://wcagbench.com"><b>wcagbench.com</b></a> ·
  <a href="https://wcagbench.com/wcagbench">Benchmark</a> ·
  <a href="https://www.npmjs.com/package/@wcagbench/cli">npm</a> ·
  <a href="#use-it-with-your-coding-agent-mcp">MCP server</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@wcagbench/cli"><img src="https://img.shields.io/npm/v/@wcagbench/cli?label=%40wcagbench%2Fcli&color=0049c9" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@wcagbench/mcp"><img src="https://img.shields.io/npm/v/@wcagbench/mcp?label=%40wcagbench%2Fmcp&color=0049c9" alt="npm version"></a>
  <img src="https://img.shields.io/badge/WCAG-2.1%20%26%202.2%20AA-0049c9" alt="WCAG 2.1 and 2.2 AA">
</p>

# WCAGBench

WCAGBench checks a page for WCAG 2.1 and 2.2 Level AA problems the way a person would meet them. It opens the page in real Chromium, tabs through it, zooms it to 400%, resizes the text, opens dialogs and hovers tooltips. Static HTML checkers miss most of these problems.

This repo holds the parts you can run yourself:

| Package | What it does |
| --- | --- |
| [`@wcagbench/cli`](packages/cli) | Scan a URL from your terminal or CI |
| [`@wcagbench/engine`](packages/engine) | The browser engine behind every WCAGBench scan, for use in your own code |
| [`@wcagbench/mcp`](packages/mcp) | MCP server so Claude Code, Cursor or any MCP client can scan sites and pull an audit to fix from |

For whole-site crawls, scan history, client reports and audit exports, use [wcagbench.com](https://wcagbench.com). It's free to start.

## Quick start

```sh
npx @wcagbench/cli scan https://example.com
```

The first run needs a Chromium build for Playwright:

```sh
npx playwright install chromium
```

Sample output, from our deliberately broken [test suite page](https://wcagbench.com/wcagbench/suite):

```text
WCAGBench Full WCAG 2.1/2.2 AA Discovery (@wcagbench/engine): https://wcagbench.com/wcagbench/suite
Score: 0/100 | Passed checks: 45 | Issues: 84 (69 caught beyond static desktop axe)

[CRITICAL] [axe-desktop/desktop] button-name: Buttons must have discernible text
  Selector: #wb-unnamed-btn
[SERIOUS] [axe-desktop/desktop] target-size: All touch targets must be 24px large, or leave sufficient space
  Selector: #wb-tiny-target
[SERIOUS] [keyboard-focus/desktop] sim-focus-contrast-low: Keyboard focus ring contrast is below 3:1 (1.23:1)
  Selector: button#wb-low-focus-contrast
[MODERATE] [keyboard-focus/desktop] sim-focus-order-jump: Keyboard focus jumped sharply backwards up the page
...
```

### Options

| Flag | Effect |
| --- | --- |
| `--json` | Print the full report as JSON |
| `--fail-on <level>` | Exit with code 2 if any issue at `critical`, `serious`, `moderate` or `minor` (or above) is found |

## What it checks

Each scan runs these passes in a real browser:

- **Desktop and mobile rules.** Full axe-core WCAG 2.0, 2.1 and 2.2 A/AA rules at 1280×800 and again at 390×844, so contrast and layout problems that only show up on phones are caught.
- **Keyboard.** Real Tab presses to find keyboard traps (2.1.2), missing focus rings (2.4.7), focus jumping backwards (2.4.3), missing skip links (2.4.1), and focused controls hidden behind sticky headers (2.4.11).
- **Zoom and text.** 400% zoom reflow at 320px (1.4.10), 200% text resize (1.4.4), the WCAG text-spacing overrides (1.4.12), and touch targets under 24×24px (2.5.8).
- **Interaction.** Opens dialogs to check focus moves in and Escape closes them, checks hover-only tooltips for keyboard and Escape support (1.4.13), finds clickable `div`s that Tab can't reach (2.1.1), checks forms announce errors (3.3.1), and checks control borders meet 3:1 contrast (1.4.11).
- **Overlay widgets.** Flags accessiBe, UserWay, AudioEye, EqualWeb and similar overlays, and still audits the real page underneath.

On our 68-barrier test suite, WCAGBench finds 62. Lighthouse and the free axe extension find 14. [See the benchmark](https://wcagbench.com/wcagbench).

## Use it in CI

Fail a build when serious problems appear:

```yaml
# .github/workflows/accessibility.yml
name: Accessibility
on: [pull_request]
jobs:
  wcag:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npx playwright install --with-deps chromium
      - run: npx @wcagbench/cli scan https://staging.example.com --fail-on serious
```

## Use it with your coding agent (MCP)

Add the server to your MCP client:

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

| Tool | What it does |
| --- | --- |
| `scan_public_url` | Scan any public URL now |
| `crawl_site` | Crawl and scan a whole site you monitor |
| `get_site_issues` | Latest issues for a monitored site |
| `export_audit` | The full audit as a work order: every failing element by rule and severity, with selector, HTML, what's wrong and what the fix looks like |
| `list_monitored_sites`, `add_monitored_site` | Manage the sites on your account |

The usual loop: your agent calls `export_audit`, fixes the code from top to bottom, then calls `crawl_site` to check the fixes. Get an API key from your account at [wcagbench.com](https://wcagbench.com). The same export is available as Markdown, JSON or CSV from the site and the API.

## Use the engine in your own code

```ts
import { runWcagDiscovery } from "@wcagbench/engine";

const report = await runWcagDiscovery("https://example.com");
console.log(report.score, report.layerStats, report.issues);
```

## Build from source

```sh
pnpm install
pnpm build
node packages/cli/dist/index.js scan https://example.com
```

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Source-available under the [WCAGBench Source-Available Non-Commercial License](LICENSE). It's free for personal, educational, non-profit and non-commercial use. Using it in a paid product, a hosted service or paid client audits needs a [WCAGBench Agency plan](https://wcagbench.com/agencies) or a [commercial licence](https://wcagbench.com/terms#license).
