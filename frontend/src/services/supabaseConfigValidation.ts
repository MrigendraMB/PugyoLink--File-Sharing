export function validateFrontendSupabaseConfig(
  url: string,
  anonKey: string,
  options?: { requireConfigured?: boolean }
): string | null {
  const trimmedUrl = url.trim();
  const trimmedKey = anonKey.trim();

  if (!trimmedUrl && !trimmedKey) {
    if (options?.requireConfigured) {
      return 'Production build aborted: VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be set when APP_MODE=production.';
    }
    return 'Supabase browser environment variables (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY) are not set.';
  }

  if (!trimmedUrl || !trimmedKey) {
    return 'Incomplete Supabase browser configuration: both VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are required.';
  }

  try {
    const parsed = new URL(trimmedUrl);
    if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
      return 'VITE_SUPABASE_URL must use HTTPS in production deployments.';
    }
  } catch {
    return 'VITE_SUPABASE_URL is not a valid URL.';
  }

  // Guard against accidentally exposing a Supabase service_role JWT to browser bundles
  if (trimmedKey.split('.').length === 3) {
    try {
      const b64 = trimmedKey.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const jsonStr =
        typeof Buffer !== 'undefined'
          ? Buffer.from(b64, 'base64').toString('utf8')
          : atob(b64);
      const payload = JSON.parse(jsonStr) as { role?: string };
      if (payload.role === 'service_role') {
        return 'Security error: SUPABASE_SERVICE_ROLE_KEY must NEVER be configured as VITE_SUPABASE_ANON_KEY.';
      }
    } catch {
      // Opaque/publishable keys (e.g. sb_publishable_...) are non-JWT and valid
    }
  }

  return null;
}
