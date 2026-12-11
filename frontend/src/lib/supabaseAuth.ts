import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

export const supabaseAuthConfigured = Boolean(supabaseUrl && supabasePublishableKey);

export const supabaseAuthConfigurationError = [
  !supabaseUrl ? 'VITE_SUPABASE_URL' : '',
  !supabasePublishableKey ? 'VITE_SUPABASE_PUBLISHABLE_KEY' : '',
].filter(Boolean).join(' and ');

export const supabaseAuth = supabaseUrl && supabasePublishableKey
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'miih.password-recovery',
      },
    })
  : null;

export function passwordRecoveryRedirectUrl() {
  return `${window.location.origin}/admin/reset-password`;
}
