import crypto from "crypto";
import axeCore from "axe-core";
import { chromium, type Page } from "playwright";
import { runAdvancedDisabilityChecks } from "./advanced.js";

export type DiscoveryLayer =
  | "axe-desktop"
  | "axe-mobile"
  | "keyboard-focus"
  | "reflow-touch"
  | "flow-simulation";

export type IssueImpact = "critical" | "serious" | "moderate" | "minor";

export interface DiscoveryIssue {
  pageUrl: string;
  ruleId: string;
  sourceLayer: DiscoveryLayer;
  viewport: "desktop" | "mobile" | "zoom-320";
  impact: IssueImpact;
  wcagTags: string[];
  help: string;
  description: string;
  helpUrl: string;
  selector: string;
  htmlSnippet: string;
  failureSummary: string;
  fingerprint: string;
}

export interface DiscoveryLayerStats {
  axeDesktop: number;
  axeMobile: number;
  keyboardFocus: number;
  reflowTouch: number;
  flowSimulation: number;
  beyondBasicAxe: number;
}

export interface DiscoveryReport {
  targetUrl: string;
  score: number;
  passesCount: number;
  criticalCount: number;
  seriousCount: number;
  moderateCount: number;
  minorCount: number;
  detectedOverlay: string | null;
  layerStats: DiscoveryLayerStats;
  issues: DiscoveryIssue[];
}

export interface DiscoveryOptions {
  timeoutMs?: number;
  extraHttpHeaders?: Record<string, string>;
}

interface AxeNode {
  target: string[];
  html: string;
  failureSummary?: string;
}

interface AxeViolation {
  id: string;
  impact?: string;
  tags: string[];
  help: string;
  description: string;
  helpUrl: string;
  nodes: AxeNode[];
}

interface AxeRunResult {
  violations: AxeViolation[];
  passes: unknown[];
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function normalizeImpact(raw?: string): IssueImpact {
  if (raw === "critical" || raw === "serious" || raw === "moderate" || raw === "minor") {
    return raw;
  }
  return "moderate";
}

export function calculateWcagScore(counts: {
  critical: number;
  serious: number;
  moderate: number;
  minor: number;
}): number {
  const penalty =
    counts.critical * 12 +
    counts.serious * 6 +
    counts.moderate * 2.5 +
    counts.minor * 1;
  if (penalty <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round(100 * Math.exp(-penalty / 72))));
}

const OVERLAY_SIGNATURES: { name: string; pattern: RegExp }[] = [
  { name: "accessiBe", pattern: /acsbapp\.com|acsb-trigger|acsb-widget/i },
  { name: "UserWay", pattern: /cdn\.userway\.org|userway_account/i },
  { name: "AudioEye", pattern: /wsmcdn\.audioeye\.com|audioeye-widget/i },
  { name: "EqualWeb", pattern: /cdn\.equalweb\.com|interdeal\.co\.il/i },
  { name: "OneTap / Allyable", pattern: /allyable\.com|a11ywidget/i },
];

async function detectOverlayWidget(page: Page): Promise<string | null> {
  const html = await page.content();
  for (const sig of OVERLAY_SIGNATURES) {
    if (sig.pattern.test(html)) return sig.name;
  }
  return null;
}

async function runAxeOnPage(page: Page): Promise<AxeRunResult> {
  await page.addScriptTag({ content: axeCore.source });
  return (await page.evaluate(async () => {
    const win = window as unknown as {
      axe: {
        run: (doc: Document, options: Record<string, unknown>) => Promise<AxeRunResult>;
      };
    };
    return await win.axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"],
      },
    });
  })) as AxeRunResult;
}

