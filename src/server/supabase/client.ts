import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { getServerEnv, sanitizeSupabaseUrl } from "../env.ts";
import type { Database } from "../../types/generated/database.types.ts";

export type TypedSupabaseClient = SupabaseClient<Database>;
export type { Database };

export function getSupabasePublishableKey(): string {
  return (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ""
  );
}

function getEffectiveSupabaseUrl(): string {
  const env = getServerEnv();
  if (env.SUPABASE_URL && !env.SUPABASE_URL.includes("placeholder.supabase.co")) {
    return env.SUPABASE_URL;
  }
  const viteUrl = sanitizeSupabaseUrl(process.env.VITE_SUPABASE_URL);
  if (viteUrl && !viteUrl.includes("placeholder.supabase.co")) {
    return viteUrl;
  }
  return "https://placeholder.supabase.co";
}

export function isLiveSupabaseConfigured(): boolean {
  const env = getServerEnv();
  const url = getEffectiveSupabaseUrl();
  const hasValidUrl = url !== "" && !url.includes("placeholder.supabase.co");
  const pubKey = getSupabasePublishableKey();
  const hasValidPubKey = pubKey !== "" && !pubKey.includes("placeholder");
  return Boolean(hasValidUrl && hasValidPubKey && !env.DEMO_MODE);
}

export function createScopedUserSupabaseClient(accessToken?: string): SupabaseClient {
  const url = getEffectiveSupabaseUrl();
  const pubKey = getSupabasePublishableKey() || "placeholder-publishable-key";

  const headers: Record<string, string> = {};
  if (accessToken && accessToken !== "demo-token" && !accessToken.startsWith("test-token-")) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  return createClient(url, pubKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      headers,
    },
  });
}

export function getAdminSupabaseClient(): SupabaseClient {
  const env = getServerEnv();
  const url = getEffectiveSupabaseUrl();
  const key = env.SUPABASE_SECRET_KEY || process.env.VITE_SUPABASE_ANON_KEY || "placeholder-admin-key";

  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

/**
 * Strongly typed user-scoped Supabase client backed by auto-generated `Database` types.
 * Run `bun run gen:db-types` after adding SQL migrations to keep schema types in sync.
 */
export function createTypedUserSupabaseClient(accessToken?: string): TypedSupabaseClient {
  const url = getEffectiveSupabaseUrl();
  const pubKey = getSupabasePublishableKey() || "placeholder-publishable-key";

  const headers: Record<string, string> = {};
  if (accessToken && accessToken !== "demo-token" && !accessToken.startsWith("test-token-")) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  return createClient<Database>(url, pubKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      headers,
    },
  });
}

/**
 * Strongly typed service-role Supabase client backed by auto-generated `Database` types.
 * Use ONLY in explicit trusted server/background paths.
 */
export function getTypedAdminSupabaseClient(): TypedSupabaseClient {
  const env = getServerEnv();
  const url = getEffectiveSupabaseUrl();
  const key = env.SUPABASE_SECRET_KEY || process.env.VITE_SUPABASE_ANON_KEY || "placeholder-admin-key";

  return createClient<Database>(url, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
