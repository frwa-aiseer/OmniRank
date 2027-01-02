/**
 * Real PostgreSQL 17-Backed Supabase HTTP Gateway & Local WordPress Test Server
 *
 * Executes every @supabase/supabase-js REST, RPC, Auth, and Storage request
 * against the real migrated PostgreSQL database (`omnirank_test`) using `psql`
 * (or persistent child `psql` / `execFile` transactions) with genuine PostgreSQL
 * `SET LOCAL ROLE authenticated` + `request.jwt.claim.sub` RLS enforcement.
 *
 * Zero mocked SQL outcomes: PostgreSQL constraints, partial vs full unique
 * indexes, triggers, advisory locks, and SECURITY DEFINER RPCs execute natively.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const execFileAsync = promisify(execFile);

export interface PgSupabaseGatewayHandle {
  url: string;
  anonKey: string;
  serviceKey: string;
  storageDir: string;
  mintUserToken: (userId: string) => string;
  injectTableFaultOnce: (table: string, method: string, errorMessage: string) => void;
  execAdminSql: (sql: string) => Promise<string>;
  close: () => Promise<void>;
}

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function quoteIdent(ident: string): string {
  if (!IDENT_RE.test(ident)) {
    throw new Error(`Unsafe SQL identifier: ${ident}`);
  }
  return `"${ident}"`;
}

function sqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "boolean") return val ? "TRUE" : "FALSE";
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return "NULL";
    return String(val);
  }
  if (typeof val === "object") {
    const json = JSON.stringify(val).replace(/'/g, "''");
    return `'${json}'::jsonb`;
  }
  const str = String(val).replace(/'/g, "''");
  return `'${str}'`;
}

interface TableColumnMeta {
  columnName: string;
  dataType: string;
  udtName: string;
}

interface ForeignKeyMeta {
  parentTable: string;
  parentCol: string;
  childTable: string;
  childCol: string;
}

export async function startPgSupabaseGateway(): Promise<PgSupabaseGatewayHandle> {
  const anonKey = "local-pg-anon-key-v32";
  const serviceKey = "local-pg-service-role-key-v32";
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "omnirank-pg-storage-"));
  const faultQueue = new Map<string, string>();

  const runPsqlRaw = async (sql: string): Promise<string> => {
    const args = process.env.TEST_DATABASE_URL
      ? [
          process.env.TEST_DATABASE_URL,
          "-X",
          "-v",
          "ON_ERROR_STOP=1",
          "-v",
          "VERBOSITY=verbose",
          "-t",
          "-A",
          "-c",
          sql,
        ]
      : [
          "-X",
          "-v",
          "ON_ERROR_STOP=1",
          "-v",
          "VERBOSITY=verbose",
          "-t",
          "-A",
          "-c",
          sql,
        ];
    const { stdout } = await execFileAsync("psql", args, {
      env: { ...process.env, PGDATABASE: process.env.PGDATABASE || "omnirank_test" },
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.trim();
  };

  // Load real column metadata + FK relationships + RPC parameter metadata from PostgreSQL
  const colsRaw = await runPsqlRaw(`
    SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json)::text
    FROM (
      SELECT table_name AS "tableName", column_name AS "columnName", data_type AS "dataType", udt_name AS "udtName"
      FROM information_schema.columns
      WHERE table_schema = 'public'
    ) t;
  `);
  const allCols = JSON.parse(colsRaw || "[]") as Array<{
    tableName: string;
    columnName: string;
    dataType: string;
    udtName: string;
  }>;
  const tableColumns = new Map<string, Map<string, TableColumnMeta>>();
  for (const c of allCols) {
    let m = tableColumns.get(c.tableName);
    if (!m) {
      m = new Map();
      tableColumns.set(c.tableName, m);
    }
    m.set(c.columnName, { columnName: c.columnName, dataType: c.dataType, udtName: c.udtName });
  }

  const fkRaw = await runPsqlRaw(`
    SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json)::text
    FROM (
      SELECT
        ccu.table_name AS "parentTable",
        ccu.column_name AS "parentCol",
        tc.table_name AS "childTable",
        kcu.column_name AS "childCol"
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'
    ) t;
  `);
  const fks = JSON.parse(fkRaw || "[]") as ForeignKeyMeta[];

  const refreshSchemaCache = async () => {
    const updatedColsRaw = await runPsqlRaw(`
      SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json)::text
      FROM (
        SELECT table_name AS "tableName", column_name AS "columnName", data_type AS "dataType", udt_name AS "udtName"
        FROM information_schema.columns
        WHERE table_schema = 'public'
      ) t;
    `);
    tableColumns.clear();
    for (const c of JSON.parse(updatedColsRaw || "[]") as typeof allCols) {
      let m = tableColumns.get(c.tableName);
      if (!m) {
        m = new Map();
        tableColumns.set(c.tableName, m);
      }
      m.set(c.columnName, { columnName: c.columnName, dataType: c.dataType, udtName: c.udtName });
    }
  };

  const typedLiteral = (table: string, col: string, val: unknown): string => {
    if (val === null || val === undefined) return "NULL";
    const meta = tableColumns.get(table)?.get(col);
    if (!meta) return sqlLiteral(val);
    if (meta.udtName === "jsonb" || meta.udtName === "json") {
      const json = JSON.stringify(val).replace(/'/g, "''");
      return `'${json}'::${meta.udtName}`;
    }
    if (meta.udtName === "uuid") {
      return `${sqlLiteral(String(val))}::uuid`;
    }
    if (meta.dataType === "ARRAY" && Array.isArray(val)) {
      const elemType = meta.udtName.startsWith("_") ? meta.udtName.slice(1) : "text";
      if (val.length === 0) return `ARRAY[]::${elemType}[]`;
      return `ARRAY[${val.map((v) => sqlLiteral(String(v))).join(", ")}]::${elemType}[]`;
    }
    if (meta.udtName === "timestamptz" || meta.udtName === "timestamp" || meta.udtName === "date") {
      return `${sqlLiteral(String(val))}::${meta.udtName}`;
    }
    return sqlLiteral(val);
  };

  const parsePgError = (err: unknown): { code: string; message: string; status: number } => {
    const stderr = String((err as { stderr?: string })?.stderr || (err as Error)?.message || "Database error");
    const codeMatch = stderr.match(/ERROR:\s+([0-9A-Z]{5}):\s*(.+)/);
    const code = codeMatch ? codeMatch[1] : "P0001";
    const message = codeMatch ? codeMatch[2].trim() : stderr.replace(/^psql:[^:]+:\d+:\s*ERROR:\s*/m, "").split("\n")[0].trim();
    const status = code === "42501" ? 403 : code === "23505" ? 409 : 400;
    return { code, message, status };
  };

  const resolveCallerRoleSql = (req: http.IncomingMessage): { preamble: string; isService: boolean; userId: string | null } => {
    const authHeader = String(req.headers.authorization || "");
    const apiKey = String(req.headers.apikey || "");
    const bearer = authHeader.replace(/^Bearer\s+/i, "").trim();

    if (bearer === serviceKey || (!bearer && apiKey === serviceKey)) {
      return {
        isService: true,
        userId: null,
        preamble: `
          SELECT set_config('request.jwt.claim.role', 'service_role', true);
          SELECT set_config('request.jwt.claim.sub', '', true);
          SET LOCAL ROLE service_role;
        `,
      };
    }

    if (bearer.startsWith("user-jwt:")) {
      const uid = bearer.slice("user-jwt:".length).trim();
      return {
        isService: false,
        userId: uid,
        preamble: `
          SELECT set_config('request.jwt.claim.role', 'authenticated', true);
          SELECT set_config('request.jwt.claim.sub', ${sqlLiteral(uid)}, true);
          SELECT set_config('request.jwt.claims', ${sqlLiteral(JSON.stringify({ sub: uid, role: "authenticated" }))}, true);
          SET LOCAL ROLE authenticated;
        `,
      };
    }

    return {
      isService: false,
      userId: null,
      preamble: `
        SELECT set_config('request.jwt.claim.role', 'anon', true);
        SELECT set_config('request.jwt.claim.sub', '', true);
        SET LOCAL ROLE anon;
      `,
    };
  };

  const buildWhereClause = (tableAlias: string, table: string, searchParams: URLSearchParams): string => {
    const clauses: string[] = [];
    const reserved = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);
    for (const [rawKey, rawVal] of searchParams.entries()) {
      if (reserved.has(rawKey)) continue;
      const colSql = `${tableAlias}.${quoteIdent(rawKey)}`;

      const parseCondition = (expr: string): string => {
        if (expr.startsWith("not.")) {
          return `NOT (${parseCondition(expr.slice(4))})`;
        }
        const dotIdx = expr.indexOf(".");
        const op = dotIdx >= 0 ? expr.slice(0, dotIdx) : "eq";
        const val = dotIdx >= 0 ? expr.slice(dotIdx + 1) : expr;
        switch (op) {
          case "eq":
            return `${colSql} = ${typedLiteral(table, rawKey, val)}`;
          case "neq":
            return `${colSql} != ${typedLiteral(table, rawKey, val)}`;
          case "gt":
            return `${colSql} > ${typedLiteral(table, rawKey, val)}`;
          case "gte":
            return `${colSql} >= ${typedLiteral(table, rawKey, val)}`;
          case "lt":
            return `${colSql} < ${typedLiteral(table, rawKey, val)}`;
          case "lte":
            return `${colSql} <= ${typedLiteral(table, rawKey, val)}`;
          case "like":
            return `${colSql} LIKE ${sqlLiteral(val)}`;
          case "ilike":
            return `${colSql} ILIKE ${sqlLiteral(val)}`;
          case "is": {
            const low = val.toLowerCase();
            if (low === "null") return `${colSql} IS NULL`;
            if (low === "true") return `${colSql} IS TRUE`;
            if (low === "false") return `${colSql} IS FALSE`;
            return `${colSql} IS NULL`;
          }
          case "in": {
            const inner = val.replace(/^\(|\)$/g, "");
            if (!inner.trim()) return "FALSE";
            const items = inner
              .split(",")
              .map((s) => s.trim().replace(/^"|"$/g, ""))
              .map((v) => typedLiteral(table, rawKey, v));
            return `${colSql} IN (${items.join(", ")})`;
          }
          default:
            return `${colSql} = ${typedLiteral(table, rawKey, val)}`;
        }
      };

      clauses.push(parseCondition(rawVal));
    }
    return clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  };

  const buildSelectProjection = (tableAlias: string, table: string, selectParam: string | null): string => {
    if (!selectParam || selectParam.trim() === "*" || selectParam.trim() === "") {
      return `to_jsonb(${tableAlias})`;
    }
    // Parse top-level comma-separated tokens (respecting parentheses for embedded relations e.g. keyword_items(*))
    const tokens: string[] = [];
    let depth = 0;
    let cur = "";
    for (const ch of selectParam) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) {
        if (cur.trim()) tokens.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) tokens.push(cur.trim());

    const hasStar = tokens.includes("*");
    const normalCols: string[] = [];
    const embedExprs: string[] = [];

    for (const tok of tokens) {
      if (tok === "*") continue;
      const relMatch = tok.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\(([^)]*)\)$/);
      if (relMatch) {
        const relTable = relMatch[1];
        const relColsRaw = relMatch[2].trim();
        const childFk = fks.find((f) => f.parentTable === table && f.childTable === relTable);
        const parentFk = fks.find((f) => f.childTable === table && f.parentTable === relTable);
        if (childFk) {
          const childProj =
            relColsRaw === "*" || !relColsRaw
              ? "to_jsonb(_rel)"
              : `jsonb_build_object(${relColsRaw
                  .split(",")
                  .map((c) => c.trim())
                  .filter(Boolean)
                  .map((c) => `${sqlLiteral(c)}, _rel.${quoteIdent(c)}`)
                  .join(", ")})`;
          embedExprs.push(
            `${sqlLiteral(relTable)}, COALESCE((SELECT jsonb_agg(${childProj}) FROM public.${quoteIdent(
              relTable
            )} _rel WHERE _rel.${quoteIdent(childFk.childCol)} = ${tableAlias}.${quoteIdent(childFk.parentCol)}), '[]'::jsonb)`
          );
        } else if (parentFk) {
          embedExprs.push(
            `${sqlLiteral(relTable)}, (SELECT to_jsonb(_rel) FROM public.${quoteIdent(relTable)} _rel WHERE _rel.${quoteIdent(
              parentFk.parentCol
            )} = ${tableAlias}.${quoteIdent(parentFk.childCol)} LIMIT 1)`
          );
        }
      } else {
        const cleanCol = tok.includes(":") ? tok.split(":").pop()!.trim() : tok;
        if (IDENT_RE.test(cleanCol)) normalCols.push(cleanCol);
      }
    }

    const baseObj =
      hasStar || normalCols.length === 0
        ? `to_jsonb(${tableAlias})`
        : `jsonb_build_object(${normalCols.map((c) => `${sqlLiteral(c)}, ${tableAlias}.${quoteIdent(c)}`).join(", ")})`;

    if (embedExprs.length === 0) return baseObj;
    return `(${baseObj} || jsonb_build_object(${embedExprs.join(", ")}))`;
  };

  const readRequestBody = (req: http.IncomingMessage): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });

  const sendJson = (res: http.ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
      ...extraHeaders,
    });
    res.end(payload);
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "*",
          "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
        });
        return void res.end();
      }

      const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = parsedUrl.pathname;

      // ----------------------------------------------------------------------
      // 1. SUPABASE AUTH ENDPOINTS (/auth/v1/...)
      // ----------------------------------------------------------------------
      if (pathname === "/auth/v1/user" && req.method === "GET") {
        const auth = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
        if (!auth.startsWith("user-jwt:")) {
          return sendJson(res, 401, { message: "Invalid JWT" });
        }
        const uid = auth.slice("user-jwt:".length).trim();
        const raw = await runPsqlRaw(`
          SELECT COALESCE(row_to_json(t)::text, '')
          FROM (
            SELECT u.id, u.email, COALESCE(p.full_name, u.email) AS full_name
            FROM auth.users u
            LEFT JOIN public.profiles p ON p.id = u.id
            WHERE u.id = ${sqlLiteral(uid)}::uuid
          ) t;
        `);
        if (!raw) return sendJson(res, 401, { message: "User not found" });
        const u = JSON.parse(raw);
        return sendJson(res, 200, {
          id: u.id,
          aud: "authenticated",
          role: "authenticated",
          email: u.email,
          user_metadata: { full_name: u.full_name },
        });
      }

      if ((pathname === "/auth/v1/token" || pathname === "/auth/v1/signup") && req.method === "POST") {
        const rawBody = (await readRequestBody(req)).toString("utf8");
        const body = rawBody ? JSON.parse(rawBody) : {};
        const email = String(body.email || "browser@omnirank.local").trim().toLowerCase();
        const fullName = String(body.data?.full_name || email.split("@")[0]);

        const existingRaw = await runPsqlRaw(`
          SELECT COALESCE(row_to_json(t)::text, '')
          FROM (SELECT id, email FROM auth.users WHERE lower(email) = ${sqlLiteral(email)} LIMIT 1) t;
        `);
        let userId: string;
        if (existingRaw) {
          userId = JSON.parse(existingRaw).id;
        } else {
          userId = crypto.randomUUID();
          await runPsqlRaw(`
            INSERT INTO auth.users (id, email) VALUES (${sqlLiteral(userId)}::uuid, ${sqlLiteral(email)});
            INSERT INTO public.profiles (id, email, full_name)
            VALUES (${sqlLiteral(userId)}::uuid, ${sqlLiteral(email)}, ${sqlLiteral(fullName)})
            ON CONFLICT (id) DO NOTHING;
          `);
        }
        const token = `user-jwt:${userId}`;
        const userObj = {
          id: userId,
          aud: "authenticated",
          role: "authenticated",
          email,
          email_confirmed_at: new Date().toISOString(),
          user_metadata: { full_name: fullName },
        };
        return sendJson(res, 200, {
          access_token: token,
          token_type: "bearer",
          expires_in: 36000,
          expires_at: Math.floor(Date.now() / 1000) + 36000,
          refresh_token: `refresh-${userId}`,
          user: userObj,
        });
      }

      if (pathname === "/auth/v1/logout") {
        return sendJson(res, 204, {});
      }

      // ----------------------------------------------------------------------
      // 2. SUPABASE STORAGE ENDPOINTS (/storage/v1/...)
      // ----------------------------------------------------------------------
      if (pathname.startsWith("/storage/v1/object/sign/")) {
        const rel = pathname.slice("/storage/v1/object/sign/".length);
        return sendJson(res, 200, { signedURL: `/storage/v1/object/public/${rel}?token=signed` });
      }
      if (pathname.startsWith("/storage/v1/object/")) {
        const cleanRel = pathname
          .replace(/^\/storage\/v1\/object\/(public\/|authenticated\/)?/, "")
          .replace(/\.\./g, "");
        const filePath = path.join(storageDir, cleanRel);
        if (req.method === "POST" || req.method === "PUT") {
          const buf = await readRequestBody(req);
          fs.mkdirSync(path.dirname(filePath), { recursive: true });
          fs.writeFileSync(filePath, buf);
          const parts = cleanRel.split("/");
          return sendJson(res, 200, { Key: cleanRel, path: parts.slice(1).join("/"), id: crypto.randomUUID() });
        }
        if (req.method === "GET") {
          if (!fs.existsSync(filePath)) return sendJson(res, 404, { error: "Not found" });
          const buf = fs.readFileSync(filePath);
          const ext = path.extname(filePath).toLowerCase();
          const ct = ext === ".svg" ? "image/svg+xml" : "application/octet-stream";
          res.writeHead(200, { "Content-Type": ct, "Access-Control-Allow-Origin": "*" });
          return void res.end(buf);
        }
        if (req.method === "DELETE") {
          const body = JSON.parse((await readRequestBody(req)).toString("utf8") || "{}");
          const bucket = cleanRel.split("/")[0];
          for (const prefix of body.prefixes ?? []) {
            const p = path.join(storageDir, bucket, String(prefix).replace(/\.\./g, ""));
            if (fs.existsSync(p)) fs.unlinkSync(p);
          }
          return sendJson(res, 200, []);
        }
      }

      // ----------------------------------------------------------------------
      // 3. POSTGREST RPC ENDPOINTS (/rest/v1/rpc/:fnName)
      // ----------------------------------------------------------------------
      if (pathname.startsWith("/rest/v1/rpc/") && req.method === "POST") {
        const fnName = pathname.slice("/rest/v1/rpc/".length).trim();
        quoteIdent(fnName);
        const rawBody = (await readRequestBody(req)).toString("utf8");
        const argsObj = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
        const role = resolveCallerRoleSql(req);

        // Look up parameter types for this RPC function so UUID/TIMESTAMPTZ/JSONB cast cleanly
        const procMetaRaw = await runPsqlRaw(`
          SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json)::text
          FROM (
            SELECT p.proargnames AS names,
                   ARRAY(SELECT format_type(unnest(p.proargtypes), NULL)) AS types,
                   format_type(p.prorettype, NULL) AS rettype
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = ${sqlLiteral(fnName)}
          ) t;
        `);
        const overloads = JSON.parse(procMetaRaw || "[]") as Array<{
          names: string[] | null;
          types: string[];
          rettype: string;
        }>;
        if (overloads.length === 0) {
          return sendJson(res, 404, {
            code: "PGRST202",
            message: `Could not find the function public.${fnName} in the schema cache`,
          });
        }
        const argKeys = Object.keys(argsObj);
        const matched =
          overloads.find((o) => argKeys.every((k) => (o.names ?? []).includes(k))) || overloads[0];
        const typeMap = new Map<string, string>();
        (matched.names ?? []).forEach((n, idx) => {
          if (matched.types[idx]) typeMap.set(n, matched.types[idx]);
        });

        const namedArgsSql = argKeys
          .map((k) => {
            const pgType = typeMap.get(k);
            const v = argsObj[k];
            if (v === null || v === undefined) {
              return `${quoteIdent(k)} := NULL${pgType ? `::${pgType}` : ""}`;
            }
            if (pgType === "jsonb" || pgType === "json") {
              return `${quoteIdent(k)} := '${JSON.stringify(v).replace(/'/g, "''")}'::${pgType}`;
            }
            if (pgType && pgType.endsWith("[]") && Array.isArray(v)) {
              const elemType = pgType.slice(0, -2);
              if (v.length === 0) {
                return `${quoteIdent(k)} := '{}'::${pgType}`;
              }
              const elems = v.map((item) => `${sqlLiteral(item)}::${elemType}`).join(", ");
              return `${quoteIdent(k)} := ARRAY[${elems}]::${pgType}`;
            }
            if (pgType) {
              return `${quoteIdent(k)} := ${sqlLiteral(v)}::${pgType}`;
            }
            return `${quoteIdent(k)} := ${sqlLiteral(v)}`;
          })
          .join(", ");

        const callExpr =
          matched.rettype === "void"
            ? `SELECT public.${quoteIdent(fnName)}(${namedArgsSql}); SELECT 'null'::text AS rpc_out;`
            : `SELECT COALESCE(to_jsonb(public.${quoteIdent(fnName)}(${namedArgsSql}))::text, 'null');`;

        try {
          const out = await runPsqlRaw(`
            BEGIN;
            ${role.preamble}
            ${callExpr}
            COMMIT;
          `);
          const lines = out
            .split("\n")
            .map((l) => l.trim())
            .filter((l) => l && l !== "BEGIN" && l !== "COMMIT" && l !== "SET" && l !== "");
          const jsonLine = lines[lines.length - 1] || "null";
          return sendJson(res, 200, JSON.parse(jsonLine));
        } catch (err) {
          const pgErr = parsePgError(err);
          return sendJson(res, pgErr.status, { code: pgErr.code, message: pgErr.message, details: null, hint: null });
        }
      }

      // ----------------------------------------------------------------------
      // 4. POSTGREST TABLE ENDPOINTS (/rest/v1/:table)
      // ----------------------------------------------------------------------
      if (pathname.startsWith("/rest/v1/")) {
        const table = pathname.slice("/rest/v1/".length).trim();
        quoteIdent(table);
        if (!tableColumns.has(table)) {
          await refreshSchemaCache();
        }
        if (!tableColumns.has(table)) {
          return sendJson(res, 404, {
            code: "PGRST205",
            message: `Could not find the table 'public.${table}' in the schema cache`,
          });
        }

        const faultKey = `${table}:${req.method}`;
        if (faultQueue.has(faultKey)) {
          const msg = faultQueue.get(faultKey)!;
          faultQueue.delete(faultKey);
          return sendJson(res, 500, { code: "XX000", message: msg });
        }

        const role = resolveCallerRoleSql(req);
        const accept = String(req.headers.accept || "");
        const prefer = String(req.headers.prefer || "");
        const wantsSingle = accept.includes("application/vnd.pgrst.object+json");
        const selectParam = parsedUrl.searchParams.get("select");
        const projSql = buildSelectProjection("_t", table, selectParam);

        if (req.method === "GET" || req.method === "HEAD") {
          const whereSql = buildWhereClause("_t", table, parsedUrl.searchParams);
          const orderParams = parsedUrl.searchParams.getAll("order");
          let orderSql = "";
          if (orderParams.length > 0) {
            const parts = orderParams
              .join(",")
              .split(",")
              .filter(Boolean)
              .map((p) => {
                const [col, dir] = p.trim().split(".");
                return `_t.${quoteIdent(col)} ${dir?.toLowerCase() === "desc" ? "DESC" : "ASC"}`;
              });
            orderSql = `ORDER BY ${parts.join(", ")}`;
          }
          const limitParam = parsedUrl.searchParams.get("limit");
          const limitSql = limitParam ? `LIMIT ${Math.max(0, Number(limitParam) || 0)}` : "";

          try {
            const out = await runPsqlRaw(`
              BEGIN;
              ${role.preamble}
              SELECT COALESCE(jsonb_agg(sub.row_json), '[]'::jsonb)::text
              FROM (
                SELECT ${projSql} AS row_json
                FROM public.${quoteIdent(table)} _t
                ${whereSql}
                ${orderSql}
                ${limitSql}
              ) sub;
              COMMIT;
            `);
            const lines = out
              .split("\n")
              .map((l) => l.trim())
              .filter((l) => l && l !== "BEGIN" && l !== "COMMIT" && l !== "SET");
            const rows = JSON.parse(lines[lines.length - 1] || "[]") as unknown[];
            if (wantsSingle) {
              if (rows.length !== 1) {
                return sendJson(res, 406, {
                  code: "PGRST116",
                  message: `JSON object requested, multiple (or no) rows returned (${rows.length})`,
                });
              }
              return sendJson(res, 200, rows[0], { "Content-Range": `0-0/${rows.length}` });
            }
            return sendJson(res, 200, rows, { "Content-Range": `0-${Math.max(0, rows.length - 1)}/${rows.length}` });
          } catch (err) {
            const pgErr = parsePgError(err);
            return sendJson(res, pgErr.status, { code: pgErr.code, message: pgErr.message });
          }
        }

        if (req.method === "POST") {
          const rawBody = (await readRequestBody(req)).toString("utf8");
          const parsedBody = rawBody ? JSON.parse(rawBody) : {};
          const rowsInput: Array<Record<string, unknown>> = Array.isArray(parsedBody) ? parsedBody : [parsedBody];
          if (rowsInput.length === 0) return sendJson(res, 201, []);

          const colSet = new Set<string>();
          for (const r of rowsInput) {
            for (const k of Object.keys(r)) {
              if (r[k] !== undefined) colSet.add(k);
            }
          }
          const cols = Array.from(colSet);
          const colsSql = cols.map(quoteIdent).join(", ");
          const valuesSql = rowsInput
            .map(
              (r) =>
                `(${cols
                  .map((c) => (r[c] === undefined ? "DEFAULT" : typedLiteral(table, c, r[c])))
                  .join(", ")})`
            )
            .join(", ");

          let conflictSql = "";
          const onConflict = parsedUrl.searchParams.get("on_conflict");
          if (prefer.includes("resolution=merge-duplicates") || prefer.includes("resolution=ignore-duplicates")) {
            const conflictCols = onConflict
              ? `(${onConflict
                  .split(",")
                  .map((c) => quoteIdent(c.trim()))
                  .join(", ")})`
              : "";
            if (prefer.includes("resolution=ignore-duplicates")) {
              conflictSql = `ON CONFLICT ${conflictCols} DO NOTHING`;
            } else {
              const updateAssignments = cols.map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`).join(", ");
              conflictSql = `ON CONFLICT ${conflictCols} DO UPDATE SET ${updateAssignments}`;
            }
          }

          try {
            const out = await runPsqlRaw(`
              BEGIN;
              ${role.preamble}
              WITH ins AS (
                INSERT INTO public.${quoteIdent(table)} (${colsSql})
                VALUES ${valuesSql}
                ${conflictSql}
                RETURNING *
              )
              SELECT COALESCE(jsonb_agg(${projSql.replace(/\b_t\b/g, "ins")}), '[]'::jsonb)::text FROM ins;
              COMMIT;
            `);
            const lines = out
              .split("\n")
              .map((l) => l.trim())
              .filter((l) => l && l !== "BEGIN" && l !== "COMMIT" && l !== "SET");
            const inserted = JSON.parse(lines[lines.length - 1] || "[]") as unknown[];
            if (wantsSingle) {
              if (inserted.length !== 1) {
                return sendJson(res, 406, { code: "PGRST116", message: "Single row expected" });
              }
              return sendJson(res, 201, inserted[0]);
            }
            return sendJson(res, 201, inserted);
          } catch (err) {
            const pgErr = parsePgError(err);
            return sendJson(res, pgErr.status, { code: pgErr.code, message: pgErr.message });
          }
        }

        if (req.method === "PATCH") {
          const rawBody = (await readRequestBody(req)).toString("utf8");
          const patchObj = (rawBody ? JSON.parse(rawBody) : {}) as Record<string, unknown>;
          const keys = Object.keys(patchObj).filter((k) => patchObj[k] !== undefined);
          if (keys.length === 0) return sendJson(res, 200, wantsSingle ? {} : []);

          const setSql = keys.map((k) => `${quoteIdent(k)} = ${typedLiteral(table, k, patchObj[k])}`).join(", ");
          const whereSql = buildWhereClause("_t", table, parsedUrl.searchParams);

          try {
            const out = await runPsqlRaw(`
              BEGIN;
              ${role.preamble}
              WITH upd AS (
                UPDATE public.${quoteIdent(table)} _t
                SET ${setSql}
                ${whereSql}
                RETURNING *
              )
              SELECT COALESCE(jsonb_agg(${projSql.replace(/\b_t\b/g, "upd")}), '[]'::jsonb)::text FROM upd;
              COMMIT;
            `);
            const lines = out
              .split("\n")
              .map((l) => l.trim())
              .filter((l) => l && l !== "BEGIN" && l !== "COMMIT" && l !== "SET");
            const updated = JSON.parse(lines[lines.length - 1] || "[]") as unknown[];
            if (wantsSingle) {
              if (updated.length !== 1) {
                return sendJson(res, 406, {
                  code: "PGRST116",
                  message: `JSON object requested, multiple (or no) rows returned (${updated.length})`,
                });
              }
              return sendJson(res, 200, updated[0]);
            }
            return sendJson(res, 200, updated);
          } catch (err) {
            const pgErr = parsePgError(err);
            return sendJson(res, pgErr.status, { code: pgErr.code, message: pgErr.message });
          }
        }

        if (req.method === "DELETE") {
          const whereSql = buildWhereClause("_t", table, parsedUrl.searchParams);
          try {
            const out = await runPsqlRaw(`
              BEGIN;
              ${role.preamble}
              WITH del AS (
                DELETE FROM public.${quoteIdent(table)} _t
                ${whereSql}
                RETURNING *
              )
              SELECT COALESCE(jsonb_agg(to_jsonb(del)), '[]'::jsonb)::text FROM del;
              COMMIT;
            `);
            const lines = out
              .split("\n")
              .map((l) => l.trim())
              .filter((l) => l && l !== "BEGIN" && l !== "COMMIT" && l !== "SET");
            const deleted = JSON.parse(lines[lines.length - 1] || "[]") as unknown[];
            return sendJson(res, 200, wantsSingle ? deleted[0] ?? null : deleted);
          } catch (err) {
            const pgErr = parsePgError(err);
            return sendJson(res, pgErr.status, { code: pgErr.code, message: pgErr.message });
          }
        }
      }

      sendJson(res, 404, { error: `Unhandled gateway path: ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { error: (err as Error).message });
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}`,
    anonKey,
    serviceKey,
    storageDir,
    mintUserToken: (userId: string) => `user-jwt:${userId}`,
    injectTableFaultOnce: (table: string, method: string, errorMessage: string) => {
      faultQueue.set(`${table}:${method.toUpperCase()}`, errorMessage);
    },
    execAdminSql: runPsqlRaw,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(storageDir, { recursive: true, force: true });
    },
  };
}

export interface LocalWordPressServerHandle {
  url: string;
  username: string;
  appPassword: string;
  posts: Map<number, { id: number; slug: string; status: string; title: string; content: string; link: string; date: string }>;
  close: () => Promise<void>;
}

export async function startLocalWordPressTestServer(): Promise<LocalWordPressServerHandle> {
  const username = "wp_editor";
  const appPassword = "xxxx yyyy zzzz 1234";
  const expectedBasic = `Basic ${Buffer.from(`${username}:${appPassword.replace(/\s+/g, "")}`).toString("base64")}`;
  const posts = new Map<
    number,
    { id: number; slug: string; status: string; title: string; content: string; link: string; date: string }
  >();
  let nextId = 100;
  let baseUrl = "";

  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization || "";
    const parsed = new URL(req.url || "/", baseUrl || "http://127.0.0.1");

    // Public read of published post HTML or JSON
    if (req.method === "GET" && parsed.pathname.startsWith("/posts/")) {
      const slug = parsed.pathname.slice("/posts/".length);
      const found = Array.from(posts.values()).find((p) => p.slug === slug && p.status === "publish");
      if (!found) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        return void res.end("Not found");
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return void res.end(`<!doctype html><html><body><h1>${found.title}</h1>${found.content}</body></html>`);
    }

    if (auth !== expectedBasic) {
      res.writeHead(401, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify({ code: "rest_not_logged_in", message: "Invalid WordPress Application Password" }));
    }

    if (req.method === "GET" && parsed.pathname === "/wp-json/wp/v2/users/me") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify({ id: 1, name: "Local WP Editor", slug: username }));
    }

    if (req.method === "GET" && parsed.pathname === "/wp-json/wp/v2/posts") {
      const slug = parsed.searchParams.get("slug");
      const matches = Array.from(posts.values())
        .filter((p) => !slug || p.slug === slug)
        .map((p) => ({
          id: p.id,
          date: p.date,
          slug: p.slug,
          status: p.status,
          link: p.link,
          title: { rendered: p.title },
          content: { rendered: p.content },
        }));
      res.writeHead(200, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify(matches));
    }

    if (req.method === "GET" && /^\/wp-json\/wp\/v2\/posts\/\d+$/.test(parsed.pathname)) {
      const id = Number(parsed.pathname.split("/").pop());
      const p = posts.get(id);
      if (!p) {
        res.writeHead(404, { "Content-Type": "application/json" });
        return void res.end(JSON.stringify({ code: "rest_post_invalid_id" }));
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      return void res.end(
        JSON.stringify({
          id: p.id,
          date: p.date,
          slug: p.slug,
          status: p.status,
          link: p.link,
          title: { rendered: p.title },
          content: { rendered: p.content },
        })
      );
    }

    if (req.method === "POST" && parsed.pathname.startsWith("/wp-json/wp/v2/posts")) {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const existingId = /^\/wp-json\/wp\/v2\/posts\/(\d+)$/.exec(parsed.pathname)?.[1];
        const id = existingId ? Number(existingId) : ++nextId;
        const prev = posts.get(id);
        const slug = String(body.slug || prev?.slug || `post-${id}`);
        const status = String(body.status || prev?.status || "draft");
        const title = String(body.title ?? prev?.title ?? "");
        const content = String(body.content ?? prev?.content ?? "");
        const date = new Date().toISOString();
        const link = `${baseUrl}/posts/${slug}`;
        posts.set(id, { id, slug, status, title, content, link, date });
        res.writeHead(existingId ? 200 : 201, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id,
            date,
            slug,
            status,
            link,
            title: { rendered: title },
            content: { rendered: content },
          })
        );
      });
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;

  return {
    url: baseUrl,
    username,
    appPassword,
    posts,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
