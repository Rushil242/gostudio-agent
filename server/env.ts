// Worker bindings (secrets live in Cloudflare, never in the browser bundle) and the two
// server-side clients: fal Agent (our single FAL_KEY) and Supabase with the service role.
import { createFalClient } from "@fal-ai/client";
import { createClient } from "@supabase/supabase-js";

export type Env = {
  FAL_KEY: string;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  STRIPE_SECRET_KEY?: string; // optional: without it, "Buy credits" says payments aren't set up
  STRIPE_WEBHOOK_SECRET?: string;
  TURN_LIMITER: { limit(o: { key: string }): Promise<{ success: boolean }> };
};

export const fal = (env: Env) => createFalClient({ credentials: env.FAL_KEY, retry: { maxRetries: 3 } });
export const falAgent = (env: Env) => fal(env).agent;

export const adminDb = (env: Env) =>
  createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
