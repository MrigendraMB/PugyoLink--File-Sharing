import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { validateFrontendSupabaseConfig } from './supabaseConfigValidation.ts';

export { validateFrontendSupabaseConfig };

const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
const supabaseUrl = metaEnv?.VITE_SUPABASE_URL?.trim() || '';
const supabaseAnonKey = metaEnv?.VITE_SUPABASE_ANON_KEY?.trim() || '';

export const supabaseConfigError = validateFrontendSupabaseConfig(supabaseUrl, supabaseAnonKey);
export const isSupabaseConfigured = supabaseConfigError === null;

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        flowType: 'pkce',
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    })
  : null;

// In-memory Supabase access token updated synchronously by AuthCoordinator / onAuthStateChange
// so API requests do not need to re-enter supabase.auth.getSession() during auth callbacks.
let cachedAccessToken: string | null = null;

export function setSupabaseAccessToken(token: string | null) {
  cachedAccessToken = token;
}

export function getSupabaseAccessToken(): string | null {
  return cachedAccessToken;
}

export async function signInWithGoogleOAuth(): Promise<void> {
  if (!supabase) {
    throw new Error(supabaseConfigError || 'Supabase Auth is not configured.');
  }
  const redirectTo = `${window.location.origin}/auth/callback`;
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      queryParams: {
        access_type: 'offline',
        prompt: 'select_account',
      },
    },
  });
  if (error) {
    throw error;
  }
}

export async function signOutSupabase(): Promise<void> {
  cachedAccessToken = null;
  if (supabase) {
    await supabase.auth.signOut();
  }
}
