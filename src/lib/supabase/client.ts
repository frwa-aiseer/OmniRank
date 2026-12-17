import { createClient } from "@supabase/supabase-js";
import { clientEnv } from "../env.ts";
import type { Database } from "../../types/generated/database.types.ts";

export function createBrowserSupabaseClient() {
  return createClient(clientEnv.VITE_SUPABASE_URL, clientEnv.VITE_SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
}

export function createTypedBrowserSupabaseClient() {
  return createClient<Database>(clientEnv.VITE_SUPABASE_URL, clientEnv.VITE_SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
}

export const supabase = createBrowserSupabaseClient();
export const typedSupabase = createTypedBrowserSupabaseClient();