async function runKeyboardAndFocusSim(page: Page, pageUrl: string): Promise<DiscoveryIssue[]> {
  const found: DiscoveryIssue[] = [];
  const seenInvisible = new Set<string>();
  const tabSequence: { selector: string; top: number; left: number; inFooter: boolean }[] = [];

  const hasNav = await page.evaluate(() => {
    const win = window as unknown as {
      __wcagbenchPrevFocus?: Element | null;
      __wcagbenchFirstFocus?: Element | null;
    };
    win.__wcagbenchPrevFocus = null;
    win.__wcagbenchFirstFocus = null;
    return Boolean(document.querySelector("nav, header"));
  });

  let foundSkipLink = false;
  let stuckStreak = 0;
  let trappedSelector = "";
  let backwardsJumpReported = false;
  let obscuredReported = false;
  let lowFocusContrastReported = false;

  for (let i = 0; i < 34; i++) {
    await page.keyboard.press("Tab");
    const active = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body || el === document.documentElement) return null;

      const win = window as unknown as {
        __wcagbenchPrevFocus?: Element | null;
        __wcagbenchFirstFocus?: Element | null;
      };
      const sameElementAsPrev = win.__wcagbenchPrevFocus === el;
      if (!win.__wcagbenchFirstFocus) {
        win.__wcagbenchFirstFocus = el;
      }
      const wrappedToFirst = !sameElementAsPrev && win.__wcagbenchFirstFocus === el;
      win.__wcagbenchPrevFocus = el;

      const tag = el.tagName.toLowerCase();
      const idPart = el.id ? `#${el.id}` : "";
      const cls =
        typeof el.className === "string" && el.className.trim()
          ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
          : "";
      const selector = `${tag}${idPart || cls}`;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);

      const outlineVisible =
        style.outlineStyle !== "none" && parseFloat(style.outlineWidth || "0") >= 1;
      const boxShadowVisible = Boolean(style.boxShadow && style.boxShadow !== "none");
      const text = (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 60);

      let outlineContrast: number | null = null;
      if (outlineVisible && !boxShadowVisible) {
        const rgbaRe = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/i;
        const om = style.outlineColor.match(rgbaRe);
        if (om && (om[4] === undefined ? 1 : Number(om[4])) > 0.8) {
          let bgR = 255;
          let bgG = 255;
          let bgB = 255;
          let cur: Element | null = el.parentElement;
          while (cur) {
            const bm = window.getComputedStyle(cur).backgroundColor.match(rgbaRe);
            if (bm && (bm[4] === undefined ? 1 : Number(bm[4])) > 0.85) {
              bgR = Number(bm[1]);
              bgG = Number(bm[2]);
              bgB = Number(bm[3]);
              break;
            }
            cur = cur.parentElement;
          }
          const lums = [
            [Number(om[1]), Number(om[2]), Number(om[3])],
            [bgR, bgG, bgB],
          ].map(([r, g, b]) => {
            const sr = r / 255;
            const sg = g / 255;
            const sb = b / 255;
            return (
              0.2126 * (sr <= 0.03928 ? sr / 12.92 : Math.pow((sr + 0.055) / 1.055, 2.4)) +
              0.7152 * (sg <= 0.03928 ? sg / 12.92 : Math.pow((sg + 0.055) / 1.055, 2.4)) +
              0.0722 * (sb <= 0.03928 ? sb / 12.92 : Math.pow((sb + 0.055) / 1.055, 2.4))
            );
          });
          outlineContrast = Number(
            ((Math.max(lums[0], lums[1]) + 0.05) / (Math.min(lums[0], lums[1]) + 0.05)).toFixed(2)
          );
        }
      }

      let obscuredBy: string | null = null;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      if (
        rect.width >= 10 &&
        rect.height >= 10 &&
        cx >= 0 &&
        cx <= window.innerWidth &&
        cy >= 0 &&
        cy <= window.innerHeight
      ) {
        const topHit = document.elementFromPoint(cx, cy) as HTMLElement | null;
        if (topHit && !el.contains(topHit) && !topHit.contains(el)) {
          let cur: HTMLElement | null = topHit;
          while (cur && cur !== document.body) {
            const pos = window.getComputedStyle(cur).position;
            if (pos === "fixed" || pos === "sticky") {
              obscuredBy = cur.id ? `#${cur.id}` : cur.tagName.toLowerCase();
              break;
            }
            cur = cur.parentElement;
          }
        }
      }

      let hasCssReorder = Boolean(style.order && style.order !== "0");
      if (!hasCssReorder) {
        let cur: HTMLElement | null = el.parentElement;
        for (let d = 0; d < 4 && cur; d++) {
          const cs = window.getComputedStyle(cur);
          if (
            (cs.order && cs.order !== "0") ||
            cs.flexDirection === "column-reverse" ||
            cs.flexDirection === "row-reverse"
          ) {
            hasCssReorder = true;
            break;
          }
          cur = cur.parentElement;
        }
      }

      return {
        sameElementAsPrev,
        wrappedToFirst,
        selector,
        top: Math.round(rect.top + window.scrollY),
        left: Math.round(rect.left + window.scrollX),
        inFooter: Boolean(el.closest("footer")),
        hasCssReorder,
        outlineVisible,
        boxShadowVisible,
        outlineStyle: style.outlineStyle,
        outlineContrast,
        obscuredBy,
        html: el.outerHTML.slice(0, 280),
        isSkipLink:
          tag === "a" &&
          (el.getAttribute("href") || "").startsWith("#") &&
          /skip/i.test(text),
      };
    });

    if (!active) continue;
    if (i < 3 && active.isSkipLink) foundSkipLink = true;

    if (tabSequence.length >= 2 && active.wrappedToFirst) {
      break;
    }

    if (
      active.outlineContrast !== null &&
      active.outlineContrast < 2.95 &&
      !lowFocusContrastReported
    ) {
      lowFocusContrastReported = true;
      found.push({
        pageUrl,
        ruleId: "sim-focus-contrast-low",
        sourceLayer: "keyboard-focus",
        viewport: "desktop",
        impact: "serious",
        wcagTags: ["wcag21aa", "wcag1411", "wcag247"],
        help: `Keyboard focus ring contrast is below 3:1 (${active.outlineContrast}:1)`,
        description:
          "WCAG 1.4.11 requires keyboard focus indicators to maintain at least 3:1 contrast against adjacent colors.",
        helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html",
        selector: active.selector,
        htmlSnippet: active.html,
        failureSummary: `Focused outline on ${active.selector} measured ${active.outlineContrast}:1 against its background (minimum 3.0:1).`,
        fingerprint: sha256(`sim-focus-contrast-low|${pageUrl}|${active.selector}`),
      });
    }

    if (active.obscuredBy && !obscuredReported) {
      obscuredReported = true;
      found.push({
        pageUrl,
        ruleId: "sim-focus-obscured",
        sourceLayer: "keyboard-focus",
        viewport: "desktop",
        impact: "serious",
        wcagTags: ["wcag22aa", "wcag2411"],
        help: "Focused element is hidden behind a sticky or fixed overlay",
        description:
          "WCAG 2.2 AA (2.4.11 Focus Not Obscured) requires keyboard-focused elements to remain visible and not be covered by sticky headers, cookie bars, or fixed banners.",
        helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html",
        selector: active.selector,
        htmlSnippet: active.html,
        failureSummary: `Focused control ${active.selector} was covered at its center by fixed/sticky overlay ${active.obscuredBy}.`,
        fingerprint: sha256(`sim-focus-obscured|${pageUrl}|${active.selector}`),
      });
    }

    if (active.sameElementAsPrev) {
      stuckStreak += 1;
      if (stuckStreak >= 3 && !trappedSelector) {
        trappedSelector = active.selector;
        found.push({
          pageUrl,
          ruleId: "sim-keyboard-trap",
          sourceLayer: "keyboard-focus",
          viewport: "desktop",
          impact: "critical",
          wcagTags: ["wcag2a", "wcag212"],
          help: "Keyboard focus appears trapped on a single element",
          description:
            "Pressing Tab repeatedly did not advance focus past this control, blocking keyboard-only users.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/no-keyboard-trap.html",
          selector: active.selector,
          htmlSnippet: active.html,
          failureSummary: `Repeated Tab presses remained stuck on ${active.selector}.`,
          fingerprint: sha256(`sim-keyboard-trap|${pageUrl}|${active.selector}`),
        });
        break;
      }
    } else {
      stuckStreak = 0;
    }

    if (
      !active.outlineVisible &&
      !active.boxShadowVisible &&
      !seenInvisible.has(active.selector) &&
      seenInvisible.size < 4
    ) {
      seenInvisible.add(active.selector);
      found.push({
        pageUrl,
        ruleId: "sim-focus-not-visible",
        sourceLayer: "keyboard-focus",
        viewport: "desktop",
        impact: "serious",
        wcagTags: ["wcag2aa", "wcag247"],
        help: "Focused interactive control has no visible keyboard focus ring",
        description:
          "Keyboard users cannot tell which button or link is active when outline: none is applied without a replacement focus-visible ring.",
        helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html",
        selector: active.selector,
        htmlSnippet: active.html,
        failureSummary: `Focused state rendered outline-style: ${active.outlineStyle} with no visible box-shadow focus ring.`,
        fingerprint: sha256(`sim-focus-not-visible|${pageUrl}|${active.selector}`),
      });
    }

    const prevTab = tabSequence.length > 0 ? tabSequence[tabSequence.length - 1] : null;
    const isFooterColumnWrap = Boolean(
      prevTab &&
        prevTab.inFooter &&
        active.inFooter &&
        active.left > prevTab.left + 60 &&
        !active.hasCssReorder
    );
    if (
      prevTab &&
      !backwardsJumpReported &&
      !isFooterColumnWrap &&
      prevTab.top - active.top > 320
    ) {
      backwardsJumpReported = true;
      found.push({
        pageUrl,
        ruleId: "sim-focus-order-jump",
        sourceLayer: "keyboard-focus",
        viewport: "desktop",
        impact: "moderate",
        wcagTags: ["wcag2a", "wcag243"],
        help: "Keyboard focus jumped sharply backwards up the page",
        description:
          "Focus order should follow the visual reading sequence without unexpected jumps caused by positive tabindex or CSS reordering.",
        helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/focus-order.html",
        selector: active.selector,
        htmlSnippet: active.html,
        failureSummary: `Tab focus jumped up ${prevTab.top - active.top}px from ${prevTab.selector} to ${active.selector}.`,
        fingerprint: sha256(`sim-focus-order-jump|${pageUrl}|${active.selector}`),
      });
    }

    tabSequence.push({
      selector: active.selector,
      top: active.top,
      left: active.left,
      inFooter: active.inFooter,
    });
  }

  if (hasNav && !foundSkipLink && tabSequence.length >= 6) {
    found.push({
      pageUrl,
      ruleId: "sim-missing-skip-link",
      sourceLayer: "keyboard-focus",
      viewport: "desktop",
      impact: "moderate",
      wcagTags: ["wcag2a", "wcag241"],
      help: "No Skip-to-Main-Content link reached in the first 3 Tab stops",
      description:
        "Pages with repeated navigation headers should provide a skip link so keyboard users can bypass menus.",
      helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/bypass-blocks.html",
      selector: "header, nav",
      htmlSnippet: '<a href="#main-content" class="sr-only focus:not-sr-only">Skip to main content</a>',
      failureSummary: "First 3 Tab stops did not encounter a skip-to-content anchor link.",
      fingerprint: sha256(`sim-missing-skip-link|${pageUrl}|header`),
    });
  }

  return found;
}

