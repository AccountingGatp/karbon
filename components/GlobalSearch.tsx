'use client';
import { useEffect,useRef,useState, type RefObject } from 'react';
import { useRouter } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { fetchGlobalResults,searchText,SEARCH_SECTIONS,type SearchResult } from '@/lib/global-search';
import { STATUSES } from '@/lib/templates';
import { Av,Ic } from './icons';

export function SearchRow({r,onChoose,selected=false,id}:{r:SearchResult;onChoose:()=>void;selected?:boolean;id?:string}) {
  return <button type="button" id={id} role={id?'option':undefined} aria-selected={id?selected:undefined} className={'gs-result'+(selected?' selected':'')} onClick={onChoose}>
    <span className={'gs-result-icon '+r.kind}>{r.kind==='client'||r.kind==='person'?<Av name={r.title} square={r.kind==='client'}/>:<Ic k={r.kind==='email'?'mail':r.kind==='group'?'users':'brief'}/>}</span>
    <span className="gs-result-text"><strong>{r.title}</strong>{r.subtitle&&<small>{r.subtitle}</small>}</span>
    {r.status&&<span className="gs-status">{STATUSES.find(s=>s[0]===r.status)?.[1]||r.status}</span>}
  </button>;
}
export default function GlobalSearch({value,onChange,inputRef,mailboxIds,ready}:{value:string;onChange:(v:string)=>void;inputRef:RefObject<HTMLInputElement>;mailboxIds:string[];ready:boolean}) {
  const router=useRouter();
  const [open,setOpen]=useState(false),[results,setResults]=useState<SearchResult[]>([]),[loading,setLoading]=useState(false),[partial,setPartial]=useState(false),[active,setActive]=useState(-1);
  const root=useRef<HTMLDivElement>(null);
  const term=searchText(value), key=mailboxIds.join(',');
  useEffect(()=>{
    setResults([]);setActive(-1);setPartial(false);
    if(!open||!term||!ready){setLoading(false);return}
    let alive=true;setLoading(true);
    const timer=setTimeout(async()=>{
      const r=await fetchGlobalResults(sb(),term,key?key.split(','):[],4);
      if(alive){setResults(r.results);setPartial(r.partial);setLoading(false)}
    },230);
    return()=>{alive=false;clearTimeout(timer)};
  },[term,open,ready,key]);
  useEffect(()=>{
    function outside(ev:PointerEvent){if(!root.current?.contains(ev.target as Node))setOpen(false)}
    document.addEventListener('pointerdown',outside);return()=>document.removeEventListener('pointerdown',outside);
  },[]);
  useEffect(()=>{if(active>=0&&open)document.getElementById('gs-option-'+active)?.scrollIntoView({block:'nearest'})},[active,open]);
  const go=(href:string)=>{setOpen(false);onChange('');inputRef.current?.blur();router.push(href)};
  const all=()=>go('/search?'+new URLSearchParams({q:term}).toString());
  const visible=open&&Boolean(term);
  return <div ref={root} className="gs-wrap" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setOpen(false)}}>
    <label className="srch"><Ic k="search"/>
      <input ref={inputRef} type="search" role="combobox" autoComplete="off" aria-label="Search emails, contacts and work" aria-autocomplete="list" aria-expanded={visible} aria-controls="gs-results" aria-activedescendant={visible&&active>=0&&results[active]?'gs-option-'+active:undefined} placeholder="Search emails, contacts and work…" value={value}
        onFocus={()=>setOpen(true)} onChange={e=>{onChange(e.target.value);setOpen(true)}}
        onKeyDown={e=>{if(e.key==='Escape'){setOpen(false);return}if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setOpen(true);setActive(i=>results.length?(e.key==='ArrowDown'?(i+1)%results.length:i<=0?results.length-1:i-1):-1)}else if(e.key==='Enter'&&term){e.preventDefault();if(active>=0&&results[active])go(results[active].href);else all()}}}/>
      <kbd>Ctrl K</kbd>
    </label>
    {visible&&<div className="gs-pop">
      <div id="gs-results" role="listbox" aria-label="Search suggestions" className="gs-list" aria-busy={loading}>
        {loading?<p className="gs-message" role="status">Searching…</p>:<>
          {!results.length&&<p className="gs-message">{partial?'Some results could not be loaded.':'No matches found.'}</p>}
          {SEARCH_SECTIONS.map(section=>{const rows=results.filter(r=>r.kind===section.kind);return rows.length>0&&<div role="group" aria-label={section.label} key={section.kind}><div className="gs-section">{section.label}</div>{rows.map(r=>{const i=results.indexOf(r);return <SearchRow key={r.kind+r.id} r={r} id={'gs-option-'+i} selected={active===i} onChoose={()=>go(r.href)}/>})}</div>})}
          {partial&&results.length>0&&<p className="gs-message">Some results are temporarily unavailable.</p>}
        </>}
      </div>
      <button type="button" className="gs-all" onClick={all}><Ic k="search"/> More search results <span>↵</span></button>
    </div>}
  </div>;
}
