'use client';
import {useEffect,useRef,useState,type CSSProperties,type FormEvent,type MouseEvent,type ReactNode} from 'react';
import CreateCaptionForm from './CreateCaptionForm';
import ChainResponsesPanel from './ChainResponsesPanel';
import SignupDomainsPanel from './SignupDomainsPanel';
import WhitelistedEmailsPanel from './WhitelistedEmailsPanel';
import ModelsPanel from './ModelsPanel';
import ImagesPanel from './ImagesPanel';
import KeywordsPanel from './KeywordsPanel';
import GenerationKeywordsEditor from './GenerationKeywordsEditor';
import { failureLocation, failurePhaseLabels, type RecordedChainContext } from '../../lib/operations-diagnostics';
import { ADMIN_VIEW_LABELS, PROMPT_STUDIO_URL, RESPONSE_HISTORY_PATH, SIGNUP_DOMAINS_PATH, WHITELISTED_EMAILS_PATH, IMAGES_PATH, KEYWORDS_PATH, adminDestination, adminLoginPath, adminView, type AdminView } from '../../lib/admin-navigation';
type Row=Record<string,any>;
const labels=ADMIN_VIEW_LABELS;
const operationsRequestPageSize=50;
const initials=(name:string)=>String(name || '?').split(/\s+/).slice(0,2).map(p=>p[0]).join('').toUpperCase();
const date=(v:string)=>v && !Number.isNaN(new Date(v).getTime()) ? new Date(v).toLocaleDateString('en',{month:'short',day:'numeric'}) : '—';
function avatarStyle(url:unknown):CSSProperties {try{const parsed=new URL(String(url));if(parsed.protocol==='https:' && (parsed.hostname==='googleusercontent.com' || parsed.hostname.endsWith('.googleusercontent.com'))) return {backgroundImage:`url("${parsed.href.replace(/["\\]/g,'')}")`,backgroundSize:'cover'};}catch{}return {};}
function CaptionPhoto({src,alt}:{src:string;alt:string}){const [failedSource,setFailedSource]=useState('');return failedSource===src?<button type="button" className="photo-retry" onClick={()=>setFailedSource('')}>Retry photo</button>:<img src={src} alt={alt} loading="lazy" onError={()=>setFailedSource(src)}/>;}
function Art({item,small,children}:{item:Row;small?:boolean;children?:ReactNode}){return <div className={(small?'art-thumb':'media-art')+(item.imageUrl?' photo-art':'')+' motif-'+String(item.motif || 'shape').replace(/[^a-z0-9-]/gi,'')} style={{'--c1':item.colors?.[0] || '#c7d5c9','--c2':item.colors?.[1] || '#e4b08d','--c3':item.colors?.[2] || '#6d8190'} as CSSProperties}>{item.imageUrl&&<CaptionPhoto src={item.imageUrl} alt={`Photo for ${item.title}`}/>} {children}</div>;}
function FailureLocation({context}:{context?:RecordedChainContext|null}) {
 return <div className="chain-failure-location"><strong>{failureLocation(context)}</strong>{context?.phase&&<small>{failurePhaseLabels[context.phase] || context.phase}</small>}{context?.surface&&<small>{context.surface==='admin_panel'?'Admin Panel':'Humor Project'}{context.includeImage===undefined?'':context.includeImage?' · Photo + text':' · Text only'}</small>}{context?.stepDurationMs!==undefined&&<small>Link time: {context.stepDurationMs} ms</small>}</div>;
}
function NavGroup({label,icon,children}:{label:string;icon:string;children:ReactNode}) {
 return <details className="nav-group" open>
  <summary className="nav-group-toggle" aria-label={label}><span className="nav-icon" aria-hidden="true">{icon}</span><span className="nav-group-label">{label}</span><span className="nav-group-chevron" aria-hidden="true">›</span></summary>
  <div className="nav-group-links">{children}</div>
 </details>;
}
export default function Dashboard({initialView}:{initialView?:AdminView}={}){
 const promptStudioNotice=useRef<HTMLDialogElement>(null);
 const [view,setView]=useState<AdminView|''>(initialView ?? ''),[profile,setProfile]=useState<Row|null>(null),[csrf,setCsrf]=useState(''),[media,setMedia]=useState<Row[]>([]),[users,setUsers]=useState<Row[]>([]),[ratings,setRatings]=useState<Row[]>([]),[analytics,setAnalytics]=useState<Row>({}),[operations,setOperations]=useState<Row|null>(null),[operationsError,setOperationsError]=useState(''),[operationsWindow,setOperationsWindow]=useState('24h'),[editing,setEditing]=useState<Row|null>(null),[keywordEditing,setKeywordEditing]=useState<Row|null>(null),[saving,setSaving]=useState(false),[message,setMessage]=useState(''),[formError,setFormError]=useState('');
 const [mediaSearch,setMediaSearch]=useState(''),[peopleSearch,setPeopleSearch]=useState(''),[ratingsSearch,setRatingsSearch]=useState(''),[status,setStatus]=useState('All');
 const [operationRequests,setOperationRequests]=useState<Row[]>([]),[requestTotal,setRequestTotal]=useState(0),[requestOffset,setRequestOffset]=useState(0),[requestFilters,setRequestFilters]=useState({statusClass:'all',method:'all',route:'all',sortBy:'created_at',sortDirection:'desc'}),[requestsLoading,setRequestsLoading]=useState(false),[requestsError,setRequestsError]=useState('');
 async function api(path:string,options:RequestInit={}) {const response=await fetch(path,{...options,headers:{'Content-Type':'application/json','X-CSRF-Token':csrf,...options.headers}});const body=await response.json();if(!response.ok){if(response.status===401 || response.status===403) window.location.assign(adminLoginPath(adminDestination(`${location.pathname}${location.hash}`),'forbidden'));throw new Error(body.error || 'Request failed.');}return body;}
 async function refresh(){const data=await api('/api/dashboard');setMedia(data.media);setUsers(data.users);setRatings(data.ratings);setAnalytics(data.analytics);}
 async function refreshOperationRequests(window=operationsWindow,offset=0,filters=requestFilters){setRequestsLoading(true);setRequestsError('');const query=new URLSearchParams({window,statusClass:filters.statusClass,method:filters.method,route:filters.route,sortBy:filters.sortBy,sortDirection:filters.sortDirection,offset:String(offset)});try{const data=await api(`/api/operations/requests?${query}`);setOperationRequests(data.requests || []);setRequestTotal(data.total || 0);setRequestOffset(data.offset || 0);}catch(e){setRequestsError((e as Error).message);setOperationRequests([]);setRequestTotal(0);}finally{setRequestsLoading(false);}}
 async function refreshOperations(window=operationsWindow){try{const data=await api(`/api/operations?window=${window}`);setOperations(data);setOperationsError('');}catch(e){setOperationsError((e as Error).message);}finally{await refreshOperationRequests(window,0);}}
 function updateRequestFilter(field:keyof typeof requestFilters,value:string){const next={...requestFilters,[field]:value};setRequestFilters(next);void refreshOperationRequests(operationsWindow,0,next);}
 function updateRequestSort(value:string){const [sortBy,sortDirection]=value.split(':');const next={...requestFilters,sortBy,sortDirection};setRequestFilters(next);void refreshOperationRequests(operationsWindow,0,next);}
 function notifyBeforePromptStudio(event:MouseEvent<HTMLAnchorElement>){event.preventDefault();promptStudioNotice.current?.showModal();}
 useEffect(()=>{
  const sync=()=>{
   if(['/admin','/admin/'].includes(location.pathname) && location.hash==='#prompts') {window.history.replaceState(null,'',`${location.pathname}#overview`);promptStudioNotice.current?.showModal();}
   const next=adminView(location.pathname,location.hash);
   if(next==='images' && ['/admin','/admin/'].includes(location.pathname)) {window.location.replace(IMAGES_PATH);return false;}
   if(next==='keywords' && ['/admin','/admin/'].includes(location.pathname)) {window.location.replace(KEYWORDS_PATH);return false;}
   if(next==='prompt-responses' && ['/admin','/admin/'].includes(location.pathname)) {window.location.replace(RESPONSE_HISTORY_PATH);return false;}
   if(next==='signup-domains' && ['/admin','/admin/'].includes(location.pathname)) {window.location.replace(SIGNUP_DOMAINS_PATH);return false;}
   if(next==='whitelisted-emails' && ['/admin','/admin/'].includes(location.pathname)) {window.location.replace(WHITELISTED_EMAILS_PATH);return false;}
   setView(next);return true;
  };
  if(!sync())return;
  window.addEventListener('hashchange',sync);window.addEventListener('popstate',sync);window.addEventListener('pageshow',sync);
  api('/api/session').then(s=>{setProfile(s.profile);setCsrf(s.csrfToken);return refresh();}).then(()=>refreshOperations()).catch(e=>setMessage(e.message));
  return ()=>{window.removeEventListener('hashchange',sync);window.removeEventListener('popstate',sync);window.removeEventListener('pageshow',sync);};
 },[]);
 useEffect(()=>{if(!message)return;const timer=setTimeout(()=>setMessage(''),6000);return ()=>clearTimeout(timer);},[message]);
 useEffect(()=>{setFormError('');if(!editing)return;const previous=document.activeElement as HTMLElement|null;const first=document.querySelector<HTMLInputElement>('.media-modal input');first?.focus();const key=(e:KeyboardEvent)=>{if(e.key==='Escape')setEditing(null);if(e.key==='Tab'){const nodes=Array.from(document.querySelectorAll<HTMLElement>('.media-modal button:not([disabled]),.media-modal input,.media-modal select,.media-modal textarea'));const first=nodes[0],last=nodes[nodes.length-1];if(e.shiftKey && document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey && document.activeElement===last){e.preventDefault();first?.focus();}}};document.addEventListener('keydown',key);return ()=>{document.removeEventListener('keydown',key);previous?.focus();};},[editing]);
 async function signOut(){try{await api('/api/logout',{method:'POST'});window.location.assign('/login');}catch(e){setMessage((e as Error).message);}}
 async function save(e:FormEvent<HTMLFormElement>){e.preventDefault();if(saving)return;setSaving(true);setFormError('');try{const body=Object.fromEntries(new FormData(e.currentTarget));await api('/api/media'+(editing?.id?'/'+editing.id:''),{method:editing?.id?'PUT':'POST',body:JSON.stringify(body)});await refresh();setEditing(null);setMessage('Generation saved.');}catch(e){setFormError((e as Error).message);}finally{setSaving(false);}}
 async function remove(item:Row){if(!confirm(`Delete “${item.title}”? This cannot be undone.`))return;try{await api('/api/media/'+item.id,{method:'DELETE'});await refresh();setMessage('Generation deleted.');}catch(e){setMessage((e as Error).message);}}
 const matches=(row:Row,fields:string[],query:string)=>fields.some(k=>String(row[k] || '').toLowerCase().includes(query.toLowerCase().trim()));
 const filteredMedia=media.filter(m=>(status==='All' || m.status===status)&&matches(m,['title','creator','prompt','model'],mediaSearch));
 const filteredUsers=users.filter(u=>matches(u,['name','email','plan'],peopleSearch));const filteredRatings=ratings.filter(r=>matches(r,['user','media','value'],ratingsSearch));
 const daily:Row[]=analytics.dailyCounts || [];const max=Math.max(1,...daily.map(d=>Number(d.count)||0));const chartPoints=daily.map((d,i)=>`${daily.length===1?350:i/(daily.length-1)*700},${175-(Number(d.count)||0)/max*165}`).join(' ');
 const share=(style:string)=>{const formats=analytics.formats || {};const total=Number(analytics.mediaCount)||0;return total?Math.round((Number(formats[style])||0)/total*100):0;};

return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="/admin"><span className="brand-mark">hp</span><span>humor project<span className="brand-light"> / admin</span></span></a>
      <div className="workspace-label">WORKSPACE <span className="tiny-dot"></span></div>
      <nav className="main-nav" aria-label="Main navigation">
        <a className={'nav-item'+(view==='overview'?' active':'')} href="/admin#overview"><span className="nav-icon">◫</span>Overview<span className="nav-ping"></span></a>
        <NavGroup label="Content" icon="▧">
        <a className={'nav-item'+(view==='media'?' active':'')} href="/admin#media"><span className="nav-icon">▧</span>Generations<span className="nav-count" id="media-nav-count">{media.length}</span></a>
        <a className={'nav-item'+(view==='images'?' active':'')} href={IMAGES_PATH}><span className="nav-icon">▣</span>Images</a>
        <a className={'nav-item'+(view==='keywords'?' active':'')} href={KEYWORDS_PATH}><span className="nav-icon">⌗</span>Keywords</a>
        </NavGroup>
        <NavGroup label="AI tools" icon="✳">
        <a className="nav-item" href={PROMPT_STUDIO_URL} target="_blank" rel="noopener noreferrer" aria-label="Open Prompt Studio in a new tab" aria-haspopup="dialog" aria-controls="prompt-studio-notice" onClick={notifyBeforePromptStudio}><span className="nav-icon">✳</span>Prompt Studio ↗</a>
        <a className={'nav-item'+(view==='prompt-responses'?' active':'')} href={RESPONSE_HISTORY_PATH}><span className="nav-icon">≡</span>Chain responses</a>
        <a className={'nav-item'+(view==='models'?' active':'')} href="/admin#models" aria-label="Models"><span className="nav-icon">◇</span>Models</a>
        </NavGroup>
        <NavGroup label="People" icon="♧">
        <a className={'nav-item'+(['people','signup-domains','whitelisted-emails'].includes(view)?' active':'')} href="/admin#people"><span className="nav-icon">♧</span>People</a>
        <a className={'nav-item nav-subitem'+(view==='signup-domains'?' active':'')} href={SIGNUP_DOMAINS_PATH}>Signup domains</a>
        <a className={'nav-item nav-subitem'+(view==='whitelisted-emails'?' active':'')} href={WHITELISTED_EMAILS_PATH}>Whitelisted emails</a>
        </NavGroup>
        <NavGroup label="Insights" icon="↗">
        <a className={'nav-item'+(view==='signals'?' active':'')} href="/admin#signals"><span className="nav-icon">↗</span>Community signals</a>
        <a className={'nav-item'+(view==='operations'?' active':'')} href="/admin#operations"><span className="nav-icon">⌁</span>Operations</a>
        </NavGroup>
      </nav>
      <div className="sidebar-bottom">
        <div className="sidebar-note"><span className="note-spark">✳</span><div><strong>A little more wonder.</strong><p>Good things are being made today.</p></div></div>
        <div className="profile-menu">
          <div className="profile-avatar" id="profile-avatar" style={avatarStyle(profile?.avatar)}>{initials(profile?.name || "Admin")}</div>
          <div className="profile-copy"><strong id="profile-name">{profile?.name || "Admin"}</strong><span>Admin</span></div>
          <button className="icon-button logout-button" id="logout-button" onClick={signOut} aria-label="Sign out" title="Sign out">↗</button>
        </div>
      </div>
    </aside>

    <main className="main-content">
      <header className="topbar">
        <div className="breadcrumbs"><span>Workspace</span><span className="crumb-slash">/</span><strong id="crumb-current">{view?labels[view]:'Loading…'}</strong></div>
        <div className="topbar-right"><span className="live-indicator"><i></i> LIVE DATA</span><span className="topbar-date" id="today-date">{new Date().toLocaleDateString("en",{weekday:"long",month:"long",day:"numeric"})}</span><div className="tiny-avatar" id="top-avatar" style={avatarStyle(profile?.avatar)}>{initials(profile?.name || "Admin")}</div></div>
      </header>
      <section id="view-overview" className="view-panel" hidden={view !== 'overview'}>
        <div className="page-heading">
          <div><span className="eyebrow" id="overview-date">A LITTLE SIGNAL FROM YOUR COMMUNITY <span className="heading-spark">✳</span></span><h1>Good things are <em>happening.</em></h1><p className="heading-sub">A little signal from your creative community, over the last 7 days.</p></div>
          <button className="button button-dark" onClick={()=>setEditing({})}><span>＋</span> New generation</button>
        </div>
        <div className="metric-grid">
          <article className="metric-card metric-feature">
            <div className="metric-top"><span>GENERATIONS MADE</span><span className="metric-icon">✳</span></div>
            <div className="metric-main"><strong id="generation-total">{analytics.generationsThisWeek ?? '—'}</strong><span className="trend up">this week</span></div>
            <div className="sparkline" aria-label="Daily generation activity">{daily.map((d,i)=><i key={i} style={{height:`${Math.max(2,Number(d.count)/max*100)}%`}} />)}</div>
            <div className="metric-foot"><span>in the generations library</span><span>7 DAYS</span></div>
          </article>
          <article className="metric-card">
            <div className="metric-top"><span>LIKE RATE</span><span className="metric-icon icon-heart">♡</span></div>
            <div className="metric-main"><strong id="like-rate">{analytics.likeRate ?? '—'}<small>%</small></strong><span className="trend up">of votes</span></div>
            <div className="metric-caption">of community votes are likes</div>
            <div className="metric-foot"><span id="ratings-count">{analytics.ratingsCount ?? '—'}</span><span>ALL TIME</span></div>
          </article>
          <article className="metric-card">
            <div className="metric-top"><span>PEOPLE CREATING</span><span className="metric-icon">♧</span></div>
            <div className="metric-main"><strong id="active-creators">{analytics.activeCreators ?? '—'}</strong><span className="trend up" id="new-creators">{analytics.newCreatorsThisWeek ?? '—'}</span></div>
            <div className="avatar-stack" aria-label="Recently active community members">{users.slice(0,4).map(u=><span key={u.id}>{initials(u.name)}</span>)}<b>+{Math.max(0,users.length-4)}</b></div>
            <div className="metric-foot"><span>active profiles in this workspace</span><span>CREATORS</span></div>
          </article>
          <article className="metric-card">
            <div className="metric-top"><span>COMMUNITY VOTES</span><span className="metric-icon">✳</span></div>
            <div className="metric-main"><strong id="average-rating">{analytics.ratingsCount ?? '—'}</strong><span className="trend up">all time</span></div>
            <div className="metric-caption">Separate totals</div>
            <div className="metric-foot"><span id="rating-total">{analytics.ratingsCount ?? '—'}</span><span>ALL TIME</span></div>
          </article>
        </div>

        <div className="overview-grid">
          <article className="panel activity-panel">
            <div className="panel-heading"><div><span className="eyebrow">THE CREATIVE PULSE</span><h2>Making, day by day</h2></div><span className="period-pill"><i></i> Last 7 days <span>⌄</span></span></div>
            <div className="chart-summary"><strong id="chart-total">{analytics.generationsThisWeek ?? '—'}</strong><span>generations this week</span><span className="chart-compare">Activity by day</span></div>
            <div className="chart-wrap">
              <div className="y-labels">{[1,.8,.6,.4,.2].map(n=><span key={n}>{Math.round(max*n)}</span>)}</div>
              <div className="activity-chart" aria-label="Generation chart for the last seven days">
                <div className="chart-grid"><i></i><i></i><i></i><i></i><i></i></div>
                <svg className="chart-line" viewBox="0 0 700 180" preserveAspectRatio="none" role="img" aria-label="Daily generations"><polyline points={chartPoints} fill="none" stroke="#53683d" strokeWidth="2.5"/></svg>
                <div className="x-labels" id="activity-labels">{daily.map((d,index)=><span key={index}>{date(d.day || d.date)}</span>)}</div>
              </div>
            </div>
          </article>
          <article className="panel formats-panel">
            <div className="panel-heading"><div><span className="eyebrow">WHAT'S IN THE MIX</span><h2>Humor styles</h2></div><a className="text-link" href="/admin#media">All work ↗</a></div>
            <div className="format-content">
              <div className="donut-wrap"><div className="donut" id="format-donut" style={{background:`conic-gradient(#53683d 0 ${share("dry")}%, #c4cfad ${share("dry")}% ${share("dry")+share("absurd")}%, #e9e9df ${share("dry")+share("absurd")}% 100%)`}}><div><strong id="format-total">{analytics.mediaCount ?? '—'}</strong><span>total captions</span></div></div></div>
              <div className="format-legend">
                <div><i className="legend-dot dot-image"></i><span>Dry</span><b id="image-share">{share('dry')}%</b></div>
                <div><i className="legend-dot dot-video"></i><span>Absurd</span><b id="video-share">{share('absurd')}%</b></div>
                <div><i className="legend-dot dot-other"></i><span>Wholesome</span><b id="other-share">{share('wholesome')}%</b></div>
              </div>
            </div>
            <div className="format-footer"><span>✳</span> Every style finds its people.</div>
          </article>
        </div>

        <div className="lower-grid">
          <article className="panel recent-panel">
            <div className="panel-heading"><div><span className="eyebrow">FRESH FROM THE STUDIO</span><h2>Recent generations</h2></div><a className="text-link" href="/admin#media">View all ↗</a></div>
            <div id="recent-media" className="recent-list">{media.slice(0,4).map(item=><div className="recent-item" key={item.id}><Art item={item} small/><div className="recent-info"><strong>{item.title}</strong><span>by {item.creator} · {item.type}</span></div><div className="recent-meta"><span>↑ {item.likes} · ↓ {item.dislikes}</span><small>{date(item.createdAt)}</small></div></div>)}</div>
          </article>
          <article className="panel delight-panel">
            <span className="delight-flower">✳</span><span className="eyebrow">A SMALL DELIGHT</span>
            <blockquote>Someone made a whole world out of a <em>single prompt.</em></blockquote>
            <div className="delight-attribution"><span className="delight-avatar">{initials(media[0]?.creator || "Studio")}</span><span><strong>{media[0]?.creator || "Your community"}</strong><small>{media[0]?.title || "A little more wonder."}</small></span><span className="delight-heart">↑ {media[0]?.likes || 0} · ↓ {media[0]?.dislikes || 0}</span></div>
          </article>
        </div>
        <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>MADE FOR MAKING.</span></footer>
      </section>

      {view === 'models' && csrf && <section id="view-models" className="view-panel"><ModelsPanel csrf={csrf}/></section>}
      <section id="view-media" className="view-panel" hidden={view !== 'media'}>
        <div className="page-heading compact-heading"><div><span className="eyebrow">THE WORK, IN PROGRESS</span><h1>Generations <em>library.</em></h1><p className="heading-sub">The latest 500 captions from your community.</p></div><button className="button button-dark" onClick={()=>setEditing({})}><span>＋</span> New generation</button></div>
        <div className="toolbar panel"><div className="search-box"><span>⌕</span><input id="media-search" value={mediaSearch} onChange={e=>setMediaSearch(e.target.value)} type="search" placeholder="Find a caption…" aria-label="Search captions" /></div><div className="toolbar-right"><select id="media-status-filter" value={status} onChange={e=>setStatus(e.target.value)} aria-label="Filter by status"><option value="All">All captions</option><option>Published</option></select><span className="result-count" id="media-count">{filteredMedia.length} captions</span></div></div>
        <div id="media-grid" className="media-grid">{filteredMedia.map(item=><article className="media-card" key={item.id}><Art item={item}><span className="media-type">{item.type}</span><div className="media-actions"><button onClick={()=>setEditing(item)} aria-label={"Edit "+item.title}>✎</button><button onClick={()=>remove(item)} aria-label={"Delete "+item.title}>×</button></div></Art><div className="media-card-body"><div className="media-card-title"><h3>{item.title}</h3><span className={"status-pill status-"+item.status.toLowerCase().replaceAll(" ","-")}>{item.status}</span></div><div className="media-creator"><span className="creator-initial">{initials(item.creator)}</span>{item.creator} · {item.model}</div><div className="media-card-bottom"><span>{date(item.createdAt)}</span><span className="media-vote-totals"><span>↑ {item.likes} likes</span><span>↓ {item.dislikes} dislikes</span><span>★ {Number(item.rating).toFixed(1)}</span></span></div><button type="button" className="media-keyword-edit" onClick={()=>setKeywordEditing(item)}>Manage keywords</button></div></article>)}{!filteredMedia.length && <div className="empty-state">No generations match that search. Try another phrase.</div>}</div>
        <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>MADE FOR MAKING.</span></footer>
      </section>

      {view==='images' && <section id="view-images" className="view-panel">
        <div className="page-heading compact-heading"><div><span className="eyebrow">SUPABASE / IMAGE LIBRARY</span><h1>Your image <em>library.</em></h1><p className="heading-sub">Browse stored photos, upload new images, replace files, and remove images that are no longer in use.</p></div></div>
        {csrf ? <ImagesPanel csrf={csrf} /> : <p role="status">Loading image library…</p>}
        <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>IMAGE LIBRARY</span></footer>
      </section>}

      {view==='keywords' && <section id="view-keywords" className="view-panel">
        {csrf ? <KeywordsPanel csrf={csrf} /> : <p role="status">Loading keywords…</p>}
        <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>KEYWORDS</span></footer>
      </section>}

      {view==='prompt-responses' && <section id="view-prompt-responses" className="view-panel">
        <div className="page-heading compact-heading"><div><span className="eyebrow">PROMPT STUDIO / RESPONSE HISTORY</span><h1>Chain <em>responses.</em></h1><p className="heading-sub">Follow what each model returned, one link at a time.</p></div><a className="button button-quiet" href={PROMPT_STUDIO_URL} target="_blank" rel="noopener noreferrer" aria-label="Open Prompt Studio in a new tab" aria-haspopup="dialog" aria-controls="prompt-studio-notice" onClick={notifyBeforePromptStudio}>Open Prompt Studio ↗</a></div>
        <ChainResponsesPanel />
        <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>PROMPT STUDIO · CHAIN RESPONSES</span></footer>
      </section>}

      {view==='signup-domains' && <section id="view-signup-domains" className="view-panel">
        <div className="page-heading compact-heading"><div><span className="eyebrow">PEOPLE / SIGNUP ACCESS</span><h1>Signup <em>domains.</em></h1><p className="heading-sub">Choose which email domains can join your community.</p></div><a className="button button-quiet" href="/admin#people">← People</a></div>
        {csrf ? <SignupDomainsPanel csrf={csrf} /> : <p className="chain-response-help" role="status">Loading signup settings…</p>}
        <p className="chain-response-help"><a className="text-link" href={WHITELISTED_EMAILS_PATH}>Manage individual whitelisted email addresses ↗</a></p>
        <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>PEOPLE · SIGNUP DOMAINS</span></footer>
      </section>}

      {view==='whitelisted-emails' && <section id="view-whitelisted-emails" className="view-panel">
        <div className="page-heading compact-heading"><div><span className="eyebrow">PEOPLE / SIGNUP ACCESS</span><h1>Whitelisted <em>emails.</em></h1><p className="heading-sub">Allow specific email addresses to sign up, including addresses outside your allowed domains.</p></div><a className="button button-quiet" href="/admin#people">← People</a></div>
        {csrf ? <WhitelistedEmailsPanel csrf={csrf} /> : <p className="chain-response-help" role="status">Loading whitelisted emails…</p>}
        <p className="chain-response-help"><a className="text-link" href={SIGNUP_DOMAINS_PATH}>Manage allowed signup domains ↗</a></p>
        <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>PEOPLE · WHITELISTED EMAILS</span></footer>
      </section>}

      <section id="view-people" className="view-panel" hidden={view !== 'people'}>
        <div className="page-heading compact-heading"><div><span className="eyebrow">THE PEOPLE BEHIND THE PROMPTS</span><h1>A lovely bunch <em>of creators.</em></h1><p className="heading-sub">The latest 1,000 profiles in the Humor Project community.</p></div><div className="people-total"><strong id="people-total">{users.length}</strong><span>CREATORS</span></div></div>
        <div className="people-summary"><div><span>ACTIVE CREATORS</span><strong id="people-active">—</strong><small>Active profiles in this workspace</small></div><div><span>NEW THIS WEEK</span><strong id="people-new">—</strong><small>People finding their way in</small></div><div><span>STUDIO MEMBERS</span><strong id="people-studio">—</strong><small>Profiles on the Studio plan</small></div><div><span>GENERATIONS</span><strong id="people-generations">—</strong><small>Works in the library</small></div></div>
        <div className="panel table-panel"><div className="table-heading"><div><h2>Community directory</h2><p>Profile records · read-only</p></div><div className="search-box table-search"><span>⌕</span><input id="people-search" value={peopleSearch} onChange={e=>setPeopleSearch(e.target.value)} type="search" placeholder="Search people…" aria-label="Search people" /></div></div>
          <div className="table-scroll"><table><thead><tr><th>CREATOR</th><th>PLAN</th><th>JOINED</th><th>GENERATIONS</th><th>COMMUNITY LOVE</th><th>STATUS</th><th>ACCESS</th></tr></thead><tbody id="people-rows">{filteredUsers.map((user,index)=>{const works=media.filter(m=>m.creatorId===user.id);return <tr key={user.id}><td><div className="person-cell"><span className={"person-avatar avatar-"+index%3}>{initials(user.name)}</span><span className="person-copy"><strong>{user.name}</strong><span>{user.email}</span></span></div></td><td><span className="plan-tag">{user.plan || "Free"}</span></td><td>{date(user.joinedAt)}</td><td>{works.length}</td><td>♡ {works.reduce((sum,m)=>sum+Number(m.likes),0)}</td><td><span className="table-status">{user.status || "Active"}</span></td><td><span className={"access-badge "+(user.role==='admin'?"":"user")}>{user.role==='admin'?"ADMIN":"USER"}</span></td></tr>})}</tbody></table></div>
        </div>
        <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>PROFILE DATA IS READ-ONLY</span></footer>
      </section>

      <section id="view-signals" className="view-panel" hidden={view !== 'signals'}>
        <div className="page-heading compact-heading"><div><span className="eyebrow">THE COMMUNITY'S CREATIVE COMPASS</span><h1>Little signals, <em>big feelings.</em></h1><p className="heading-sub">Likes, dislikes, and ratings — the honest feedback that makes the work better.</p></div></div>
        <div className="signal-summary"><article className="signal-card signal-love"><div className="signal-icon">♡</div><span>LOVE OUT IN THE WORLD</span><strong id="total-likes">{analytics.likes ?? '—'}</strong><small>Likes across all generations</small><div className="signal-strokes"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div></article><article className="signal-card"><div className="signal-icon">↘</div><span>GENTLE REDIRECTIONS</span><strong id="total-dislikes">{analytics.dislikes ?? '—'}</strong><small id="dislike-share">{Math.round(Number(analytics.dislikes || 0)/Math.max(1,Number(analytics.likes || 0)+Number(analytics.dislikes || 0))*100)}% of reactions</small><div className="signal-quiet">Every dislike is a chance to learn.</div></article><article className="signal-card"><div className="signal-icon">✳</div><span>THE COMMUNITY'S RATING</span><strong id="signal-rating">{analytics.averageRating ?? '—'}</strong><small id="signal-rating-count">{analytics.ratingsCount ?? '—'}</small><div className="rating-stars">★★★★★</div></article></div>
        <div className="panel table-panel ratings-table-panel"><div className="table-heading"><div><span className="eyebrow">STRAIGHT FROM THE HEART</span><h2>Recent community signals</h2><p>Feedback records · read-only</p></div><div className="search-box table-search"><span>⌕</span><input id="ratings-search" value={ratingsSearch} onChange={e=>setRatingsSearch(e.target.value)} type="search" placeholder="Find a signal…" aria-label="Search signals" /></div></div>
          <div className="table-scroll"><table><thead><tr><th>CREATOR</th><th>ON THIS CAPTION</th><th>SIGNAL</th><th>SCORE</th><th>WHEN</th></tr></thead><tbody id="rating-rows">{filteredRatings.map(r=><tr key={r.id}><td><div className="person-cell"><span className="person-avatar">{initials(r.user)}</span><span className="person-copy"><strong>{r.user}</strong><span>Community member</span></span></div></td><td>{r.media}</td><td><span className={"rating-signal "+(r.value===1?"like":"dislike")}>{r.value===1?"Like":"Dislike"}</span></td><td>{r.score ?? "—"}</td><td>{date(r.createdAt)}</td></tr>)}</tbody></table></div>
        </div>
        <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>LATEST 500 COMMUNITY SIGNALS · READ-ONLY</span></footer>
      </section>

      <section id="view-operations" className="view-panel" hidden={view !== 'operations'}>
        <div className="page-heading compact-heading"><div><span className="eyebrow">APPLICATION HEALTH</span><h1>Operations <em>at a glance.</em></h1><p className="heading-sub">Authenticated app activity and AI generation performance. Request metadata is retained for up to 30 days; request bodies and user identifiers are never stored.</p></div><label className="operations-window">Time window<select value={operationsWindow} onChange={event=>{setOperationsWindow(event.target.value);refreshOperations(event.target.value);}}><option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option></select></label></div>
        {operationsError ? <div className="panel operations-notice" role="status"><strong>Metrics unavailable.</strong><p>{operationsError} Apply the operations telemetry SQL migration and deploy the Humor Project instrumentation.</p></div> : <>
          <div className="signal-summary operations-summary">
            <article className="signal-card"><span>REQUESTS</span><strong>{operations?.totals?.requests ?? '—'}</strong><small>Tracked authenticated requests</small></article>
            <article className="signal-card"><span>ERROR RATE</span><strong>{operations?.totals?.errorRate ?? '—'}<small>%</small></strong><small>{operations?.totals?.failures ?? '—'} failed requests</small></article>
            <article className="signal-card"><span>LATENCY P50 / P95 / P99</span><strong className="latency-summary">{operations ? `${Math.round(operations.totals.p50Ms)} / ${Math.round(operations.totals.p95Ms)} / ${Math.round(operations.totals.p99Ms)} ms` : '—'}</strong><small>Across tracked routes</small></article>
          </div>
          <div className="operations-grid">
            <article className="panel table-panel operations-panel"><div className="table-heading"><div><span className="eyebrow">TRAFFIC AND LATENCY</span><h2>Requests by route</h2></div></div><div className="table-scroll"><table><thead><tr><th>ROUTE</th><th>METHOD</th><th>REQUESTS</th><th>ERROR RATE</th><th>P50</th><th>P95</th><th>P99</th></tr></thead><tbody>{(operations?.routes || []).map((route:Row)=><tr key={`${route.route}-${route.method}`}><td>{route.route}</td><td>{route.method}</td><td>{route.requests}</td><td>{route.error_rate}%</td><td>{Math.round(route.p50_ms)} ms</td><td>{Math.round(route.p95_ms)} ms</td><td>{Math.round(route.p99_ms)} ms</td></tr>)}</tbody></table>{!operations?.routes?.length&&<p className="operations-empty">No request telemetry in this window yet.</p>}</div></article>
            <article className="panel table-panel operations-panel"><div className="table-heading"><div><span className="eyebrow">MODEL PERFORMANCE</span><h2>AI caption generation</h2></div></div><div className="table-scroll"><table><thead><tr><th>MODEL</th><th>REQUESTS</th><th>SUCCESS</th><th>FAILURE</th><th>P50</th><th>P95</th><th>P99</th></tr></thead><tbody>{(operations?.generations || []).map((generation:Row)=><tr key={generation.model || 'not recorded'}><td>{generation.model || 'Unknown'}</td><td>{generation.requests}</td><td>{generation.successes}</td><td>{generation.failures} ({generation.failure_rate}%)</td><td>{Math.round(generation.p50_ms)} ms</td><td>{Math.round(generation.p95_ms)} ms</td><td>{Math.round(generation.p99_ms)} ms</td></tr>)}</tbody></table>{!operations?.generations?.length&&<p className="operations-empty">No generation telemetry in this window yet.</p>}</div></article>
            <article className="panel table-panel operations-panel"><div className="table-heading"><div><span className="eyebrow">FAILURE BREAKDOWN</span><h2>Common errors</h2></div></div><div className="table-scroll"><table><thead><tr><th>CATEGORY</th><th>PROVIDER STATUS</th><th>OCCURRENCES</th></tr></thead><tbody>{(operations?.errors || []).map((error:Row,index:number)=><tr key={`${error.category}-${error.provider_status}-${index}`}><td>{error.category}</td><td>{error.provider_status ?? '—'}</td><td>{error.occurrences}</td></tr>)}</tbody></table>{!operations?.errors?.length&&<p className="operations-empty">No failures recorded in this window.</p>}</div></article>
          </div>
          <article className="panel table-panel operations-panel chain-failures-panel">
            <div className="table-heading"><div><span className="eyebrow">PROMPT CHAIN DIAGNOSTICS</span><h2>Where caption generation failed</h2><p>Grouped by the link and failure phase recorded for each request. Historical requests have no link details.</p></div></div>
            <div className="table-scroll"><table><thead><tr><th>FAILED AT</th><th>MODEL</th><th>PROVIDER HTTP</th><th>FAILURES</th></tr></thead><tbody>
              {(operations?.chainFailures || []).map((failure:Row,index:number)=><tr key={index}><td><FailureLocation context={failure.context}/></td><td><code>{failure.model || 'Not recorded'}</code>{failure.context?.provider&&<span className="diagnostic-sub">{failure.context.provider}</span>}</td><td>{failure.providerStatus ?? '—'}</td><td>{failure.failures}</td></tr>)}
            </tbody></table>{!operations?.chainFailures?.length&&<p className="operations-empty">No caption-generation failures in this window.</p>}</div>
          </article>
          <article className="panel table-panel operations-panel request-log-panel">
            <div className="table-heading"><div><span className="eyebrow">REQUEST HISTORY</span><h2>Tracked requests</h2><p>Existing instrumented operations only. No request payloads or user identifiers.</p></div></div>
            <div className="operations-request-controls">
              <label>HTTP status<select value={requestFilters.statusClass} onChange={event=>updateRequestFilter('statusClass',event.target.value)}><option value="all">All statuses</option><option value="2xx">2xx</option><option value="3xx">3xx</option><option value="4xx">4xx</option><option value="5xx">5xx</option><option value="unknown">Unknown / historical</option></select></label>
              <label>Request method<select value={requestFilters.method} onChange={event=>updateRequestFilter('method',event.target.value)}><option value="all">All methods</option><option value="SERVER_ACTION">Server action</option><option value="GET">GET</option><option value="POST">POST</option><option value="PUT">PUT</option><option value="PATCH">PATCH</option><option value="DELETE">DELETE</option></select></label>
              <label>Operation<select value={requestFilters.route} onChange={event=>updateRequestFilter('route',event.target.value)}><option value="all">All operations</option><option value="caption.generate">caption.generate</option><option value="caption.publish">caption.publish</option><option value="vote.submit">vote.submit</option><option value="comments.list">comments.list</option><option value="comments.create">comments.create</option><option value="comments.like">comments.like</option></select></label>
              <label>Sort by<select value={`${requestFilters.sortBy}:${requestFilters.sortDirection}`} onChange={event=>updateRequestSort(event.target.value)}><option value="created_at:desc">Newest first</option><option value="created_at:asc">Oldest first</option><option value="http_status:asc">HTTP status: low to high</option><option value="http_status:desc">HTTP status: high to low</option><option value="method:asc">Method: A–Z</option><option value="method:desc">Method: Z–A</option><option value="route:asc">Operation: A–Z</option><option value="route:desc">Operation: Z–A</option></select></label>
            </div>
            <div className="request-list-meta" role="status">{requestsLoading?'Loading requests…':requestsError?'Request list unavailable.':`Showing ${requestTotal?requestOffset+1:0}–${Math.min(requestOffset+operationRequests.length,requestTotal)} of ${requestTotal} requests`}</div>
            {requestsError&&<p className="operations-empty" role="alert">{requestsError}</p>}
            <div className="table-scroll"><table className="request-history-table"><thead><tr><th>TIME</th><th>HTTP STATUS</th><th>OPERATION RESULT</th><th>METHOD</th><th>OPERATION</th><th>FAILED AT</th><th>MODEL</th><th>TOTAL DURATION</th><th>ERROR / PROVIDER</th></tr></thead><tbody>
              {operationRequests.map((request:Row)=><tr key={request.id}><td>{request.createdAt?new Date(request.createdAt).toLocaleString('en',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'—'}</td><td><span className={`request-status ${request.httpStatus?`status-${Math.floor(Number(request.httpStatus)/100)}xx`:'status-unknown'}`}>{request.httpStatus?`${request.httpStatus} (${Math.floor(Number(request.httpStatus)/100)}xx)`:'Unknown'}</span></td><td><span className={`request-outcome ${request.success?'outcome-success':'outcome-failure'}`}>{request.success?'Succeeded':'Failed'}</span></td><td>{request.method}</td><td><code>{request.route}</code></td><td>{!request.success&&request.route==='caption.generate'?<FailureLocation context={request.chainContext}/>: '—'}</td><td><code>{request.model || '—'}</code>{request.chainContext?.provider&&<span className="diagnostic-sub">{request.chainContext.provider}</span>}</td><td>{request.durationMs==null?'—':`${Math.round(Number(request.durationMs))} ms`}</td><td>{request.errorCategory || '—'}{request.providerStatus&&<span className="diagnostic-sub">Provider HTTP {request.providerStatus}</span>}</td></tr>)}
              {!requestsLoading&&!requestsError&&operationRequests.length===0&&<tr><td colSpan={9} className="request-history-empty">No tracked requests match these filters.</td></tr>}
            </tbody></table></div>
            <div className="request-pagination"><span>{requestTotal} matching requests</span><div><button type="button" className="button button-secondary" disabled={requestsLoading||requestOffset===0} onClick={()=>void refreshOperationRequests(operationsWindow,Math.max(0,requestOffset-operationsRequestPageSize))}>Previous</button><button type="button" className="button button-secondary" disabled={requestsLoading||requestOffset+operationRequests.length>=requestTotal} onClick={()=>void refreshOperationRequests(operationsWindow,requestOffset+operationsRequestPageSize)}>Next</button></div></div>
          </article>
          <p className="operations-footnote">Metrics include only authenticated operations instrumented in the Humor Project. The HTTP status is the actual server-action transport response; business success or failure is shown separately, so a failed operation may still have HTTP 200. Older events may have unknown HTTP status or failure location because those details were not recorded. Link names, positions, model/provider and failure phases are snapshots; later prompt edits do not change them. No request bodies, prompts, captions, images, auth tokens, or user identifiers are collected.</p>
        </>}
        <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>OPERATIONS · METRICS + REQUEST HISTORY</span></footer>
      </section>
    </main>

    <dialog ref={promptStudioNotice} id="prompt-studio-notice" className="model-dialog" aria-labelledby="prompt-studio-notice-title" aria-describedby="prompt-studio-notice-description">
      <span className="eyebrow">PROMPT STUDIO</span>
      <h2 id="prompt-studio-notice-title">Open in a new tab?</h2>
      <p id="prompt-studio-notice-description" className="modal-description">Prompt Studio will open in a new tab. The Admin Panel will stay open here.</p>
      <div className="form-actions">
        <button type="button" className="button button-quiet" autoFocus onClick={()=>promptStudioNotice.current?.close()}>Cancel</button>
        <a className="button button-dark" href={PROMPT_STUDIO_URL} target="_blank" rel="noopener noreferrer" onClick={()=>promptStudioNotice.current?.close()}>Open Prompt Studio ↗</a>
      </div>
    </dialog>

    <div className="modal-backdrop" id="media-modal-backdrop" hidden={!editing}>
      <section className="media-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <button className="icon-button modal-close" id="modal-close" onClick={()=>setEditing(null)} aria-label="Close dialog">×</button>
        <span className="eyebrow" id="modal-eyebrow">{editing?.id ? "CAPTION LIBRARY" : "AI CAPTION STUDIO"}</span><h2 id="modal-title">{editing?.id ? "Edit caption" : "A new caption."}</h2><p className="modal-description">{editing?.id ? "Edit this caption, its context, and creator." : "Choose a photo and let Gemini draft captions grounded in the image."}</p>
        {editing && !editing.id ? <CreateCaptionForm
          csrf={csrf}
          users={users.map(user=>({id:user.id,name:user.name}))}
          onCancel={()=>setEditing(null)}
          onSaved={async()=>{setEditing(null);setMessage('Caption published.');try{await refresh();}catch{setMessage('Caption published, but the dashboard could not refresh. Reload to see it.');}}}
        /> : <form id="media-form" key={editing?.id || "new"} onSubmit={save}>
          <label>Caption<input name="title" defaultValue={editing?.title || ""} required maxLength={280} placeholder="Write a caption" /></label>
          <label>Creator<select name="creatorId" defaultValue={editing?.creatorId || ""} required id="creator-select"><option value="">Choose a creator</option>{users.map(u=><option value={u.id} key={u.id}>{u.name}</option>)}</select></label>
          <label>Situation<textarea name="prompt" defaultValue={editing?.prompt || ""} required minLength={1} maxLength={500} rows={3} placeholder="What is happening in this caption?"></textarea></label>
          <div className="form-row"><label>Humor style<select name="type" defaultValue={editing?.type || "dry"}><option value="dry">Dry</option><option value="absurd">Absurd</option><option value="wholesome">Wholesome</option></select></label><label>Model<input name="model" defaultValue={editing?.model || "Admin dashboard"} required maxLength={100} /></label></div>
          <div className="form-actions"><button type="button" className="button button-quiet" id="modal-cancel" onClick={()=>setEditing(null)}>Cancel</button><button type="submit" className="button button-dark" id="modal-submit" disabled={saving}>{saving ? "Saving…" : editing?.id ? "Save changes" : "Add caption ↗"}</button></div>
          <p className="form-error" id="form-error" role="alert" hidden={!formError}>{formError}</p>
        </form>}
      </section>
    </div>
    {keywordEditing && <GenerationKeywordsEditor
      generation={{ id: String(keywordEditing.id), title: String(keywordEditing.title || 'Untitled meme') }}
      csrf={csrf}
      onClose={()=>setKeywordEditing(null)}
      onSaved={()=>{setKeywordEditing(null);setMessage('Keywords saved for this meme.');}}
    />}
    <div className={"toast"+(message?" visible":"")} id="toast" role="status" aria-live="polite">{message}</div>
    </div>;}
