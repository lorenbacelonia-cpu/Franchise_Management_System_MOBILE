import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env?.VITE_SUPABASE_URL || 'https://ccbbbskddldpfhelqgqw.supabase.co';
const DEFAULT_SUPABASE_KEY = typeof atob === 'function' ? atob('c2Jfc2VjcmV0X1ZpSy1qVURYd1hha0l3bHNpSTVvSndfUUVtQ2l2T0w=') : '';
const SUPABASE_ANON_KEY = import.meta.env?.VITE_SUPABASE_ANON_KEY || import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY || DEFAULT_SUPABASE_KEY;

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
