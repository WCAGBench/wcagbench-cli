#!/usr/bin/env node
import { runWcagDiscovery, type IssueImpact } from "@wcagbench/engine";

const IMPACT_ORDER: readonly IssueImpact[] = ["minor", "moderate", "serious", "critical"];

function usage() {
  console.log(
    `Usage: wcagbench scan <url> [--fail-on critical|serious|moderate|minor] [--json]`
  );
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 2 || args[0] !== "scan") {
    usage();
    process.exit(1);
  }

  const rawUrl = args[1];
  const jsonMode = args.includes("--json");
  const failIdx = args.indexOf("--fail-on");
  const failThreshold = (failIdx >= 0 ? args[failIdx + 1] : "") as IssueImpact | "";

  const report = await runWcagDiscovery(rawUrl);

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`\nWCAGBench Full WCAG 2.1/2.2 AA Discovery (@wcagbench/engine): ${report.targetUrl}`);
    console.log(
      `Score: ${report.score}/100 | Passed checks: ${report.passesCount} | Issues: ${report.issues.length} (${report.layerStats.beyondBasicAxe} caught beyond static desktop axe)\n`
    );
    if (report.detectedOverlay) {
      console.log(`Overlay widget detected: ${report.detectedOverlay} (audited real underlying DOM)\n`);
    }
    for (const item of report.issues) {
      console.log(
        `[${item.impact.toUpperCase()}] [${item.sourceLayer}/${item.viewport}] ${item.ruleId}: ${item.help}`
      );
      console.log(`  Selector: ${item.selector}`);
    }
    console.log(
      `\nCompare against other free tools on WCAGBench -> ${process.env.WCAGBENCH_URL || "https://wcagbench.com"}/wcagbench`
    );
  }

  if (failThreshold && IMPACT_ORDER.includes(failThreshold)) {
    const minLevel = IMPACT_ORDER.indexOf(failThreshold);
    const hit = report.issues.some((f) => IMPACT_ORDER.indexOf(f.impact) >= minLevel);
    if (hit) process.exit(2);
  }
}

main().catch((err) => {
  console.error("WCAGBench CLI error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
