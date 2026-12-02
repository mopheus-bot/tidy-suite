/**
 * v0.11.14 (2026-08-26) — lock-in test: NO libraries that require runtime
 * WebAssembly code generation in the production request path.
 *
 * The v0.11.14 commit moved the production PDF route to `@react-pdf/renderer`
 * and was deployed live — every PDF request 500'd with:
 *
 *   Aborted(CompileError: WebAssembly.instantiate(): Wasm code generation
 *   disallowed by embedder)
 *
 * Cloudflare Workers (V8 isolates) disallow `WebAssembly.instantiate()`
 * at runtime by default. Any library that JIT-compiles WASM at runtime is
 * silently broken in the Worker. The canonical offender is
 * `@react-pdf/renderer` (uses Facebook's Yoga flexbox engine, a WASM
 * module requiring runtime instantiation).
 *
 * The v0.11.14 proper fix (same day, 2026-08-26) replaced the route with
 * an HTML renderer in `app/src/lib/pdf-html.ts` that uses the browser's
 * print-to-PDF dialog. The v5 React-PDF components are preserved in
 * `app/src/lib/pdf-v5.tsx` as the offline design archive (runnable via
 * `pnpm exec tsx scripts/render-v5-all.mjs`).
 *
 * See `docs/PDF-PLAN.md` for the full v0.11.14 retro + the 3 paths back
 * to `@react-pdf/renderer` / Yoga (all off-Worker: DO render with
 * `[[rules]] type = "CompiledWASM"`, external PDF service, scheduled
 * cron → R2).
 *
 * This test file enforces the rule structurally. The 7 §s:
 *
 *   §1 — `app/AGENTS.md` documents the rule (PDF stack bullet + rule #13)
 *   §2 — Production source does NOT call `WebAssembly.instantiate` /
 *         `WebAssembly.compile` / `new WebAssembly.Module` in the runtime path
 *   §3 — Production source does NOT import `pdf-v5` (the offline-only archive)
 *   §4 — `app/src/lib/pdf-html.ts` IS the production PDF renderer
 *   §5 — `@react-pdf/renderer` and `react` are in `devDependencies` (NOT
 *         `dependencies`) — the library is for the offline design archive only
 *   §6 — `wrangler.toml` has no `[[rules]]` for WASM (pre-compiled WASM
 *         bundle isn't being used in production today)
 *   §7 — `docs/PDF-PLAN.md` exists + references the v0.11.14 retro + the
 *         3 paths back to Yoga
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

// Vitest runs the test from inside the app/ dir, so __dirname is
// `app/src/__tests__`. We want app/ as APP_ROOT and the parent (the
// git repo root) as REPO_ROOT.
const REPO_ROOT = join(__dirname, "..", "..", "..");
const APP_ROOT = join(__dirname, "..", "..");

// §2 — production source scanner. Strips comments + strings before
// grepping for the forbidden runtime-WASM API calls. This avoids
// false positives on documentation that mentions the APIs by name
// (like the comment block at the top of THIS test file).
const stripCommentsAndStrings = (src: string): string =>
  src
    // Strip /* ... */ block comments (multi-line, non-greedy)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    // Strip // ... line comments
    .replace(/^\s*\/\/.*$/gm, "")
    // Strip "string" and 'string' literals (simple, doesn't handle escapes)
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    // Strip `template ${...} string` literals — keep only the static parts
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');

const walkSrc = (dir: string, acc: string[] = []): string[] => {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "__tests__" || entry === "dist") continue;
    // Transient fixture written by scripts/__tests__/ci-guard-raw-queries.test.ts
    // into src/routes/ and deleted again. Vitest runs test FILES in parallel, so
    // this walk can observe the fixture mid-lifecycle and then fail to read it
    // (ENOENT) when it is deleted between the walk and the read. Skip it — it
    // is a test fixture, never production source.
    if (entry.startsWith("__ci_guard_")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkSrc(full, acc);
    else if (/\.(ts|tsx|mjs|js)$/.test(entry)) acc.push(full);
  }
  return acc;
};

