import crypto from "crypto";
import type { Page } from "playwright";
import type { DiscoveryIssue } from "./index.js";
import { runFullWcag22CriteriaChecks } from "./wcag22-full.js";

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export async function runAdvancedDisabilityChecks(
  page: Page,
  pageUrl: string,
  canonical: string
): Promise<DiscoveryIssue[]> {
  const found: DiscoveryIssue[] = [];

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(150);

  // 1) Static-plus-computed real-disability DOM/CSS/behavior checks (no nested helper fns for esbuild safety)
  const domFindings = await page.evaluate(() => {
    const rawOut: {
      el: Element | null;
      fallbackSelector: string;
      ruleId: string;
      impact: "critical" | "serious" | "moderate" | "minor";
      wcagTags: string[];
      help: string;
      description: string;
      helpUrl: string;
      htmlSnippet: string;
      failureSummary: string;
    }[] = [];

    const rgbaRe = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/i;
    const hexRe = /#([0-9a-f]{3}|[0-9a-f]{6})\b/gi;

    // WB-21: Useless raw filename alt text (1.1.1 Blind/Screen-Reader)
    const filenameAltRe =
      /^(img[_-]?\d+|dsc[_-]?\d+|pxl[_-]?\d+|screenshot[_-]?\d*|photo[_-]?\d*|image[_-]?\d*|picture[_-]?\d*|untitled|placeholder)(\.[a-z0-9]{2,5})?$|^[a-z0-9_-]+\.(jpe?g|png|webp|gif|svg|avif)$/i;
    let filenameAltCount = 0;
    for (const img of Array.from(document.querySelectorAll("img[alt]"))) {
      if (filenameAltCount >= 15) break;
      const alt = (img.getAttribute("alt") || "").trim();
      if (!alt) continue;
      const st = window.getComputedStyle(img);
      if (st.display === "none" || st.visibility === "hidden") continue;
      if (filenameAltRe.test(alt)) {
        rawOut.push({
          el: img,
          fallbackSelector: "img[alt]",
          ruleId: "sim-useless-alt-text",
          impact: "serious",
          wcagTags: ["wcag2a", "wcag111"],
          help: `Image alt text is a raw filename or placeholder ("${alt}")`,
          description:
            "Screen readers announce raw filenames like IMG_4821.jpg verbatim, leaving blind users with no meaningful description of the image.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/non-text-content.html",
          htmlSnippet: img.outerHTML.slice(0, 260),
          failureSummary: `Found non-descriptive alt attribute "${alt}" that static tools mistakenly mark as passing.`,
        });
        filenameAltCount++;
      }
    }

    // WB-22: Ambiguous generic link text (2.4.4 Blind/Screen-Reader Links List)
    // Uses rendered innerText so display:none / visibility:hidden suffixes do not hide generic "Read more" links
    const genericLinks = new Set(["click here", "here", "read more", "more", "learn more", "link", "this link", "go"]);
    let genericLinkCount = 0;
    for (const a of Array.from(document.querySelectorAll("a[href]")) as HTMLElement[]) {
      if (genericLinkCount >= 20) break;
      const st = window.getComputedStyle(a);
      if (st.display === "none" || st.visibility === "hidden") continue;
      if (a.getAttribute("aria-label") || a.getAttribute("aria-labelledby") || a.getAttribute("title")) continue;
      const rendered = (a.innerText || "").trim();
      const txt = rendered.toLowerCase().replace(/\s+/g, " ");
      if (genericLinks.has(txt)) {
        rawOut.push({
          el: a,
          fallbackSelector: "a[href]",
          ruleId: "sim-ambiguous-link-text",
          impact: "moderate",
          wcagTags: ["wcag2a", "wcag244"],
          help: `Link uses ambiguous generic text ("${rendered}")`,
          description:
            "Screen-reader users navigating by Links List hear 'Click here' or 'Read more' with zero context about the destination.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/link-purpose-in-context.html",
          htmlSnippet: a.outerHTML.slice(0, 260),
          failureSummary: `Link text "${rendered}" has no accessible destination context (hidden display:none or visibility:hidden text is ignored by screen readers).`,
        });
        genericLinkCount++;
      }
    }

    // WB-25: Data table missing <th> headers (1.3.1 Blind/Screen-Reader)
    let missingHeaderTableCount = 0;
    for (const table of Array.from(document.querySelectorAll("table"))) {
      if (missingHeaderTableCount >= 12) break;
      const role = table.getAttribute("role");
      if (role === "presentation" || role === "none") continue;
      const st = window.getComputedStyle(table);
      if (st.display === "none" || st.visibility === "hidden") continue;
      const tds = table.querySelectorAll("td").length;
      const rows = table.querySelectorAll("tr").length;
      const ths = table.querySelectorAll("th, [role='columnheader'], [role='rowheader']").length;
      if (tds >= 4 && rows >= 2 && ths === 0) {
        rawOut.push({
          el: table,
          fallbackSelector: "table",
          ruleId: "sim-table-missing-headers",
          impact: "serious",
          wcagTags: ["wcag2a", "wcag131"],
          help: "Data table uses styled <td> cells with no <th> column or row headers",
          description:
            "Without <th scope='col'> or <th scope='row'>, screen readers cannot announce which column or metric a data cell belongs to.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/info-and-relationships.html",
          htmlSnippet: table.outerHTML.slice(0, 260),
          failureSummary: `Table contains ${rows} rows and ${tds} data cells with zero <th> header cells.`,
        });
        missingHeaderTableCount++;
      }
    }

    // WB-26: Duplicate <nav> landmarks without distinguishing aria-label (1.3.1 / 4.1.2)
    const visibleNavs = Array.from(document.querySelectorAll("nav, [role='navigation']")).filter((n) => {
      const st = window.getComputedStyle(n);
      return st.display !== "none" && st.visibility !== "hidden" && n.getBoundingClientRect().height > 0;
    });
    if (visibleNavs.length >= 2) {
      let unlabeledNavCount = 0;
      for (const unlabeled of visibleNavs) {
        if (unlabeledNavCount >= 10) break;
        if (!unlabeled.getAttribute("aria-label") && !unlabeled.getAttribute("aria-labelledby")) {
          rawOut.push({
            el: unlabeled,
            fallbackSelector: "nav",
            ruleId: "sim-unlabeled-duplicate-landmark",
            impact: "moderate",
            wcagTags: ["wcag2a", "wcag131", "wcag412"],
            help: "Multiple navigation landmarks exist without unique aria-label names",
            description:
              "When a page contains more than one <nav> region, each needs a unique aria-label so screen-reader users can distinguish them.",
            helpUrl: "https://www.w3.org/WAI/ARIA/apg/practices/landmark-regions/",
            htmlSnippet: unlabeled.outerHTML.slice(0, 260),
            failureSummary: `Found ${visibleNavs.length} visible <nav> landmarks, this landmark is missing aria-label or aria-labelledby.`,
          });
          unlabeledNavCount++;
        }
      }
    }

    // WB-28: <video> missing captions <track> (1.2.2 Deaf / Hard of Hearing)
    let vidCapCount = 0;
    for (const vid of Array.from(document.querySelectorAll("video"))) {
      if (vidCapCount >= 10) break;
      if (vid.getAttribute("aria-hidden") === "true" && vid.hasAttribute("muted") && !vid.hasAttribute("controls")) {
        continue;
      }
      const hasCaptions = Boolean(
        vid.querySelector("track[kind='captions'], track[kind='subtitles']")
      );
      if (!hasCaptions) {
        rawOut.push({
          el: vid,
          fallbackSelector: "video",
          ruleId: "sim-video-missing-captions",
          impact: "critical",
          wcagTags: ["wcag2a", "wcag122"],
          help: "Video element has no <track kind='captions'> or subtitle track",
          description:
            "Deaf and hard-of-hearing visitors cannot access spoken audio in prerecorded videos without synchronized captions.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/captions-prerecorded.html",
          htmlSnippet: vid.outerHTML.slice(0, 260),
          failureSummary: "Found <video> without any <track kind='captions'> or <track kind='subtitles'> element.",
        });
        vidCapCount++;
      }
    }

    // WB-29: Autoplaying unmuted audio/video (1.4.2 Screen-Reader + Cognitive)
    let autoplayCount = 0;
    for (const media of Array.from(document.querySelectorAll("video[autoplay], audio[autoplay]"))) {
      if (autoplayCount >= 10) break;
      if (!media.hasAttribute("muted")) {
        rawOut.push({
          el: media,
          fallbackSelector: `${media.tagName.toLowerCase()}[autoplay]`,
          ruleId: "sim-autoplay-media-unmuted",
          impact: "serious",
          wcagTags: ["wcag2a", "wcag142"],
          help: "Media element autoplays with audio enabled (not muted)",
          description:
            "Unmuted autoplaying audio immediately talks over screen-reader speech and disrupts users with cognitive or sensory sensitivities.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/audio-control.html",
          htmlSnippet: media.outerHTML.slice(0, 260),
          failureSummary: `${media.tagName.toLowerCase()} sets autoplay without the muted attribute.`,
        });
        autoplayCount++;
      }
    }

    // WB-31: Personal-data form fields missing autocomplete tokens (1.3.5 Cognitive / Motor)
    const personalRe = /^(email|e-mail|tel|phone|postal|zip|postal-code|street|address|given-name|family-name|fname|lname)$/i;
    let acCount = 0;
    for (const form of Array.from(document.querySelectorAll("form"))) {
      if (acCount >= 10) break;
      const formInputs = Array.from(form.querySelectorAll("input:not([type='hidden']):not([type='submit'])"));
      if (formInputs.length < 2) continue;
      for (const inp of formInputs) {
        const nameAttr = (inp.getAttribute("name") || "").trim();
        const idAttr = (inp.id || "").trim();
        if (!personalRe.test(nameAttr) && !personalRe.test(idAttr)) continue;
        const ac = (inp.getAttribute("autocomplete") || "").trim().toLowerCase();
        if (!ac || ac === "off") {
          rawOut.push({
            el: inp,
            fallbackSelector: `input[name='${nameAttr}']`,
            ruleId: "sim-missing-autocomplete",
            impact: "moderate",
            wcagTags: ["wcag21aa", "wcag135"],
            help: `Personal-data input (${nameAttr || idAttr}) lacks an autocomplete attribute`,
            description:
              "WCAG 2.1/2.2 AA (1.3.5 Identify Input Purpose) requires autocomplete tokens on personal-data inputs so users with cognitive or motor disabilities can autofill forms.",
            helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/identify-input-purpose.html",
            htmlSnippet: inp.outerHTML.slice(0, 260),
            failureSummary: `Input "${nameAttr || idAttr}" omits a semantic HTML autocomplete attribute.`,
          });
          acCount++;
          break;
        }
      }
    }

    // WB-32: Paste-blocked password/auth input (WCAG 2.2 AA 3.3.8 Accessible Authentication)
    for (const pwd of Array.from(document.querySelectorAll("input[type='password'], input[data-auth-input]"))) {
      const st = window.getComputedStyle(pwd);
      if (st.display === "none" || st.visibility === "hidden") continue;
      let blocked = false;
      const inlinePaste = (pwd.getAttribute("onpaste") || "").toLowerCase();
      if (inlinePaste.includes("return false") || inlinePaste.includes("preventdefault")) {
        blocked = true;
      } else {
        try {
          const ev = new Event("paste", { bubbles: true, cancelable: true });
          pwd.dispatchEvent(ev);
          if (ev.defaultPrevented) blocked = true;
        } catch {
          // Ignore synthetic event failure
        }
      }
      if (blocked) {
        rawOut.push({
          el: pwd,
          fallbackSelector: "input[type='password']",
          ruleId: "sim-paste-blocked-auth",
          impact: "critical",
          wcagTags: ["wcag22aa", "wcag338"],
          help: "Authentication input blocks paste (breaks password managers)",
          description:
            "WCAG 2.2 AA (3.3.8 Accessible Authentication) prohibits blocking paste on login or password inputs because it locks out password-manager users and people with memory disabilities.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/accessible-authentication-minimum.html",
          htmlSnippet: pwd.outerHTML.slice(0, 260),
          failureSummary: "Dispatching a paste event on this authentication input was canceled via preventDefault() or onpaste.",
        });
        break;
      }
    }

    // WB-33: Inline paragraph link relying on color alone with < 3:1 vs surrounding text (1.4.1 Color-Blind)
    let colorOnlyLinkCount = 0;
    for (const a of Array.from(document.querySelectorAll("p a[href]"))) {
      if (colorOnlyLinkCount >= 15) break;
      const st = window.getComputedStyle(a);
      if (st.display !== "inline" || st.visibility === "hidden") continue;
      if (st.textDecorationLine.includes("underline")) continue;
      if (parseFloat(st.borderBottomWidth || "0") >= 1 && st.borderBottomStyle !== "none") continue;
      const parentP = a.closest("p");
      if (!parentP) continue;
      const pSt = window.getComputedStyle(parentP);
      const lm = st.color.match(rgbaRe);
      const pm = pSt.color.match(rgbaRe);
      if (!lm || !pm) continue;
      const lums = [
        [Number(lm[1]), Number(lm[2]), Number(lm[3])],
        [Number(pm[1]), Number(pm[2]), Number(pm[3])],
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
      const diffRatio = (Math.max(lums[0], lums[1]) + 0.05) / (Math.min(lums[0], lums[1]) + 0.05);
      if (diffRatio < 3.0) {
        rawOut.push({
          el: a,
          fallbackSelector: "p a[href]",
          ruleId: "sim-link-color-only",
          impact: "serious",
          wcagTags: ["wcag2a", "wcag141"],
          help: `Inline link omits underline and has only ${diffRatio.toFixed(2)}:1 contrast vs body text`,
          description:
            "WCAG 1.4.1 (Use of Color) requires inline links without underlines to maintain at least 3:1 contrast against surrounding paragraph text so color-blind users can spot them.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html",
          htmlSnippet: a.outerHTML.slice(0, 260),
          failureSummary: `Inline link lacks underline and differs from surrounding <p> text by only ${diffRatio.toFixed(2)}:1 (minimum 3.0:1).`,
        });
        colorOnlyLinkCount++;
      }
    }

    // WB-34: Low-contrast ::placeholder text (1.4.3 Low-Vision)
    let phCount = 0;
    for (const inp of Array.from(document.querySelectorAll("input[placeholder], textarea[placeholder]"))) {
      if (phCount >= 10) break;
      const st = window.getComputedStyle(inp);
      if (st.display === "none" || st.visibility === "hidden") continue;
      const phSt = window.getComputedStyle(inp, "::placeholder");
      const pm = phSt.color.match(rgbaRe);
      if (!pm) continue;
      let bgR = 255;
      let bgG = 255;
      let bgB = 255;
      let cur: Element | null = inp;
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
      const alpha = pm[4] !== undefined ? Number(pm[4]) : 1;
      const effR = Number(pm[1]) * alpha + bgR * (1 - alpha);
      const effG = Number(pm[2]) * alpha + bgG * (1 - alpha);
      const effB = Number(pm[3]) * alpha + bgB * (1 - alpha);
      const lums = [
        [effR, effG, effB],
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
      const ratio = (Math.max(lums[0], lums[1]) + 0.05) / (Math.min(lums[0], lums[1]) + 0.05);
      if (ratio < 4.5) {
        rawOut.push({
          el: inp,
          fallbackSelector: "input[placeholder]",
          ruleId: "sim-placeholder-contrast",
          impact: "serious",
          wcagTags: ["wcag2aa", "wcag143"],
          help: `Input ::placeholder text fails 4.5:1 contrast (${ratio.toFixed(2)}:1)`,
          description:
            "Low-contrast placeholder hints are unreadable for low-vision users and are routinely skipped by static checkers.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html",
          htmlSnippet: inp.outerHTML.slice(0, 260),
          failureSummary: `Measured ::placeholder contrast of ${ratio.toFixed(2)}:1 (minimum 4.5:1).`,
        });
        phCount++;
      }
    }

    // WB-35: Text contrast over CSS linear-gradient background (1.4.3: skipped as incomplete by axe)
    let gradCount = 0;
    for (const el of Array.from(document.querySelectorAll("div, section, p, span, h1, h2, h3, a, button"))) {
      if (gradCount >= 10) break;
      const st = window.getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") continue;
      if (!st.backgroundImage || !st.backgroundImage.includes("linear-gradient")) continue;
      const directText = Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => (n.textContent || "").trim())
        .join(" ")
        .trim();
      if (directText.length < 4) continue;
      const fgm = st.color.match(rgbaRe);
      if (!fgm) continue;
      const stops: [number, number, number][] = [];
      for (const m of st.backgroundImage.matchAll(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/gi)) {
        stops.push([Number(m[1]), Number(m[2]), Number(m[3])]);
      }
      for (const m of st.backgroundImage.matchAll(hexRe)) {
        const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
        stops.push([parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]);
      }
      if (stops.length === 0) continue;
      const fgSr = Number(fgm[1]) / 255;
      const fgSg = Number(fgm[2]) / 255;
      const fgSb = Number(fgm[3]) / 255;
      const fgLum =
        0.2126 * (fgSr <= 0.03928 ? fgSr / 12.92 : Math.pow((fgSr + 0.055) / 1.055, 2.4)) +
        0.7152 * (fgSg <= 0.03928 ? fgSg / 12.92 : Math.pow((fgSg + 0.055) / 1.055, 2.4)) +
        0.0722 * (fgSb <= 0.03928 ? fgSb / 12.92 : Math.pow((fgSb + 0.055) / 1.055, 2.4));
      let minRatio = 21;
      for (const [r, g, b] of stops) {
        const sr = r / 255;
        const sg = g / 255;
        const sb = b / 255;
        const bgLum =
          0.2126 * (sr <= 0.03928 ? sr / 12.92 : Math.pow((sr + 0.055) / 1.055, 2.4)) +
          0.7152 * (sg <= 0.03928 ? sg / 12.92 : Math.pow((sg + 0.055) / 1.055, 2.4)) +
          0.0722 * (sb <= 0.03928 ? sb / 12.92 : Math.pow((sb + 0.055) / 1.055, 2.4));
        const ratio = (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05);
        if (ratio < minRatio) minRatio = ratio;
      }
      const fs = parseFloat(st.fontSize || "16");
      const fw = parseInt(st.fontWeight || "400", 10);
      const threshold = fs >= 24 || (fs >= 18.66 && fw >= 700) ? 3.0 : 4.5;
      if (minRatio < threshold) {
        rawOut.push({
          el,
          fallbackSelector: el.tagName.toLowerCase(),
          ruleId: "sim-gradient-text-contrast",
          impact: "serious",
          wcagTags: ["wcag2aa", "wcag143"],
          help: `Text over CSS gradient fails ${threshold}:1 contrast (${minRatio.toFixed(2)}:1 worst stop)`,
          description:
            "Static checkers skip contrast checks over CSS gradients as 'needs review', allowing unreadable hero banners to ship.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html",
          htmlSnippet: el.outerHTML.slice(0, 260),
          failureSummary: `Worst-case gradient stop contrast measured ${minRatio.toFixed(2)}:1 (minimum ${threshold}:1).`,
        });
        gradCount++;
      }
    }

    // WB-37: Voice-control Label in Name mismatch (2.5.3 Dragon / Voice Control)
    let linCount = 0;
    for (const ctrl of Array.from(document.querySelectorAll("button[aria-label], a[aria-label], [role='button'][aria-label]"))) {
      if (linCount >= 10) break;
      const st = window.getComputedStyle(ctrl);
      if (st.display === "none" || st.visibility === "hidden") continue;
      const visText = (ctrl.textContent || "").trim().toLowerCase().replace(/\s+/g, " ");
      const ariaLabel = (ctrl.getAttribute("aria-label") || "").trim().toLowerCase().replace(/\s+/g, " ");
      if (visText.length >= 2 && ariaLabel.length >= 2 && !ariaLabel.includes(visText)) {
        rawOut.push({
          el: ctrl,
          fallbackSelector: ctrl.tagName.toLowerCase(),
          ruleId: "sim-label-in-name-mismatch",
          impact: "serious",
          wcagTags: ["wcag21a", "wcag253"],
          help: `Visible label "${(ctrl.textContent || "").trim()}" does not appear in aria-label`,
          description:
            "WCAG 2.1/2.2 A (2.5.3 Label in Name) requires a control's accessible name to contain its visible text so voice-control users can activate it by speaking what they see.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/label-in-name.html",
          htmlSnippet: ctrl.outerHTML.slice(0, 260),
          failureSummary: `Visible text "${(ctrl.textContent || "").trim()}" is missing from aria-label="${ctrl.getAttribute("aria-label")}".`,
        });
        linCount++;
      }
    }

    // WB-38: Dragging without single-pointer alternative (WCAG 2.2 AA 2.5.7 Tremor / Switch users)
    for (const dragEl of Array.from(document.querySelectorAll("[draggable='true']"))) {
      const tag = dragEl.tagName.toLowerCase();
      if (tag === "a" || tag === "img") continue;
      const st = window.getComputedStyle(dragEl);
      if (st.display === "none" || st.visibility === "hidden") continue;
      const hasMoveBtn = Array.from(dragEl.querySelectorAll("button")).some((b) =>
        /\b(move|up|down|left|right|reorder|sort)\b/i.test(
          (b.textContent || "") + " " + (b.getAttribute("aria-label") || "")
        )
      );
      if (!hasMoveBtn) {
        rawOut.push({
          el: dragEl,
          fallbackSelector: "[draggable='true']",
          ruleId: "sim-dragging-no-alternative",
          impact: "serious",
          wcagTags: ["wcag22aa", "wcag257"],
          help: "Draggable interface element has no single-pointer button alternative",
          description:
            "WCAG 2.2 AA (2.5.7 Dragging Movements) requires any drag-and-drop operation to also work with a single pointer click for users with hand tremors or switch devices.",
          helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html",
          htmlSnippet: dragEl.outerHTML.slice(0, 260),
          failureSummary: `Found draggable="true" element without adjacent move/reorder button alternatives.`,
        });
        break;
      }
    }

    // WB-39: Disclosure button with aria-controls missing aria-expanded (4.1.2)
    for (const btn of Array.from(document.querySelectorAll("button[aria-controls]"))) {
      if (btn.getAttribute("aria-haspopup") === "dialog") continue;
      const st = window.getComputedStyle(btn);
      if (st.display === "none" || st.visibility === "hidden") continue;
      if (!btn.hasAttribute("aria-expanded")) {
        rawOut.push({
          el: btn,
          fallbackSelector: "button[aria-controls]",
          ruleId: "sim-disclosure-missing-expanded",
          impact: "moderate",
          wcagTags: ["wcag2a", "wcag412"],
          help: "Accordion/disclosure button with aria-controls omits aria-expanded",
          description:
            "Without aria-expanded='true|false', screen-reader users cannot tell whether clicking a toggle button opened or collapsed its controlled panel.",
          helpUrl: "https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/",
          htmlSnippet: btn.outerHTML.slice(0, 260),
          failureSummary: `Button controls #${btn.getAttribute("aria-controls")} without declaring aria-expanded state.`,
        });
        break;
      }
    }

    // Resolve unique CSS path selectors for every finding
    const out: {
      ruleId: string;
      impact: "critical" | "serious" | "moderate" | "minor";
      wcagTags: string[];
      help: string;
      description: string;
      helpUrl: string;
      selector: string;
      htmlSnippet: string;
      failureSummary: string;
    }[] = [];
    for (const r of rawOut) {
      let selector = r.fallbackSelector;
      if (r.el && r.el.nodeType === 1) {
        const el = r.el;
        let uniqueIdSel = "";
        if (el.id) {
          try {
            const esc = window.CSS && CSS.escape ? CSS.escape(el.id) : el.id;
            if (document.querySelectorAll("#" + esc).length === 1) {
              uniqueIdSel = `${el.tagName.toLowerCase()}#${esc}`;
            }
          } catch {
            // ignore
          }
        }
        if (uniqueIdSel) {
          selector = uniqueIdSel;
        } else {
          const parts: string[] = [];
          let cur: Element | null = el;
          while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && parts.length < 7) {
            const tag = cur.tagName.toLowerCase();
            if (cur.id) {
              let isUniq = false;
              let escId = cur.id;
              try {
                escId = window.CSS && CSS.escape ? CSS.escape(cur.id) : cur.id;
                isUniq = document.querySelectorAll("#" + escId).length === 1;
              } catch {
                // ignore
              }
              if (isUniq) {
                parts.unshift(`${tag}#${escId}`);
                break;
              }
            }
            let idx = 1;
            let sib = cur.previousElementSibling;
            while (sib) {
              if (sib.tagName === cur.tagName) idx++;
              sib = sib.previousElementSibling;
            }
            parts.unshift(`${tag}:nth-of-type(${idx})`);
            cur = cur.parentElement;
          }
          if (parts.length > 0) selector = parts.join(" > ");
        }
      }
      out.push({
        ruleId: r.ruleId,
        impact: r.impact,
        wcagTags: r.wcagTags,
        help: r.help,
        description: r.description,
        helpUrl: r.helpUrl,
        selector,
        htmlSnippet: r.htmlSnippet,
        failureSummary: r.failureSummary,
      });
    }

    return out;
  });

  for (const item of domFindings) {
    found.push({
      pageUrl,
      ruleId: item.ruleId,
      sourceLayer: "flow-simulation",
      viewport: "desktop",
      impact: item.impact,
      wcagTags: item.wcagTags,
      help: item.help,
      description: item.description,
      helpUrl: item.helpUrl,
      selector: item.selector,
      htmlSnippet: item.htmlSnippet,
      failureSummary: item.failureSummary,
      fingerprint: sha256(`${item.ruleId}|${canonical}|${item.selector}`),
    });
  }

  // 3) WB-27: Dynamic toast / status message without role="status" or aria-live (4.1.3)
  const toastTrigger = await page.evaluate(() => {
    const btn = document.querySelector("[data-toast-trigger], [data-status-trigger]") as HTMLElement | null;
    if (!btn) return null;
    btn.scrollIntoView({ block: "center", behavior: "instant" });
    const r = btn.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });

  if (toastTrigger) {
    await page.mouse.click(toastTrigger.x, toastTrigger.y).catch(() => {});
    await page.waitForTimeout(200);
    const badToast = await page.evaluate(() => {
      const toast = document.querySelector("[data-toast], .toast-message, #wb-toast") as HTMLElement | null;
      if (!toast) return null;
      const st = window.getComputedStyle(toast);
      if (st.display === "none" || st.visibility === "hidden" || toast.getBoundingClientRect().height === 0) {
        return null;
      }
      const hasLive = Boolean(
        toast.getAttribute("role") === "status" ||
          toast.getAttribute("role") === "alert" ||
          toast.getAttribute("aria-live") ||
          toast.closest("[role='status'], [role='alert'], [aria-live]")
      );
      if (!hasLive) {
        return {
          selector: toast.id ? `#${toast.id}` : ".toast-message",
          html: toast.outerHTML.slice(0, 260),
        };
      }
      return null;
    });
    if (badToast) {
      found.push({
        pageUrl,
        ruleId: "sim-unannounced-toast",
        sourceLayer: "flow-simulation",
        viewport: "desktop",
        impact: "serious",
        wcagTags: ["wcag21aa", "wcag413"],
        help: "Dynamic toast/status message appears without role='status' or aria-live",
        description:
          "WCAG 2.1/2.2 AA (4.1.3 Status Messages) requires dynamic confirmations like 'Added to cart' to announce via role='status' or aria-live without stealing focus.",
        helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html",
        selector: badToast.selector,
        htmlSnippet: badToast.html,
        failureSummary: `Status message ${badToast.selector} appeared visually with no role="status", role="alert", or aria-live region.`,
        fingerprint: sha256(`sim-unannounced-toast|${canonical}|${badToast.selector}`),
      });
    }
  }

  // 4) WB-41: Custom role="button" that responds to mouse click but ignores Enter/Space (2.1.1)
  const customRoleBtn = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll("[role='button']"));
    for (const el of els) {
      const tag = el.tagName.toLowerCase();
      if (tag === "button" || tag === "a" || tag === "input") continue;
      const h = el as HTMLElement;
      if (h.tabIndex < 0) continue;
      const st = window.getComputedStyle(h);
      if (st.display === "none" || st.visibility === "hidden") continue;
      h.scrollIntoView({ block: "center", behavior: "instant" });
      const r = h.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      h.focus();
      return {
        selector: h.id ? `${tag}#${h.id}` : `${tag}[role='button']`,
        html: h.outerHTML.slice(0, 260),
        beforeSnap: `${h.textContent}|${h.getAttribute("aria-pressed")}|${h.getAttribute("aria-expanded")}|${h.className}`,
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
      };
    }
    return null;
  });

  if (customRoleBtn) {
    await page.keyboard.press("Enter").catch(() => {});
    await page.keyboard.press("Space").catch(() => {});
    await page.waitForTimeout(120);
    const afterKeys = await page.evaluate((sel) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return null;
      return `${el.textContent}|${el.getAttribute("aria-pressed")}|${el.getAttribute("aria-expanded")}|${el.className}`;
    }, customRoleBtn.selector);

    if (afterKeys === customRoleBtn.beforeSnap) {
      await page.locator(customRoleBtn.selector).first().click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(120);
      const afterClick = await page.evaluate((sel) => {
        const el = document.querySelector(sel) as HTMLElement | null;
        if (!el) return null;
        return `${el.textContent}|${el.getAttribute("aria-pressed")}|${el.getAttribute("aria-expanded")}|${el.className}`;
      }, customRoleBtn.selector);

      if (afterClick && afterClick !== customRoleBtn.beforeSnap) {
        found.push({
          pageUrl,
          ruleId: "sim-role-button-no-keyboard",
          sourceLayer: "keyboard-focus",
          viewport: "desktop",
          impact: "critical",
          wcagTags: ["wcag2a", "wcag211"],
          help: "Custom role='button' responds to mouse click but ignores Enter and Space keys",
          description:
            "Non-native elements with role='button' do not inherit keyboard activation from the browser and must explicitly handle Enter and Space keydown events.",
          helpUrl: "https://www.w3.org/WAI/ARIA/apg/patterns/button/",
          selector: customRoleBtn.selector,
          htmlSnippet: customRoleBtn.html,
          failureSummary: `Control ${customRoleBtn.selector} changed state on mouse click but did not respond to keyboard Enter or Space.`,
          fingerprint: sha256(`sim-role-button-no-keyboard|${canonical}|${customRoleBtn.selector}`),
        });
      }
    }
  }

  // 5) WB-30: Infinite animation ignoring prefers-reduced-motion: reduce (2.2.2 / 2.3.3 Vestibular)
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(120);
  const badMotion = await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      if (el.getAttribute("role") === "progressbar") continue;
      const st = window.getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") continue;
      if (
        st.animationName &&
        st.animationName !== "none" &&
        st.animationIterationCount === "infinite" &&
        st.animationPlayState !== "paused" &&
        parseFloat(st.animationDuration || "0") > 0
      ) {
        const r = el.getBoundingClientRect();
        if (r.width < 12 || r.height < 12) continue;
        return {
          selector: el.id ? `${el.tagName.toLowerCase()}#${el.id}` : el.tagName.toLowerCase(),
          html: el.outerHTML.slice(0, 260),
          anim: st.animationName,
        };
      }
    }
    return null;
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });

  if (badMotion) {
    found.push({
      pageUrl,
      ruleId: "sim-ignores-reduced-motion",
      sourceLayer: "reflow-touch",
      viewport: "desktop",
      impact: "moderate",
      wcagTags: ["wcag2a", "wcag222", "wcag233"],
      help: `Infinite CSS animation ("${badMotion.anim}") ignores prefers-reduced-motion: reduce`,
      description:
        "Continuous motion that ignores the OS 'Reduce motion' setting can trigger vertigo, migraines, and nausea for users with vestibular disorders.",
      helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html",
      selector: badMotion.selector,
      htmlSnippet: badMotion.html,
      failureSummary: `Animation "${badMotion.anim}" stayed infinite and running under emulated prefers-reduced-motion: reduce.`,
      fingerprint: sha256(`sim-ignores-reduced-motion|${canonical}|${badMotion.selector}`),
    });
  }

  // 6) WB-42: Mobile landscape orientation lock (WCAG 2.1/2.2 AA 1.3.4 Wheelchair / Mounted-Tablet)
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(150);
  const orientationLock = await page.evaluate(() => {
    const main = document.querySelector("main") as HTMLElement | null;
    if (main) {
      const mSt = window.getComputedStyle(main);
      if (mSt.display === "none" || mSt.visibility === "hidden") {
        return {
          selector: "main",
          html: main.outerHTML.slice(0, 260),
          reason: "<main> content became hidden in 844x390 landscape orientation.",
        };
      }
    }
    const rotateRe = /rotate\s+(your\s+)?(device|phone|screen|tablet)|portrait\s+mode\s+only|switch\s+to\s+portrait/i;
    for (const el of Array.from(document.querySelectorAll("div, section, p, aside"))) {
      const st = window.getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") continue;
      if (st.position !== "fixed" && st.position !== "absolute") continue;
      const r = el.getBoundingClientRect();
      if (r.width < 200 || r.height < 120) continue;
      const txt = (el.textContent || "").trim();
      if (rotateRe.test(txt)) {
        return {
          selector: el.id ? `${el.tagName.toLowerCase()}#${el.id}` : el.tagName.toLowerCase(),
          html: el.outerHTML.slice(0, 260),
          reason: `Orientation blocker overlay appeared at 844x390 landscape: "${txt.slice(0, 100)}".`,
        };
      }
    }
    return null;
  });
  await page.setViewportSize({ width: 1280, height: 800 });

  if (orientationLock) {
    found.push({
      pageUrl,
      ruleId: "sim-orientation-lock",
      sourceLayer: "reflow-touch",
      viewport: "mobile",
      impact: "critical",
      wcagTags: ["wcag21aa", "wcag134"],
      help: "Page blocks landscape orientation (locks out wheelchair-mounted tablets)",
      description:
        "WCAG 2.1/2.2 AA (1.3.4 Orientation) prohibits locking content to portrait-only because users with tablets mounted to wheelchairs cannot rotate their screen.",
      helpUrl: "https://www.w3.org/WAI/WCAG22/Understanding/orientation.html",
      selector: orientationLock.selector,
      htmlSnippet: orientationLock.html,
      failureSummary: orientationLock.reason,
      fingerprint: sha256(`sim-orientation-lock|${canonical}|${orientationLock.selector}`),
    });
  }

  const fullWcag22Findings = await runFullWcag22CriteriaChecks(page, pageUrl, canonical);
  found.push(...fullWcag22Findings);

  return found;
}
