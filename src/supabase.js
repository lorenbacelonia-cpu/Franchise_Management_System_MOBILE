import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env?.VITE_SUPABASE_URL || 'https://ccbbbskddldpfhelqgqw.supabase.co';
const DEFAULT_SUPABASE_KEY = 'sb_publishable_R0QNBRgddJXgOuygtCwCVg_n7f-4TqV';
const rawEnvKey = import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env?.VITE_SUPABASE_ANON_KEY || '';
// Never send an sb_secret_* key from a browser (Supabase blocks it with 401)
const SUPABASE_ANON_KEY = (rawEnvKey && !String(rawEnvKey).startsWith('sb_secret_')) ? rawEnvKey : DEFAULT_SUPABASE_KEY;

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
