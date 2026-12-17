'use client';
import { sb } from './supabase/client';

// In-memory cache of opened conversations, so going back to an email (or
// moving to the next one) shows instantly while a quiet refresh runs.
type Entry = { msgs: any[]; notes: any[]; at: number };
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<Entry>>();
const MAX = 80;

export function cached(id: string): Entry | undefined {
  return cache.get(id);
}

export function loadThread(id: string): Promise<Entry> {
  const running = inflight.get(id);
  if (running) return running;
  const p = (async () => {
    const [m, c] = await Promise.all([
      sb().from('messages').select('*').eq('thread_id', id).order('sent_at'),
      sb().from('thread_comments').select('*').eq('thread_id', id).order('created_at')
    ]);
    if (m.error) throw m.error;
    const entry = { msgs: m.data || [], notes: c.data || [], at: Date.now() };
    cache.delete(id);
    cache.set(id, entry);
    while (cache.size > MAX) cache.delete(cache.keys().next().value as string);
    return entry;
  })().finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

// Warm the cache for an email the user is likely to open next.
export function prefetchThread(id?: string | null) {
  if (!id || cache.has(id) || inflight.has(id)) return;
  const run = () => { loadThread(id).catch(() => { /* prefetch is best effort */ }); };
  const w: any = typeof window !== 'undefined' ? window : null;
  if (w?.requestIdleCallback) w.requestIdleCallback(run, { timeout: 1500 }); else setTimeout(run, 300);
}
