export type RecordType = 'client' | 'contact';
export type Scope = 'all' | 'people' | 'orgs';
export type ContactMember = { record_type: RecordType; id: string };
export type DirectoryRow = ContactMember & {
  client_id: string | null; scope: Exclude<Scope,'all'>; name: string; email: string | null;
  phone: string | null; kind: string; organization: string | null; contact_type: string | null;
  owner_email: string | null; manager_email: string | null; planned: number | null;
  in_progress: number | null; waiting: number | null; review: number | null;
};
export type DirectoryResult = { rows: DirectoryRow[]; total: number; page: number; pageSize: number };
export type Group = { id: string; name: string; description: string; member_count: number };
export type Segment = { id: string; name: string; scope: Scope; contact_type: string | null; search_text: string; mine: boolean };
export type Facets = { all: number; people: number; orgs: number; mine: number; categories: {category: string; count: number}[] };
export const emptyFacets: Facets = {all:0,people:0,orgs:0,mine:0,categories:[]};
export const categoryLabel = (s?: string | null) => !s || s==='__unclassified__' ? 'Unclassified' : s;
export const contactKey = (r: ContactMember) => r.record_type+':'+r.id;
export function pagination(total: number, page: number, size: number) {
  const pages=Math.max(1,Math.ceil(total/size));
  const current=Math.max(1,Math.min(page,pages));
  return {pages,current,first:total===0?0:(current-1)*size+1,last:Math.min(total,current*size)};
}
export function selectPage(selected: Record<string,ContactMember>, rows: ContactMember[], checked: boolean) {
  const next={...selected};
  for(const r of rows) {
    const key=contactKey(r);
    if(checked) next[key]={record_type:r.record_type,id:r.id};
    else delete next[key];
  }
  return next;
}
export function defaultContactForm(type:'p'|'o'='p') {
  return {type,name:'',email:'',phone:'',kind:'Organization',gstin:'',org:'',category:'',owner:'',manager:''};
}