async function runReflowAndTouchSim(page: Page, pageUrl: string): Promise<DiscoveryIssue[]> {
  const found: DiscoveryIssue[] = [];

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);

  const smallTargets = await page.evaluate(() => {
    const els = Array.from(
      document.querySelectorAll("button, [role='button'], nav a, header a, input[type='submit']")
    );
    const bad: { selector: string; width: number; height: number; html: string }[] = [];
    for (const el of els) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = window.getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      if (rect.width < 24 || rect.height < 24) {
        const tag = el.tagName.toLowerCase();
        const idPart = el.id ? `#${el.id}` : "";
        const cls =
          typeof (el as HTMLElement).className === "string" && (el as HTMLElement).className.trim()
            ? "." + (el as HTMLElement).className.trim().split(/\s+/).slice(0, 2).join(".")
            : "";
        bad.push({
          selector: `${tag}${idPart || cls}`,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          html: el.outerHTML.slice(0, 260),
        });
        if (bad.length >= 5) break;
      }
    }
    return bad;
  });

  for (const t of smallTargets) {
    found.push({
      pageUrl,
      ruleId: "sim-target-size-minimum",
      sourceLayer: "reflow-touch",
      viewport: "mobile",
      impact: "moderate",
      wcagTags: ["wcag22aa", "wcag258"],
      help: `Mobile touch target is smaller than 24x24px (${t.width}x${t.height}px)`,
      description:
        "WCAG 2.2 AA requires interactive targets to be at least 24 by 24 CSS pixels for motor-impaired and mobile users.",
      helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html",
      selector: t.selector,
      htmlSnippet: t.html,
      failureSummary: `Measured mobile hit box: ${t.width}px x ${t.height}px (minimum 24x24px).`,
      fingerprint: sha256(`sim-target-size-minimum|${pageUrl}|${t.selector}`),
    });
  }

  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(250);

  const overflow = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    if (docOverflow <= 6) return null;
    const all = Array.from(document.querySelectorAll("body *"));
    let offender = { selector: "document", html: "", right: document.documentElement.scrollWidth };
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (r.right > window.innerWidth + 6 && r.width > 0) {
        const tag = el.tagName.toLowerCase();
        const cls =
          typeof (el as HTMLElement).className === "string" && (el as HTMLElement).className.trim()
            ? "." + (el as HTMLElement).className.trim().split(/\s+/).slice(0, 2).join(".")
            : "";
        offender = {
          selector: `${tag}${el.id ? "#" + el.id : cls}`,
          html: el.outerHTML.slice(0, 260),
          right: Math.round(r.right),
        };
        break;
      }
    }
    return { docOverflow: Math.round(docOverflow), offender };
  });

  if (overflow) {
    found.push({
      pageUrl,
      ruleId: "sim-reflow-horizontal-scroll",
      sourceLayer: "reflow-touch",
      viewport: "zoom-320",
      impact: "serious",
      wcagTags: ["wcag21aa", "wcag1410"],
      help: `Horizontal scroll overflow at 320px / 400% zoom (+${overflow.docOverflow}px)`,
      description:
        "WCAG 2.1/2.2 AA Reflow requires content to adapt to 320 CSS pixels without forcing horizontal scrolling.",
      helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/reflow.html",
      selector: overflow.offender.selector,
      htmlSnippet: overflow.offender.html,
      failureSummary: `Viewport overflowed 320px width by ${overflow.docOverflow}px (element extended to ${overflow.offender.right}px).`,
      fingerprint: sha256(`sim-reflow-horizontal-scroll|${pageUrl}|${overflow.offender.selector}`),
    });
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(150);

  const textLayoutIssues = await page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll("p, div, span, li, a, button, h1, h2, h3, h4"));
    const baseline = new Map<Element, { clipped: boolean }>();
    for (const el of candidates) {
      if (el.closest("pre, code, svg")) continue;
      const st = window.getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") continue;
      if (st.whiteSpace === "nowrap" || st.webkitLineClamp !== "none") continue;
      if (st.overflowY !== "hidden" && st.overflowY !== "clip") continue;
      const rect = el.getBoundingClientRect();
      if (rect.height < 12 || rect.width < 40) continue;
      if ((el.textContent || "").trim().length < 16) continue;
      baseline.set(el, { clipped: el.scrollHeight > el.clientHeight + 4 });
    }

    const styleEl = document.createElement("style");
    styleEl.textContent =
      "* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }";
    document.head.appendChild(styleEl);

    const spacingOffenders: { selector: string; html: string; overflowPx: number }[] = [];
    for (const [el, base] of baseline.entries()) {
      if (spacingOffenders.length >= 6) break;
      if (base.clipped) continue;
      const diff = el.scrollHeight - el.clientHeight;
      if (diff > 8) {
        const parts: string[] = [];
        let cur: Element | null = el;
        while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 6) {
          let idx = 1;
          let sib = cur.previousElementSibling;
          while (sib) {
            if (sib.tagName === cur.tagName) idx++;
            sib = sib.previousElementSibling;
          }
          parts.unshift(`${cur.tagName.toLowerCase()}:nth-of-type(${idx})`);
          cur = cur.parentElement;
        }
        const tag = el.tagName.toLowerCase();
        spacingOffenders.push({
          selector: el.id ? `${tag}#${el.id}` : parts.join(" > ") || tag,
          html: el.outerHTML.slice(0, 260),
          overflowPx: Math.round(diff),
        });
      }
    }
    styleEl.remove();

    const prevFontSize = document.documentElement.style.fontSize;
    document.documentElement.style.fontSize = "200%";
    const spacingSet = new Set(spacingOffenders.map((s) => s.selector));
    const resizeOffenders: { selector: string; html: string; overflowPx: number }[] = [];
    for (const [el, base] of baseline.entries()) {
      if (resizeOffenders.length >= 6) break;
      if (base.clipped) continue;
      const hEl = el as HTMLElement;
      const beforeCompFs = parseFloat(window.getComputedStyle(hEl).fontSize || "16");
      const prevInlineFs = hEl.style.fontSize;
      if (beforeCompFs > 0 && beforeCompFs <= 24) {
        hEl.style.fontSize = `${Math.round(beforeCompFs * 2)}px`;
      }
      const diff = el.scrollHeight - el.clientHeight;
      hEl.style.fontSize = prevInlineFs;
      if (diff > 10) {
        const parts: string[] = [];
        let cur: Element | null = el;
        while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 6) {
          let idx = 1;
          let sib = cur.previousElementSibling;
          while (sib) {
            if (sib.tagName === cur.tagName) idx++;
            sib = sib.previousElementSibling;
          }
          parts.unshift(`${cur.tagName.toLowerCase()}:nth-of-type(${idx})`);
          cur = cur.parentElement;
        }
        const tag = el.tagName.toLowerCase();
        const sel = el.id ? `${tag}#${el.id}` : parts.join(" > ") || tag;
        if (spacingSet.has(sel)) continue;
        resizeOffenders.push({
          selector: sel,
          html: el.outerHTML.slice(0, 260),
          overflowPx: Math.round(diff),
        });
      }
    }
    document.documentElement.style.fontSize = prevFontSize;

    return { spacingOffenders, resizeOffenders };
  });

  for (const spacingOffender of textLayoutIssues.spacingOffenders) {
    found.push({
      pageUrl,
      ruleId: "sim-text-spacing-clipped",
      sourceLayer: "reflow-touch",
      viewport: "desktop",
      impact: "serious",
      wcagTags: ["wcag21aa", "wcag1412"],
      help: `Text clips inside fixed-height container under WCAG 1.4.12 text spacing (+${spacingOffender.overflowPx}px)`,
      description:
        "WCAG 2.1/2.2 AA (1.4.12 Text Spacing) requires no loss of content when users increase line height, letter spacing, and word spacing.",
      helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/text-spacing.html",
      selector: spacingOffender.selector,
      htmlSnippet: spacingOffender.html,
      failureSummary: `Applying W3C 1.4.12 text spacing caused ${spacingOffender.overflowPx}px of clipped vertical overflow inside ${spacingOffender.selector}.`,
      fingerprint: sha256(`sim-text-spacing-clipped|${pageUrl}|${spacingOffender.selector}`),
    });
  }

  for (const resizeOffender of textLayoutIssues.resizeOffenders) {
    found.push({
      pageUrl,
      ruleId: "sim-text-resize-clipped",
      sourceLayer: "reflow-touch",
      viewport: "desktop",
      impact: "serious",
      wcagTags: ["wcag2aa", "wcag144"],
      help: `Text is cut off at 200% browser text zoom (+${resizeOffender.overflowPx}px clipped)`,
      description:
        "WCAG 2.0/2.2 AA (1.4.4 Resize Text) requires text to scale up to 200% without clipping or loss of functionality.",
      helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html",
      selector: resizeOffender.selector,
      htmlSnippet: resizeOffender.html,
      failureSummary: `Scaling text to 200% caused ${resizeOffender.overflowPx}px of hidden overflow inside ${resizeOffender.selector}.`,
      fingerprint: sha256(`sim-text-resize-clipped|${pageUrl}|${resizeOffender.selector}`),
    });
  }

  return found;
}

