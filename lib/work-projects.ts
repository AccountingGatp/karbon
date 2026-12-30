// A client project is a board grouping, not a replacement for existing work items.
export type WorkRow = {
  id: string; client_id?: string | null; title: string; status: string;
  assignee?: string | null; due_date?: string | null;
  clients?: { name?: string; workflow_project_name?: string | null; project_status?: string | null } | null;
};
export type Project<T extends WorkRow> = { key: string; clientId: string; title: string; status: string; items: T[] };
export function projectStatus(items: WorkRow[]): string {
  const saved = items[0]?.clients?.project_status;
  if (saved) return saved;
  // Keep active work visible; mixed statuses never imply completion.
  for (const status of ['waiting', 'progress', 'review', 'planned', 'done']) {
    if (items.some(item => item.status === status)) return status;
  }
  return 'planned';
}
export function groupProjects<T extends WorkRow>(items: T[]): Project<T>[] {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    if (!item.client_id) continue;
    const group = grouped.get(item.client_id) || [];
    group.push(item);
    grouped.set(item.client_id, group);
  }
  return Array.from(grouped, ([clientId, rows]) => ({
    key: 'project:' + clientId, clientId, title: rows[0].clients?.workflow_project_name || rows[0].clients?.name || 'Client project',
    status: projectStatus(rows), items: rows
  }));
}
export function safeSopUrl(value: string): string | null {
  try {
    if (!/^https?:\/\//i.test(value.trim()) || /\s/.test(value.trim())) return null;
    const url = new URL(value.trim());
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

export type SopLink = { title: string; url: string };
export type SopData = { links: SopLink[]; notes: string };
const SOP_PREFIX = 'sop-links-v1:';
const sopLabel = (text: string) => text.replace(/^\s*(?:\d+[.)]\s*|[-*]\s+)?/, '').replace(/\s*[-–—:]+\s*$/, '').trim();

// Interpret existing free-form SOPs at read time. No data migration is needed.
export function parseLegacySop(value: string): SopData {
  const links: SopLink[] = [];
  const notes: string[] = [];
  const single = safeSopUrl(value);
  if (single) return {links:[{title:'SOP 1',url:single}],notes:''};
  for (const line of value.split(/\r?\n/)) {
    const matches = Array.from(line.matchAll(/https?:\/\/[^\s<>"']+/gi));
    if (!matches.length) { notes.push(line); continue; }
    let cursor = 0;
    for (const match of matches) {
      const at = match.index ?? 0;
      let raw = match[0];
      // Closing parentheses around a link aren't part of its address.
      while (raw.endsWith(')') && (raw.match(/\)/g)||[]).length > (raw.match(/\(/g)||[]).length) raw = raw.slice(0,-1);
      const url = safeSopUrl(raw);
      const prefix = line.slice(cursor, at).trim();
      if (!url) { notes.push(line.slice(cursor,at+match[0].length)); cursor=at+match[0].length; continue; }
      let name = sopLabel(prefix);
      if (!name && cursor === 0) {
        const previous = notes[notes.length - 1] || '';
        if (/[-–—:]\s*$/.test(previous)) { name = sopLabel(previous); notes.pop(); }
      }
      links.push({title:name || 'SOP '+(links.length+1),url});
      cursor=at+match[0].length;
    }
    const suffix=line.slice(cursor).trim();
    if(suffix)notes.push(suffix);
  }
  return {links,notes:notes.join('\n').trim()};
}

export function readSop(value: string): SopData {
  if (value.startsWith(SOP_PREFIX)) {
    try {
      const data=JSON.parse(value.slice(SOP_PREFIX.length));
      if (typeof data.notes==='string' && Array.isArray(data.links) &&
          data.links.every((s:any)=>typeof s?.title==='string' && typeof s?.url==='string' && !!safeSopUrl(s.url))) {
        return {links:data.links,notes:data.notes};
      }
    } catch { /* malformed or legacy text should remain readable */ }
  }
  return parseLegacySop(value);
}

export function writeSop(data: SopData): string {
  const links=data.links.map((s,i)=>{
    const url=safeSopUrl(s.url);
    if(!url)throw new Error('SOP '+(i+1)+': enter one valid HTTP or HTTPS link.');
    return {title:s.title.trim()||'SOP '+(i+1),url};
  });
  const notes=data.notes.trim();
  return links.length ? SOP_PREFIX+JSON.stringify({links,notes}) : notes;
}

/** Checking completes the work item; unchecking a completed item reopens it. */
export function taskCompletionStatus(current: string, checked: boolean): string {
  if (checked) return 'done';
  return current === 'done' ? 'progress' : current;
}

