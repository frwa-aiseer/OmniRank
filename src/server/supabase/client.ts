import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { getServerEnv, sanitizeSupabaseUrl } from "../env.ts";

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