async function runInteractiveFlowSim(page: Page, pageUrl: string): Promise<DiscoveryIssue[]> {
  const found: DiscoveryIssue[] = [];
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);

  const hoverTrigger = await page.evaluate(() => {
    const el = document.querySelector(
      "[data-hover-trigger], [data-tooltip-trigger], .tooltip-trigger"
    ) as HTMLElement | null;
    if (!el) return null;
    el.scrollIntoView({ block: "center", behavior: "instant" });
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      selector: el.id ? `#${el.id}` : el.tagName.toLowerCase(),
      html: el.outerHTML.slice(0, 260),
    };
  });

  if (hoverTrigger) {
    await page.mouse.move(hoverTrigger.x, hoverTrigger.y).catch(() => {});
    await page.waitForTimeout(180);
    const visibleOnHover = await page.evaluate(() => {
      const tip = document.querySelector("[role='tooltip'], .tooltip-content") as HTMLElement | null;
      if (!tip) return false;
      const st = window.getComputedStyle(tip);
      return st.display !== "none" && st.visibility !== "hidden" && parseFloat(st.opacity || "1") > 0.1 && tip.getBoundingClientRect().height > 0;
    });
    if (visibleOnHover) {
      await page.mouse.move(0, 0).catch(() => {});
      await page.waitForTimeout(120);
      const ok = await page.evaluate(() => {
        const trigger = document.querySelector(
          "[data-hover-trigger], [data-tooltip-trigger], .tooltip-trigger"
        ) as HTMLElement | null;
        const tip = document.querySelector("[role='tooltip'], .tooltip-content") as HTMLElement | null;
        if (!trigger || !tip) return true;
        trigger.focus();
        if (document.activeElement !== trigger) return false;
        const st = window.getComputedStyle(tip);
        return st.display !== "none" && st.visibility !== "hidden" && parseFloat(st.opacity || "1") > 0.1 && tip.getBoundingClientRect().height > 0;
      });
      if (!ok) {
        found.push({
          pageUrl,
          ruleId: "sim-hover-only-content",
          sourceLayer: "flow-simulation",
          viewport: "desktop",
          impact: "serious",
          wcagTags: ["wcag21aa", "wcag1413"],
          help: "Hover tooltip/popover cannot be triggered by keyboard focus",
          description:
            "WCAG 2.1/2.2 AA (1.4.13 Content on Hover or Focus) requires hover-revealed content to be accessible via keyboard focus and dismissible with Escape.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/content-on-hover-or-focus.html",
          selector: hoverTrigger.selector,
          htmlSnippet: hoverTrigger.html,
          failureSummary: `Tooltip appeared on mouse hover over ${hoverTrigger.selector} but remained unreachable via keyboard focus.`,
          fingerprint: sha256(`sim-hover-only-content|${pageUrl}|${hoverTrigger.selector}`),
        });
      }
    }
  }

  const modalTrigger = await page.evaluate(() => {
    const el = document.querySelector(
      "button[aria-haspopup='dialog'], [data-modal-trigger], button[aria-controls*='modal'], button[aria-controls*='dialog']"
    ) as HTMLElement | null;
    if (!el) return null;
    el.scrollIntoView({ block: "center", behavior: "instant" });
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
    };
  });

  if (modalTrigger) {
    await page.mouse.click(modalTrigger.x, modalTrigger.y).catch(() => {});
    await page.waitForTimeout(300);
    const dialogState = await page.evaluate(() => {
      const dialog = document.querySelector("[role='dialog'], dialog[open], [aria-modal='true']") as HTMLElement | null;
      if (!dialog) return null;
      const st = window.getComputedStyle(dialog);
      if (st.display === "none" || st.visibility === "hidden" || dialog.getBoundingClientRect().height === 0) {
        return null;
      }
      return {
        focusInside: dialog.contains(document.activeElement),
        html: dialog.outerHTML.slice(0, 260),
        selector: dialog.id ? `#${dialog.id}` : "[role='dialog']",
      };
    });

    if (dialogState) {
      if (!dialogState.focusInside) {
        found.push({
          pageUrl,
          ruleId: "sim-modal-focus-not-moved",
          sourceLayer: "flow-simulation",
          viewport: "desktop",
          impact: "serious",
          wcagTags: ["wcag2a", "wcag243"],
          help: "Opening modal dialog did not move keyboard focus inside the dialog",
          description:
            "When a dialog opens, keyboard focus must move inside it so keyboard and screen-reader users are not left behind the backdrop.",
          helpUrl: "https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/",
          selector: dialogState.selector,
          htmlSnippet: dialogState.html,
          failureSummary: "Active element remained outside the opened dialog after activation.",
          fingerprint: sha256(`sim-modal-focus-not-moved|${pageUrl}|${dialogState.selector}`),
        });
      }

      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
      const stillOpen = await page.evaluate(() => {
        const d = document.querySelector("[role='dialog'], dialog[open], [aria-modal='true']") as HTMLElement | null;
        if (!d) return false;
        const st = window.getComputedStyle(d);
        return st.display !== "none" && st.visibility !== "hidden" && d.getBoundingClientRect().height > 0;
      });
      if (stillOpen) {
        found.push({
          pageUrl,
          ruleId: "sim-modal-escape-failed",
          sourceLayer: "flow-simulation",
          viewport: "desktop",
          impact: "serious",
          wcagTags: ["wcag2a", "wcag211"],
          help: "Modal dialog did not close when pressing the Escape key",
          description: "Keyboard users rely on the Escape key to dismiss modal dialogs cleanly.",
          helpUrl: "https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/",
          selector: dialogState.selector,
          htmlSnippet: dialogState.html,
          failureSummary: "Dialog remained visible after pressing Escape.",
          fingerprint: sha256(`sim-modal-escape-failed|${pageUrl}|${dialogState.selector}`),
        });
      }
    }
  }

  const formIssue = await page.evaluate(() => {
    const forms = Array.from(document.querySelectorAll("form"));
    for (const form of forms) {
      const action = (form.getAttribute("action") || "").toLowerCase();
      if (/checkout|pay|delete|remove|logout/.test(action)) continue;
      const requiredInputs = Array.from(
        form.querySelectorAll("input[required], textarea[required], select[required]")
      ) as HTMLInputElement[];
      if (requiredInputs.length === 0 || !form.hasAttribute("novalidate")) continue;

      const hasLiveRegion = Boolean(
        form.querySelector("[role='alert'], [aria-live='polite'], [aria-live='assertive']")
      );
      const hasDescribedBy = requiredInputs.some((i) => i.hasAttribute("aria-describedby"));
      if (!hasLiveRegion && !hasDescribedBy) {
        return {
          selector: form.id ? `form#${form.id}` : "form[novalidate]",
          html: form.outerHTML.slice(0, 280),
        };
      }
    }
    return null;
  });

  if (formIssue) {
    found.push({
      pageUrl,
      ruleId: "sim-form-errors-unannounced",
      sourceLayer: "flow-simulation",
      viewport: "desktop",
      impact: "serious",
      wcagTags: ["wcag2aa", "wcag331", "wcag413"],
      help: "Custom-validated form lacks aria-live, role='alert', or aria-describedby error hooks",
      description:
        "Forms using novalidate suppress native browser error announcements and must expose validation messages programmatically.",
      helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/error-identification.html",
      selector: formIssue.selector,
      htmlSnippet: formIssue.html,
      failureSummary:
        "Form disables native validation (novalidate) without any aria-live region, role='alert', or aria-describedby bindings.",
      fingerprint: sha256(`sim-form-errors-unannounced|${pageUrl}|${formIssue.selector}`),
    });
  }

  const clickableDiv = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll("div, span, li, p"));
    for (const el of els) {
      const h = el as HTMLElement;
      const st = window.getComputedStyle(h);
      if (st.display === "none" || st.visibility === "hidden" || st.cursor !== "pointer") continue;
      if (h.closest("a, button, label, summary, input, select, textarea, [role='button'], [role='link'], [tabindex]")) {
        continue;
      }
      if (h.querySelector("a, button, input, select, textarea")) continue;
      if (h.tabIndex >= 0) continue;
      const r = h.getBoundingClientRect();
      if (r.width < 20 || r.height < 16) continue;
      const txt = (h.innerText || "").trim();
      if (txt.length < 2 || txt.length > 80) continue;
      return {
        selector: h.id ? `${h.tagName.toLowerCase()}#${h.id}` : h.tagName.toLowerCase(),
        html: h.outerHTML.slice(0, 260),
      };
    }
    return null;
  });

  if (clickableDiv) {
    found.push({
      pageUrl,
      ruleId: "sim-clickable-div-unreachable",
      sourceLayer: "flow-simulation",
      viewport: "desktop",
      impact: "critical",
      wcagTags: ["wcag2a", "wcag211"],
      help: "Clickable non-semantic element cannot be reached by keyboard Tab",
      description:
        "Interactive controls built with clickable <div> or <span> elements without native <button> semantics or tabindex lock out keyboard users.",
      helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/keyboard.html",
      selector: clickableDiv.selector,
      htmlSnippet: clickableDiv.html,
      failureSummary: `Element ${clickableDiv.selector} renders cursor: pointer without button semantics or keyboard tabindex.`,
      fingerprint: sha256(`sim-clickable-div-unreachable|${pageUrl}|${clickableDiv.selector}`),
    });
  }

  const lowBorderInput = await page.evaluate(() => {
    const rgbaRe = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/i;
    const inputs = Array.from(
      document.querySelectorAll("input:not([type='hidden']):not([type='range']):not([type='checkbox']):not([type='radio']), textarea, select")
    );
    for (const inp of inputs) {
      const st = window.getComputedStyle(inp);
      if (st.display === "none" || st.visibility === "hidden") continue;
      if (parseFloat(st.borderTopWidth || "0") < 1 || st.borderTopStyle === "none") continue;
      const rect = inp.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 18) continue;

      const bm = st.borderTopColor.match(rgbaRe);
      if (!bm) continue;
      const bAlpha = bm[4] !== undefined ? Number(bm[4]) : 1;
      if (bAlpha < 0.8) continue;

      let pR = 255;
      let pG = 255;
      let pB = 255;
      let cur: Element | null = inp.parentElement;
      while (cur) {
        const pm = window.getComputedStyle(cur).backgroundColor.match(rgbaRe);
        if (pm && (pm[4] === undefined ? 1 : Number(pm[4])) > 0.85) {
          pR = Number(pm[1]);
          pG = Number(pm[2]);
          pB = Number(pm[3]);
          break;
        }
        cur = cur.parentElement;
      }

      const rgbLum = [
        [Number(bm[1]), Number(bm[2]), Number(bm[3])],
        [pR, pG, pB],
      ].map(([r, g, b]) => {
        const sr = r / 255;
        const sg = g / 255;
        const sb = b / 255;
        return (
          0.2126 * (sr <= 0.03928 ? sr / 12.92 : Math.pow((sr + 0.055) / 1.055, 2.4)) +
          0.7152 * (sg <= 0.03928 ? sg / 12.92 : Math.pow((sg + 0.055) / 1.055, 2.4)) +
          0.0722 * (sb <= 0.03928 ? sb / 12.92 : Math.pow((sb + 0.055) / 1.055, 2.4))
        );
      });
      const borderVsParent =
        (Math.max(rgbLum[0], rgbLum[1]) + 0.05) / (Math.min(rgbLum[0], rgbLum[1]) + 0.05);

      let fillVsParent = 1;
      const im = st.backgroundColor.match(rgbaRe);
      if (im && (im[4] === undefined ? 1 : Number(im[4])) > 0.85) {
        const sr = Number(im[1]) / 255;
        const sg = Number(im[2]) / 255;
        const sb = Number(im[3]) / 255;
        const iLum =
          0.2126 * (sr <= 0.03928 ? sr / 12.92 : Math.pow((sr + 0.055) / 1.055, 2.4)) +
          0.7152 * (sg <= 0.03928 ? sg / 12.92 : Math.pow((sg + 0.055) / 1.055, 2.4)) +
          0.0722 * (sb <= 0.03928 ? sb / 12.92 : Math.pow((sb + 0.055) / 1.055, 2.4));
        fillVsParent = (Math.max(iLum, rgbLum[1]) + 0.05) / (Math.min(iLum, rgbLum[1]) + 0.05);
      }

      if (borderVsParent < 2.95 && fillVsParent < 2.95) {
        return {
          selector: inp.id ? `${inp.tagName.toLowerCase()}#${inp.id}` : inp.tagName.toLowerCase(),
          html: inp.outerHTML.slice(0, 260),
          contrast: Number(Math.max(borderVsParent, fillVsParent).toFixed(2)),
        };
      }
    }
    return null;
  });

  if (lowBorderInput) {
    found.push({
      pageUrl,
      ruleId: "sim-nontext-contrast",
      sourceLayer: "flow-simulation",
      viewport: "desktop",
      impact: "serious",
      wcagTags: ["wcag21aa", "wcag1411"],
      help: `Form control boundary contrast is below 3:1 (${lowBorderInput.contrast}:1)`,
      description:
        "WCAG 2.1/2.2 AA (1.4.11 Non-text Contrast) requires UI component boundaries such as text inputs to maintain at least a 3:1 contrast ratio.",
      helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html",
      selector: lowBorderInput.selector,
      htmlSnippet: lowBorderInput.html,
      failureSummary: `Measured UI border contrast of ${lowBorderInput.contrast}:1 on ${lowBorderInput.selector} (minimum 3.0:1).`,
      fingerprint: sha256(`sim-nontext-contrast|${pageUrl}|${lowBorderInput.selector}`),
    });
  }

  return found;
}

