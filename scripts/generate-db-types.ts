/**
 * Auto-generates Supabase-compatible TypeScript Database types directly from
 * PostgreSQL metadata (information_schema + pg_catalog).
 *
 * Usage:
 *   PGHOST=/tmp PGPORT=5432 PGUSER=$(whoami) PGDATABASE=omnirank_test bun run gen:db-types
 *   # or with DATABASE_URL=... bun run gen:db-types
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const OUTPUT_PATH = path.resolve(process.cwd(), "src/types/generated/database.types.ts");

function runPsqlJson<T>(sql: string): T {
  const args = process.env.DATABASE_URL
    ? [process.env.DATABASE_URL, "-At", "-v", "ON_ERROR_STOP=1", "-c", sql]
    : ["-At", "-v", "ON_ERROR_STOP=1", "-c", sql];

  const env = {
    ...process.env,
    PGHOST: process.env.PGHOST || "/tmp",
    PGPORT: process.env.PGPORT || "5432",
    PGUSER: process.env.PGUSER || process.env.USER || "postgres",
    PGDATABASE: process.env.PGDATABASE || "omnirank_test",
  };

  const out = execFileSync("psql", args, {
    encoding: "utf8",
    env,
    maxBuffer: 20 * 1024 * 1024,
  }).trim();

  if (!out) return [] as unknown as T;
  return JSON.parse(out) as T;
}

interface EnumRow {
  enum_name: string;
  enum_values: string[];
}

interface ColumnRow {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: "YES" | "NO";
  column_default: string | null;
}

interface FunctionRow {
  func_name: string;
  arg_names: string[] | null;
  arg_types: string[] | null;
  return_type: string;
}

function mapPgTypeToTs(udtName: string, dataType: string, enumNames: Set<string>): string {
  // Array types in Postgres have udt_name prefixed with "_"
  if (dataType === "ARRAY" || udtName.startsWith("_")) {
    const inner = udtName.startsWith("_") ? udtName.slice(1) : udtName;
    const innerTs = mapPgTypeToTs(inner, inner, enumNames);
    return `(${innerTs})[]`;
  }

  if (enumNames.has(udtName)) {
    return `Database["public"]["Enums"]["${udtName}"]`;
  }

  switch (udtName) {
    case "uuid":
    case "text":
    case "varchar":
    case "bpchar":
    case "char":
    case "citext":
    case "inet":
    case "cidr":
    case "macaddr":
    case "date":
    case "time":
    case "timetz":
    case "timestamp":
    case "timestamptz":
    case "interval":
    case "bytea":
    case "vector":
    case "tsvector":
      return "string";
    case "int2":
    case "int4":
    case "int8":
    case "float4":
    case "float8":
    case "numeric":
    case "decimal":
    case "oid":
      return "number";
    case "bool":
      return "boolean";
    case "json":
    case "jsonb":
      return "Json";
    case "void":
      return "undefined";
    default:
      if (dataType === "integer" || dataType === "bigint" || dataType === "numeric" || dataType === "double precision") {
        return "number";
      }
      if (dataType === "boolean") return "boolean";
      if (dataType === "json" || dataType === "jsonb") return "Json";
      return "unknown";
  }
}

function mapArgTypeToTs(pgType: string, enumNames: Set<string>): string {
  const normalized = pgType.trim().toLowerCase();
  if (normalized.endsWith("[]")) {
    const inner = normalized.slice(0, -2);
    return `(${mapArgTypeToTs(inner, enumNames)})[]`;
  }
  if (enumNames.has(normalized)) {
    return `Database["public"]["Enums"]["${normalized}"]`;
  }
  if (
    normalized.includes("char") ||
    normalized === "text" ||
    normalized === "uuid" ||
    normalized.includes("timestamp") ||
    normalized === "date" ||
    normalized === "interval"
  ) {
    return "string";
  }
  if (
    normalized.includes("int") ||
    normalized === "numeric" ||
    normalized === "real" ||
    normalized === "double precision"
  ) {
    return "number";
  }
  if (normalized === "boolean" || normalized === "bool") return "boolean";
  if (normalized === "json" || normalized === "jsonb") return "Json";
  return "unknown";
}

function generate(): void {
  const enums = runPsqlJson<EnumRow[]>(`
    SELECT COALESCE(json_agg(t ORDER BY t.enum_name), '[]'::json)
    FROM (
      SELECT
        pg_type.typname AS enum_name,
        array_agg(pg_enum.enumlabel ORDER BY pg_enum.enumsortorder) AS enum_values
      FROM pg_type
      JOIN pg_enum ON pg_enum.enumtypid = pg_type.oid
      JOIN pg_namespace ON pg_namespace.oid = pg_type.typnamespace
      WHERE pg_namespace.nspname = 'public'
      GROUP BY pg_type.typname
    ) t;
  `);

  const columns = runPsqlJson<ColumnRow[]>(`
    SELECT COALESCE(json_agg(c ORDER BY c.table_name, c.ordinal_position), '[]'::json)
    FROM (
      SELECT
        c.table_name,
        c.column_name,
        c.data_type,
        c.udt_name,
        c.is_nullable,
        c.column_default,
        c.ordinal_position
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema
       AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND t.table_type = 'BASE TABLE'
    ) c;
  `);

  const functions = runPsqlJson<FunctionRow[]>(`
    SELECT COALESCE(json_agg(f ORDER BY f.func_name), '[]'::json)
    FROM (
      SELECT
        p.proname AS func_name,
        p.proargnames AS arg_names,
        ARRAY(
          SELECT format_type(t.oid, NULL)
          FROM unnest(p.proargtypes) WITH ORDINALITY AS a(type_oid, ord)
          JOIN pg_type t ON t.oid = a.type_oid
          ORDER BY a.ord
        ) AS arg_types,
        format_type(p.prorettype, NULL) AS return_type
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.prokind = 'f'
        AND p.prorettype <> 'trigger'::regtype
        AND p.proname NOT LIKE 'vector%'
        AND p.proname NOT LIKE 'halfvec%'
        AND p.proname NOT LIKE 'sparsevec%'
        AND p.proname NOT LIKE 'ivfflat%'
        AND p.proname NOT LIKE 'hnsw%'
        AND p.proname NOT LIKE 'l2_%'
        AND p.proname NOT LIKE 'l1_%'
        AND p.proname NOT LIKE 'cosine_%'
        AND p.proname NOT LIKE 'inner_%'
        AND p.proname NOT LIKE 'hamming_%'
        AND p.proname NOT LIKE 'jaccard_%'
        AND p.proname NOT LIKE 'binary_%'
        AND p.proname NOT LIKE 'subvector%'
        AND p.proname NOT LIKE 'avg%'
        AND p.proname NOT LIKE 'sum%'
        AND p.proname NOT LIKE 'array_to_%'
        AND p.proname NOT LIKE 'gin_%'
        AND p.proname NOT LIKE 'gtrgm_%'
        AND p.proname NOT LIKE 'similarity%'
        AND p.proname NOT LIKE 'show_%'
        AND p.proname NOT LIKE 'set_limit%'
        AND p.proname NOT LIKE 'word_similarity%'
        AND p.proname NOT LIKE 'strict_word_%'
        AND p.proname NOT LIKE 'uuid_%'
        AND p.proname NOT LIKE 'gen_random_%'
        AND p.proname NOT LIKE 'armor%'
        AND p.proname NOT LIKE 'dearmor%'
        AND p.proname NOT LIKE 'crypt%'
        AND p.proname NOT LIKE 'digest%'
        AND p.proname NOT LIKE 'hmac%'
        AND p.proname NOT LIKE 'pgp_%'
        AND p.proname NOT LIKE 'encrypt%'
        AND p.proname NOT LIKE 'decrypt%'
        AND p.proname NOT LIKE 'gen_salt%'
        AND p.proname NOT LIKE 'citext%'
        AND p.proname NOT LIKE 'regexp_%'
    ) f;
  `);

  const enumNames = new Set(enums.map((e) => e.enum_name));

  // Group columns by table
  const tables = new Map<string, ColumnRow[]>();
  for (const col of columns) {
    const list = tables.get(col.table_name) ?? [];
    list.push(col);
    tables.set(col.table_name, list);
  }

  // Deduplicate overloaded functions by name (pick first signature)
  const uniqueFunctions = new Map<string, FunctionRow>();
  for (const fn of functions) {
    if (!uniqueFunctions.has(fn.func_name)) {
      uniqueFunctions.set(fn.func_name, fn);
    }
  }

  const lines: string[] = [];
  lines.push("/* eslint-disable */");
  lines.push("/**");
  lines.push(" * AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.");
  lines.push(" * Generated by `scripts/generate-db-types.ts` from PostgreSQL schema metadata.");
  lines.push(" * Re-run with: `bun run gen:db-types`");
  lines.push(" */");
  lines.push("");
  lines.push("export type Json =");
  lines.push("  | string");
  lines.push("  | number");
  lines.push("  | boolean");
  lines.push("  | null");
  lines.push("  | { [key: string]: Json | undefined }");
  lines.push("  | Json[];");
  lines.push("");
  lines.push("export interface Database {");
  lines.push("  public: {");
  lines.push("    Tables: {");

  for (const [tableName, cols] of Array.from(tables.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`      ${tableName}: {`);
    lines.push("        Row: {");
    for (const c of cols) {
      const baseTs = mapPgTypeToTs(c.udt_name, c.data_type, enumNames);
      const nullable = c.is_nullable === "YES" ? " | null" : "";
      lines.push(`          ${c.column_name}: ${baseTs}${nullable};`);
    }
    lines.push("        };");

    lines.push("        Insert: {");
    for (const c of cols) {
      const baseTs = mapPgTypeToTs(c.udt_name, c.data_type, enumNames);
      const isOptional = c.is_nullable === "YES" || c.column_default !== null;
      const nullable = c.is_nullable === "YES" ? " | null" : "";
      lines.push(`          ${c.column_name}${isOptional ? "?" : ""}: ${baseTs}${nullable};`);
    }
    lines.push("        };");

    lines.push("        Update: {");
    for (const c of cols) {
      const baseTs = mapPgTypeToTs(c.udt_name, c.data_type, enumNames);
      const nullable = c.is_nullable === "YES" ? " | null" : "";
      lines.push(`          ${c.column_name}?: ${baseTs}${nullable};`);
    }
    lines.push("        };");
    lines.push("        Relationships: [];");
    lines.push("      };");
  }

  lines.push("    };");
  lines.push("    Views: {");
  lines.push("      [_ in never]: never;");
  lines.push("    };");
  lines.push("    Functions: {");

  for (const [funcName, fn] of Array.from(uniqueFunctions.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const argTypes = fn.arg_types ?? [];
    const argNames = fn.arg_names ?? [];
    lines.push(`      ${funcName}: {`);
    if (argTypes.length === 0) {
      lines.push("        Args: Record<PropertyKey, never>;");
    } else {
      lines.push("        Args: {");
      argTypes.forEach((pgType, idx) => {
        const argName = argNames[idx] && argNames[idx].trim() ? argNames[idx].trim() : `arg_${idx + 1}`;
        lines.push(`          ${argName}?: ${mapArgTypeToTs(pgType, enumNames)} | null;`);
      });
      lines.push("        };");
    }
    lines.push(`        Returns: ${mapArgTypeToTs(fn.return_type, enumNames)};`);
    lines.push("      };");
  }

  lines.push("    };");
  lines.push("    Enums: {");
  if (enums.length === 0) {
    lines.push("      [_ in never]: never;");
  } else {
    for (const e of enums) {
      const union = e.enum_values.map((v) => JSON.stringify(v)).join(" | ");
      lines.push(`      ${e.enum_name}: ${union};`);
    }
  }
  lines.push("    };");
  lines.push("    CompositeTypes: {");
  lines.push("      [_ in never]: never;");
  lines.push("    };");
  lines.push("  };");
  lines.push("}");
  lines.push("");
  lines.push("export type Tables<T extends keyof Database[\"public\"][\"Tables\"]> =");
  lines.push("  Database[\"public\"][\"Tables\"][T][\"Row\"];");
  lines.push("");
  lines.push("export type TablesInsert<T extends keyof Database[\"public\"][\"Tables\"]> =");
  lines.push("  Database[\"public\"][\"Tables\"][T][\"Insert\"];");
  lines.push("");
  lines.push("export type TablesUpdate<T extends keyof Database[\"public\"][\"Tables\"]> =");
  lines.push("  Database[\"public\"][\"Tables\"][T][\"Update\"];");
  lines.push("");
  lines.push("export type Enums<T extends keyof Database[\"public\"][\"Enums\"]> =");
  lines.push("  Database[\"public\"][\"Enums\"][T];");
  lines.push("");

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, lines.join("\n"), "utf8");

  console.log(
    `[gen:db-types] Generated ${OUTPUT_PATH} (${tables.size} tables, ${uniqueFunctions.size} RPC functions, ${enums.length} enums).`
  );
}

generate();
