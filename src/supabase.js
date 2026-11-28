import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env?.VITE_SUPABASE_URL || 'https://ynyjkwcjjfswcfzwgumv.supabase.co';
const SUPABASE_ANON_KEY = import.meta.env?.VITE_SUPABASE_ANON_KEY || import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_K5LYCEIQ08mG7tYgSiOVQg_ADuQKyII';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
