'use client';
import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import ClientMailboxes from '@/components/ClientMailboxes';
import ClientRequests from '@/components/ClientRequests';
import { useApp } from '@/components/Shell';
import { Av, rel } from '@/components/icons';
import { categoryLabel, contactKey, defaultContactForm, emptyFacets, pagination, selectPage,
  type ContactMember, type DirectoryResult, type DirectoryRow, type Facets, type Group, type Segment, type Scope
} from '@/lib/contact-directory';

const TABS = { my:'My contacts', people:'People', orgs:'Organizations', groups:'Client groups', segments:'Segments' };
const KINDS = ['Organization','Private company','Corporation','S Corporation','LLP','Partnership','Sole Proprietor','Proprietorship','Individual','Trust'];
const EMPTY:DirectoryResult={rows:[],total:0,page:1,pageSize:50};
const num=(n:number|null)=>n===null?'—':n.toLocaleString();
type Form=ReturnType<typeof defaultContactForm>;
type Modal =
  | {kind:'contact'; edit?:{record_type:'client'|'contact';id:string}; form:Form}
  | {kind:'group'; id?:string; name:string; description:string; addSelected?:boolean}
  | {kind:'assign'; groupId:string}
  | {kind:'segment'; id?:string; name:string; scope:Scope; category:string; search:string; mine:boolean};
type Detail = {record:any; recordType:'client'|'contact'; organization:any; threads:any[]; work:any[]; activity:any[]; contacts:any[]; groups:any[]};

function Pager({result,loading,onPage,onSize,compact=false}:{result:DirectoryResult;loading:boolean;onPage:(p:number)=>void;onSize:(s:number)=>void;compact?:boolean}) {
  const {pages,current,first,last}=pagination(result.total,result.page,result.pageSize);
  return <div className="directory-pager" aria-label="Contact pagination">
    <span className="directory-range">{first.toLocaleString()}–{last.toLocaleString()} of {result.total.toLocaleString()}</span>
    {!compact&&<label className="directory-page-size"><span>Rows</span><select aria-label="Contacts per page" value={result.pageSize} onChange={e=>onSize(Number(e.target.value))}><option>25</option><option>50</option><option>100</option></select></label>}
    <div className="directory-page-buttons">
      <button aria-label="First page" title="First page" disabled={loading||current<=1} onClick={()=>onPage(1)}>«</button>
      <button aria-label="Previous page" title="Previous page" disabled={loading||current<=1} onClick={()=>onPage(current-1)}>‹</button>
      <span className="directory-page-index">{current} / {pages}</span>
      <button aria-label="Next page" title="Next page" disabled={loading||current>=pages} onClick={()=>onPage(current+1)}>›</button>
      <button aria-label="Last page" title="Last page" disabled={loading||current>=pages} onClick={()=>onPage(pages)}>»</button>
    </div>
  </div>;
}

