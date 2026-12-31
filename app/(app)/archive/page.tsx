import { requireMember, isAdmin } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { headers } from 'next/headers';

export const dynamic = 'force-dynamic';
const BASE = 'https://karbon-data-exporter.vercel.app';
const labels: Record<string,string> = {contacts:'Contacts',Contacts:'Contacts',WorkItemsBulk:'Work items',Organizations:'Organizations',ClientGroups:'Client groups',WorkTemplates:'Work templates / SOPs',Users:'Users',Teams:'Teams',Roles:'Roles',TenantSettings:'Tenant settings',Segments:'Segments',CustomFields:'Custom fields',IndividualTimeEntries:'Time entries',Invoices:'Invoices',Payments:'Payments'};
const ordering = Object.keys(labels);
const txt=(v: unknown, max=120)=>typeof v==='string'?v.slice(0,max):'';
async function archive(action: string, params: Record<string,string> = {}) {
  const token=process.env.KAARBON_ARCHIVE_READ_TOKEN || headers().get('x-vercel-oidc-token') || process.env.VERCEL_OIDC_TOKEN;
  if(!token || token.length<43) throw new Error('Archive connection is not configured');
  const url=BASE+'/api/dashboard?'+new URLSearchParams({action,...params});
  const response=await fetch(url,{headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!response.ok) throw new Error('Archive read is unavailable');
  return response.json();
}
export default async function ArchivePage({searchParams}:{searchParams:Record<string,string|string[]|undefined>}) {
  const member=await requireMember();
  if(!member) redirect('/login');
  if(!isAdmin(member.profile)) return <main style={{padding:24}}><h1>Karbon archive</h1><p>Administrator access is required.</p></main>;
  const q=txt(searchParams.q), chosen=txt(searchParams.job,80), key=txt(searchParams.record,64);
  const offset=Math.max(0,Math.min(1000000,Number.parseInt(txt(searchParams.offset))||0));
  try {
    const result=await archive('jobs');
    const seen=new Set<string>();
    const jobs=(result.jobs as any[]).filter(j=>j.status==='published').filter(j=>{const scope=j.summary?.scope||j.id;if(seen.has(scope))return false;seen.add(scope);return true}).sort((a,b)=>(ordering.indexOf(a.summary?.scope)<0?999:ordering.indexOf(a.summary?.scope))-(ordering.indexOf(b.summary?.scope)<0?999:ordering.indexOf(b.summary?.scope)));
    const job=jobs.find(j=>j.id===chosen)||jobs.find(j=>j.summary?.scope==='contacts')||jobs[0];
    const data=job?await archive('records',{job:job.id,q,offset:String(offset)}):{records:[],total:0};
    const detail=key&&job?await archive('record',{job:job.id,key}):null;
    const href=(id:string,o=0,record='')=>'/archive?'+new URLSearchParams({job:id,q,offset:String(o),...(record?{record}:{})});
    const count=(v:unknown)=>Number(v||0).toLocaleString('en-US');
    return <main style={{padding:24,maxWidth:1500,margin:'auto',width:'100%'}}>
      <div style={{display:'flex',justifyContent:'space-between',gap:12,flexWrap:'wrap',alignItems:'center'}}><div><h1>Karbon archive</h1><p>Connected · Read-only historical records</p></div><a href={BASE} target="_blank" rel="noreferrer" style={{color:'#08777d',fontWeight:600}}>Open exporter &amp; download files ↗</a></div>
      <nav aria-label="Archive categories" style={{display:'flex',gap:8,flexWrap:'wrap',margin:'18px 0'}}>{jobs.map(j=><a key={j.id} href={'/archive?'+new URLSearchParams({job:j.id})} aria-current={job?.id===j.id?'page':undefined} style={{padding:'9px 12px',border:'1px solid #cbd5df',borderRadius:8,background:job?.id===j.id?'#0c5961':'#fff',color:job?.id===j.id?'#fff':'#233949',textDecoration:'none'}}>{labels[j.summary?.scope]||j.summary?.scope||'Archive'} · {count(j.summary?.records)}</a>)}</nav>
      <p>Published snapshots only. No automatic import, live Karbon requests or changes to active Kaarbon records.</p>
      {job&&<><form method="get" action="/archive" style={{display:'flex',gap:8,alignItems:'center',margin:'20px 0'}}><input type="hidden" name="job" value={job.id}/><input name="q" defaultValue={q} placeholder="Search archived records" aria-label="Search archived records" style={{padding:10,border:'1px solid #b9c8d4',borderRadius:6,width:'min(360px,70%)'}}/><button type="submit" style={{padding:'10px 16px',border:'1px solid #0c5961',borderRadius:6,background:'#0c5961',color:'#fff'}}>Search</button></form>
      <h2>{labels[job.summary?.scope]||job.summary?.scope} · {count(data.total)} records</h2>
      {detail&&<section style={{border:'1px solid #bbcbd5',padding:16,borderRadius:8,margin:'12px 0',background:'#fff'}}><a href={href(job.id,offset)}>Close details</a><h3>{detail.record?.title}</h3>{typeof detail.url==='string'&&detail.url.startsWith('https://')&&<a href={detail.url} target="_blank" rel="noreferrer">View archived source JSON</a>}<pre style={{overflow:'auto',maxHeight:360,whiteSpace:'pre-wrap'}}>{JSON.stringify(detail.source||detail.record,null,2)}</pre></section>}
      <div style={{overflow:'auto',border:'1px solid #dbe3eb',borderRadius:8,background:'#fff'}}><table style={{width:'100%',borderCollapse:'collapse',minWidth:650,textAlign:'left'}}><thead><tr>{['Name / title','Client','Employee','Status','Date'].map(t=><th key={t} style={{padding:12,background:'#eef3f6'}}>{t}</th>)}</tr></thead><tbody>{data.records.map((r:any)=><tr key={r.record_key}>{[<a key="a" href={href(job.id,offset,r.record_key)} style={{color:'#08777d'}}>{r.title||r.source_id}<small style={{display:'block',color:'#617387'}}>{r.source_id}</small></a>,r.client,r.employee,r.status,r.record_date?.slice(0,10)].map((t,i)=><td key={i} style={{padding:12,borderBottom:'1px solid #e5ebf0'}}>{t}</td>)}</tr>)}</tbody></table></div>
      <div style={{display:'flex',gap:16,justifyContent:'flex-end',marginTop:16}}>{offset>0&&<a href={href(job.id,Math.max(0,offset-50))}>Previous</a>}<span>Page {Math.floor(offset/50)+1}</span>{offset+50<data.total&&<a href={href(job.id,offset+50)}>Next</a>}</div></>}
    </main>;
  }catch{return <main style={{padding:24}}><h1>Karbon archive</h1><p>The private archive connection is not available. Check the production integration configuration or try again later.</p><a href={BASE} target="_blank" rel="noreferrer">Open exporter</a></main>;}
}
