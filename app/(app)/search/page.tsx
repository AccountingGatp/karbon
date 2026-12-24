'use client';
import { Suspense,useEffect,useState } from 'react';
import { useRouter,useSearchParams } from 'next/navigation';
import { useApp } from '@/components/Shell';
import { SearchRow } from '@/components/GlobalSearch';
import { SEARCH_SECTIONS,fetchGlobalResults,type SearchResult } from '@/lib/global-search';
import { sb } from '@/lib/supabase/client';

function Results(){
 const router=useRouter(), term=useSearchParams().get('q')||'';
 const {mailboxes,mailboxesReady}=useApp();
 const key=mailboxes.filter(m=>m.sync_enabled!==false).map(m=>m.id).sort().join(',');
 const [data,setData]=useState<SearchResult[]>([]),[busy,setBusy]=useState(true),[partial,setPartial]=useState(false);
 useEffect(()=>{let alive=true;setBusy(true);setData([]);if(!mailboxesReady)return()=>{alive=false};fetchGlobalResults(sb(),term,key?key.split(','):[],25).then(r=>{if(alive){setData(r.results);setPartial(r.partial);setBusy(false)}});return()=>{alive=false}},[term,key,mailboxesReady]);
 return <div className="gs-page"><h2>Results for “{term}”</h2><p className="mu sm">Up to 25 results in each category.</p>
 {busy?<p role="status">Searching…</p>:<>{!data.length&&<p className="mu">No matching results.</p>}{partial&&<p className="err">Some results could not be loaded.</p>}{SEARCH_SECTIONS.map(s=>{const rows=data.filter(r=>r.kind===s.kind);return rows.length>0&&<section className="gs-page-section panel" key={s.kind}><h3>{s.label} <span className="mu sm">{rows.length}</span></h3>{rows.map(r=><SearchRow key={r.id} r={r} onChoose={()=>router.push(r.href)}/>)}</section>})}</>}
 </div>
}
export default function SearchPage(){return <Suspense><Results/></Suspense>}
