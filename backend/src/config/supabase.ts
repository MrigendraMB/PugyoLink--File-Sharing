import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AppConfig } from './env.ts';

export interface SupabaseClients {
  admin: SupabaseClient;
}

export function createSupabaseClients(config: AppConfig): SupabaseClients | null {
  if (!config.supabase.isConfigured) {
    return null;
  }

  const admin = createClient(config.supabase.url, config.supabase.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return { admin };
}