export async function runWcagDiscovery(
  rawUrl: string,
  options?: DiscoveryOptions
): Promise<DiscoveryReport> {
  const url = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
  const browser = await chromium.launch({
    headless: true,
    args: ["--mute-audio", "--no-sandbox"],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      bypassCSP: true,
      extraHTTPHeaders: options?.extraHttpHeaders,
    });
    const page = await context.newPage();
    await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: options?.timeoutMs ?? 25000,
    });
    await page.waitForTimeout(600);

    const detectedOverlay = await detectOverlayWidget(page);
    const desktopAxe = await runAxeOnPage(page);

    const issues: DiscoveryIssue[] = [];
    const desktopFingerprints = new Set<string>();

    for (const v of desktopAxe.violations) {
      for (const n of v.nodes) {
        const selector = n.target.join(" > ");
        const fp = sha256(`${v.id}|${url}|${selector}`);
        desktopFingerprints.add(fp);
        issues.push({
          pageUrl: url,
          ruleId: v.id,
          sourceLayer: "axe-desktop",
          viewport: "desktop",
          impact: normalizeImpact(v.impact),
          wcagTags: v.tags,
          help: v.help,
          description: v.description,
          helpUrl: v.helpUrl,
          selector,
          htmlSnippet: n.html,
          failureSummary: n.failureSummary || v.help,
          fingerprint: fp,
        });
      }
    }

    const keyboardIssues = await runKeyboardAndFocusSim(page, url);
    issues.push(...keyboardIssues);

    const advancedIssues = await runAdvancedDisabilityChecks(page, url, url);
    issues.push(...advancedIssues);

    const flowIssues = await runInteractiveFlowSim(page, url);
    issues.push(...flowIssues);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const mobileAxe = await runAxeOnPage(page);
    const mobileIssues: DiscoveryIssue[] = [];
    for (const v of mobileAxe.violations) {
      for (const n of v.nodes) {
        const selector = n.target.join(" > ");
        const fp = sha256(`${v.id}|${url}|${selector}`);
        if (desktopFingerprints.has(fp)) continue;
        mobileIssues.push({
          pageUrl: url,
          ruleId: v.id,
          sourceLayer: "axe-mobile",
          viewport: "mobile",
          impact: normalizeImpact(v.impact),
          wcagTags: v.tags,
          help: v.help,
          description: v.description,
          helpUrl: v.helpUrl,
          selector,
          htmlSnippet: n.html,
          failureSummary: n.failureSummary || v.help,
          fingerprint: sha256(`mobile|${fp}`),
        });
      }
    }
    issues.push(...mobileIssues);

    const reflowTouchIssues = await runReflowAndTouchSim(page, url);
    issues.push(...reflowTouchIssues);

    const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
    for (const iss of issues) counts[iss.impact] += 1;

    const layerStats: DiscoveryLayerStats = {
      axeDesktop: issues.filter((i) => i.sourceLayer === "axe-desktop").length,
      axeMobile: issues.filter((i) => i.sourceLayer === "axe-mobile").length,
      keyboardFocus: issues.filter((i) => i.sourceLayer === "keyboard-focus").length,
      reflowTouch: issues.filter((i) => i.sourceLayer === "reflow-touch").length,
      flowSimulation: issues.filter((i) => i.sourceLayer === "flow-simulation").length,
      beyondBasicAxe: issues.filter((i) => i.sourceLayer !== "axe-desktop").length,
    };

    return {
      targetUrl: url,
      score: calculateWcagScore(counts),
      passesCount: desktopAxe.passes.length,
      criticalCount: counts.critical,
      seriousCount: counts.serious,
      moderateCount: counts.moderate,
      minorCount: counts.minor,
      detectedOverlay,
      layerStats,
      issues,
    };
  } finally {
    await browser.close();
  }
}
