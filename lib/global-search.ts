export type SearchKind = 'client' | 'person' | 'group' | 'work' | 'email';
export type SearchResult = { kind: SearchKind; id: string; title: string; subtitle?: string; status?: string; href: string };
export const SEARCH_SECTIONS: {kind:SearchKind; label:string}[] = [
  {kind:'client',label:'Clients'}, {kind:'person',label:'People'}, {kind:'group',label:'Client groups'},
  {kind:'work',label:'Work'}, {kind:'email',label:'Emails'}
];
export const searchText = (s:string) => s.trim().slice(0,120);
// Escape LIKE wildcards so typed punctuation is searched literally.
export const searchPattern = (s:string) => '%' + searchText(s).replace(/[\\%_]/g, m => '\\' + m) + '%';
const url = (p:string, params:Record<string,string>) => p+'?'+new URLSearchParams(params).toString();
export function resultHref(kind:SearchKind,id:string,extra?:{clientId?:string|null;folder?:string}) {
  switch(kind) {
    case 'client': return url('/work',{client:id});
    case 'person': return url('/contacts',{p:id});
    case 'group': return url('/contacts',{t:'groups',g:id});
    case 'work': return url('/work',{...(extra?.clientId?{client:extra.clientId}:{}),open:id});
    case 'email':return url('/triage',{f:extra?.folder||'inbox',id});
  }
}
export function mergeResults<T extends {id:string}>(...lists:T[][]):T[] {
  const seen=new Set<string>(); return lists.flat().filter(x=>!seen.has(x.id)&&Boolean(seen.add(x.id)));
}
const nameRank = (q:string,s:string) => {const a=s.toLowerCase(),b=q.toLowerCase();return a===b?0:a.startsWith(b)?1:2;};
export async function fetchGlobalResults(db:any, raw:string, mailboxIds:string[], limit=5):Promise<{results:SearchResult[];partial:boolean}> {
  const q=searchText(raw);
  if(!q) return {results:[],partial:false};
  const pattern=searchPattern(q), n=Math.min(50,Math.max(1,limit));
  let partial=false;
  async function read(p:any):Promise<any[]> {
    try {const r=await p;if(r.error){partial=true;return []}return r.data||[];}catch{partial=true;return [];}
  }
  const like=(table:string,select:string,field:string)=>db.from(table).select(select).ilike(field,pattern).limit(n);
  const [cn,ce,pn,pe,groups,wt,et]=await Promise.all([
    read(like('clients','id,name,email','name')),read(like('clients','id,name,email','email')),
    read(like('contacts','id,name,email,clients(name)','name')),read(like('contacts','id,name,email,clients(name)','email')),
    read(like('client_groups','id,name','name')),
    read(like('work_items','id,title,status,assignee,client_id,clients(name)','title')),
    mailboxIds.length?read(db.from('threads').select('id,subject,folder,client_id,clients(name),participants,last_message_at').in('mailbox_id',mailboxIds).ilike('subject',pattern).order('last_message_at',{ascending:false}).limit(n)):Promise.resolve([])
  ]);
  const clients=mergeResults(cn,ce).sort((a,b)=>nameRank(q,a.name)-nameRank(q,b.name)||a.name.localeCompare(b.name)).slice(0,n);
  const ids=clients.map(c=>c.id);
  const [cw,em]=ids.length?await Promise.all([
    read(db.from('work_items').select('id,title,status,assignee,client_id,clients(name)').in('client_id',ids).limit(n)),
    mailboxIds.length?read(db.from('threads').select('id,subject,folder,client_id,clients(name),participants,last_message_at').in('mailbox_id',mailboxIds).in('client_id',ids).order('last_message_at',{ascending:false}).limit(n)):Promise.resolve([])
  ]):[[],[]];
  const org=clients.map(c=>({kind:'client' as const,id:c.id,title:c.name,subtitle:c.email||'Client',href:resultHref('client',c.id)}));
  const persons=mergeResults(pn,pe).sort((a,b)=>nameRank(q,a.name)-nameRank(q,b.name)||a.name.localeCompare(b.name)).slice(0,n).map(c=>({kind:'person' as const,id:c.id,title:c.name,subtitle:[c.email,c.clients?.name].filter(Boolean).join(' · '),href:resultHref('person',c.id)}));
  const gr=groups.map(g=>({kind:'group' as const,id:g.id,title:g.name,subtitle:'Client group',href:resultHref('group',g.id)}));
  const works=mergeResults(wt,cw).slice(0,n).map(w=>({kind:'work' as const,id:w.id,title:w.title,subtitle:w.clients?.name||'No client',status:w.status,href:resultHref('work',w.id,{clientId:w.client_id})}));
  const emails=mergeResults(et,em).sort((a,b)=>(b.last_message_at||'').localeCompare(a.last_message_at||'')).slice(0,n).map(e=>({kind:'email' as const,id:e.id,title:e.subject||'(no subject)',subtitle:e.clients?.name||e.participants?.slice(0,2).join(', ')||'Email',href:resultHref('email',e.id,{folder:e.folder})}));
  return {results:[...org,...persons,...gr,...works,...emails],partial};
}
