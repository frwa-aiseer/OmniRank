/**
 * Pre-commit & CLI Schema/API Auto-Fixer (`bun run autofix:schema`).
 *
 * Automatically resolves:
 * 1. Misspelled or outdated `.from("<table_name>")` references against the real
 *    auto-generated PostgreSQL tables in `src/types/generated/database.types.ts`
 *    (using exact alias rules + token/Levenshtein similarity).
 * 2. OpenAPI / API client drift whenever `src/shared/api-schemas.ts` changes
 *    (automatically runs `bun run gen:api-client`).
 *
 * Usage:
 *   bun run autofix:schema           # scans staged TS/TSX files (used by .githooks/pre-commit)
 *   bun run autofix:schema --all     # scans all files in src/
 */

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildOpenApiDocument } from "./generate-openapi.ts";

const DB_TYPES_PATH = path.resolve(process.cwd(), "src/types/generated/database.types.ts");
const OPENAPI_PATH = path.resolve(process.cwd(), "openapi/omnirank.openapi.json");

const KNOWN_TABLE_ALIASES: Record<string, string> = {
  article_outlines: "content_outlines",
  billing_subscriptions: "org_subscriptions",
  organization_subscriptions: "org_subscriptions",
  content_opportunities: "opportunities",
  brand_policies: "brand_editorial_policies",
  keyword_research: "keyword_sets",
};

export function loadRealTableNames(dbTypesPath = DB_TYPES_PATH): string[] {
  if (!fs.existsSync(dbTypesPath)) return [];
  const content = fs.readFileSync(dbTypesPath, "utf8");
  const tablesBlockMatch = content.match(/Tables:\s*\{([\s\S]*?)\n    \};\n    Views:/);
  if (!tablesBlockMatch) return [];
  const names: string[] = [];
  const regex = /^      ([a-z0-9_]+): \{$/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(tablesBlockMatch[1])) !== null) {
    names.push(match[1]);
  }
  return names;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

export function findClosestTableName(candidate: string, realTables: string[]): string | null {
  const tableSet = new Set(realTables);
  if (tableSet.has(candidate)) return null; // already valid

  // 1. Deterministic known alias map
  const aliased = KNOWN_TABLE_ALIASES[candidate];
  if (aliased && tableSet.has(aliased)) return aliased;

  // 2. Exact suffix / token match (e.g., "content_opportunities" -> "opportunities")
  const candidateTokens = new Set(candidate.split("_").filter(Boolean));
  let bestMatch: { name: string; score: number } | null = null;

  for (const table of realTables) {
    const dist = levenshtein(candidate, table);
    const maxLen = Math.max(candidate.length, table.length);
    const charSim = 1 - dist / maxLen;

    const tableTokens = table.split("_").filter(Boolean);
    const overlap = tableTokens.filter((t) => candidateTokens.has(t)).length;
    const tokenSim = overlap / Math.max(candidateTokens.size, tableTokens.length);

    // High confidence threshold so we NEVER rewrite unrelated strings
    const score = Math.max(charSim, tokenSim * 0.9);
    if (score >= 0.72 && (!bestMatch || score > bestMatch.score)) {
      bestMatch = { name: table, score };
    }
  }

  return bestMatch ? bestMatch.name : null;
}

export function autofixTableNamesInSource(
  source: string,
  realTables: string[]
): { updated: string; fixes: Array<{ from: string; to: string }> } {
  const fixes: Array<{ from: string; to: string }> = [];
  const tableSet = new Set(realTables);

  // Only inspect `.from("...")` or `.from('...')` Supabase table queries
  const updated = source.replace(/(\.from\(\s*)(["'])([a-z0-9_]+)\2(\s*\))/g, (full, prefix, quote, tableName, suffix) => {
    if (tableSet.has(tableName)) return full;
    const suggestion = findClosestTableName(tableName, realTables);
    if (!suggestion) return full;
    fixes.push({ from: tableName, to: suggestion });
    return `${prefix}${quote}${suggestion}${quote}${suffix}`;
  });

  return { updated, fixes };
}

function getTargetFiles(scanAll: boolean): string[] {
  if (scanAll) {
    const out = execSync('find src -type f \\( -name "*.ts" -o -name "*.tsx" \\)', { encoding: "utf8" }).trim();
    return out ? out.split("\n").filter((f) => !f.includes("src/types/generated/") && !f.includes("__tests__")) : [];
  }
  try {
    const out = execSync("git diff --cached --name-only --diff-filter=ACM", { encoding: "utf8" }).trim();
    return out
      ? out
          .split("\n")
          .filter((f) => /\.(ts|tsx)$/.test(f) && !f.includes("src/types/generated/") && !f.includes("__tests__"))
      : [];
  } catch {
    return [];
  }
}

function main() {
  const scanAll = process.argv.includes("--all");
  const restage = process.argv.includes("--restage");
  const realTables = loadRealTableNames();

  if (realTables.length === 0) {
    console.warn("[autofix:schema] Warning: database.types.ts not found or empty; skipping table auto-fix.");
    return;
  }

  const files = getTargetFiles(scanAll);
  let totalFixes = 0;

  for (const relPath of files) {
    const absPath = path.resolve(process.cwd(), relPath);
    if (!fs.existsSync(absPath)) continue;
    const original = fs.readFileSync(absPath, "utf8");
    const { updated, fixes } = autofixTableNamesInSource(original, realTables);
    if (fixes.length > 0 && updated !== original) {
      fs.writeFileSync(absPath, updated, "utf8");
      totalFixes += fixes.length;
      for (const fix of fixes) {
        console.log(`[autofix:schema] Auto-fixed "${fix.from}" -> "${fix.to}" in ${relPath}`);
      }
      if (restage) {
        execSync(`git add "${relPath}"`);
      }
    }
  }

  // Auto-sync OpenAPI spec + generated API client if schemas drifted
  if (fs.existsSync(OPENAPI_PATH)) {
    const committedSpec = fs.readFileSync(OPENAPI_PATH, "utf8");
    const freshSpec = JSON.stringify(buildOpenApiDocument(), null, 2) + "\n";
    if (committedSpec !== freshSpec) {
      console.log("[autofix:schema] Detected OpenAPI drift — auto-regenerating openapi/omnirank.openapi.json & api.types.ts...");
      execSync("bun run gen:api-client", { stdio: "inherit" });
      if (restage) {
        execSync("git add openapi/omnirank.openapi.json src/types/generated/api.types.ts");
      }
    }
  }

  if (totalFixes === 0) {
    console.log(`[autofix:schema] Checked ${files.length} file(s) against ${realTables.length} PostgreSQL tables — all clean.`);
  } else {
    console.log(`[autofix:schema] Auto-fixed ${totalFixes} table reference(s) automatically.`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  main();
}
