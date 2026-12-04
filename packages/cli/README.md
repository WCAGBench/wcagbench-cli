# @wcagbench/cli

Scan any page for WCAG 2.1 and 2.2 Level AA problems from your terminal or CI, using the same browser engine as [WCAGBench](https://wcagbench.com).

```sh
npx @wcagbench/cli scan https://example.com
```

Options:

- `--json` prints the full result as JSON
- `--fail-on critical|serious|moderate|minor` exits with code 1 when any issue at that severity or above is found, for CI

The first run downloads Chromium through Playwright (`npx playwright install chromium`).

For a full site crawl, saved history and an exportable fix list your agent can work through, use [wcagbench.com](https://wcagbench.com).

Licence: WCAGBench Source-Available Non-Commercial License. See LICENSE.
