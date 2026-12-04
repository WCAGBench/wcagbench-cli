# Contributing

Thanks for helping make WCAGBench better.

## Reporting a problem

Open an issue with:

- the URL you scanned, or a small HTML page that shows the problem
- what WCAGBench reported, and what you expected
- your Node version and operating system

False positives and missed barriers are both useful reports.

## Pull requests

```sh
pnpm install
pnpm build
node packages/cli/dist/index.js scan https://wcagbench.com/wcagbench/suite
```

Keep each change focused on one thing, and say which WCAG success criterion it affects.

By sending a pull request you agree it's licensed under this repo's [LICENSE](LICENSE).

## Security

Please report security problems privately to hello@wcagbench.com instead of opening an issue.