function Contacts(){
  const sp=useSearchParams(),router=useRouter();
  const {toast,q,me,people:team,compose}=useApp();
  const rawTab=sp.get('t')||'my';
  const tab=(Object.hasOwn(TABS,rawTab)?rawTab:'my') as keyof typeof TABS;
  const cid=sp.get('c'),pid=sp.get('p'),gid=sp.get('g'),sid=sp.get('s'),categoryRoute=sp.get('category');
  const [facets,setFacets]=useState<Facets>(emptyFacets);
  const [groups,setGroups]=useState<Group[]>([]);
  const [segments,setSegments]=useState<Segment[]>([]);
  const [metaReady,setMetaReady]=useState(false);
  const [metaError,setMetaError]=useState('');
  const [result,setResult]=useState<DirectoryResult>(EMPTY);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [page,setPage]=useState(1);
  const [size,setSize]=useState(50);
  const [search,setSearch]=useState('');
  const [debouncedSearch,setDebouncedSearch]=useState('');
  const [category,setCategory]=useState('');
  const [mine,setMine]=useState(false);
  const [sort,setSort]=useState('name');
  const [desc,setDesc]=useState(false);
  const [selected,setSelected]=useState<Record<string,ContactMember>>({});
  const [revision,setRevision]=useState(0);
  const [modal,setModal]=useState<Modal|null>(null);
  const [saving,setSaving]=useState(false);
  const [modalError,setModalError]=useState('');
  const [orgOptions,setOrgOptions]=useState<{id:string;name:string}[]>([]);
  const [orgsLoading,setOrgsLoading]=useState(false);
  const [orgsError,setOrgsError]=useState('');
  const [detail,setDetail]=useState<Detail|null>(null);
  const [detailError,setDetailError]=useState('');
  const [detailLoading,setDetailLoading]=useState(false);
  const tableRef=useRef<HTMLDivElement>(null);
  const selectAllRef=useRef<HTMLInputElement>(null);
  const assignGroupId=sp.get('assignGroup');
  const activeGroup=groups.find(g=>g.id===gid);
  const assignGroup=groups.find(g=>g.id===assignGroupId);
  const activeSegment=segments.find(s=>s.id===sid);
  const groupList=tab==='groups'&&!gid;
  const segmentList=tab==='segments'&&!sid&&!categoryRoute;
  const directory=!cid&&!pid&&!groupList&&!segmentList;
  const scope:Scope=tab==='people'?'people':tab==='orgs'?'orgs':activeSegment?.scope||'all';
  const effectiveCategory=tab==='segments'?(activeSegment?.contact_type||categoryRoute||category):category;
  const effectiveMine=mine||Boolean(activeSegment?.mine);
  const effectiveSearch=debouncedSearch.trim()||q.trim();
  const baseQuery=activeSegment?.search_text||'';
  const selection=Object.values(selected);
  const reload=()=>{setRevision(v=>v+1);window.dispatchEvent(new Event('kaarbon:groups-changed'))};
  const nav=(params:Record<string,string|undefined|null>)=>{
    const u=new URLSearchParams();
    Object.entries(params).forEach(([k,v])=>{if(v)u.set(k,v)});
    router.push('/contacts'+(u.size?'?'+u.toString():''));
  };
  const setTab=(t:keyof typeof TABS)=>nav({t:t==='my'?undefined:t,assignGroup:['my','people','orgs'].includes(t)?assignGroupId:null});
  const addModal=(m:Modal)=>{setModalError('');setModal(m)};
  const closeModal=()=>{if(!saving){setModal(null);setModalError('')}};
  const reset=()=>{setPage(1);setSelected({});tableRef.current?.scrollTo({top:0})};

  useEffect(()=>{const h=setTimeout(()=>setDebouncedSearch(search),220);return()=>clearTimeout(h)},[search]);
  useEffect(()=>{setSearch('');setDebouncedSearch('');setCategory('');setMine(false);setPage(1);setSelected({})},[tab,gid,sid,categoryRoute,assignGroupId]);
  useEffect(()=>{setPage(1);setSelected({})},[effectiveSearch,category,mine,size]);
  useEffect(()=>{tableRef.current?.scrollTo({top:0})},[page,sort,desc]);

  useEffect(()=>{
    let alive=true;
    (async()=>{
      try{
        const [f,g,s]=await Promise.all([
          sb().rpc('contact_directory_facets'),
          sb().rpc('client_group_directory'),
          sb().from('contact_segments').select('*').order('name')
        ]);
        if(f.error||g.error||s.error)throw f.error||g.error||s.error;
        if(alive){setFacets(f.data||emptyFacets);setGroups(g.data||[]);setSegments(s.data||[]);setMetaReady(true);setMetaError('')}
      }catch(e:any){if(alive){setMetaReady(false);setMetaError(e?.message||'Could not load contact navigation.')}}}
    )();
    return()=>{alive=false};
  },[revision]);

  useEffect(()=>{
    if(!directory||(tab==='segments'&&sid&&!metaReady)||(tab==='groups'&&gid&&!metaReady))return;
    let alive=true;
    setLoading(true);setError('');
    (async()=>{
      try{
        const {data,error:e}=await sb().rpc('contact_directory',{
          p_scope:scope,p_query:effectiveSearch,p_contact_type:effectiveCategory||null,p_group_id:tab==='groups'?gid:null,
          p_mine:effectiveMine,p_page:page,p_page_size:size,p_sort:sort,p_desc:desc,p_base_query:baseQuery
        });
        if(e)throw e;
        if(alive){const d=data as DirectoryResult;setResult(d||EMPTY);if(d&&d.page!==page)setPage(d.page)}
      }catch(e:any){if(alive){setError(e?.message||'Could not load contacts.');setResult({...EMPTY,pageSize:size})}}
      finally{if(alive)setLoading(false)}
    })();
    return()=>{alive=false};
  },[directory,tab,gid,sid,metaReady,scope,effectiveSearch,effectiveCategory,effectiveMine,page,size,sort,desc,baseQuery,revision]);

  const rows=result.rows;
  const allChecked=rows.length>0&&rows.every(r=>selected[contactKey(r)]);
  const someChecked=rows.some(r=>selected[contactKey(r)]);
  useEffect(()=>{if(selectAllRef.current)selectAllRef.current.indeterminate=someChecked&&!allChecked},[someChecked,allChecked,rows]);
  const togglePage=(checked:boolean)=>{
    const next=selectPage(selected,rows,checked);
    if(Object.keys(next).length>500)return toast('Select up to 500 contacts at a time.');
    setSelected(next);
  };
  const toggleRow=(r:DirectoryRow,checked:boolean)=>{
    const next=selectPage(selected,[r],checked);
    if(Object.keys(next).length>500)return toast('Select up to 500 contacts at a time.');
    setSelected(next);
  };
  const changeSort=(field:string)=>{setDesc(sort===field?!desc:false);setSort(field);setPage(1)};

  useEffect(()=>{
    if(!cid&&!pid){setDetail(null);return}
    let alive=true;setDetailLoading(true);setDetailError('');setDetail(null);
    (async()=>{
      try{
        const recordType=pid?'contact':'client';
        const {data:record,error:e}=await sb().from(recordType==='client'?'clients':'contacts').select('*').eq('id',pid||cid).single();
        if(e||!record)throw e||new Error('Contact not found.');
        const clientId=recordType==='client'?record.id:record.client_id;
        const empty=Promise.resolve({data:[],error:null});
        // Mail from the client's own email IDs counts as the client's email too.
        const linkedBoxes=clientId?await sb().from('mailboxes').select('id').eq('client_id',clientId):{data:[],error:null};
        const boxIds=(linkedBoxes.error?[]:linkedBoxes.data||[]).map((m:any)=>m.id);
        const threadFilter=boxIds.length?`client_id.eq.${clientId},mailbox_id.in.(${boxIds.join(',')})`:`client_id.eq.${clientId}`;
        const [org,th,wk,act,ppl,gr]=await Promise.all([
          recordType==='contact'&&clientId?sb().from('clients').select('id,name,kind').eq('id',clientId).single():Promise.resolve({data:null,error:null}),
          clientId?sb().from('threads').select('id,subject,folder,last_message_at,participants').or(threadFilter).order('last_message_at',{ascending:false}).limit(50):empty,
          clientId?sb().from('work_items').select('id,title,status,due_date').eq('client_id',clientId).order('due_date').limit(100):empty,
          clientId?sb().from('activity').select('*').eq('client_id',clientId).order('created_at',{ascending:false}).limit(30):empty,
          recordType==='client'?sb().from('contacts').select('id,name,email,phone').eq('client_id',record.id).order('name'):empty,
          sb().from('client_group_members').select('group_id,client_groups(name)').eq(recordType==='client'?'client_id':'contact_id',record.id)
        ]);
        const fail=[org,th,wk,act,ppl,gr].find(r=>r.error);if(fail)throw fail.error;
        if(alive)setDetail({record,recordType,organization:org.data,threads:th.data||[],work:wk.data||[],activity:act.data||[],contacts:ppl.data||[],groups:gr.data||[]});
      }catch(e:any){if(alive)setDetailError(e?.message||'Could not load contact.')}
      finally{if(alive)setDetailLoading(false)}
    })();
    return()=>{alive=false};
  },[cid,pid,revision]);

  useEffect(()=>{
    if(modal?.kind!=='contact'||modal.form.type!=='p')return;
    let alive=true;setOrgsLoading(true);setOrgsError('');
    (async()=>{
      try{
        const options:{id:string;name:string}[]=[];
        for(let i=0;;i+=500){
          const {data,error:e}=await sb().from('clients').select('id,name').order('name').order('id').range(i,i+499);
          if(e)throw e;
          options.push(...(data||[]));
          if((data||[]).length<500)break;
        }
        if(alive)setOrgOptions(options);
      }catch(e:any){if(alive)setOrgsError(e?.message||'Could not load organizations.')}
      finally{if(alive)setOrgsLoading(false)}
    })();
    return()=>{alive=false};
  },[modal?.kind,modal?.kind==='contact'?modal.form.type:null]);

  const submit=async(e:React.FormEvent)=>{
    e.preventDefault();if(!modal||saving)return;
    setSaving(true);setModalError('');
    try{
      if(modal.kind==='contact'){
        const f=modal.form;
        if(!f.name.trim())throw new Error('Enter a name.');
        const table=f.type==='o'?'clients':'contacts';
        const common={name:f.name.trim(),email:f.email.trim().toLowerCase()||null,phone:f.phone.trim()||null,contact_type:f.category.trim()||null,owner_email:f.owner.trim().toLowerCase()||null,manager_email:f.manager.trim().toLowerCase()||null};
        const row=f.type==='o'?{...common,kind:f.kind,gstin:f.gstin.trim().toUpperCase()||null}:{...common,client_id:f.org||null};
        const response=modal.edit?await sb().from(table).update(row).eq('id',modal.edit.id):await sb().from(table).insert(row);
        if(response.error)throw response.error;
        toast(modal.edit?'Contact updated.':'Contact added.');
      }else if(modal.kind==='group'){
        if(!modal.name.trim())throw new Error('Enter a group name.');
        const values={name:modal.name.trim(),description:modal.description.trim()};
        let id=modal.id;
        if(id){
          const {error:e}=await sb().from('client_groups').update(values).eq('id',id);if(e)throw e;
        }else{
          const {data,error:e}=await sb().from('client_groups').insert({...values,created_by:me?.id||null}).select('id').single();
          if(e)throw e;id=data.id;
          // Retain the new group ID if membership assignment needs a retry.
          if(modal.addSelected)setModal({...modal,id});
        }
        if(modal.addSelected&&selection.length){
          const {data,error:e}=await sb().rpc('add_client_group_members',{p_group_id:id,p_members:selection});if(e)throw e;
          toast(`${data||0} contacts added to group.`);setSelected({});
        }else toast(modal.id?'Group updated.':'Group created.');
      }else if(modal.kind==='assign'){
        if(!modal.groupId)throw new Error('Select a client group.');
        const {data,error:e}=await sb().rpc('add_client_group_members',{p_group_id:modal.groupId,p_members:selection});if(e)throw e;
        toast(`${data||0} contacts added to group.`);setSelected({});
        if(assignGroupId)nav({t:'groups',g:modal.groupId});
      }else{
        if(!modal.name.trim())throw new Error('Enter a segment name.');
        const values={name:modal.name.trim(),scope:modal.scope,contact_type:modal.category||null,search_text:modal.search.trim(),mine:modal.mine};
        const response=modal.id?await sb().from('contact_segments').update(values).eq('id',modal.id):await sb().from('contact_segments').insert({...values,created_by:me?.id||null});
        if(response.error)throw response.error;
        toast(modal.id?'Segment updated.':'Segment saved.');
      }
      setModal(null);reload();
    }catch(e:any){setModalError(e?.message||'Could not save. Please try again.')}
    finally{setSaving(false)}
  };
  const deleteGroup=async(g:Group)=>{
    if(!window.confirm(`Delete group "${g.name}"? The contacts themselves will not be deleted.`))return;
    const {error:e}=await sb().from('client_groups').delete().eq('id',g.id);
    if(e)return toast(e.message);toast('Group deleted. All contacts preserved.');reload();if(gid===g.id)setTab('groups');
  };
  const deleteSegment=async(s:Segment)=>{
    if(!window.confirm(`Delete saved segment "${s.name}"? Contacts will not be deleted.`))return;
    const {error:e}=await sb().from('contact_segments').delete().eq('id',s.id);
    if(e)return toast(e.message);toast('Segment deleted.');reload();if(sid===s.id)setTab('segments');
  };
  const removeMembers=async()=>{
    if(!gid||!selection.length||saving)return;
    if(!window.confirm(`Remove ${selection.length} selected contacts from this group? Their contact records will remain.`))return;
    setSaving(true);
    try{const {data,error:e}=await sb().rpc('remove_client_group_members',{p_group_id:gid,p_members:selection});if(e)throw e;toast(`${data||0} group members removed.`);setSelected({});reload()}
    catch(e:any){toast(e?.message||'Unable to remove members.')}
    finally{setSaving(false)}
  };
  const editDetail=()=>{
    if(!detail)return;
    const r=detail.record;
    addModal({kind:'contact',edit:{record_type:detail.recordType,id:r.id},form:{
      type:detail.recordType==='client'?'o':'p',name:r.name||'',email:r.email||'',phone:r.phone||'',kind:r.kind||'Organization',
      gstin:r.gstin||'',org:r.client_id||'',category:r.contact_type||'',owner:r.owner_email||'',manager:r.manager_email||''
    }});
  };

  const tabs= <div className="directory-tabs" role="navigation" aria-label="Contact views">
    {(Object.keys(TABS) as (keyof typeof TABS)[]).map(t=><button key={t} className={tab===t?'active':''} onClick={()=>setTab(t)}>
      {TABS[t]}{t==='my'&&metaReady&&<span>{facets.all}</span>}{t==='people'&&metaReady&&<span>{facets.people}</span>}{t==='orgs'&&metaReady&&<span>{facets.orgs}</span>}{t==='groups'&&metaReady&&<span>{groups.length}</span>}
    </button>)}
  </div>;

  const categoryOptions=facets.categories.map(c=><option key={c.category} value={c.category}>{categoryLabel(c.category)} ({c.count})</option>);
  const editGroup=(g:Group)=>addModal({kind:'group',id:g.id,name:g.name,description:g.description});
  const editSegment=(s:Segment)=>addModal({kind:'segment',id:s.id,name:s.name,scope:s.scope,category:s.contact_type||'',search:s.search_text,mine:s.mine});
  const createGroup=()=>addModal({kind:'group',name:'',description:''});
  const createSegment=()=>addModal({kind:'segment',name:'',scope:scope,category:effectiveCategory||'',search:effectiveSearch,mine:effectiveMine});
  const newContact=()=>addModal({kind:'contact',form:defaultContactForm(tab==='orgs'?'o':'p')});
  const tableSort=(label:string,key:string)=><button className="directory-sort" onClick={()=>changeSort(key)}>{label}{sort===key&&<span aria-label={desc?'Descending':'Ascending'}>{desc?'↓':'↑'}</span>}</button>;
  const backToList=()=>nav({t:tab==='my'?null:tab,g:gid,s:sid,category:categoryRoute});

  return <>
    {(cid||pid)?<div className="directory-detail">
      <button onClick={backToList}>← Back to contacts</button>
      {detailLoading&&<div className="loading">Loading contact…</div>}
      {detailError&&<div className="err">{detailError}</div>}
      {detail&&<>
        <div className="directory-detail-title">
          <Av name={detail.record.name} square={detail.recordType==='client'&&detail.record.kind!=='Individual'}/>
          <div><h2>{detail.record.name}</h2><p className="mu">{detail.record.kind||'Person'} · {categoryLabel(detail.record.contact_type)}</p></div>
          <div className="detail-actions">
            <button onClick={()=>compose({kind:'email',clientId:detail.recordType==='client'?detail.record.id:detail.record.client_id||null,to:detail.record.email||undefined})}>Email</button>
            {(detail.recordType==='client'||detail.record.client_id)&&<button onClick={()=>compose({kind:'request',clientId:detail.recordType==='client'?detail.record.id:detail.record.client_id,to:detail.record.email||undefined})}>Request documents</button>}
            <button className="pri" onClick={editDetail}>Edit contact</button>
          </div>
        </div>
        <div className="directory-detail-info panel">
          <div><span>Email</span><strong>{detail.record.email||'—'}</strong></div><div><span>Phone</span><strong>{detail.record.phone||'—'}</strong></div>
          <div><span>Client owner</span><strong>{detail.record.owner_email||'Unassigned'}</strong></div><div><span>Client manager</span><strong>{detail.record.manager_email||'Unassigned'}</strong></div>
          {detail.organization&&<div><span>Organization</span><Link href={'/contacts?c='+detail.organization.id}>{detail.organization.name}</Link></div>}
          {detail.record.gstin&&<div><span>GSTIN</span><strong>{detail.record.gstin}</strong></div>}
          <div><span>Client groups</span><strong>{detail.groups.length?detail.groups.map((g:any)=>g.client_groups?.name).filter(Boolean).join(', '):'Not in a group'}</strong></div>
        </div>
        <div className="two" style={{marginTop:16}}>
          <div className="panel"><h3>{detail.recordType==='contact'?'Organization emails':'Emails'}</h3>{detail.threads.length?detail.threads.map(t=><p key={t.id} className="directory-detail-item"><Link href={`/triage?f=${t.folder}&id=${t.id}`}>{t.subject}</Link><br/><span className="mu sm">{(t.participants||[]).join(', ')} · {t.last_message_at?rel(t.last_message_at):''}</span></p>):<p className="mu">No linked emails yet.</p>}</div>
          <div className="panel"><h3>{detail.recordType==='contact'?'Organization work':'Work'}</h3>{(detail.recordType==='client'||detail.record.client_id)&&<Link className="client-work-link" href={'/work?client='+(detail.recordType==='client'?detail.record.id:detail.record.client_id)}>Open work board →</Link>}{detail.work.length?detail.work.map(w=><p key={w.id} className="directory-detail-item"><Link href={`/work?open=${w.id}`}>{w.title}</Link> <span className="mu sm">· {w.status}</span></p>):<p className="mu">No linked work yet.</p>}</div>
          {detail.recordType==='client'&&<ClientRequests key={'rq'+detail.record.id} clientId={detail.record.id} clientName={detail.record.name} email={detail.record.email}/>}
          {detail.recordType==='client'&&<ClientMailboxes key={detail.record.id} clientId={detail.record.id} clientName={detail.record.name} domains={detail.record.email_domains}/>}
          {detail.recordType==='client'&&<div className="panel"><h3>People</h3>{detail.contacts.length?detail.contacts.map(p=><p key={p.id} className="directory-detail-item"><Link href={'/contacts?p='+p.id}>{p.name}</Link><br/><span className="mu sm">{p.email||'—'} · {p.phone||'—'}</span></p>):<p className="mu">No linked people.</p>}</div>}
          <div className="panel feed"><h3>Timeline</h3>{detail.activity.length?detail.activity.map(a=><p key={a.id}>{a.text}<br/><span className="mu sm">{rel(a.created_at)}</span></p>):<p className="mu">No activity yet.</p>}</div>
        </div>
      </>}
    </div>:<div className="directory-workspace">
      <div className="directory-heading"><div><h2>Contact directory</h2><p className="mu">Find people, organizations and client relationships in one place.</p></div><button className="pri" onClick={groupList?createGroup:segmentList?createSegment:newContact}>{groupList?'+ Create group':segmentList?'+ Save segment':'+ Add contact'}</button></div>
      {tabs}
      {metaError&&<div className="err">{metaError} <button onClick={reload}>Retry</button></div>}
      {groupList?<div className="directory-collection">
        <div className="directory-section-heading"><div><h3>Client groups</h3><p className="mu">Organize related people and businesses into shared groups.</p></div></div>
        {!metaReady&&!metaError?<div className="loading">Loading groups…</div>:groups.length?<div className="directory-table-wrap"><table><thead><tr><th>Group name</th><th>Description</th><th>Members</th><th>Actions</th></tr></thead><tbody>{groups.filter(g=>!q||g.name.toLowerCase().includes(q.toLowerCase())).map(g=><tr key={g.id}><td><button className="directory-text-link" onClick={()=>nav({t:'groups',g:g.id})}>{g.name}</button></td><td>{g.description||'—'}</td><td>{g.member_count}</td><td><div className="btns"><button onClick={()=>editGroup(g)}>Edit</button><button onClick={()=>deleteGroup(g)}>Delete group</button></div></td></tr>)}</tbody></table></div>:<div className="directory-empty"><h3>No client groups yet</h3><p>Create a group, then select contacts from the directory and add them to that group.</p><button className="pri" onClick={createGroup}>Create first group</button></div>}
      </div>:segmentList?<div className="directory-collection">
        <div className="directory-section-heading"><div><h3>Contact type segments</h3><p className="mu">Live lists based on contact classifications, including your imported data.</p></div></div>
        <div className="directory-segment-grid">{facets.categories.map(c=><button key={c.category} className="directory-segment-card" onClick={()=>nav({t:'segments',category:c.category})}><span>{categoryLabel(c.category)}</span><strong>{c.count}</strong><span className="mu sm">View contacts →</span></button>)}</div>
        <div className="directory-section-heading" style={{marginTop:24}}><div><h3>Saved segments</h3><p className="mu">Save a scope, classification and search filter as a reusable list.</p></div><button onClick={createSegment}>+ New segment</button></div>
        {segments.length?<div className="directory-table-wrap"><table><thead><tr><th>Segment</th><th>Filter</th><th>Actions</th></tr></thead><tbody>{segments.map(s=><tr key={s.id}><td><button className="directory-text-link" onClick={()=>nav({t:'segments',s:s.id})}>{s.name}</button></td><td>{s.scope==='all'?'All contacts':s.scope==='people'?'People':'Organizations'}{s.contact_type?' · '+categoryLabel(s.contact_type):''}{s.mine?' · Assigned to me':''}{s.search_text?' · '+s.search_text:''}</td><td><div className="btns"><button onClick={()=>editSegment(s)}>Edit</button><button onClick={()=>deleteSegment(s)}>Delete segment</button></div></td></tr>)}</tbody></table></div>:<div className="directory-empty compact"><p>No custom segments yet. Create one from your current filters.</p></div>}
      </div>:<>
        {(gid||sid||categoryRoute)&&<div className="directory-subheading">
          <button onClick={()=>setTab(tab==='groups'?'groups':'segments')}>← {tab==='groups'?'All groups':'All segments'}</button>
          <strong>{activeGroup?.name||activeSegment?.name||categoryLabel(categoryRoute)}</strong>
          {activeGroup&&<><Link className="directory-text-link" href={'/triage?f=inbox&grp='+activeGroup.id}>Open emails in Triage</Link><button onClick={()=>editGroup(activeGroup)}>Edit group</button><button className="pri" onClick={()=>nav({t:'people',assignGroup:activeGroup.id})}>+ Add members</button></>}
          {activeSegment&&<button onClick={()=>editSegment(activeSegment)}>Edit segment</button>}
        </div>}
        {tab==='groups'&&gid&&metaReady&&!activeGroup?<div className="err">This group no longer exists. <button onClick={()=>setTab('groups')}>Return to groups</button></div>:
        tab==='segments'&&sid&&metaReady&&!activeSegment?<div className="err">This segment no longer exists. <button onClick={()=>setTab('segments')}>Return to segments</button></div>:<>
          {assignGroup&&<div className="directory-selection"><strong>Select contacts for {assignGroup.name}</strong><button onClick={()=>nav({t:'groups',g:assignGroup.id})}>Return to group</button></div>}
          <div className="directory-controls">
            <div className="directory-filters">
              <input type="search" className="directory-search" aria-label="Search contacts" placeholder="Search this directory…" value={search} onChange={e=>setSearch(e.target.value)}/>
              <select aria-label="Filter contact type" value={effectiveCategory||''} disabled={Boolean(categoryRoute||activeSegment?.contact_type)} onChange={e=>{setCategory(e.target.value);reset()}}><option value="">All contact types</option>{categoryOptions}</select>
              <select aria-label="Contact assignment" value={effectiveMine?'mine':'all'} disabled={Boolean(activeSegment?.mine)} onChange={e=>{setMine(e.target.value==='mine');reset()}}><option value="all">All assignments</option><option value="mine">Assigned to me</option></select>
              {tab!=='segments'&&!gid&&<button onClick={createSegment}>Save filter</button>}
            </div>
            <Pager result={result} loading={loading} onPage={setPage} onSize={v=>{setSize(v);setPage(1)}}/>
          </div>
          {selection.length>0&&<div className="directory-selection"><strong>{selection.length} selected</strong><button onClick={()=>setSelected({})}>Clear selection</button>{gid?<button disabled={saving} onClick={removeMembers}>Remove from group</button>:<><button onClick={()=>groups.length?addModal({kind:'assign',groupId:assignGroupId||groups[0].id}):addModal({kind:'group',name:'',description:'',addSelected:true})}>Add to group</button><button onClick={()=>addModal({kind:'group',name:'',description:'',addSelected:true})}>New group from selection</button></>}</div>}
          {error?<div className="err">{error} <button onClick={reload}>Retry</button></div>:
          <div className="directory-table-wrap directory-list-scroll" ref={tableRef} aria-busy={loading}>
            <table className="directory-table"><thead><tr>
              <th className="directory-check"><input ref={selectAllRef} type="checkbox" aria-label="Select contacts on this page" checked={allChecked} onChange={e=>togglePage(e.target.checked)} disabled={loading||!rows.length}/></th>
              <th className="directory-name">{tableSort('Name','name')}</th><th>{tableSort('Email address','email')}</th><th>{tableSort('Phone','phone')}</th><th>{tableSort('Contact type','category')}</th>
              <th className="directory-count" title="Work assigned to this client">Planned</th><th className="directory-count">In progress</th><th className="directory-count">Waiting</th><th className="directory-count">Review</th>
            </tr></thead><tbody>{rows.map(r=><tr key={contactKey(r)} className={selected[contactKey(r)]?'directory-row-selected':''}>
              <td className="directory-check"><input type="checkbox" aria-label={'Select '+r.name} checked={Boolean(selected[contactKey(r)])} onChange={e=>toggleRow(r,e.target.checked)} disabled={loading}/></td>
              <td className="directory-name"><Link className="cn directory-person" href={`/contacts?${new URLSearchParams({t:tab,...(gid?{g:gid}:{}),...(sid?{s:sid}:{}),...(categoryRoute?{category:categoryRoute}:{}),[r.record_type==='contact'?'p':'c']:r.id}).toString()}`}><Av name={r.name} square={r.scope==='orgs'}/><span><strong>{r.name}</strong><small>{r.organization||r.kind}</small></span></Link></td>
              <td className="directory-email" title={r.email||''}>{r.email||'—'}</td><td className="directory-phone">{r.phone||'—'}</td><td><span className={'directory-type'+(r.contact_type?' has-type':'')}>{categoryLabel(r.contact_type)}</span></td>
              <td className="directory-count">{num(r.planned)}</td><td className="directory-count">{num(r.in_progress)}</td><td className="directory-count">{num(r.waiting)}</td><td className="directory-count">{num(r.review)}</td>
            </tr>)}</tbody></table>
            {!rows.length&&<div className="directory-empty compact"><p>{loading?'Loading contacts…':gid?'No contacts match this group. Add contacts from the directory.':'No contacts match these filters.'}</p></div>}
          </div>}
          <div className="directory-footer"><span className="mu sm">{loading?'Loading contacts…':'Work totals are shown for client records.'}</span><Pager compact result={result} loading={loading} onPage={setPage} onSize={setSize}/></div>
        </>}
      </>}
    </div>}
    {modal&&<div className="modal" onClick={e=>{if(e.target===e.currentTarget)closeModal()}}><form onSubmit={submit} className="directory-modal">
      <h2>{modal.kind==='contact'?(modal.edit?'Edit contact':'Add contact'):modal.kind==='group'?(modal.id?'Edit client group':'Create client group'):modal.kind==='assign'?'Add to client group':modal.id?'Edit saved segment':'Save contact segment'}</h2>
      {modalError&&<div className="err" role="alert">{modalError}</div>}
      {modal.kind==='contact'?<>
        {!modal.edit&&<label>Record type<select value={modal.form.type} onChange={e=>setModal({...modal,form:{...modal.form,type:e.target.value as 'p'|'o'}})}><option value="p">Person</option><option value="o">Organization or individual client</option></select></label>}
        <label>Name<input required value={modal.form.name} onChange={e=>setModal({...modal,form:{...modal.form,name:e.target.value}})}/></label>
        <div className="g2"><label>Email<input type="email" value={modal.form.email} onChange={e=>setModal({...modal,form:{...modal.form,email:e.target.value}})}/></label><label>Phone<input type="tel" value={modal.form.phone} onChange={e=>setModal({...modal,form:{...modal.form,phone:e.target.value}})}/></label></div>
        {modal.form.type==='o'?<div className="g2"><label>Entity type<select value={modal.form.kind} onChange={e=>setModal({...modal,form:{...modal.form,kind:e.target.value}})}>{Array.from(new Set([...KINDS,modal.form.kind])).map(k=><option key={k}>{k}</option>)}</select></label><label>GSTIN<input maxLength={15} value={modal.form.gstin} onChange={e=>setModal({...modal,form:{...modal.form,gstin:e.target.value}})}/></label></div>:<label>Organization<select value={modal.form.org} disabled={orgsLoading||Boolean(orgsError)} onChange={e=>setModal({...modal,form:{...modal.form,org:e.target.value}})}><option value="">{orgsLoading?'Loading organizations…':'Not linked'}</option>{orgOptions.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select>{orgsError&&<span className="err">{orgsError}</span>}</label>}
        <label>Contact type<input list="directory-categories" value={modal.form.category} onChange={e=>setModal({...modal,form:{...modal.form,category:e.target.value}})} placeholder="Unclassified"/></label>
        <datalist id="directory-categories">{facets.categories.filter(c=>c.category!=='__unclassified__').map(c=><option key={c.category} value={c.category}/>)}</datalist>
        <div className="g2"><label>Client owner<input type="email" list="directory-team" value={modal.form.owner} onChange={e=>setModal({...modal,form:{...modal.form,owner:e.target.value}})}/></label><label>Client manager<input type="email" list="directory-team" value={modal.form.manager} onChange={e=>setModal({...modal,form:{...modal.form,manager:e.target.value}})}/></label></div>
        <datalist id="directory-team">{team.map(p=><option key={p.id} value={p.email}>{p.full_name}</option>)}</datalist>
      </>:modal.kind==='group'?<>
        <label>Group name<input required maxLength={200} value={modal.name} onChange={e=>setModal({...modal,name:e.target.value})}/></label><label>Description<textarea value={modal.description} onChange={e=>setModal({...modal,description:e.target.value})}/></label>
        {modal.addSelected&&<p className="mu">{selection.length} selected contacts will be added to this group.</p>}
      </>:modal.kind==='assign'?<>
        <p className="mu">Add {selection.length} selected contacts. Existing memberships will not be duplicated.</p>
        <label>Group<select required value={modal.groupId} onChange={e=>setModal({...modal,groupId:e.target.value})}><option value="">Choose group</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
        <button type="button" onClick={()=>addModal({kind:'group',name:'',description:'',addSelected:true})}>+ Create a new group</button>
      </>:<>
        <label>Segment name<input required maxLength={200} value={modal.name} onChange={e=>setModal({...modal,name:e.target.value})}/></label>
        <label>Record scope<select value={modal.scope} onChange={e=>setModal({...modal,scope:e.target.value as Scope})}><option value="all">All contacts</option><option value="people">People</option><option value="orgs">Organizations</option></select></label>
        <label>Contact type<select value={modal.category} onChange={e=>setModal({...modal,category:e.target.value})}><option value="">All contact types</option>{categoryOptions}</select></label>
        <label>Search contains<input value={modal.search} onChange={e=>setModal({...modal,search:e.target.value})}/></label>
        <label className="directory-check-label"><input type="checkbox" checked={modal.mine} onChange={e=>setModal({...modal,mine:e.target.checked})}/> Assigned to the viewing team member</label>
      </>}
      <div className="btns" style={{justifyContent:'flex-end'}}><button type="button" disabled={saving} onClick={closeModal}>Cancel</button><button className="pri" disabled={saving||Boolean(modal.kind==='contact'&&modal.form.type==='p'&&(orgsLoading||orgsError))}>{saving?'Saving…':modal.kind==='assign'?'Add members':'Save'}</button></div>
    </form></div>}
  </>;
}
export default function Page(){return <Suspense fallback={<div className="loading">Loading contacts…</div>}><Contacts/></Suspense>}
