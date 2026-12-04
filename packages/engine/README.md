# @wcagbench/engine

Source-available WCAG 2.1 and 2.2 Level AA browser discovery engine powering [WCAGBench](https://wcagbench.com).

Static DOM linters miss real barriers that only appear when someone resizes a page, zooms to 400%, changes text spacing, tabs through controls behind sticky headers, hovers a mouse-only tooltip, clicks a non-semantic `<div>`, opens a modal, or submits a form. `@wcagbench/engine` drives real headless Chromium through comprehensive behavioral and visual-geometry WCAG 2.2 AA checks.

## What it checks (20 WCAGBench v2.0 categories)

1. **Desktop DOM, ARIA, and text contrast (1280x800):** Full WCAG 2.0, 2.1, and 2.2 A/AA rule execution via `axe-core`.
2. **Mobile viewport (390x844):** Catches responsive breakpoint contrast and layout regressions hidden at desktop widths.
3. **Keyboard navigation & live focus simulation:** Real `Tab` keystrokes detecting keyboard traps (`2.1.2`), invisible focus rings (`2.4.7`), document-relative backwards focus-order jumps (`2.4.3`), missing skip links (`2.4.1`), and **WCAG 2.2 Focus Not Obscured (`2.4.11`)** where fixed/sticky bars cover focused controls.
4. **400% zoom reflow (`320px`), 200% text resize (`1.4.4`), WCAG 1.4.12 Text Spacing & 24x24px Target Size (`2.5.8`):** Tests horizontal scroll overflow at `320px`, injects W3C's WCAG 1.4.12 text-spacing overrides to catch clipped text, scales root typography to 200% to catch fixed-height truncation, and measures interactive touch targets under `24x24px`.
5. **Interactive modals, hover tooltips, clickable divs & forms:** Opens dialogs to test focus movement (`2.4.3`) and `Escape` dismissal (`2.1.1`), tests hover-only popups for keyboard focus & `Escape` (`1.4.13`), flags mouse-only `<div style="cursor:pointer">` controls unreachable by Tab (`2.1.1`), checks `novalidate` forms for error announcement hooks (`3.3.1`), and checks **UI component border contrast < 3:1 (`1.4.11`)**.
6. **Overlay widget detector:** Flags injected accessibility overlay widgets (accessiBe, UserWay, AudioEye, EqualWeb, etc.) while still auditing the real underlying DOM.

## Usage

```ts
import { runWcagDiscovery } from "@wcagbench/engine";

const report = await runWcagDiscovery("https://wcagbench.com/wcagbench/suite");
console.log(report.score, report.layerStats, report.issues);
```

Or run straight from the command line using `@wcagbench/cli`:

```bash
npx @wcagbench/cli scan https://wcagbench.com/wcagbench/suite
```

## License (Dual Licensed)

**Free for personal, educational, academic, and non-commercial use.**

Commercializing, reselling, white-labeling, embedding inside a paid product/SaaS, delivering paid client agency audits, or training commercial AI models on the code or outputs requires a paid **WCAGBench Commercial License** or active **WCAGBench Agency Plan**. See [LICENSE](./LICENSE) and [wcagbench.com/terms#license](https://wcagbench.com/terms#license).