describe("v0.11.14 (2026-08-26) — NO runtime WebAssembly in the production request path", () => {
  it("§1 — app/AGENTS.md documents the rule (PDF stack bullet + rule #13)", () => {
    const agents = readFileSync(join(APP_ROOT, "AGENTS.md"), "utf8");
    // The PDF stack bullet must call out the HTML renderer + the v5 archive
    expect(agents).toMatch(/HTML is the production renderer.*pdf-html\.ts/s);
    expect(agents).toMatch(/v5 design work.*pdf-v5\.tsx.*offline design archive/s);
    // Rule #13 must be present
    expect(agents).toMatch(/13\.\s+\*\*NO libraries that require runtime WebAssembly code generation/);
    // Rule #13 must mention the 4 allow-list patterns
    expect(agents).toMatch(/Allow-list patterns/);
    expect(agents).toMatch(/pure-JS library/);
    expect(agents).toMatch(/pre-compiled `\.wasm`.*`\[\[rules\]\]`/);
    expect(agents).toMatch(/off-Worker/);
    // The browser print-to-PDF pattern — present in either "HTML + browser
    // print-to-PDF" (the allow-list bullet) or "browser's print-to-PDF dialog"
    // (the rule #13 description).
    expect(agents).toMatch(/browser.{0,5}print-to-PDF/);
  });

  it("§2 — production source does NOT call WebAssembly.instantiate / .compile / new Module in the runtime path", () => {
    const sources = walkSrc(join(APP_ROOT, "src"));
    const violations: { file: string; line: number; snippet: string; api: string }[] = [];
    for (const file of sources) {
      const raw = readFileSync(file, "utf8");
      const stripped = stripCommentsAndStrings(raw);
      const lines = stripped.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        // Forbidden runtime-WASM API calls
        const apis = [
          /\bWebAssembly\.instantiate\s*\(/,
          /\bWebAssembly\.compile\s*\(/,
          /\bnew\s+WebAssembly\.Module\s*\(/,
        ];
        for (const re of apis) {
          const m = line.match(re);
          if (m) {
            violations.push({
              file: file.replace(REPO_ROOT + "/", ""),
              line: i + 1,
              snippet: line.trim().slice(0, 120),
              api: m[0],
            });
          }
        }
      }
    }
    if (violations.length > 0) {
      const summary = violations
        .map((v) => `  ${v.file}:${v.line}  ${v.api}  →  ${v.snippet}`)
        .join("\n");
      throw new Error(
        `Found ${violations.length} runtime-WASM API call(s) in production source:\n${summary}\n\n` +
          `Cloudflare Workers disallow WebAssembly.instantiate() at runtime by default. ` +
          `See docs/PDF-PLAN.md §1 for the v0.11.14 retro + the 4 allow-list patterns.`
      );
    }
  });

  it("§3 — production source does NOT import the offline-only pdf-v5 archive", () => {
    const sources = walkSrc(join(APP_ROOT, "src"));
    const violations: string[] = [];
    for (const file of sources) {
      const raw = readFileSync(file, "utf8");
      // Look for the v5 wrapper imports — these are the offline-only
      // React-PDF components. Production routes must use the HTML renderer.
      if (/from\s+["']\.\.?\/.*pdf-v5["']/.test(raw)) {
        violations.push(file.replace(REPO_ROOT + "/", ""));
      }
      if (/from\s+["']\.\.?\/.*pdf-v4["']/.test(raw)) {
        violations.push(file.replace(REPO_ROOT + "/", ""));
      }
    }
    if (violations.length > 0) {
      throw new Error(
        `Production source imports the offline-only pdf-v5 archive:\n  ${violations.join("\n  ")}\n\n` +
          `pdf-v5 is the offline design archive. Production routes must use app/src/lib/pdf-html.ts. ` +
          `See docs/PDF-PLAN.md §1.3 for the v5-as-archive rule.`
      );
    }
  });

  it("§4 — app/src/lib/pdf-html.ts IS the production PDF renderer", () => {
    expect(existsSync(join(APP_ROOT, "src/lib/pdf-html.ts"))).toBe(true);
    const html = readFileSync(join(APP_ROOT, "src/lib/pdf-html.ts"), "utf8");
    // Must export the 3 doc type renderers + 2 v3-input drop-ins
    expect(html).toMatch(/export\s+function\s+renderProposalHTML/);
    expect(html).toMatch(/export\s+function\s+renderInvoiceHTML/);
    expect(html).toMatch(/export\s+function\s+renderContractHTML/);
    expect(html).toMatch(/export\s+function\s+renderBidProposalHTMLFromV3/);
    expect(html).toMatch(/export\s+function\s+renderInvoiceHTMLFromV3/);
  });

  it("§5 — @react-pdf/renderer and react are in devDependencies, not dependencies", () => {
    const pkg = JSON.parse(readFileSync(join(APP_ROOT, "package.json"), "utf8"));
    const deps = Object.keys(pkg.dependencies ?? {});
    const devDeps = Object.keys(pkg.devDependencies ?? {});
    // The library is for the offline design archive only; it must NOT be a production dep
    expect(deps).not.toContain("@react-pdf/renderer");
    expect(deps).not.toContain("react");
    expect(deps).not.toContain("@types/react");
    // But it must still be available for the offline render
    expect(devDeps).toContain("@react-pdf/renderer");
    expect(devDeps).toContain("react");
  });

  it("§6 — wrangler.toml has no [[rules]] for WASM (pre-compiled bundle isn't being used in production today)", () => {
    const wrangler = readFileSync(join(APP_ROOT, "wrangler.toml"), "utf8");
    // If we ever add a CompiledWASM rule, this test fails and the dev must
    // verify the bundle is actually pre-compiled + the runtime can instantiate
    // it without JIT compilation. See docs/PDF-PLAN.md §3.1 Path 1 for the
    // right way to add this rule.
    expect(wrangler).not.toMatch(/type\s*=\s*"CompiledWASM"/);
  });

  it("§7 — docs/PDF-PLAN.md exists + references the v0.11.14 retro + the 3 paths back to Yoga", () => {
    const plan = readFileSync(join(REPO_ROOT, "docs/PDF-PLAN.md"), "utf8");
    expect(plan).toMatch(/^# PDF-PLAN\.md/m);
    expect(plan).toMatch(/v0\.11\.14/);
    expect(plan).toMatch(/@react-pdf\/renderer/);
    expect(plan).toMatch(/Yoga/);
    // The 3 paths back to Yoga
    expect(plan).toMatch(/Path 1/);
    expect(plan).toMatch(/Path 2/);
    expect(plan).toMatch(/Path 3/);
    expect(plan).toMatch(/CompiledWASM/);
    expect(plan).toMatch(/External PDF service|Documenso|PDFShift|Browserless/);
    expect(plan).toMatch(/cron/);
    // The 4 allow-list patterns from AGENTS.md rule #13 must be referenced
    expect(plan).toMatch(/pure-JS|pure JS/);
    expect(plan).toMatch(/pre-compiled.*\.wasm|CompiledWASM/);
    expect(plan).toMatch(/off-Worker/);
    expect(plan).toMatch(/HTML \+ browser print-to-PDF/);
  });
});
