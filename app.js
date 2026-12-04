import {mountCharts} from './admin-charts.js';
import {ATW_COLUMNS, atwRows, atwMillTotals, withdrawalSummaryForAtw} from './atw-registry.js';
import {mountInventory} from './inventory-charts.js';
import {createScopedBackup,prepareScopedRestore} from './backup-scope.js';
import {COMPANIES,companyName,companyInventory,saveCompany,registryRows} from './companies.js';
import {isSimpleAuditEvent} from './audit-policy.js';
import {pageFromUrl,pageUrl} from './navigation.js';
import {unitWeight,convertQuantity} from './units.js';
import sunIcon from '@phosphor-icons/core/assets/regular/sun.svg?raw';
import moonIcon from '@phosphor-icons/core/assets/regular/moon.svg?raw';

import {createActivityTracker} from './activity.js';
import {deviceInfo,openAdmin} from './admin.js';
import { changeSummary, threshold } from './features.js';
import { createClient } from '@supabase/supabase-js';
(async function(){
'use strict';
/* ---------- helpers ---------- */
const $ = (s,r=document)=>r.querySelector(s);
const esc = s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nf = n=>(+n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6});
const pad = n=>String(n).padStart(2,'0');
const today = ()=>{const d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());};
const M3=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fd = s=>{ if(!s||!/^\d{4}-\d{2}-\d{2}$/.test(s)) return esc(s||''); const p=s.split('-'); return (+p[2])+' '+M3[p[1]-1]+' '+p[0]; };
const uid = ()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
const DEFAULT_TYPES=[];

/* ---------- storage ---------- */
const publicToken=new URLSearchParams(window.location.hash.slice(1)).get('view');
const slugPath=(window.location.pathname||'/').startsWith('/view/');
const publicSlug=slugPath?(window.location.pathname.split('/')[2]||''):'';
const validSlug=value=>value.length>=3&&value.length<=64&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const readOnly=!!publicToken||slugPath;
let shareSettings=null, shareError='', accountId=null;
let isSuperadmin=false,adminCleanup=null,inventoryCleanup=null,inventoryDays=30,spreadsheetView=null;
let backupsCleanup=null;
let authMode='signin', authBusy=false;
const KEY='sugar-inventory.v1';
const blank = ()=>({unit:'bags (LKg)',receipts:[],issues:[],clients:[],atws:[],seq:0,clientProfiles:{},activity:[],lowStockPercent:20});
let CO='oil', cloudDocument=blank(),transferScope='company';
let S=blank(), committed=structuredClone(S), revision=0, saving=false, ready=false;
const url=import.meta.env.VITE_SUPABASE_URL;
const key=import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const db=url&&key?createClient(url,key):null;
let activityPage='signin';
const activity=createActivityTracker({
 send:async(events,context)=>{
  const headers={'Content-Type':'application/json'};
  if(!context.guest){
   let token=context.token;
   if(context.owner){const {data}=await db.auth.getSession();if(data.session?.user?.id===context.owner)token=data.session.access_token;}
   if(!token)throw new Error('Activity session unavailable');
   headers.Authorization='Bearer '+token;
  }
  const response=await fetch('/api/activity',{method:'POST',keepalive:true,headers,body:JSON.stringify({events,share_slug:context.slug||null,share_token:context.shareToken||null})});
  if(!response.ok)throw new Error('Activity sync failed');
 }
});
const track=(event,details={})=>{if(isSimpleAuditEvent(event,details))activity.track(event,{page:activityPage,...details});};
function trackPage(page){activityPage=page;track('page.view',{page,company:CO,path:window.location.pathname.slice(0,256),device:deviceInfo()});}
function startGuest(page,context={}){activity.start({guest:true,...context});trackPage(page);}

function lock(on){
 document.body.inert=on;
 const status=$('#cloudStatus');
 status.hidden=!on&&ready&&!readOnly;
 status.textContent=on?'Saving…':readOnly?'Public view · Read only':ready?'':'Sign in to continue';
}
function effectiveDark(){return document.documentElement.dataset.theme==='dark'||(document.documentElement.dataset.theme!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);}
function syncThemeControl(){
 const dark=effectiveDark(),button=$('#themeToggle');
 button.innerHTML=dark?sunIcon:moonIcon;
 button.querySelector('svg').setAttribute('aria-hidden','true');
 button.setAttribute('aria-label',dark?'Switch to light mode':'Switch to dark mode');
 button.title=dark?'Switch to light mode':'Switch to dark mode';
 document.querySelector('meta[name="theme-color"]').content=getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
 const select=$('#appearance');if(select)select.value=document.documentElement.dataset.theme||'auto';
}
function applyTheme(theme){
 if(!['light','dark','auto'].includes(theme))return;
 document.documentElement.dataset.theme=theme;
 try{localStorage.setItem('sugar-theme',theme);}catch{}
 syncThemeControl();
}

function cacheAccount(){if(accountId&&!readOnly)try{sessionStorage.setItem('inventory-account-view:'+accountId,JSON.stringify({data:cloudDocument,revision}));}catch{}}
async function readCloud(){
  const {data,error}=await db.from('inventory').select('data,revision').eq('owner_id',accountId).single();
  if(error) throw error;
  cloudDocument=data.data; S=companyInventory(cloudDocument,CO,blank); revision=data.revision; committed=structuredClone(S);cacheAccount();
}
async function save(options={}){
  if(!ready||saving||readOnly) return false;
  saving=true; lock(true);
  const next=structuredClone(S);
  const summary=options.operation==='json_restore'?'Restored JSON backup ('+next.receipts.length+' SRO quantities, '+next.issues.length+' issuance lines)':changeSummary(committed,next);
  if(summary) next.activity=[{id:uid(),at:new Date().toISOString(),summary},...(committed.activity||[])].slice(0,200);
  const document=saveCompany(options.document||cloudDocument,CO,next);
  try {
    const {data,error}=await db.rpc(options.operation==='json_restore'?'restore_inventory_json':'save_inventory',{expected_revision:revision,new_data:document});
    if(error) throw error;
    if(data===null) {
      track('save.conflict',{revision});
      await readCloud(); if(!options.preserveView)render();options.onConflict?.();
      toast('Inventory changed on another device. Latest records loaded; please reapply your edit.');
      return false;
    }
    revision=data; cloudDocument=document; S=next; committed=structuredClone(next);cacheAccount(); return true;
  } catch(error){
    track('save.failed',{revision,code:String(error.code||'unknown').slice(0,80)});
    S=structuredClone(committed); if(!options.preserveView)render();
    toast('Save failed. Your change was not confirmed: '+error.message); return false;
  } finally { saving=false; lock(false); }
}
async function restoreAccountBackup(backupId){
 if(!ready||saving||readOnly)return false;
 const owner=accountId;
 saving=true;lock(true);
 try{
  const {data,error}=await db.rpc('restore_inventory_backup',{backup_id:backupId,expected_revision:revision});
  if(error)throw error;
  if(accountId!==owner)return false;
  await readCloud();
  render();
  if(data===null){
   track('save.conflict',{revision});
   toast('Inventory changed on another device. Latest records loaded; review them before restoring.');return false;
  }
  toast('Backup restored. Your previous inventory is saved in backup history.');return true;
 }catch(error){
  if(accountId===owner)toast('Restore could not be confirmed. Refresh your inventory before trying again.');
  return false;
 }finally{if(accountId===owner){saving=false;lock(false);}}
}
async function showAccount(session){
  await activity.stop();
  if(!session&&accountId)try{sessionStorage.removeItem('inventory-account-view:'+accountId);}catch{}
  isSuperadmin=false;
  document.body.classList.toggle('login-screen',!session);
  if(accountId!==(session?.user?.id||null)){transferScope='company';tab='dashboard';adminView=false;q='';rq='';clientQuery='';deliveryFilter={query:'',from:'',to:'',client:''};}
  accountId=session?.user?.id||null;
  CO='oil';try{const stored=localStorage.getItem('inventory-company:'+accountId);if(COMPANIES.some(c=>c.id===stored))CO=stored;}catch{}
  shareSettings=null;shareError='';revision=0;
  ready=false; closeSheet(true); S=blank();committed=structuredClone(S); render();
  $('#account').hidden=!!session; $('#nav').hidden=true;
  if(!session){startGuest(authMode==='signup'?'signup':'signin'); lock(false); $('#main').hidden=true; $('#accountMessage').textContent='Sign in with your inventory account.'; return; }
  try{const cached=JSON.parse(sessionStorage.getItem('inventory-account-view:'+accountId));if(cached?.data&&Array.isArray(cached.data.receipts)&&Array.isArray(cached.data.issues)){
    cloudDocument=cached.data;revision=cached.revision;S=companyInventory(cloudDocument,CO,blank);committed=structuredClone(S);ready=true;saving=true;
    restoreNavigation();if(adminView){adminView=false;tab='dashboard';}render();$('#main').hidden=false;$('#nav').hidden=false;$('#account').hidden=true;$('#main').inert=true;document.documentElement.classList.remove('session-pending');
  }}catch{}
  try { const {error:setupError}=await db.rpc('ensure_inventory');if(setupError)throw setupError; await readCloud();
    const {data:adminAllowed}=await db.rpc('is_inventory_admin');
    if(accountId!==session.user.id)return;
    isSuperadmin=adminAllowed===true;
    restoreNavigation();if(tab==='more')await loadSharing();
    activity.start({owner:session.user.id,token:session.access_token});
    trackPage(tab);
    void db.rpc('record_inventory_access',{device:deviceInfo()}).then(()=>{},()=>{});
    ready=true; $('#main').hidden=false; $('#account').hidden=true; $('#nav').hidden=false; render(); }
  catch(error){ready=false;try{sessionStorage.removeItem('inventory-account-view:'+accountId);}catch{}$('#nav').hidden=true; $('#account').hidden=false;$('#main').hidden=true; $('#accountMessage').textContent=(error.code==='PGRST116'||error.code==='42501')?'Your private inventory could not be opened. Select Refresh to retry. If this continues, ask the site owner to finish the account-inventories database upgrade.':'Could not load inventory. Select Refresh to retry. '+error.message; }
  saving=false;$('#main').inert=false;lock(false);
}

function companyControls(){
 return '<button type="button" class="company-trigger" data-act="company" aria-label="Switch company" aria-haspopup="dialog" aria-controls="companyDropdown" aria-expanded="false"><span>'+esc(companyName(CO).toUpperCase())+'</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>';
}
let companyMenuTrigger=null,companyMenuCleanup=null;
function closeCompanyMenu(restore=true){
 companyMenuCleanup?.();companyMenuCleanup=null;
 const menu=$('#companyDropdown'),trigger=companyMenuTrigger;
 if(menu){if(menu.matches(':popover-open'))menu.hidePopover();menu.remove();}
 document.querySelectorAll('[data-act="company"]').forEach(button=>button.setAttribute('aria-expanded','false'));
 companyMenuTrigger=null;if(restore&&trigger?.isConnected)trigger.focus({preventScroll:true});
}
function companySheet(trigger){
 if($('#companyDropdown')){closeCompanyMenu();return;}
 companyMenuTrigger=trigger;
 const menu=document.createElement('div');menu.id='companyDropdown';menu.className='company-dropdown';menu.setAttribute('popover','auto');menu.setAttribute('role','dialog');menu.setAttribute('aria-label','Switch company');
 menu.innerHTML='<div class="company-dropdown-head"><span>SELECT COMPANY</span><button type="button" class="x" data-close-company aria-label="Close">×</button></div><div class="company-choices">'+COMPANIES.map(company=>{
  const inventory=company.id===CO?S:companyInventory(cloudDocument,company.id,blank);
  return '<button type="button" class="company-choice" data-act="setCompany" data-company="'+company.id+'" aria-pressed="'+(company.id===CO)+'"><span class="company-choice-title">'+esc(company.name.toUpperCase())+'</span><span class="company-choice-count">'+inventory.receipts.length+' SRO '+(inventory.receipts.length===1?'quantity':'quantities')+' · '+inventory.issues.length+' withdrawal '+(inventory.issues.length===1?'line':'lines')+'</span>'+(company.id===CO?'<span class="company-choice-current">Current</span>':'')+'</button>';
 }).join('')+'</div>';
 document.body.append(menu);
 const position=()=>{const rect=trigger.getBoundingClientRect(),width=Math.min(340,innerWidth-24);menu.style.width=width+'px';menu.style.left=Math.max(12,Math.min(rect.left,innerWidth-width-12))+'px';menu.style.top=(rect.bottom+8)+'px';menu.style.maxHeight=Math.max(120,innerHeight-rect.bottom-20)+'px';};
 position();menu.showPopover();trigger.setAttribute('aria-expanded','true');
 menu.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
 menu.querySelector('[data-close-company]').onclick=()=>closeCompanyMenu();
 menu.addEventListener('keydown',event=>{
  if(event.key==='Escape'){event.preventDefault();closeCompanyMenu();return;}
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  event.preventDefault();const buttons=[...menu.querySelectorAll('.company-choice')],index=buttons.indexOf(document.activeElement);
  const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowUp'?-1:1)+buttons.length)%buttons.length;buttons[next].focus();
 });
 menu.addEventListener('toggle',event=>{if(event.newState==='closed'&&menu.isConnected)closeCompanyMenu(false);});
 menu.addEventListener('focusout',event=>{if(event.relatedTarget&&!menu.contains(event.relatedTarget)&&event.relatedTarget!==trigger)closeCompanyMenu(false);});
 const resize=()=>closeCompanyMenu(false),scroll=event=>{if(event.target instanceof Node&&menu.contains(event.target))return;const rect=trigger.getBoundingClientRect();if(rect.bottom<=0||rect.top>=innerHeight)closeCompanyMenu(false);else position();};
 window.addEventListener('resize',resize);document.addEventListener('scroll',scroll,true);companyMenuCleanup=()=>{window.removeEventListener('resize',resize);document.removeEventListener('scroll',scroll,true);};
}
async function setCompany(id){
 const fromCompanyMenu=!!$('#companyDropdown');
 if(saving||exportingXlsx||!COMPANIES.some(c=>c.id===id))return;
 if(id===CO){closeCompanyMenu();return;}
 if(spreadsheetView&&!await spreadsheetView.canLeave())return;
 atwQuery='';atwFilter='all';
 CO=id;S=companyInventory(cloudDocument,CO,blank);committed=structuredClone(S);
 if(readOnly){const next=new URL(location.href);next.searchParams.set('company',CO);history.replaceState(history.state,'',next.pathname+next.search+next.hash);}else try{localStorage.setItem('inventory-company:'+accountId,CO);}catch{}
 filter='all';q='';rq='';rcrop='all';rtype='all';stockType=null;clientQuery='';
 deliveryFilter={query:'',from:'',to:'',client:''};closeSheet();render();if(fromCompanyMenu)queueMicrotask(()=>[...document.querySelectorAll('[data-act="company"]')].find(button=>button.getClientRects().length)?.focus({preventScroll:true}));toast('Switched to '+companyName(CO));
}


/* ---------- calculations ---------- */
function compute(){
  const by=Object.create(null);
  S.receipts.forEach(r=>{
    const o=by[r.sro]||(by[r.sro]={sro:r.sro,date:r.date,type:r.type,mill:r.mill,crop:r.crop||'',received:0,issued:0,lines:[],rids:[]});
    o.received+=+r.qty||0; o.rids.push(r.id);
  });
  const sorted=[...S.issues].sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:a.seq-b.seq);
  const orphans=[], run=Object.create(null);
  sorted.forEach(i=>{ const o=by[i.sro]; if(o){ o.issued+=+i.qty||0; o.lines.push(i);} else orphans.push(i); });
  const list=Object.values(by);
  list.forEach(o=>{ let r=o.received; o.lines.forEach(l=>{ r-=+l.qty||0; run[l.id]=r; }); o.balance=o.received-o.issued; });
  return {by,list,orphans,run,sorted};
}
function status(o){
  if(o.balance<0) return {k:'over',t:'Over-issued'};
  if(o.balance===0) return {k:'empty',t:'Fully issued'};
  if(o.received>0 && o.balance/o.received<=threshold(S)/100) return {k:'low',t:'Low'};
  return {k:'ok',t:'In stock'};
}
function stockGauge(pct,kind=''){
  const percent=pct.toLocaleString('en-US',{maximumFractionDigits:1});
  return '<div class="stock-level"><div class="stock-level-label"><span>Stock remaining</span><strong>'+percent+'%</strong></div><div class="gauge '+kind+'" role="meter" aria-label="Stock remaining" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+pct+'" aria-valuetext="'+percent+'% remaining"><i style="width:'+pct+'%"></i></div></div>';
}
function gauge(o){
  const pct=o.received>0?Math.max(0,Math.min(100,o.balance/o.received*100)):0;
  const s=status(o);return stockGauge(pct,s.k==='low'?'low':s.k==='over'?'over':'');
}
function clientStats(){
  const m=Object.create(null);
  S.issues.forEach(i=>{ const n=(i.client||'').trim()||'(no client)';
    const c=m[n]||(m[n]={name:n,total:0,lines:0,atw:new Set(),bySro:Object.create(null),items:[],last:''});
    c.total+=+i.qty||0; c.lines++; if(i.atw) c.atw.add(i.atw); c.bySro[i.sro]=(c.bySro[i.sro]||0)+(+i.qty||0); c.items.push(i);
    if(i.date>c.last) c.last=i.date; });
  return Object.values(m).sort((a,b)=>b.total-a.total);
}
function typeStats(c){
  const m=Object.create(null); const T=n=>m[n]||(m[n]={name:n,received:0,issued:0});
  c.list.forEach(o=>{ T(o.type||'(no type)').received+=o.received; });
  S.issues.forEach(i=>{ const o=c.by[i.sro]; T(i.type||(o&&o.type)||'(no type)').issued+=+i.qty||0; });
  return Object.values(m).sort((a,b)=>b.received-a.received);
}
const knownClients=()=>[...new Set([...S.clients,...S.issues.map(i=>(i.client||'').trim())].filter(Boolean))].sort();
const knownTypes=()=>[...new Set([...DEFAULT_TYPES,...S.receipts.map(r=>r.type),...S.issues.map(i=>i.type)].filter(Boolean))];
const cropOf=d=>{ const y=+String(d||today()).slice(0,4), m=+String(d||today()).slice(5,7); const a=m>=9?y:y-1; return a+'-'+(a+1); };
const knownCrops=()=>[...new Set([cropOf(today()),...S.receipts.map(r=>r.crop)].filter(Boolean))].sort().reverse();
const knownMills=()=>[...new Set(S.receipts.map(r=>r.mill).filter(Boolean))].sort();

/* ---------- ui state ---------- */
let tab='dashboard', adminView=false, filter='all', q='',stockType=null;
let navigationIndex=Number(history.state?.inventoryNavigationIndex)||0,undoNavigation=false;
function rememberNavigation(replace=false){
 const next=pageUrl(new URL(location.href),adminView?'superadmin':tab,{readOnly});
 const method=replace||next===location.pathname+location.search+location.hash?'replaceState':'pushState';
 if(method==='pushState')navigationIndex++;
 history[method]({...history.state,inventoryNavigationIndex:navigationIndex},'',next);
}
function restoreNavigation(){
 const page=pageFromUrl(new URL(location.href),{readOnly,isSuperadmin});
 adminView=page==='superadmin';tab=adminView?'more':page;
 rememberNavigation(true);
}
window.addEventListener('popstate',async()=>{
 if(undoNavigation){undoNavigation=false;return;}
 const nextIndex=Number(history.state?.inventoryNavigationIndex)||0;
 if(!ready){navigationIndex=nextIndex;return;}
 if(spreadsheetView&&!await spreadsheetView.canLeave()){
  undoNavigation=true;history.go(navigationIndex-nextIndex);return;
 }
 navigationIndex=nextIndex;restoreNavigation();if(tab==='more'&&!readOnly)await loadSharing();
 closeSheet();render();trackPage(adminView?'superadmin':tab);window.scrollTo(0,0);
});
const TITLES={dashboard:'Dashboard',stock:'Stock',receive:'SRO Registry',atw:'ATW Registry',issue:'Withdrawal',clients:'Clients',more:'More'};
const ICON={
 spreadsheet:'<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/></svg>',
 dashboard:'<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>',
 reports:'<svg viewBox="0 0 24 24"><path d="M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 16h8"/></svg>',
 stock:'<svg viewBox="0 0 24 24"><rect x="4" y="12" width="4" height="8"/><rect x="10" y="7" width="4" height="13"/><rect x="16" y="4" width="4" height="16"/></svg>',
 receive:'<svg viewBox="0 0 24 24"><path d="M12 3v11"/><path d="M8 10l4 4 4-4"/><path d="M4 15v4h16v-4"/></svg>',
 atw:'<svg viewBox="0 0 24 24"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9zM8.5 12h7M8.5 16h5"/></svg>',
 issue:'<svg viewBox="0 0 24 24"><path d="M12 15V4"/><path d="M8 8l4-4 4 4"/><path d="M4 15v4h16v-4"/></svg>',
 clients:'<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6"/><path d="M16 5.5a3 3 0 010 5.5"/><path d="M18 14.5c2 .7 3 2.7 3 5.5"/></svg>',
 more:'<svg viewBox="0 0 24 24"><path d="M4 7h10"/><path d="M18 7h2"/><circle cx="16" cy="7" r="2"/><path d="M4 17h2"/><path d="M10 17h10"/><circle cx="8" cy="17" r="2"/></svg>'
};
function renderNav(){
  $('#nav').innerHTML='<div class="nav-brand"><img class="wilmar-logo" src="/wilmar-white.png" width="168" height="54" alt="Wilmar">'+companyControls()+'<span class="product-name">Sugar Inventory Monitoring</span><small>'+ (readOnly?'Shared inventory':'Inventory workspace')+'</small></div>'+Object.keys(TITLES).filter(k=>!readOnly||['dashboard','stock','issue','clients'].includes(k)).map(k=>'<button class="'+(!readOnly&&['receive','atw','clients','more'].includes(k)?'nav-overflow':'')+'" data-act="tab" data-tab="'+k+'"'+(k===tab?' aria-current="page"':'')+'>'+ICON[k]+'<span>'+TITLES[k]+'</span></button>').join('')+(readOnly?'<button data-act="xlsx"'+(exportingXlsx?' disabled':'')+'>'+ICON.receive+'<span>'+(exportingXlsx?'Preparing Excel…':'Save as Excel Dashboard')+'</span></button>':'')+(!readOnly?'<button class="nav-menu" data-act="navMenu" aria-haspopup="dialog"'+(['receive','atw','clients','more'].includes(tab)?' aria-current="page"':'')+'><svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg><span>Menu</span></button>':'');
}
function syncPageTitle(){
 const page=ready?(adminView&&isSuperadmin&&!readOnly?'Superadmin':TITLES[tab]):readOnly?'Shared inventory':authMode==='signup'?'Create account':'Sign in';
 document.title=page+' - Sugar Inventory';
}
function render(){
  closeCompanyMenu(false);
  COMPANY=companyName(CO).toUpperCase(); APPNAME=COMPANY+' Sugar Inventory Monitoring';
  document.documentElement.dataset.company=CO;
  syncThemeControl();
  syncPageTitle();
  backupsCleanup?.();backupsCleanup=null;
  spreadsheetView?.destroy();spreadsheetView=null;
  adminCleanup?.();adminCleanup=null;
  inventoryCleanup?.();inventoryCleanup=null;
  $('#main').onclick=null;$('#main').onchange=null;
  document.body.classList.toggle('workspace',ready);
  const nextView=adminView&&ready&&isSuperadmin&&!readOnly?'superadmin':tab;
  const main=$('#main');
  if((main.dataset.view!==nextView||main.dataset.company!==CO)&&!matchMedia('(prefers-reduced-motion: reduce)').matches&&typeof main.animate==='function'){
    main.getAnimations().forEach(animation=>animation.cancel());
    main.animate([{opacity:.8,transform:'translateY(6px)'},{opacity:1,transform:'translateY(0)'}],{duration:220,easing:'cubic-bezier(.16,1,.3,1)'});
  }
  main.dataset.view=nextView;main.dataset.company=CO;
  $('#title').textContent=TITLES[tab]; $('#unitLbl').textContent='Unit: '+S.unit;
  renderNav();
  if(adminView&&ready&&isSuperadmin&&!readOnly){$('#main').dataset.view='superadmin';$('#title').textContent='Superadmin';adminCleanup=openAdmin(db,$('#main'));return;}
  $('#main').innerHTML=({dashboard:vDashboard,stock:vStock,receive:vReceive,atw:vAtw,issue:vIssue,clients:vClients,more:vMore})[tab]();
  if(ready)$('#main').insertAdjacentHTML('afterbegin','<div class="company-mobile">'+companyControls()+'</div>');
  if(tab==='more'&&isSuperadmin&&!readOnly)$('#main').insertAdjacentHTML('beforeend','<section class="setting" id="superadminEntry"><h2>Superadmin</h2><p>Private administration for your account: company inventories, accounts, traffic, authentication, sessions and activity.</p><button type="button" class="btn primary" data-act="superadmin">Open superadmin</button></section>');
  if(tab==='dashboard'){
    const cleanCharts=mountInventory($('#inventoryCharts'),S);
    const mills=readOnly?[]:atwMillTotals(atwRows(S));
    const cleanAtw=mills.length?mountCharts($('#atwMillChart'),[{
      key:'atw-mill',title:'ATW quantity by source mill',note:'Quantities in '+S.unit,
      type:'bar',wide:true,allCategories:true,labels:mills.map(mill=>mill.name),
      datasets:[{label:'Shipped',data:mills.map(mill=>mill.shipped)},{label:'Not shipped',data:mills.map(mill=>mill.pending)}],
      shippingStatus:true,emptyLabel:'ATW quantities'
    }]):null;
    inventoryCleanup=()=>{cleanCharts();cleanAtw?.();};
  }
  if(tab==='stock') updateList();
  if(tab==='receive') updateRList();
  if(readOnly){
    document.body.classList.add('public-view');
    restrictPublicControls();
  }
}

/* ---------- views ---------- */
function vStock(){
  const c=compute();
  if(!c.list.length && !c.orphans.length){
    if(readOnly)return '<div class="empty"><b>No stock yet</b>The owner has not added stock to this inventory.</div>';
    return '<div class="empty"><b>No stock yet</b>Add your first SRO quantity, or load sample data to see how the app works.'+
      '<div class="btns"><button class="btn primary" data-act="newReceipt">Add SRO quantity</button><button class="btn" data-act="sample">Load sample data</button></div></div>';
  }
  const over=c.list.filter(o=>o.balance<0).length;
  let h='';
  const msgs=[];
  if(over) msgs.push(over+' SRO'+(over>1?'s are':' is')+' over-issued');
  if(c.orphans.length) msgs.push(c.orphans.length+' issuance line'+(c.orphans.length>1?'s refer':' refers')+' to an SRO that is not in SRO Quantity');
  if(msgs.length) h+='<div class="alert" style="margin-top:0">'+esc(msgs.join('. '))+'. Check the Issuance tab.</div>';
  const ts=typeStats(c);
  h+='<div class="sec" style="margin-top:'+(msgs.length?'18px':'0')+'"><h2>Total per type of sugar</h2></div><div class="type-grid">'+ts.map(t=>{
    const b=t.received-t.issued, p=t.received>0?Math.max(0,Math.min(100,b/t.received*100)):0;
    return '<div class="typeCard"><div class="row"><span class="tname">'+esc(t.name)+'</span><span class="tbal"><b class="num">'+nf(b)+'</b><span>balance</span></span></div>'+
      stockGauge(p)+
      '<div class="nums"><div><span>Received</span><b>'+nf(t.received)+'</b></div><div><span>Issued</span><b>'+nf(t.issued)+'</b></div><div><span>Left</span><b>'+Math.round(p)+'%</b></div></div></div>';
  }).join('')+'</div>';
  h+='<div class="sec"><h2>Running balance per SRO, by sugar type</h2><span class="hint">'+c.list.length+' total</span></div>'+
    '<div class="search"><input id="q" aria-label="Search stock by SRO, type or mill" type="search" placeholder="Search SRO, type, mill" value="'+esc(q)+'" autocomplete="off"></div>'+
    '<div class="chips" id="chips"></div><div id="sroList" tabindex="0"></div>';
  return h;
}
function updateList(){
  const box=$('#sroList'); if(!box) return;
  const c=compute();
  const types=typeStats(c).map(t=>t.name);
  if(stockType!==null&&!types.includes(stockType))stockType=null;
  const F=[['all','All'],['ok','In stock'],['low','Low'],['empty','Fully issued'],['over','Over-issued']];
  $('#chips').innerHTML=F.map(f=>'<button class="chip-b" data-act="filter" data-f="'+f[0]+'" aria-pressed="'+(filter===f[0])+'">'+f[1]+'</button>').join('');
  const needle=q.trim().toLowerCase();
  const rows=c.list.filter(o=>(stockType===null||(o.type||'(no type)')===stockType)&&(filter==='all'||status(o).k===filter)&&(!needle||(o.sro+' '+o.type+' '+o.mill).toLowerCase().includes(needle)))
    .sort((a,b)=>a.date<b.date?1:a.date>b.date?-1:a.sro<b.sro?1:-1);
  const card=o=>{
    const s=status(o), p=o.received>0?Math.max(0,Math.round(o.balance/o.received*100)):0;
    return '<button class="card" data-act="sro" data-id="'+esc(o.sro)+'"><div class="row"><span class="sro-no">'+esc(o.sro)+'</span><span class="chip '+s.k+'">'+s.t+'</span></div>'+
      '<div class="sub">'+esc(o.mill||'No mill')+' · '+fd(o.date)+'</div>'+gauge(o)+'<div class="pct">'+p+'% left</div>'+
      '<div class="nums"><div><span>Received</span><b>'+nf(o.received)+'</b></div><div><span>Issued</span><b>'+nf(o.issued)+'</b></div><div class="bal"><span>Balance</span><b>'+nf(o.balance)+'</b></div></div></button>';
  };
  if(!rows.length){ box.innerHTML='<div class="empty">No SRO matches.</div>'; return; }
  const groups=Object.create(null); rows.forEach(o=>{ const k=o.type||'(no type)'; (groups[k]||(groups[k]=[])).push(o); });
  const order=typeStats(c).map(t=>t.name);
  const names=Object.keys(groups).sort((x,y)=>{ const i=order.indexOf(x), j=order.indexOf(y); return (i<0?99:i)-(j<0?99:j); });
  box.innerHTML=names.map(n=>{
    const g=groups[n], bal=g.reduce((t,o)=>t+o.balance,0);
    return '<div class="grp"><span class="gname">'+esc(n)+'</span><span class="gmeta">'+g.length+' SRO'+(g.length>1?'s':'')+' · balance '+nf(bal)+'</span></div>'+g.map(card).join('');
  }).join('');
}

function grouped(c,items,typeOf,qtyOf,noun,cardFn){
  const G=Object.create(null); items.forEach(x=>{ const k=typeOf(x)||'(no type)'; (G[k]||(G[k]=[])).push(x); });
  const order=typeStats(c).map(t=>t.name);
  return Object.keys(G).sort((a,b)=>{ const i=order.indexOf(a), j=order.indexOf(b); return (i<0?99:i)-(j<0?99:j); }).map(n=>{
    const g=G[n], tot=g.reduce((t,x)=>t+qtyOf(x),0), pl=noun==='delivery'?'deliveries':noun+'s';
    return '<div class="grp"><span class="gname">'+esc(n)+'</span><span class="gmeta">'+g.length+' '+(g.length===1?noun:pl)+' · total '+nf(tot)+'</span></div><div class="delivery-grid">'+g.map(cardFn).join('')+'</div>';
  }).join('');
}
let rq='', rcrop='all', rtype='all';
function vReceive(){
  const c=compute();
  const h0='<button class="btn primary block" data-act="newReceipt">New SRO quantity</button>';
  if(!S.receipts.length) return h0+'<div class="empty" style="margin-top:14px"><b>No SRO quantities</b>Log each SRO and its quantity when the sugar is received.</div>';
  return h0+'<div class="sec"><h2>SRO register</h2><span class="hint">'+S.receipts.length+' logged</span></div>'+
    '<div class="tcards" id="rcards"></div>'+
    '<div class="search"><input id="rq" aria-label="Search SRO quantities by SRO, mill or crop year" type="search" placeholder="Search SRO, mill, crop year" value="'+esc(rq)+'" autocomplete="off"></div><div class="chips" id="rchips"></div><div id="rList"></div>';
}
function updateRList(){
  const box=$('#rList'); if(!box) return;
  const crops=[...new Set(S.receipts.map(r=>r.crop).filter(Boolean))].sort().reverse();
  if(rcrop!=='all'&&crops.indexOf(rcrop)<0) rcrop='all';
  $('#rchips').innerHTML=(crops.length?[['all','All crop years']].concat(crops.map(x=>[x,'CY '+x])):[]).map(f=>'<button class="chip-b" data-act="rcrop" data-c="'+esc(f[0])+'" aria-pressed="'+(rcrop===f[0])+'">'+esc(f[1])+'</button>').join('');
  const base=S.receipts.filter(r=>rcrop==='all'||r.crop===rcrop);
  const T=Object.create(null); base.forEach(r=>{ const k=r.type||'(no type)'; const t=T[k]||(T[k]={name:k,n:0,q:0}); t.n++; t.q+=+r.qty||0; });
  if(rtype!=='all'&&!T[rtype]) rtype='all';
  const ord=typeStats(compute()).map(t=>t.name);
  $('#rcards').innerHTML=Object.values(T).sort((x,y)=>ord.indexOf(x.name)-ord.indexOf(y.name)).map(t=>
    '<button class="tc'+(rtype===t.name?' on':'')+'" data-act="rtype" data-t="'+esc(t.name)+'" aria-pressed="'+(rtype===t.name)+'"><b>'+esc(t.name)+'</b><span class="num">'+nf(t.q)+'</span><small>'+t.n+' SRO'+(t.n>1?'s':'')+(rtype===t.name?' · showing':' · tap to view')+'</small></button>').join('')+
    (rtype!=='all'?'<button class="tc all" data-act="rtype" data-t="all"><b>Show all</b><small>sugar types</small></button>':'');
  const rows=registryRows(S,{type:rtype,crop:rcrop,query:rq});
  if(!rows.length){ box.innerHTML='<div class="empty">No SRO matches.</div>'; return; }
  const G=Object.create(null); rows.forEach(r=>{ const k=r.type||'(no type)'; (G[k]||(G[k]=[])).push(r); });
  const order=typeStats(compute()).map(t=>t.name);
  box.innerHTML=(rtype!=='all'?'<button class="btn danger block" data-act="delType">Delete these '+rows.length+' '+esc(rtype)+' SRO quantities</button>':'')+Object.keys(G).sort((x,y)=>{ const i=order.indexOf(x), j=order.indexOf(y); return (i<0?99:i)-(j<0?99:j); }).map(n=>{
    const g=G[n], tot=g.reduce((t,r)=>t+(+r.qty||0),0);
    return '<div class="grp"><span class="gname">'+esc(n)+'</span><span class="gmeta">'+g.length+' SRO'+(g.length>1?'s':'')+' · total '+nf(tot)+'</span></div>'+
      '<div class="reg"><div class="rh"><span>SRO number</span><span>Crop yr</span><span>Quantity</span></div>'+
      g.map(r=>{ const dup=S.receipts.filter(x=>x.sro===r.sro).length>1;
        return '<button class="rr" data-act="editReceipt" data-id="'+esc(r.id)+'"><span class="a"><b>'+esc(r.sro)+'</b><small>'+esc(r.mill||'No mill')+' · '+fd(r.date).replace(/ \d{2}(\d{2})$/," '$1")+'</small>'+(dup?'<small class="bad">Duplicate SRO number</small>':'')+'</span><span class="b">'+esc(r.crop||'-')+'</span><span class="c num">'+nf(r.qty)+'</span></button>'; }).join('')+
      '<div class="rs"><span>'+esc(n)+' subtotal</span><span class="num">'+nf(tot)+'</span></div></div>';
  }).join('');
}

function issueGroups(c,items=S.issues){
  const g=Object.create(null);
  [...items].forEach(i=>{ const k=[i.date,i.atw,i.sro,i.client,i.waybill,i.van].join('|'); (g[k]||(g[k]={key:k,date:i.date,atw:i.atw,sro:i.sro,client:i.client,permit:i.permit,waybill:i.waybill,van:i.van,bol:i.bol,vessel:i.vessel,voy:i.voy,sail:i.sail,type:i.type,items:[],seq:0})).items.push(i); g[k].seq=Math.max(g[k].seq,i.seq); });
  return Object.values(g).sort((a,b)=>a.date<b.date?1:a.date>b.date?-1:b.seq-a.seq);
}
function atwKey(value){ return String(value||'').trim().toUpperCase(); }
function atwLinkHtml(atw,atwMap){
  if(readOnly) return '';
  const k=atwKey(atw); if(!k) return '';
  const a=atwMap[k];
  if(!a) return '<div class="err" style="margin:6px 0 0">'+esc(String(atw).trim())+' is not in the ATW Registry.</div>';
  return '<div class="atwlink"><b>ATW Registry</b> · '+esc(a.mill||'-')+' · DR # '+esc(a.dr||'-')+' · '+(a.ship?'Shipped '+fd(a.ship):'<span class="atw-unshipped">Not yet shipped</span>')+'<br>ATW qty <b>'+nf(a.quantity)+'</b> · Withdrawal <b>'+nf(a.withdrawn)+'</b> · Balance <b>'+nf(a.balance)+'</b></div>';
}
function vIssue(){
  const c=compute(), atwMap=Object.create(null);
  if(!readOnly) atwRows(S).forEach(a=>{ atwMap[atwKey(a.atw)]=a; });
  let h='<button class="btn primary block" data-act="newIssue">New withdrawal</button>'+'<div class="sec"><h2>Deliveries by sugar type</h2><span class="hint">'+S.issues.length+' batch lines</span></div>';
  if(!S.issues.length) return h+'<div class="empty"><b>Nothing issued yet</b>Record each delivery with its ATW, waybill and batch codes.</div>';
  const matches=S.issues;
  if(!matches.length) return h+'<div class="empty">No deliveries match these filters.</div>';
  return h+grouped(c,issueGroups(c,matches),g=>g.type,g=>g.items.reduce((a,i)=>a+(+i.qty||0),0),'delivery',g=>{
    const tot=g.items.reduce((a,i)=>a+(+i.qty||0),0), missing=!c.by[g.sro];
    return '<div class="card"><div class="row"><span class="sro-no">'+esc(g.atw||'No ATW no.')+'</span><span class="sub" style="margin:0">'+fd(g.date)+'</span></div>'+
      '<div class="sub" style="margin-bottom:4px">'+esc(g.client||'No client')+' · '+esc(g.sro)+'</div>'+
      (missing?'<div class="err" style="margin:0 0 4px">This SRO is not in SRO Quantity.</div>':'')+
      '<div class="kv"><span>Permit <b>'+esc(g.permit||'-')+'</b></span><span>Waybill <b>'+esc(g.waybill||'-')+'</b></span><span>Van/Truck <b>'+esc(g.van||'-')+'</b></span></div>'+
      ((g.bol||g.vessel||g.voy||g.sail)?'<div class="kv"><span>B/L <b>'+esc(g.bol||'-')+'</b></span><span>Vessel <b>'+esc(g.vessel||'-')+(g.voy?' / '+esc(g.voy):'')+'</b></span><span>Sails <b>'+(g.sail?fd(g.sail):'-')+'</b></span></div>':'')+
      atwLinkHtml(g.atw,atwMap)+
      '<div class="lines">'+g.items.map(i=>'<button class="line" data-act="editIssue" data-id="'+esc(i.id)+'"><span>'+esc(i.batch||'No batch code')+'</span><b>'+nf(i.qty)+'</b></button>').join('')+'</div>'+
      '<div class="tot"><span>Total</span><span class="num" style="font-size:19px">'+nf(tot)+'</span></div></div>';
  });
}

let visibleClients=[];
function vClients(){
 const cs=clientStats();
 if(!cs.length)return '<div class="empty"><b>No client withdrawals</b>Issued quantity per client appears here after your first delivery.</div>';
 const total=cs.reduce((n,c)=>n+c.total,0),max=cs[0].total||1;
 return '<section class="client-total" aria-label="Total client withdrawals"><p>Issued to '+cs.length+' client'+(cs.length===1?'':'s')+'</p><strong class="client-total-quantity">'+nf(total)+'</strong><span class="sr-only"> '+esc(S.unit)+'</span></section><div class="sec"><h2>Issued per client</h2></div>'+cs.map(c=>
  '<button class="card" data-act="client" data-name="'+esc(c.name)+'"><div class="row"><span class="sro-no">'+esc(c.name)+'</span><b class="num">'+nf(c.total)+'</b></div><div class="sub">'+(total?Math.round(c.total/total*100):0)+'% of issued · '+(c.atw.size||c.lines)+' deliveries · last '+fd(c.last)+'</div><div class="gauge"><i style="width:'+Math.round(c.total/max*100)+'%"></i></div></button>').join('');
}
function clientResults(){return '';}

let pendingDownloadUrl=null;
let DL={async save({filename,data}){
 const blob=new Blob([data],{type:filename.endsWith('.xlsx')?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':filename.endsWith('.json')?'application/json':'text/csv;charset=utf-8'});
 if(pendingDownloadUrl)URL.revokeObjectURL(pendingDownloadUrl);
 const href=URL.createObjectURL(blob);pendingDownloadUrl=href;
 openSheet('<h2 id="sheetTitle" tabindex="-1">Your download is ready</h2><p>'+esc(filename)+'</p><p>If the download did not start, use the link below to save the file.</p><a class="btn primary block" id="downloadFile" href="'+href+'" download="'+esc(filename)+'">Download file</a><button class="btn block" data-act="close">Close</button>');
 const link=$('#downloadFile');
 link.addEventListener('click',()=>track('file.exported',{filename}));
 link.click();
}};
function vMore(){
  const dl=!!DL;
  return '<section class="setting"><h2>Quantity unit</h2><label class="f">Quantity unit<input id="unit" value="'+esc(S.unit)+'" maxlength="24"></label><p>Shown next to totals. Changing this label does not convert quantities.</p></section>'+sharingPanel()+
   '<div class="sec"><h2>Export</h2></div><div class="setting"><div class="stack">'+
   COMPANIES.map(co=>'<button class="btn block" data-act="xlsx" data-company="'+co.id+'"'+(dl?'':' disabled')+'>Excel dashboard (.xlsx) — '+esc(co.name)+'</button>').join('')+
   COMPANIES.map(co=>'<button class="btn block" data-act="atwx" data-company="'+co.id+'"'+(dl?'':' disabled')+'>Excel ATW Registry (.xlsx) — '+esc(co.name)+'</button>').join('')+
   '<button class="btn block" data-act="csvRec"'+(dl?'':' disabled')+'>SRO Registry (.csv)</button>'+
   '<button class="btn block" data-act="csvIss"'+(dl?'':' disabled')+'>Withdrawal (.csv)</button></div>'+
   '<p>Each company downloads as its own Excel file: a Dashboard sheet, followed by SRO Registry, ATW Registry, Not Shipped (ATWs not yet shipped), Withdrawal, SRO Balance and Client Summary sheets. The separate ATW workbook includes ATW Registry and Not Shipped sheets.'+(dl?'':' Downloads are not available in this view.')+'</p></div>'+
   '<div class="sec"><h2>Backup and import</h2></div><section class="setting transfer-panel" aria-label="Backup and import"><div class="chips" role="group" aria-label="Backup and restore scope"><button type="button" class="chip-b" data-act="transferScope" data-scope="company" aria-pressed="'+(transferScope==='company')+'">Selected company</button><button type="button" class="chip-b" data-act="transferScope" data-scope="both" aria-pressed="'+(transferScope==='both')+'">Both companies</button></div><p class="transfer-scope-hint">'+(transferScope==='both'?'Backup or restore BOTH Wilmar Sugar and Wilmar Edible Oil inventories together.':'Backup or restore only '+esc(companyName(CO))+'. The other company stays unchanged.')+'</p><div class="stack">'+
   '<button class="btn block" data-act="backup"'+(dl?'':' disabled')+'>Save backup (.json)</button>'+
   '<button class="btn block" data-act="restore">Restore from backup</button>'+
   '<button class="btn block" data-act="import">Import CSV — '+esc(companyName(CO))+' only</button></div>'+
   '<p>JSON backup/restore follows the scope selected above. CSV imports always add rows only to '+esc(companyName(CO))+'. Switch company to import the other company’s CSV. CSV quantities without a Unit column use '+esc(S.unit)+'. A recognized Unit column is converted automatically. CSV columns must match the Excel inventory file: SRO Date, SRO Number, Type of Sugar, Mill Source, Quantity for SRO quantity; Date, SRO Number, Ref ATW Number, Type of Sugar, Client, SRA Permit No., Mill Waybill Number, Batch Codes, Quantity per Batch Code for issuance, plus optional Bill of Lading No., Vessel, Voy No., Sailing Date, Van # / Truck Plate #.</p></section>'+
   '<div class="sec"><h2>Data</h2></div><div class="setting"><div class="stack"><button class="btn block" data-act="sample">Load sample data</button><button class="btn danger block" data-act="clear">Delete all data</button></div>'+
   '<p>Your records are saved to your private Supabase inventory. Public links are read-only and controlled by you. Automatic account snapshots protect saved changes in the background. You can also download a backup file to keep a separate copy.</p></div>';
}

/* ---------- sheet / dialog / toast ---------- */
let sheetTrigger=null, confirmationTrigger=null, priorBodyOverflow=null;
const priorInert=new Map();
const modalOpen=id=>$('#'+id).classList.contains('on');
function syncModalLayers(){
 const active=modalOpen('dlg')?$('#dlg'):modalOpen('sheet')?$('#sheet'):null;
 if(active){
  if(priorBodyOverflow===null){priorBodyOverflow=document.body.style.overflow;document.body.style.overflow='hidden';}
  for(const el of document.body.children){
   if(['sheet','dlg','scrim','toast'].includes(el.id)||el.tagName==='SCRIPT')continue;
   if(!priorInert.has(el))priorInert.set(el,el.inert);
   el.inert=true;
  }
 }else{
  for(const [el,inert] of priorInert)el.inert=inert;
  priorInert.clear();
  if(priorBodyOverflow!==null){document.body.style.overflow=priorBodyOverflow;priorBodyOverflow=null;}
 }
 $('#sheet').inert=modalOpen('dlg');
 $('#scrim').classList.toggle('on',!!active);
}
function restoreFocus(trigger){
 if(trigger?.isConnected&&!trigger.closest('[inert]')&&trigger.getClientRects().length){trigger.focus({preventScroll:true});return;}
 const fallback=ready?$('#main'):$('#account');
 if(!fallback.hidden)fallback.focus({preventScroll:true});
}
function openSheet(html){
 if(!modalOpen('sheet'))sheetTrigger=document.activeElement;
 const sheet=$('#sheet');sheet.innerHTML=html;
 if(readOnly)restrictPublicControls();
 sheet.classList.add('on');track('panel.view',{panel:$('#sheetTitle')?.textContent||'Details'});sheet.scrollTop=0;syncModalLayers();
 const initial=sheet.querySelector('form input:not([type="hidden"])')||sheet.querySelector('#sheetTitle')||sheet;
 initial.focus({preventScroll:true});
}
function closeSheet(force=false){
 if(modalOpen('dlg')){$('#dNo')?.click();if(!force)return;}
 const wasOpen=modalOpen('sheet'),trigger=sheetTrigger;
 if(pendingDownloadUrl){URL.revokeObjectURL(pendingDownloadUrl);pendingDownloadUrl=null;}
 $('#sheet').classList.remove('on');$('#sheet').innerHTML='';sheetTrigger=null;document.querySelectorAll('[data-act="company"]').forEach(button=>button.setAttribute('aria-expanded','false'));syncModalLayers();
 if(wasOpen)track('panel.close');
 if(wasOpen)queueMicrotask(()=>restoreFocus(trigger));
}
function modalKeyboard(e){
 const active=modalOpen('dlg')?$('#dlg'):modalOpen('sheet')?$('#sheet'):null;
 if(!active)return;
 if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(!saving){if(modalOpen('dlg'))$('#dNo').click();else closeSheet();}return;}
 if(e.key!=='Tab')return;
 const stops=[...active.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter(el=>el.getClientRects().length&&!el.closest('[inert]'));
 const current=stops.indexOf(document.activeElement);
 if(!stops.length){e.preventDefault();active.focus();}
 else if(e.shiftKey&&current<=0){e.preventDefault();stops.at(-1).focus();}
 else if(!e.shiftKey&&(current<0||current===stops.length-1)){e.preventDefault();stops[0].focus();}
}
let toastT; function toast(m){ const t=$('#toast'); t.textContent=m; t.classList.add('on'); clearTimeout(toastT); toastT=setTimeout(()=>t.classList.remove('on'),3200); }
function ask(title,msg,okLabel,danger){
 return new Promise(res=>{
  const d=$('#dlg');confirmationTrigger=document.activeElement;let settled=false;
  d.innerHTML='<h3 id="dialogTitle" style="font-family:var(--display);font-size:22px;margin:0 0 6px">'+esc(title)+'</h3><p id="dialogDescription">'+esc(msg)+'</p><div class="btns"><button class="btn" id="dNo">Cancel</button><button class="btn '+(danger?'danger':'primary')+'" id="dYes">'+esc(okLabel)+'</button></div>';
  d.classList.add('on');track('panel.view',{panel:title,kind:'confirmation'});syncModalLayers();
  const done=value=>{
   if(settled)return;settled=true;track('action.requested',{action:value?'confirmation.accept':'confirmation.cancel',panel:title});const trigger=confirmationTrigger;confirmationTrigger=null;
   d.classList.remove('on');d.innerHTML='';syncModalLayers();restoreFocus(trigger);res(value);
  };
  $('#dNo').onclick=()=>done(false);$('#dYes').onclick=()=>done(true);$('#dNo').focus();
 });
}
const sheetHead=(t,sub)=>'<div class="head"><div><h3 id="sheetTitle" tabindex="-1">'+esc(t)+'</h3>'+(sub?'<div class="sub" style="margin:4px 0 0">'+sub+'</div>':'')+'</div><button class="x" data-act="close" aria-label="Close">×</button></div>';
const ledgerAction=(act,id,label)=>readOnly?'':'<td><button type="button" class="ledger-edit" data-act="'+act+'" data-id="'+esc(id)+'" aria-label="'+esc(label)+'">Edit</button></td>';
function formError(form,message,fields=[]){
 const error=form.querySelector('#err');error.textContent=message;
 const controls=fields.flatMap(field=>typeof field==='string'?[...form.querySelectorAll('[name="'+field+'"]')]:[field]);
 controls.forEach(control=>{control.setAttribute('aria-invalid','true');control.setAttribute('aria-describedby','err');});
 (controls.find(control=>!control.value.trim())||controls[0]||error).focus();
}
function clearFormError(form){form.querySelectorAll('[aria-invalid]').forEach(el=>{el.removeAttribute('aria-invalid');el.removeAttribute('aria-describedby');});}

/* ---------- SRO detail ---------- */
function sroSheet(id){
  const c=compute(), o=c.by[id]; if(!o) return;
  const s=status(o), rcp=S.receipts.find(r=>r.sro===id);
  let rows='<tr><td>'+fd(o.date)+'</td><td>SRO quantity<small>'+esc(o.mill||'')+'</small></td><td class="r"><b>+'+nf(o.received)+'</b></td><td class="r"><b>'+nf(o.received)+'</b></td>'+ledgerAction('editReceipt',rcp?rcp.id:'','Edit SRO quantity '+o.sro)+'</tr>';
  rows+=o.lines.map(l=>'<tr><td>'+fd(l.date)+'</td><td>'+esc(l.client||'No client')+'<small>'+esc((l.atw||'')+(l.batch?' · '+l.batch:''))+'</small></td><td class="r"><b>−'+nf(l.qty)+'</b></td><td class="r"><b'+(c.run[l.id]<0?' style="color:var(--alert)"':'')+'>'+nf(c.run[l.id])+'</b></td>'+ledgerAction('editIssue',l.id,'Edit issuance '+(l.batch||l.atw||l.id))+'</tr>').join('');
  openSheet(sheetHead(o.sro,esc(o.type||'No type')+' · '+esc(o.mill||'No mill'))+
    gauge(o)+'<div class="nums"><div><span>Received</span><b>'+nf(o.received)+'</b></div><div><span>Issued</span><b>'+nf(o.issued)+'</b></div><div class="bal"><span>Balance</span><b>'+nf(o.balance)+'</b></div></div>'+
    '<div style="margin-top:8px"><span class="chip '+s.k+'">'+s.t+'</span></div>'+
    '<div class="btns"><button class="btn primary" data-act="newIssue" data-sro="'+esc(id)+'">Issue from this SRO</button></div>'+
    '<div class="sec" style="margin-top:18px"><h2>Ledger</h2><span class="hint">'+(readOnly?'Stock movements':'Use Edit to update a record')+'</span></div>'+
    '<div class="tabwrap" tabindex="0" role="region" aria-label="Stock ledger"><table class="led"><thead><tr><th>Date</th><th>Details</th><th class="r">Qty</th><th class="r">Balance</th>'+(!readOnly?'<th scope="col">Action</th>':'')+'</tr></thead><tbody>'+rows+'</tbody></table></div>');
}

/* ---------- receipt form ---------- */
const dl=(id,arr)=>'<datalist id="'+id+'">'+arr.map(v=>'<option value="'+esc(v)+'">').join('')+'</datalist>';
function receiptSheet(id){
  const r=id?S.receipts.find(x=>x.id===id):null;
  openSheet(sheetHead(r?'Edit SRO quantity':'New SRO quantity')+
   '<form id="fRec" data-id="'+esc(r?r.id:'')+'" novalidate>'+
   '<label class="f">SRO date<input type="date" name="date" value="'+esc(r?r.date:today())+'" required></label>'+
   '<label class="f">Crop year<input name="crop" list="dlCrop" value="'+esc(r?(r.crop||''):cropOf(today()))+'" placeholder="e.g. 2026-2027" autocomplete="off"></label>'+
   '<label class="f">SRO number<input name="sro" value="'+esc(r?r.sro:'')+'" autocomplete="off" required></label>'+
   '<label class="f">Type of sugar<input name="type" list="dlTypes" value="'+esc(r?r.type:'')+'" autocomplete="off"></label>'+
   '<label class="f">Mill source<input name="mill" list="dlMills" value="'+esc(r?r.mill:'')+'" autocomplete="off"></label>'+
   '<label class="f">Quantity<input name="qty" type="number" inputmode="decimal" step="any" min="0" value="'+esc(r?r.qty:'')+'" required></label>'+
   dl('dlTypes',knownTypes())+dl('dlMills',knownMills())+dl('dlCrop',knownCrops())+
   '<div class="err" id="err" role="alert" tabindex="-1"></div><div class="btns">'+(r?'<button type="button" class="btn danger" data-act="delReceipt" data-id="'+esc(r.id)+'">Delete</button>':'')+'<button type="submit" class="btn primary">Save SRO quantity</button></div></form>');
}
async function saveReceipt(f){
  const v=n=>f.elements[n].value.trim(), id=f.dataset.id, err=$('#err');
  clearFormError(f);
  const rec={date:v('date'),crop:v('crop'),sro:v('sro'),type:v('type'),mill:v('mill'),qty:parseFloat(v('qty'))};
  if(!rec.date||!rec.sro||!Number.isFinite(rec.qty)||rec.qty<0){formError(f,'Enter the date, SRO number and a finite quantity of zero or more.',[!rec.date&&'date',!rec.sro&&'sro',(!Number.isFinite(rec.qty)||rec.qty<0)&&'qty'].filter(Boolean));return;}
  const dup=S.receipts.some(r=>r.sro===rec.sro&&r.id!==id);
  if(dup && !(await ask('Duplicate SRO number',rec.sro+' is already in SRO Quantity. Each SRO should be logged once. Save anyway?','Save anyway'))) return;
  if(id){
    const r=S.receipts.find(x=>x.id===id);
    if(r.sro!==rec.sro){ const n=S.issues.filter(i=>i.sro===r.sro).length; if(n) S.issues.forEach(i=>{ if(i.sro===r.sro) i.sro=rec.sro; }); }
    Object.assign(r,rec);
  } else S.receipts.push(Object.assign({id:uid()},rec));
  if(!await save()) return; closeSheet(); render(); toast('SRO quantity saved');
}

/* ---------- issue form ---------- */
function batchRow(code,qty){
  return '<div class="batch"><input name="bcode" aria-label="Batch code" placeholder="Batch code" value="'+esc(code||'')+'" autocomplete="off"><input name="bqty" aria-label="Batch quantity" type="number" inputmode="decimal" step="any" min="0" placeholder="Qty" value="'+esc(qty==null?'':qty)+'"><button type="button" data-act="rmBatch" aria-label="Remove batch code">×</button></div>';
}
function issueSheet(opt){
  opt=opt||{}; const c=compute(), e=opt.edit||null;
  const list=[...c.list].sort((a,b)=>a.date<b.date?1:a.date>b.date?-1:0);
  const sel=e?e.sro:(opt.sro||'');
  const orphanOpt=(e&&!c.by[e.sro])?'<option value="'+esc(e.sro)+'" selected>'+esc(e.sro)+' (not in SRO Quantity)</option>':'';
  openSheet(sheetHead(e?'Edit issuance line':'New withdrawal')+
   '<form id="fIss" data-id="'+esc(e?e.id:'')+'" novalidate>'+
   '<label class="f">Date<input type="date" name="date" value="'+esc(e?e.date:today())+'" required></label>'+
   '<label class="f">SRO number<select name="sro" required><option value="">Select SRO</option>'+orphanOpt+
     list.map(o=>'<option value="'+esc(o.sro)+'"'+(o.sro===sel?' selected':'')+'>'+esc(o.sro)+' · '+esc(o.type||'')+' · '+nf(o.balance)+' left</option>').join('')+'</select></label>'+
   '<div class="info" id="info">Select an SRO to see its type and balance.</div>'+
   '<div class="two"><label class="f">Ref ATW number<input name="atw" list="dlAtw" value="'+esc(e?e.atw:'')+'" autocomplete="off"></label>'+
   '<label class="f">Client<input name="client" list="dlClients" value="'+esc(e?e.client:'')+'" autocomplete="off" required></label></div>'+
   '<div class="info" id="atwlink"></div>'+
   '<div class="two"><label class="f">SRA permit no.<input name="permit" value="'+esc(e?e.permit:'')+'" autocomplete="off"></label>'+
   '<label class="f">Mill waybill number<input name="waybill" value="'+esc(e?e.waybill:'')+'" autocomplete="off"></label></div>'+
   '<label class="f">Van # / Truck plate #<input name="van" value="'+esc(e?e.van:'')+'" autocomplete="off"></label>'+
   '<div class="two"><label class="f">Bill of lading no.<input name="bol" value="'+esc(e?e.bol:'')+'" autocomplete="off"></label>'+
   '<label class="f">Vessel<input name="vessel" value="'+esc(e?e.vessel:'')+'" autocomplete="off"></label></div>'+
   '<div class="two"><label class="f">Voy no.<input name="voy" value="'+esc(e?e.voy:'')+'" autocomplete="off"></label>'+
   '<label class="f">Sailing date<input type="date" name="sail" value="'+esc(e?e.sail:'')+'"></label></div>'+
   dl('dlClients',knownClients())+dl('dlAtw',atwRows(S).map(row=>row.atw))+
   '<label class="f" style="margin-bottom:0">Batch codes and quantity</label><div id="batches">'+(e?batchRow(e.batch,e.qty):batchRow()+batchRow())+'</div>'+
   (e?'':'<button type="button" class="btn block" style="margin-top:8px" data-act="addBatch">Add batch code</button>')+
   '<div class="err" id="err" role="alert" tabindex="-1"></div><div class="btns">'+(e?'<button type="button" class="btn danger" data-act="delIssue" data-id="'+esc(e.id)+'">Delete</button>':'')+'<button type="submit" class="btn primary">Save</button></div></form>');
  updateIssueInfo(); updateAtwLink();
}
function issueTotals(f){
  const q=[...f.querySelectorAll('[name=bqty]')].map(x=>parseFloat(x.value)||0); return q.reduce((a,b)=>a+b,0);
}
function updateAtwLink(){
  const f=$('#fIss'), box=$('#atwlink'); if(!f||!box) return;
  const raw=f.elements.atw.value.trim(), key=atwKey(raw);
  if(!key){ box.className='info'; box.textContent='Enter or pick a Ref ATW number to link its details from the ATW Registry.'; return; }
  const a=atwRows(S).find(x=>atwKey(x.atw)===key);
  if(!a){ box.className='info bad'; box.innerHTML='<b>'+esc(raw)+'</b> is not in the ATW Registry.'; return; }
  const cur=f.dataset.id?S.issues.find(i=>i.id===f.dataset.id):null;
  const prior=a.withdrawn-((cur&&atwKey(cur.atw)===key)?(+cur.qty||0):0), thisQty=issueTotals(f), after=a.quantity-prior-thisQty;
  box.className='info'+(after<0?' bad':'');
  box.innerHTML='<b>ATW linked: '+esc(a.atw)+'</b><br>Source mill '+esc(a.mill||'-')+' · DR # '+esc(a.dr||'-')+' · Shipping date '+(a.ship?fd(a.ship):'not yet shipped')+'<br>ATW quantity <b>'+nf(a.quantity)+'</b> · withdrawn so far <b>'+nf(prior)+'</b> · this withdrawal <b>'+nf(thisQty)+'</b> · balance after <b>'+nf(after)+'</b>';
}
function updateIssueInfo(){
  const f=$('#fIss'); if(!f) return; const info=$('#info'), c=compute(), o=c.by[f.elements.sro.value];
  if(!o){ info.className='info'; info.textContent='Select an SRO to see its type and balance.'; return; }
  const cur=f.dataset.id?S.issues.find(i=>i.id===f.dataset.id):null;
  const avail=o.balance+(cur&&cur.sro===o.sro?(+cur.qty||0):0), tot=issueTotals(f), after=avail-tot;
  info.className='info'+(after<0?' bad':'');
  info.innerHTML='<b>'+esc(o.type||'No type')+'</b> · '+esc(o.mill||'No mill')+'<br>Available '+nf(avail)+' · this issue '+nf(tot)+' · balance after <b>'+nf(after)+'</b>'+(after<0?' (over-issued)':'');
}
async function saveIssue(f){
  const v=n=>f.elements[n].value.trim(), id=f.dataset.id, err=$('#err'), c=compute(), o=c.by[v('sro')];
  clearFormError(f);
  const codes=[...f.querySelectorAll('[name=bcode]')], qtys=[...f.querySelectorAll('[name=bqty]')];
  const lines=codes.map((x,i)=>({batch:x.value.trim(),qty:parseFloat(qtys[i].value)})).filter(l=>l.batch||!isNaN(l.qty));
  if(!v('date')||!v('sro')||!v('client')){formError(f,'Select the date, SRO number and client.',['date','sro','client'].filter(name=>!v(name)));return;}
  if(!lines.length||lines.some(l=>!Number.isFinite(l.qty)||l.qty<=0)){formError(f,'Every batch line needs a finite quantity above zero.',lines.length?qtys.filter((input,i)=>(input.value.trim()||codes[i].value.trim())&&(!Number.isFinite(input.valueAsNumber)||input.valueAsNumber<=0)):[qtys[0]]);return;}
  const tot=lines.reduce((a,l)=>a+l.qty,0), cur=id?S.issues.find(i=>i.id===id):null;
  const avail=o?o.balance+(cur&&cur.sro===o.sro?(+cur.qty||0):0):null;
  if(o && tot>avail && !(await ask('Over-issuing',nf(tot-avail)+' more than the '+nf(avail)+' available on '+o.sro+'. Save anyway?','Save anyway'))) return;
  const base={date:v('date'),sro:v('sro'),atw:v('atw'),type:o?o.type:(cur?cur.type:''),client:v('client'),permit:v('permit'),waybill:v('waybill'),van:v('van'),bol:v('bol'),vessel:v('vessel'),voy:v('voy'),sail:v('sail')};
  if(cur) Object.assign(cur,base,{batch:lines[0].batch,qty:lines[0].qty});
  else lines.forEach(l=>S.issues.push(Object.assign({id:uid(),seq:++S.seq},base,{batch:l.batch,qty:l.qty})));
  if(base.client && !S.clients.includes(base.client)) S.clients.push(base.client);
  if(!await save()) return; closeSheet(); render(); toast(cur?'Issuance saved':'Issued '+nf(tot)+' from '+base.sro);
}

/* ---------- client detail ---------- */
function clientSheet(name){
  const c=clientStats().find(x=>x.name===name); if(!c) return;
  const sro=Object.entries(c.bySro).sort((a,b)=>b[1]-a[1]);
  const items=[...c.items].sort((a,b)=>a.date<b.date?1:a.date>b.date?-1:b.seq-a.seq);
  openSheet(sheetHead(c.name,nf(c.total)+' issued in total')+
   '<div class="sec" style="margin-top:6px"><h2>By SRO number</h2></div><div class="card" style="padding:4px 14px">'+
   sro.map(e=>'<div class="typeRow" style="grid-template-columns:1fr auto"><b>'+esc(e[0])+'</b><b class="num" style="font-size:19px">'+nf(e[1])+'</b></div>').join('')+'</div>'+
   '<div class="sec"><h2>Deliveries</h2></div><div class="tabwrap" tabindex="0" role="region" aria-label="Client delivery history"><table class="led"><thead><tr><th>Date</th><th>Details</th><th class="r">Qty</th>'+(!readOnly?'<th scope="col">Action</th>':'')+'</tr></thead><tbody>'+
   items.map(i=>'<tr><td>'+fd(i.date)+'</td><td>'+esc(i.sro)+'<small>'+esc((i.atw||'')+(i.batch?' · '+i.batch:''))+'</small></td><td class="r"><b>'+nf(i.qty)+'</b></td>'+ledgerAction('editIssue',i.id,'Edit withdrawal '+(i.batch||i.atw||i.id))+'</tr>').join('')+'</tbody></table></div><div class="btns"><button class="btn danger" data-act="delClient" data-name="'+esc(c.name)+'">Delete this client</button></div>');
}

/* ---------- export / import ---------- */
const stamp=()=>today();
function csv(rows){ return '\ufeff'+rows.map(r=>r.map(v=>{ v=v==null?'':String(v); return /[",\r\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v; }).join(',')).join('\r\n'); }
const REC_H=['SRO Date','SRO Number','Type of Sugar','Mill Source','Quantity','Crop Year'];
const ISS_H=['Date','SRO Number','Ref ATW Number','Type of Sugar','Client','SRA Permit No.','Mill Waybill Number','Batch Codes','Quantity per Batch Code','Bill of Lading No.','Vessel','Voy No.','Sailing Date','Van # / Truck Plate #'];
const recRows=()=>[...S.receipts].sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0).map(r=>[r.date,r.sro,r.type,r.mill,r.qty,r.crop]);
const issRows=()=>compute().sorted.map(i=>[i.date,i.sro,i.atw,i.type,i.client,i.permit,i.waybill,i.batch,i.qty,i.bol,i.vessel,i.voy,i.sail,i.van]);
async function saveFile(name,data){
  if(!DL){ toast('Downloads are not available in this view.'); return; }
  try{ await DL.save({filename:name,data});toast('Download ready. If it did not start, use Download file.'); }
  catch(e){ if(e&&e.code==='declined') return; toast('Could not save: '+((e&&e.message)||'unknown error')); }
}
const serial=s=>{ const p=s.split('-'); return (Date.UTC(+p[0],+p[1]-1,+p[2])-Date.UTC(1899,11,30))/86400000; };
const wst=text=>String(text).replace('Over-issued','Over-withdrawn').replace('Fully issued','Fully withdrawn').replace('Partially issued','Partially withdrawn');
const FILL=rgb=>({patternType:'solid',fgColor:{rgb:rgb}});
let COMPANY=companyName(CO).toUpperCase();
let APPNAME=COMPANY+' Sugar Inventory Monitoring';
const YELLOW='FFFF00';
const canvasHex=()=>COMPANY.startsWith('WILMAR SUGAR')?'D9EEFA':'D8F0EE';
const brandHex=()=>COMPANY.startsWith('WILMAR SUGAR')?'0B6FA4':'0E7C7B';
const lgHex=()=>COMPANY.startsWith('WILMAR SUGAR')?'D6EAF8':'D5EEEC';
const tbHex=()=>COMPANY.startsWith('WILMAR SUGAR')?'9CCBEA':'8FD0CB';
const natCmp=(a,b)=>String(a).localeCompare(String(b),undefined,{numeric:true,sensitivity:'base'});
const exportAtwRows=()=>atwRows(S).map(row=>({...row,shipped:!!row.ship,out:row.withdrawn,bal:row.balance}));
function xlsxBook(atwOnly=false){
  const X=window.XLSX;
  const wb=X.utils.book_new();
  if(atwOnly){
    X.utils.book_append_sheet(wb,atwSheetFor(false),'ATW Registry');
    X.utils.book_append_sheet(wb,atwSheetFor(true),'Not Shipped');
    return wb;
  }
  const c=compute();
  X.utils.book_append_sheet(wb,dashSheet(c),'Dashboard');
  X.utils.book_append_sheet(wb,sroQuantitySheet(c),'SRO Registry');
  X.utils.book_append_sheet(wb,atwSheetFor(false),'ATW Registry');
  X.utils.book_append_sheet(wb,atwSheetFor(true),'Not Shipped');
  X.utils.book_append_sheet(wb,withdrawalSheet(c),'Withdrawal');
  X.utils.book_append_sheet(wb,sroBalanceSheet(c),'SRO Balance');
  X.utils.book_append_sheet(wb,clientSummarySheet(c),'Client Summary');
  return wb;
}
function dashSheet(c){
  const X=window.XLSX, ws={}, merges=[], H={};
  const GREEN=brandHex(), LG=lgHex(), AMB='FFE699', LAMB='FFF2CC', BAND='F3F7F4';
  const T={style:'thin',color:{rgb:'BFBFBF'}}, BOX={top:T,bottom:T,left:T,right:T};
  const fnt=(sz,bold,rgb,it)=>({name:'Calibri',sz:sz,bold:!!bold,italic:!!it,color:{rgb:rgb||'000000'}});
  const set=(r,col,v,o)=>{
    o=o||{}; let cell;
    if(v===''||v==null) cell={t:'s',v:''};
    else if(typeof v==='number') cell={t:'n',v:v,z:o.z||'#,##0.00'};
    else cell={t:'s',v:String(v)};
    const st={font:o.font||fnt(10),alignment:o.al||{horizontal:'justify',vertical:'center'}};
    if(o.fill) st.fill=FILL(o.fill);
    if(o.border!==0) st.border=o.border||BOX;
    const isDate=typeof v==='number'&&o.z&&/mmm/.test(o.z);
    if(typeof v==='number'&&!isDate) st.alignment={horizontal:'right',vertical:'center',indent:1};
    else if(!o.keep&&o.border!==0&&o.fill!==YELLOW&&o.fill!==tbHex()&&o.fill!==GREEN) st.alignment={horizontal:'center',vertical:'center'};
    cell.s=st; ws[X.utils.encode_cell({r:r,c:col})]=cell;
  };
  const span=(r,c1,c2,v,o)=>{ for(let k=c1;k<=c2;k++) set(r,k,k===c1?v:'',o); if(c2>c1) merges.push({s:{r:r,c:c1},e:{r:r,c:c2}}); };
  const ts=typeStats(c), cs=clientStats(), sum=(a,f)=>a.reduce((t,x)=>t+f(x),0);
  const bar=p=>{ const n=Math.max(0,Math.min(10,Math.round(p/10))); return '█'.repeat(n)+'░'.repeat(10-n); };
  const left=(rec,bal)=>rec?Math.max(0,Math.min(100,bal/rec*100)):0;
  const ncols=Math.max(12,ts.length+5);
  const CENTER={horizontal:'center',vertical:'center',wrapText:true};
  const headRow=(r,labels)=>{ labels.forEach((l,i)=>set(r,i,l,{font:fnt(10,true,'000000'),fill:YELLOW,al:CENTER})); H[r]=30; };
  const sec=(r,t,n)=>{ span(r,0,(n||ncols)-1,t,{font:fnt(12,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=22; };
  const STAT={ok:['C6EFCE','006100'],low:['FFEB9C','9C5700'],empty:['D9D9D9','404040'],over:['FFC7CE','9C0006']};
  let r=0;
  span(r,0,ncols-1,APPNAME,{font:fnt(20,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=38; r++;
  span(r,0,ncols-1,COMPANY+'   |   As of '+fd(today())+'   |   Unit: '+S.unit+'   |   SROs with balance: '+c.list.filter(o=>o.balance>0).length+'   |   Clients served: '+cs.length,
       {font:fnt(10,false,'404040',true),fill:LG,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=20; r+=2;
  /* total per type of sugar: highlighted cards */
  sec(r,'TOTAL PER TYPE OF SUGAR'); r++;
  const per=Math.max(1,Math.floor(ncols/2));
  for(let b0=0;b0<ts.length;b0+=per){
    ts.slice(b0,b0+per).forEach((t,i)=>{
      const c0=i*2, c1=c0+1, bal=t.received-t.issued, p=left(t.received,bal);
      span(r,c0,c1,t.name,{font:fnt(13,true,'FFFFFF'),fill:GREEN,al:{horizontal:'center',vertical:'center'},border:BOX});
      span(r+1,c0,c1,'BALANCE',{keep:true,font:fnt(9,true,'7F6000'),fill:LAMB,al:{horizontal:'center',vertical:'center'},border:BOX});
      span(r+2,c0,c1,bal,{keep:true,font:fnt(22,true,GREEN),fill:AMB,al:{horizontal:'center',vertical:'center'},border:BOX});
      set(r+3,c0,'Received',{border:BOX}); set(r+3,c1,t.received,{border:BOX});
      set(r+4,c0,'Withdrawal',{border:BOX});   set(r+4,c1,t.issued,{border:BOX});
      set(r+5,c0,'% Left',{border:BOX});   set(r+5,c1,p/100,{z:'0.00%',border:BOX});
      span(r+6,c0,c1,bar(p),{keep:true,font:fnt(11,false,GREEN),al:{horizontal:'center',vertical:'center'},border:BOX});
    });
    H[r]=24; H[r+1]=16; H[r+2]=40; H[r+6]=20; r+=8;
  }
  if(!ts.length) r++;
  /* ATW registry at a glance */
  {
    const ar=exportAtwRows(), nShip=ar.filter(a=>a.shipped).length, nNot=ar.length-nShip;
    const tq=ar.reduce((t,a)=>t+(+a.qty||0),0), tw=ar.reduce((t,a)=>t+a.out,0);
    sec(r,'ATW REGISTRY AT A GLANCE'); r++;
    const tiles=[['ATWs',String(ar.length),'F3F7F4','000000'],['SHIPPED',String(nShip),'C6EFCE','006100'],['NOT SHIPPED',String(nNot),nNot?'FFC7CE':'C6EFCE',nNot?'9C0006':'006100'],
      ['TOTAL ATW QUANTITY',nf(tq),LAMB,'7F6000'],['WITHDRAWAL QUANTITY',nf(tw),LAMB,'7F6000'],['BALANCE',nf(tq-tw),AMB,GREEN]];
    tiles.forEach((t,i)=>{ const c0=i*2, c1=c0+1;
      span(r,c0,c1,t[0],{keep:true,font:fnt(9,true,t[3]),fill:t[2],al:{horizontal:'center',vertical:'center'}});
      span(r+1,c0,c1,t[1],{keep:true,font:fnt(20,true,t[3]),fill:t[2],al:{horizontal:'center',vertical:'center'}}); });
    H[r]=18; H[r+1]=36; r+=3;
  }
  /* running balance per SRO: one separate block per sugar type */
  sec(r,'RUNNING BALANCE PER SRO (BY SUGAR TYPE)',9); r+=2;
  ts.forEach(t=>{
    const g=c.list.filter(o=>(o.type||'(no type)')===t.name).sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0);
    if(!g.length) return;
    span(r,0,8,t.name.toUpperCase()+'   |   '+g.length+' SRO'+(g.length>1?'s':''),{font:fnt(12,true,GREEN),fill:tbHex(),al:{horizontal:'left',vertical:'center',indent:1},border:BOX}); H[r]=24; r++;
    headRow(r,['SRO Number','SRO Date','Mill Source','Received','Withdrawal','Balance','% Withdrawal','Stock Level','Status']); r++;
    g.forEach((o,ix)=>{
      const f=ix%2?BAND:'FFFFFF', st=status(o), sc=STAT[st.k]||STAT.ok;
      set(r,0,o.sro,{fill:f,font:fnt(10,true)});
      set(r,1,o.date?serial(o.date):'',{z:'dd-mmm-yyyy',fill:f,al:{horizontal:'center',vertical:'center'}});
      set(r,2,o.mill,{fill:f}); set(r,3,o.received,{fill:f}); set(r,4,o.issued,{fill:f});
      set(r,5,o.balance,{fill:f,font:fnt(10,true,GREEN)});
      set(r,6,o.received?o.issued/o.received:0,{z:'0.00%',fill:f});
      set(r,7,bar(left(o.received,o.balance)),{fill:f,font:fnt(10,false,GREEN),al:{horizontal:'center',vertical:'center'}});
      set(r,8,wst(st.t),{fill:sc[0],font:fnt(10,true,sc[1]),al:{horizontal:'center',vertical:'center'}});
      r++;
    });
    const gr=sum(g,o=>o.received), gi=sum(g,o=>o.issued), o2={fill:AMB,font:fnt(10,true,'000000')};
    span(r,0,2,t.name+' SUBTOTAL',o2);
    set(r,3,gr,o2); set(r,4,gi,o2); set(r,5,gr-gi,{fill:AMB,font:fnt(11,true,GREEN)});
    set(r,6,gr?gi/gr:0,Object.assign({z:'0.00%'},o2));
    set(r,7,bar(left(gr,gr-gi)),{fill:AMB,font:fnt(10,false,GREEN),al:{horizontal:'center',vertical:'center'}});
    set(r,8,'',o2); r+=2;
  });
  /* withdrawal per client */
  const cc=ts.length+5;
  sec(r,'WITHDRAWAL PER CLIENT (BY SUGAR TYPE)',Math.max(cc,6)); r++;
  headRow(r,['Client'].concat(ts.map(t=>t.name),['Total Withdrawal','% of Total','Deliveries','Last Withdrawal'])); r++;
  const tot=sum(cs,k=>k.total);
  cs.forEach((k,ix)=>{
    const f=ix%2?BAND:'FFFFFF';
    set(r,0,k.name,{fill:f,font:fnt(10,true)});
    ts.forEach((t,j)=>set(r,1+j,sum(k.items.filter(i=>(i.type||(c.by[i.sro]&&c.by[i.sro].type)||'(no type)')===t.name),i=>+i.qty||0),{fill:f}));
    const b=1+ts.length;
    set(r,b,k.total,{fill:AMB,font:fnt(10,true,GREEN)});
    set(r,b+1,tot?k.total/tot:0,{z:'0.00%',fill:f});
    set(r,b+2,k.atw.size||k.lines,{z:'#,##0',fill:f,al:{horizontal:'center',vertical:'center'}});
    set(r,b+3,k.last?serial(k.last):'',{z:'dd-mmm-yyyy',fill:f,al:{horizontal:'center',vertical:'center'}});
    r++;
  });
  r++;
  if(!readOnly){
  /* ATW registry */
  const atAll=exportAtwRows().sort((x,y)=>natCmp(x.atw,y.atw)), atNS=atAll.filter(a=>!a.shipped);
  sec(r,'ATW REGISTRY   |   ATWs: '+atAll.length+'   |   Not shipped: '+atNS.length+'   |   Shipped: '+(atAll.length-atNS.length),7); r++;
  if(!atAll.length){ span(r,0,6,'No ATWs recorded yet.',{font:fnt(10,false,'404040',true),al:{horizontal:'center',vertical:'center'}}); r++; }
  else{
    const ml=Object.create(null); atAll.forEach(a=>{ const k=a.mill||'(no mill)'; const m=ml[k]||(ml[k]={name:k,n:0,tq:0,wq:0,nn:0}); m.n++; m.tq+=+a.qty||0; m.wq+=a.out; if(!a.shipped) m.nn++; });
    headRow(r,['Source Mill','No. of ATWs','Total ATW Quantity','Withdrawal Quantity','Balance','Not Shipped ATWs']); r++;
    Object.values(ml).sort((x,y)=>natCmp(x.name,y.name)).forEach((m,ix)=>{
      const f=ix%2?BAND:'FFFFFF', red=m.nn>0, ro={fill:red?'FFC7CE':f,font:red?fnt(10,true,'9C0006'):fnt(10)};
      set(r,0,m.name,{fill:f,font:fnt(10,true)}); set(r,1,m.n,{z:'#,##0',fill:f}); set(r,2,m.tq,{fill:f}); set(r,3,m.wq,{fill:f}); set(r,4,m.tq-m.wq,{fill:f,font:fnt(10,true)});
      set(r,5,m.nn,Object.assign({z:'#,##0'},ro)); r++;
    });
    r++;
    span(r,0,5,'ATWs NOT SHIPPED',{font:fnt(11,true,'9C0006'),fill:'FFC7CE',al:{horizontal:'left',vertical:'center',indent:1}}); H[r]=22; r++;
    if(!atNS.length){ span(r,0,5,'All ATWs have been shipped.',{font:fnt(10,true,'006100'),fill:'C6EFCE',al:{horizontal:'center',vertical:'center'}}); r++; }
    else{
      headRow(r,['ATW No.','Source Mill','Total ATW Quantity','Withdrawal Quantity','DR #','Status']); r++;
      atNS.forEach(a=>{ const o={fill:'FFC7CE',font:fnt(10,true,'9C0006')};
        set(r,0,a.atw,o); set(r,1,a.mill,o); set(r,2,+a.qty||0,o); set(r,3,a.out,o); set(r,4,a.dr,o); set(r,5,'NOT SHIPPED',{fill:'C00000',font:fnt(10,true,'FFFFFF')}); r++; });
    }
  }
  r++;
  }
  /* data checks */
  sec(r,'DATA CHECKS',6); r++;
  const dup=S.receipts.filter(x=>S.receipts.filter(y=>y.sro===x.sro).length>1).length;
  const mis=S.issues.filter(i=>c.by[i.sro]&&i.type&&i.type!==c.by[i.sro].type).length;
  [['SROs over-withdrawn',c.list.filter(o=>o.balance<0).length],
   ['Withdrawal lines with SRO not in SRO Registry',c.orphans.length],
   ['Duplicate SRO numbers in SRO Registry',dup],
   ['Withdrawal lines with sugar type different from SRO',mis]].forEach(x=>{
    const okk=x[1]===0, col=okk?['C6EFCE','006100']:['FFC7CE','9C0006'];
    span(r,0,3,x[0],{}); set(r,4,x[1],{z:'#,##0',al:{horizontal:'center',vertical:'center'}});
    set(r,5,okk?'OK':'Review',{fill:col[0],font:fnt(10,true,col[1]),al:{horizontal:'center',vertical:'center'}}); r++;
  });
  /* white canvas so gridlines are hidden, and layout */
  const endR=r+2, endC=ncols+1;
  for(let R=0;R<=endR;R++) for(let C=0;C<=endC;C++){
    const a=X.utils.encode_cell({r:R,c:C});
    if(!ws[a]) ws[a]={t:'s',v:'',s:{fill:FILL(canvasHex())}};
  }
  ws['!ref']=X.utils.encode_range({s:{r:0,c:0},e:{r:endR,c:endC}});
  ws['!merges']=merges;
  ws['!cols']=[];
  for(let C=0;C<=endC;C++) ws['!cols'].push({wch:C===0?26:C===9||C===3?17:16});
  ws['!rows']=[];
  Object.keys(H).forEach(k=>{ ws['!rows'][+k]={hpt:H[k]}; });
  return ws;
}
function sroBalanceSheet(c){
  const X=window.XLSX, ws={}, merges=[], H={};
  const GREEN=brandHex(), LG=lgHex(), AMB='FFE699', BAND='F3F7F4';
  const T={style:'thin',color:{rgb:'BFBFBF'}}, BOX={top:T,bottom:T,left:T,right:T};
  const fnt=(sz,bold,rgb,it)=>({name:'Calibri',sz:sz,bold:!!bold,italic:!!it,color:{rgb:rgb||'000000'}});
  const CEN={horizontal:'center',vertical:'center'};
  const set=(r,col,v,o)=>{
    o=o||{}; let cell;
    if(v===''||v==null) cell={t:'s',v:''};
    else if(typeof v==='number') cell={t:'n',v:v,z:o.z||'#,##0.00'};
    else cell={t:'s',v:String(v)};
    const st={font:o.font||fnt(10),alignment:o.al||{horizontal:'justify',vertical:'center'}};
    if(o.fill) st.fill=FILL(o.fill);
    if(o.border!==0) st.border=BOX;
    const isDate=typeof v==='number'&&o.z&&/mmm/.test(o.z);
    if(typeof v==='number'&&!isDate) st.alignment={horizontal:'right',vertical:'center',indent:1};
    else if(!o.keep&&o.border!==0&&o.fill!==YELLOW&&o.fill!==tbHex()&&o.fill!==GREEN) st.alignment={horizontal:'center',vertical:'center'};
    cell.s=st; ws[X.utils.encode_cell({r:r,c:col})]=cell;
  };
  const span=(r,c1,c2,v,o)=>{ for(let k=c1;k<=c2;k++) set(r,k,k===c1?v:'',o); if(c2>c1) merges.push({s:{r:r,c:c1},e:{r:r,c:c2}}); };
  const ts=typeStats(c), sum=(a,f)=>a.reduce((t,x)=>t+f(x),0);
  const STAT={ok:['C6EFCE','006100'],low:['FFEB9C','9C5700'],empty:['D9D9D9','404040'],over:['FFC7CE','9C0006']};
  let r=0;
  span(r,0,7,'RUNNING BALANCE PER SRO (BY SUGAR TYPE)',{font:fnt(16,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=32; r++;
  span(r,0,7,COMPANY+'   |   As of '+fd(today())+'   |   Unit: '+S.unit,{font:fnt(10,false,'404040',true),fill:LG,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=20; r+=2;
  ts.forEach(t=>{
    const g=c.list.filter(o=>(o.type||'(no type)')===t.name).sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0);
    if(!g.length) return;
    span(r,0,7,t.name.toUpperCase()+'   |   '+g.length+' SRO'+(g.length>1?'s':''),{font:fnt(12,true,GREEN),fill:tbHex(),al:{horizontal:'left',vertical:'center',indent:1}}); H[r]=24; r++;
    ['SRO Number','SRO Date','Mill Source','Qty Received','Qty Withdrawal','Running Balance','% Withdrawal','Status'].forEach((l,i)=>set(r,i,l,{font:fnt(10,true),fill:YELLOW,al:{horizontal:'center',vertical:'center',wrapText:true}})); H[r]=28; r++;
    g.forEach((o,ix)=>{
      const f=ix%2?BAND:'FFFFFF', st=status(o), sc=STAT[st.k]||STAT.ok;
      set(r,0,o.sro,{fill:f,font:fnt(10,true)});
      set(r,1,o.date?serial(o.date):'',{z:'dd-mmm-yyyy',fill:f,al:CEN});
      set(r,2,o.mill,{fill:f}); set(r,3,o.received,{fill:f}); set(r,4,o.issued,{fill:f});
      set(r,5,o.balance,{fill:f,font:fnt(10,true,GREEN)});
      set(r,6,o.received?o.issued/o.received:0,{z:'0.00%',fill:f});
      set(r,7,wst(st.t),{fill:sc[0],font:fnt(10,true,sc[1]),al:CEN});
      r++;
    });
    const gr=sum(g,o=>o.received), gi=sum(g,o=>o.issued), o2={fill:AMB,font:fnt(10,true)};
    span(r,0,2,t.name+' SUBTOTAL',o2);
    set(r,3,gr,o2); set(r,4,gi,o2); set(r,5,gr-gi,{fill:AMB,font:fnt(11,true,GREEN)});
    set(r,6,gr?gi/gr:0,Object.assign({z:'0.00%'},o2)); set(r,7,'',o2); r+=2;
  });
  const endR=r+1, endC=9;
  for(let R=0;R<=endR;R++) for(let C=0;C<=endC;C++){ const a=X.utils.encode_cell({r:R,c:C}); if(!ws[a]) ws[a]={t:'s',v:'',s:{fill:FILL(canvasHex())}}; }
  ws['!ref']=X.utils.encode_range({s:{r:0,c:0},e:{r:endR,c:endC}});
  ws['!merges']=merges;
  ws['!cols']=[20,14,18,16,16,18,12,16,6,6].map(w=>({wch:w}));
  ws['!rows']=[]; Object.keys(H).forEach(k=>{ ws['!rows'][+k]={hpt:H[k]}; });
  return ws;
}
function sroQuantitySheet(c){
  const X=window.XLSX, ws={}, merges=[], H={};
  const GREEN=brandHex(), LG=lgHex(), AMB='FFE699', LAMB='FFF2CC', BAND='F3F7F4', LAST=4;
  const T={style:'thin',color:{rgb:'BFBFBF'}}, BOX={top:T,bottom:T,left:T,right:T};
  const fnt=(sz,bold,rgb,it)=>({name:'Calibri',sz:sz,bold:!!bold,italic:!!it,color:{rgb:rgb||'000000'}});
  const CEN={horizontal:'center',vertical:'center'};
  const set=(r,col,v,o)=>{
    o=o||{}; let cell;
    if(v===''||v==null) cell={t:'s',v:''};
    else if(typeof v==='number') cell={t:'n',v:v,z:o.z||'#,##0.00'};
    else cell={t:'s',v:String(v)};
    const st={font:o.font||fnt(10),alignment:o.al||{horizontal:'justify',vertical:'center'}};
    if(o.fill) st.fill=FILL(o.fill);
    if(o.border!==0) st.border=BOX;
    const isDate=typeof v==='number'&&o.z&&/mmm/.test(o.z);
    if(typeof v==='number'&&!isDate) st.alignment={horizontal:'right',vertical:'center',indent:1};
    else if(!o.keep&&o.border!==0&&o.fill!==YELLOW&&o.fill!==tbHex()&&o.fill!==GREEN) st.alignment={horizontal:'center',vertical:'center'};
    cell.s=st; ws[X.utils.encode_cell({r:r,c:col})]=cell;
  };
  const span=(r,c1,c2,v,o)=>{ for(let k=c1;k<=c2;k++) set(r,k,k===c1?v:'',o); if(c2>c1) merges.push({s:{r:r,c:c1},e:{r:r,c:c2}}); };
  const head=(r,labels)=>{ labels.forEach((l,i)=>set(r,i,l,{font:fnt(10,true),fill:YELLOW,al:{horizontal:'center',vertical:'center',wrapText:true}})); H[r]=28; };
  const ts=typeStats(c), sum=(a,f)=>a.reduce((t,x)=>t+f(x),0);
  const groups=ts.map(t=>({t:t,g:c.list.filter(o=>(o.type||'(no type)')===t.name).sort((a,b)=>String(a.sro).localeCompare(String(b.sro),undefined,{numeric:true,sensitivity:'base'}))})).filter(x=>x.g.length);
  let r=0;
  span(r,0,LAST,'SRO REGISTRY (BY SUGAR TYPE)',{font:fnt(16,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=32; r++;
  span(r,0,LAST,COMPANY+'   |   As of '+fd(today())+'   |   Unit: '+S.unit,{font:fnt(10,false,'404040',true),fill:LG,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=20; r+=2;
  span(r,0,LAST,'SUMMARY BY SUGAR TYPE',{font:fnt(12,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=22; r++;
  head(r,['Type of Sugar','No. of SROs','SRO Quantity']); r++;
  groups.forEach(x=>{
    set(r,0,x.t.name,{fill:AMB,font:fnt(10,true)});
    set(r,1,x.g.length,{z:'#,##0',fill:LAMB,al:CEN});
    set(r,2,sum(x.g,o=>o.received),{fill:AMB,font:fnt(11,true,GREEN)});
    r++;
  });
  r++;
  const crops=[...new Set(c.list.map(o=>o.crop).filter(Boolean))].sort().reverse();
  if(crops.length){
    const mx=Math.max(LAST,groups.length);
    span(r,0,mx,'QUANTITY BY CROP YEAR AND SUGAR TYPE',{font:fnt(12,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=22; r++;
    head(r,['Crop Year'].concat(groups.map(x=>x.t.name))); r++;
    crops.forEach((cy,ix)=>{
      const f=ix%2?BAND:'FFFFFF';
      set(r,0,cy,{fill:f,font:fnt(10,true),al:CEN});
      groups.forEach((x,j)=>set(r,1+j,sum(x.g.filter(o=>o.crop===cy),o=>o.received),{fill:f}));
      r++;
    });
    r++;
  }
  groups.forEach(x=>{
    const g=x.g;
    span(r,0,LAST,x.t.name.toUpperCase()+'   |   '+g.length+' SRO'+(g.length>1?'s':''),{font:fnt(12,true,GREEN),fill:tbHex(),al:{horizontal:'left',vertical:'center',indent:1}}); H[r]=24; r++;
    head(r,['SRO Date','Crop Year','SRO Number','Mill Source','SRO Quantity']); r++;
    g.forEach((o,ix)=>{
      const f=ix%2?BAND:'FFFFFF';
      set(r,0,o.date?serial(o.date):'',{z:'dd-mmm-yyyy',fill:f,al:CEN});
      set(r,1,o.crop||'',{fill:f,al:CEN});
      set(r,2,o.sro,{fill:f,font:fnt(10,true)}); set(r,3,o.mill,{fill:f});
      set(r,4,o.received,{fill:f,font:fnt(10,true)});
      r++;
    });
    const o2={fill:AMB,font:fnt(10,true)};
    span(r,0,3,x.t.name+' SUBTOTAL',o2);
    set(r,4,sum(g,o=>o.received),{fill:AMB,font:fnt(11,true,GREEN)}); r+=2;
  });
  const endR=r+1, endC=LAST+2;
  for(let R=0;R<=endR;R++) for(let C=0;C<=endC;C++){ const a=X.utils.encode_cell({r:R,c:C}); if(!ws[a]) ws[a]={t:'s',v:'',s:{fill:FILL(canvasHex())}}; }
  ws['!ref']=X.utils.encode_range({s:{r:0,c:0},e:{r:endR,c:endC}});
  ws['!merges']=merges;
  ws['!cols']=[20,14,18,20,18,6,6].map(w=>({wch:w}));
  ws['!rows']=[]; Object.keys(H).forEach(k=>{ ws['!rows'][+k]={hpt:H[k]}; });
  return ws;
}
function withdrawalSheet(c){
  const X=window.XLSX, ws={}, merges=[], H={};
  const GREEN=brandHex(), LG=lgHex(), AMB='FFE699', LAMB='FFF2CC', BAND='F3F7F4', LAST=13;
  const T={style:'thin',color:{rgb:'BFBFBF'}}, BOX={top:T,bottom:T,left:T,right:T};
  const fnt=(sz,bold,rgb,it)=>({name:'Calibri',sz:sz,bold:!!bold,italic:!!it,color:{rgb:rgb||'000000'}});
  const CEN={horizontal:'center',vertical:'center'};
  const set=(r,col,v,o)=>{
    o=o||{}; let cell;
    if(v===''||v==null) cell={t:'s',v:''};
    else if(typeof v==='number') cell={t:'n',v:v,z:o.z||'#,##0.00'};
    else cell={t:'s',v:String(v)};
    const st={font:o.font||fnt(10),alignment:o.al||{horizontal:'justify',vertical:'center'}};
    if(o.fill) st.fill=FILL(o.fill);
    if(o.border!==0) st.border=BOX;
    const isDate=typeof v==='number'&&o.z&&/mmm/.test(o.z);
    if(typeof v==='number'&&!isDate) st.alignment={horizontal:'right',vertical:'center',indent:1};
    else if(!o.keep&&o.border!==0&&o.fill!==YELLOW&&o.fill!==tbHex()&&o.fill!==GREEN) st.alignment={horizontal:'center',vertical:'center'};
    cell.s=st; ws[X.utils.encode_cell({r:r,c:col})]=cell;
  };
  const span=(r,c1,c2,v,o)=>{ for(let k=c1;k<=c2;k++) set(r,k,k===c1?v:'',o); if(c2>c1) merges.push({s:{r:r,c:c1},e:{r:r,c:c2}}); };
  const head=(r,labels)=>{ labels.forEach((l,i)=>set(r,i,l,{font:fnt(10,true),fill:YELLOW,al:{horizontal:'center',vertical:'center',wrapText:true}})); H[r]=30; };
  const ts=typeStats(c), sum=(a,f)=>a.reduce((t,x)=>t+f(x),0);
  const typeOf=i=>i.type||(c.by[i.sro]&&c.by[i.sro].type)||'(no type)';
  const groups=ts.map(t=>({t:t,g:c.sorted.filter(i=>typeOf(i)===t.name)})).filter(x=>x.g.length);
  let r=0;
  span(r,0,LAST,'WITHDRAWAL (BY SUGAR TYPE)',{font:fnt(16,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=32; r++;
  span(r,0,LAST,COMPANY+'   |   As of '+fd(today())+'   |   Unit: '+S.unit,{font:fnt(10,false,'404040',true),fill:LG,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=20; r+=2;
  span(r,0,3,'SUMMARY BY SUGAR TYPE',{font:fnt(12,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=22; r++;
  head(r,['Type of Sugar','Batch Codes','Quantity Withdrawal','Clients']); r++;
  groups.forEach(x=>{
    set(r,0,x.t.name,{fill:AMB,font:fnt(10,true)});
    set(r,1,x.g.length,{z:'#,##0',fill:LAMB,al:CEN});
    set(r,2,sum(x.g,i=>+i.qty||0),{fill:AMB,font:fnt(11,true,GREEN)});
    set(r,3,new Set(x.g.map(i=>(i.client||'').trim()).filter(Boolean)).size,{z:'#,##0',fill:LAMB,al:CEN});
    r++;
  });
  r++;
  span(r,0,12,'TOTAL WITHDRAWAL PER ATW NUMBER',{font:fnt(12,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=22; r++;
  head(r,['Ref ATW Number','Date','Client','SRO Number','Type of Sugar','Batch Codes','Total Quantity','ATW Source Mill','Total ATW Quantity','ATW Withdrawal Quantity','ATW Balance','DR #','Shipping Date']); r++;
  const amap=Object.create(null); exportAtwRows().forEach(x=>{ amap[String(x.atw||'').trim().toUpperCase()]=x; });
  const am0=Object.create(null), al=[];
  c.sorted.forEach(i=>{ const k=i.atw||'(no ATW)'; if(!am0[k]){ am0[k]={k:k,items:[]}; al.push(am0[k]); } am0[k].items.push(i); });
  al.forEach((a,ix)=>{
    const f=ix%2?BAND:'FFFFFF', it=a.items, uniq=fn=>[...new Set(it.map(fn).filter(Boolean))].join(', ');
    set(r,0,a.k,{fill:f,font:fnt(10,true)});
    set(r,1,it[0].date?serial(it[0].date):'',{z:'dd-mmm-yyyy',fill:f,al:CEN});
    set(r,2,uniq(i=>(i.client||'').trim()),{fill:f}); set(r,3,uniq(i=>i.sro),{fill:f}); set(r,4,uniq(typeOf),{fill:f});
    set(r,5,it.length,{z:'#,##0',fill:f,al:CEN});
    set(r,6,sum(it,i=>+i.qty||0),{fill:AMB,font:fnt(10,true,GREEN)});
    const ra=amap[String(a.k||'').trim().toUpperCase()];
    set(r,7,ra?ra.mill:'',{fill:f}); set(r,8,ra?(+ra.qty||0):'',{fill:f}); set(r,9,ra?ra.out:'',{fill:f}); set(r,10,ra?ra.bal:'',{fill:f,font:fnt(10,true,GREEN)}); set(r,11,ra?ra.dr:'',{fill:f});
    set(r,12,(ra&&ra.ship)?serial(ra.ship):'',{z:'dd-mmm-yyyy',fill:f,al:CEN});
    r++;
  });
  r++;
  groups.forEach(x=>{
    const g=x.g;
    span(r,0,LAST,x.t.name.toUpperCase()+'   |   '+g.length+' batch code'+(g.length>1?'s':''),{font:fnt(12,true,GREEN),fill:tbHex(),al:{horizontal:'left',vertical:'center',indent:1}}); H[r]=24; r++;
    head(r,['Date','SRO Number','Ref ATW Number','Client','SRA Permit No.','Mill Waybill Number','Van # / Truck Plate #','Batch Codes','Quantity per Batch Code','Bill of Lading No.','Vessel','Voy No.','Sailing Date','SRO Balance After This Line']); r++;
    const ag=[], amm=Object.create(null);
    g.forEach(i=>{ const k=i.atw||'(no ATW)'; if(!amm[k]){ amm[k]={k:k,items:[]}; ag.push(amm[k]); } amm[k].items.push(i); });
    let ix=0;
    ag.forEach(a=>{
      a.items.forEach(i=>{
        const f=ix++%2?BAND:'FFFFFF';
        set(r,0,i.date?serial(i.date):'',{z:'dd-mmm-yyyy',fill:f,al:CEN});
        set(r,1,i.sro,{fill:f,font:fnt(10,true)}); set(r,2,i.atw,{fill:f}); set(r,3,i.client,{fill:f});
        set(r,4,i.permit,{fill:f}); set(r,5,i.waybill,{fill:f}); set(r,6,i.van,{fill:f}); set(r,7,i.batch,{fill:f});
        set(r,8,+i.qty||0,{fill:f,font:fnt(10,true)});
        set(r,9,i.bol,{fill:f}); set(r,10,i.vessel,{fill:f}); set(r,11,i.voy,{fill:f});
        set(r,12,i.sail?serial(i.sail):'',{z:'dd-mmm-yyyy',fill:f,al:CEN});
        set(r,13,c.run[i.id]==null?'':c.run[i.id],{fill:f,font:fnt(10,true,GREEN)});
        r++;
      });
      const o4={fill:LAMB,font:fnt(10,true)};
      span(r,0,7,a.k+' TOTAL',o4); set(r,8,sum(a.items,i=>+i.qty||0),{fill:LAMB,font:fnt(10,true,GREEN)}); span(r,9,LAST,'',o4); r++;
    });
    const o2={fill:AMB,font:fnt(10,true)};
    span(r,0,7,x.t.name+' SUBTOTAL',o2);
    set(r,8,sum(g,i=>+i.qty||0),{fill:AMB,font:fnt(11,true,GREEN)});
    span(r,9,LAST,'',o2); r+=2;
  });
  const endR=r+1, endC=LAST+2;
  for(let R=0;R<=endR;R++) for(let C=0;C<=endC;C++){ const a=X.utils.encode_cell({r:R,c:C}); if(!ws[a]) ws[a]={t:'s',v:'',s:{fill:FILL(canvasHex())}}; }
  ws['!ref']=X.utils.encode_range({s:{r:0,c:0},e:{r:endR,c:endC}});
  ws['!merges']=merges;
  ws['!cols']=[20,18,17,20,17,18,18,16,16,18,18,10,14,18,6,6].map(w=>({wch:w}));
  ws['!rows']=[]; Object.keys(H).forEach(k=>{ ws['!rows'][+k]={hpt:H[k]}; });
  return ws;
}
function clientSummarySheet(c){
  const X=window.XLSX, ws={}, merges=[], H={};
  const GREEN=brandHex(), LG=lgHex(), AMB='FFE699', LAMB='FFF2CC', BAND='F3F7F4';
  const T={style:'thin',color:{rgb:'BFBFBF'}}, BOX={top:T,bottom:T,left:T,right:T};
  const fnt=(sz,bold,rgb,it)=>({name:'Calibri',sz:sz,bold:!!bold,italic:!!it,color:{rgb:rgb||'000000'}});
  const CEN={horizontal:'center',vertical:'center',wrapText:true};
  const set=(r,col,v,o)=>{
    o=o||{}; let cell;
    if(v===''||v==null) cell={t:'s',v:''};
    else if(typeof v==='number') cell={t:'n',v:v,z:o.z||'#,##0.00'};
    else cell={t:'s',v:String(v)};
    const st={font:o.font||fnt(10),alignment:o.al||{horizontal:'justify',vertical:'center'}};
    if(o.fill) st.fill=FILL(o.fill);
    if(o.border!==0) st.border=BOX;
    const isDate=typeof v==='number'&&o.z&&/mmm/.test(o.z);
    if(typeof v==='number'&&!isDate) st.alignment={horizontal:'right',vertical:'center',indent:1};
    else if(!o.keep&&o.border!==0&&o.fill!==YELLOW&&o.fill!==tbHex()&&o.fill!==GREEN) st.alignment={horizontal:'center',vertical:'center'};
    cell.s=st; ws[X.utils.encode_cell({r:r,c:col})]=cell;
  };
  const span=(r,c1,c2,v,o)=>{ for(let k=c1;k<=c2;k++) set(r,k,k===c1?v:'',o); if(c2>c1) merges.push({s:{r:r,c:c1},e:{r:r,c:c2}}); };
  const head=(r,labels)=>{ labels.forEach((l,i)=>set(r,i,l,{font:fnt(10,true),fill:YELLOW,al:CEN})); H[r]=30; };
  const D=d=>d?serial(d):'';
  const DZ={z:'dd-mmm-yyyy'};
  const cs=clientStats(), ts=typeStats(c), sum=(a,f)=>a.reduce((t,x)=>t+f(x),0);
  const typeOf=i=>i.type||(c.by[i.sro]&&c.by[i.sro].type)||'(no type)';
  const ncols=Math.max(7,ts.length+5), LAST=ncols-1;
  const dcount=items=>new Set(items.map(i=>i.atw||i.waybill||i.id)).size;
  const tot=sum(cs,k=>k.total);
  let r=0;
  span(r,0,LAST,'CLIENT SUMMARY (BY SUGAR TYPE)',{font:fnt(16,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=32; r++;
  span(r,0,LAST,COMPANY+'   |   As of '+fd(today())+'   |   Unit: '+S.unit+'   |   Clients served: '+cs.length,{font:fnt(10,false,'404040',true),fill:LG,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=20; r+=2;
  /* 1) matrix: client x sugar type */
  span(r,0,LAST,'WITHDRAWAL PER CLIENT, BY SUGAR TYPE',{font:fnt(12,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=22; r++;
  head(r,['Client'].concat(ts.map(t=>t.name),['Total Withdrawal','% of Total','Deliveries','Last Withdrawal'])); r++;
  cs.forEach((k,ix)=>{
    const f=ix%2?BAND:'FFFFFF';
    set(r,0,k.name,{fill:f,font:fnt(10,true)});
    ts.forEach((t,j)=>set(r,1+j,sum(k.items.filter(i=>typeOf(i)===t.name),i=>+i.qty||0),{fill:f}));
    const b=1+ts.length;
    set(r,b,k.total,{fill:AMB,font:fnt(11,true,GREEN)});
    set(r,b+1,tot?k.total/tot:0,{z:'0.00%',fill:f});
    set(r,b+2,dcount(k.items),{z:'#,##0',fill:f});
    set(r,b+3,D(k.last),{z:'dd-mmm-yyyy',fill:f});
    r++;
  });
  r++;
  /* 2) detail: one row per batch code, by sugar type, per client */
  span(r,0,LAST,'SUGAR TYPE PER CLIENT (DETAIL BY BATCH CODE)',{font:fnt(12,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=22; r+=2;
  cs.forEach(k=>{
    const nd=dcount(k.items);
    span(r,0,5,k.name.toUpperCase()+'   |   '+nd+' deliver'+(nd===1?'y':'ies')+'   |   '+k.lines+' batch code'+(k.lines===1?'':'s'),{font:fnt(12,true,GREEN),fill:tbHex(),al:{horizontal:'left',vertical:'center',indent:1}}); H[r]=24; r++;
    head(r,['Type of Sugar','SRO Number','Ref ATW Number','Batch Code','Quantity Withdrawal','Date']); r++;
    ts.forEach(t=>{
      const it=k.items.filter(i=>typeOf(i)===t.name).sort((x,y)=>x.date<y.date?-1:x.date>y.date?1:x.seq-y.seq);
      if(!it.length) return;
      it.forEach((i,ix)=>{
        const f=ix%2?BAND:'FFFFFF';
        set(r,0,t.name,{fill:f,font:fnt(10,true)}); set(r,1,i.sro,{fill:f}); set(r,2,i.atw,{fill:f});
        set(r,3,i.batch||'(no batch code)',{fill:f,font:fnt(10,true)});
        set(r,4,+i.qty||0,{fill:f});
        set(r,5,D(i.date),{z:'dd-mmm-yyyy',fill:f});
        r++;
      });
      const o3={fill:LAMB,font:fnt(10,true)};
      span(r,0,3,t.name+' SUBTOTAL',o3); set(r,4,sum(it,i=>+i.qty||0),{fill:LAMB,font:fnt(10,true,GREEN)}); set(r,5,'',o3); r++;
    });
    const o2={fill:AMB,font:fnt(10,true)};
    span(r,0,3,k.name+' TOTAL',o2); set(r,4,k.total,{fill:AMB,font:fnt(11,true,GREEN)}); set(r,5,'',o2);
    r+=2;
  });
  const endR=r+1, endC=ncols+1;
  for(let R=0;R<=endR;R++) for(let C=0;C<=endC;C++){ const a=X.utils.encode_cell({r:R,c:C}); if(!ws[a]) ws[a]={t:'s',v:'',s:{fill:FILL(canvasHex())}}; }
  ws['!ref']=X.utils.encode_range({s:{r:0,c:0},e:{r:endR,c:endC}});
  ws['!merges']=merges;
  ws['!cols']=[]; for(let C=0;C<=endC;C++) ws['!cols'].push({wch:C===0?26:C<=ncols-1?18:6});
  ws['!rows']=[]; Object.keys(H).forEach(k=>{ ws['!rows'][+k]={hpt:H[k]}; });
  return ws;
}
function atwSheetFor(onlyNS){
  const X=window.XLSX, ws={}, merges=[], H={};
  const GREEN=brandHex(), LG=lgHex(), BAND='F3F7F4', NSF='FFC7CE', NSC='9C0006';
  const T={style:'thin',color:{rgb:'BFBFBF'}}, BOX={top:T,bottom:T,left:T,right:T};
  const fnt=(sz,bold,rgb,it)=>({name:'Calibri',sz:sz,bold:!!bold,italic:!!it,color:{rgb:rgb||'000000'}});
  const set=(r,col,v,o)=>{
    o=o||{}; let cell;
    if(v===''||v==null) cell={t:'s',v:''};
    else if(typeof v==='number') cell={t:'n',v:v,z:o.z||'#,##0.00'};
    else cell={t:'s',v:String(v)};
    const isDate=typeof v==='number'&&o.z&&/mmm/.test(o.z);
    const al=o.al||((typeof v==='number'&&!isDate)?{horizontal:'right',vertical:'center',indent:1}:{horizontal:'center',vertical:'center'});
    const st={font:o.font||fnt(10),alignment:al};
    if(o.fill) st.fill=FILL(o.fill);
    if(o.border!==0) st.border=BOX;
    cell.s=st; ws[X.utils.encode_cell({r:r,c:col})]=cell;
  };
  const span=(r,c1,c2,v,o)=>{ for(let k=c1;k<=c2;k++) set(r,k,k===c1?v:'',o); if(c2>c1) merges.push({s:{r:r,c:c1},e:{r:r,c:c2}}); };
  const all=exportAtwRows().sort((x,y)=>natCmp(x.atw,y.atw)), ns=all.filter(r=>!r.shipped), rows=onlyNS?ns:all;
  const LAST=8; let r=0;
  span(r,0,LAST,onlyNS?'ATW NOT SHIPPED':'ATW REGISTRY',{font:fnt(18,true,'FFFFFF'),fill:GREEN,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=34; r++;
  span(r,0,LAST,COMPANY+'   |   As of '+fd(today())+'   |   ATWs: '+all.length+'   |   Not shipped: '+ns.length+'   |   Shipped: '+(all.length-ns.length),{font:fnt(10,false,'404040',true),fill:LG,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=20; r++;
  span(r,0,LAST,'Rows highlighted in red are ATWs that have not been shipped (no shipping date).',{font:fnt(10,true,NSC),fill:NSF,al:{horizontal:'left',vertical:'center',indent:1},border:0}); H[r]=20; r+=2;
  ['ATW No.','Source Mill','Total ATW Quantity','Withdrawal Quantity','DR #','Shipping Date','Sailing Date','Balance','Status'].forEach((l,i)=>set(r,i,l,{font:fnt(10,true),fill:YELLOW,al:{horizontal:'center',vertical:'center',wrapText:true}})); H[r]=28; r++;
  if(!rows.length){ span(r,0,LAST,onlyNS?'All ATWs have been shipped.':'No ATWs recorded yet.',{font:fnt(11,true,'006100'),fill:'C6EFCE',al:{horizontal:'center',vertical:'center'}}); r++; }
  rows.forEach((a,ix)=>{
    const f=a.shipped?(ix%2?BAND:'FFFFFF'):NSF, ft=a.shipped?fnt(10):fnt(10,true,NSC);
    set(r,0,a.atw,{fill:f,font:a.shipped?fnt(10,true):ft}); set(r,1,a.mill,{fill:f,font:ft});
    set(r,2,+a.qty||0,{fill:f,font:ft}); set(r,3,a.out,{fill:f,font:ft}); set(r,4,a.dr,{fill:f,font:ft});
    set(r,5,a.ship?serial(a.ship):'',{z:'dd-mmm-yyyy',fill:f,font:ft,al:{horizontal:'center',vertical:'center'}});
    set(r,6,a.sail?serial(a.sail):'',{z:'dd-mmm-yyyy',fill:f,font:ft,al:{horizontal:'center',vertical:'center'}});
    set(r,7,a.bal,{fill:f,font:a.shipped?fnt(10,true):ft});
    if(!a.shipped) set(r,8,'NOT SHIPPED',{fill:'C00000',font:fnt(10,true,'FFFFFF')});
    else if(a.bal>0) set(r,8,'Shipped - balance left',{fill:'FFEB9C',font:fnt(10,true,'9C5700')});
    else set(r,8,'Shipped',{fill:'C6EFCE',font:fnt(10,true,'006100')});
    r++;
  });
  const endR=r+1, endC=LAST+2;
  for(let R=0;R<=endR;R++) for(let C=0;C<=endC;C++){ const a=X.utils.encode_cell({r:R,c:C}); if(!ws[a]) ws[a]={t:'s',v:'',s:{fill:FILL(canvasHex())}}; }
  ws['!ref']=X.utils.encode_range({s:{r:0,c:0},e:{r:endR,c:endC}});
  ws['!merges']=merges;
  ws['!cols']=[18,22,18,18,16,16,16,16,24,6,6].map(w=>({wch:w}));
  ws['!rows']=[]; Object.keys(H).forEach(k=>{ ws['!rows'][+k]={hpt:H[k]}; });
  return ws;
}
let exportingXlsx=false;
async function exportXlsx(company=CO,atwOnly=false){
  if(!ready||exportingXlsx||(readOnly&&atwOnly))return;
  exportingXlsx=true;
  const button=document.querySelector('[data-act="'+(atwOnly?'atwx':'xlsx')+'"]'+(readOnly?'':'[data-company="'+company+'"]'));
  const label=button?.innerHTML;
  if(button){button.disabled=true;button.textContent='Preparing Excel…';}
  try{
    const module=await import('xlsx-js-style');
    window.XLSX=module.default||module;
    const previous=S,previousCompany=COMPANY,previousApp=APPNAME;
    let wb;
    try{S=company===CO?S:companyInventory(cloudDocument,company,blank); COMPANY=companyName(company).toUpperCase(); APPNAME=COMPANY+' Sugar Inventory Monitoring'; wb=xlsxBook(atwOnly);}
    finally{S=previous;COMPANY=previousCompany;APPNAME=previousApp;}
    const buf=window.XLSX.write(wb,{bookType:'xlsx',type:'array'});
    await saveFile(companyName(company)+(atwOnly?' - ATW Registry.xlsx':' - Sugar Inventory Monitoring.xlsx'),buf);
  }catch(error){toast('Excel export could not finish. Please try again.');}
  finally{exportingXlsx=false;if(button){button.disabled=false;button.innerHTML=label;}}
}
function parseCSV(t){
  t=t.replace(/^\ufeff/,''); const rows=[]; let row=[],cur='',q=false;
  for(let i=0;i<t.length;i++){ const ch=t[i];
    if(q){ if(ch==='"'){ if(t[i+1]==='"'){cur+='"';i++;} else q=false; } else cur+=ch; }
    else if(ch==='"') q=true; else if(ch===','){ row.push(cur);cur=''; }
    else if(ch==='\n'||ch==='\r'){ if(ch==='\r'&&t[i+1]==='\n') i++; row.push(cur);cur=''; rows.push(row);row=[]; }
    else cur+=ch; }
  if(cur!==''||row.length){ row.push(cur); rows.push(row); }
  return rows.filter(r=>r.some(x=>String(x).trim()!==''));
}
function normDate(v){
  v=String(v||'').trim(); if(/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  let m=v.match(/^(\d{1,2})[-\/ ]([A-Za-z]{3})[A-Za-z]*[-\/ ,]*(\d{4})$/);
  if(m){ const mi=M3.map(x=>x.toLowerCase()).indexOf(m[2].toLowerCase()); if(mi>=0) return m[3]+'-'+pad(mi+1)+'-'+pad(m[1]); }
  m=v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); if(m) return m[3]+'-'+pad(m[1])+'-'+pad(m[2]);
  const d=new Date(v); if(!isNaN(d)) return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
  return '';
}
async function importCSV(text){
  const rows=parseCSV(text); if(rows.length<2) return 'The file has no data rows.';
  const H=rows[0].map(h=>h.trim().toLowerCase()), ix=n=>H.indexOf(n.toLowerCase());
  const companyColumn=ix('Company');
  if(companyColumn>=0&&rows.slice(1).some(row=>{const label=String(row[companyColumn]||'').trim().toLowerCase();return label&&label!==CO&&label!==companyName(CO).toLowerCase();}))return 'This CSV contains another or unknown company. Import one company at a time into the matching selected company.';
  const num=v=>parseFloat(String(v||'').replace(/,/g,''));
  const unitColumn=ix('Unit');
  if(unitColumn>=0&&rows.slice(1).some(r=>r[unitColumn]&&r[unitColumn]!==S.unit&&(!unitWeight(r[unitColumn])||!unitWeight(S.unit))))return 'The CSV unit cannot be converted to this inventory unit. Use a supported unit or a file in '+S.unit+'.';
  const importedQty=(row,column)=>{const value=num(row[column]),label=unitColumn>=0?row[unitColumn]:'';if(!Number.isFinite(value))return value;try{return label&&label!==S.unit?convertQuantity(value,unitWeight(label),unitWeight(S.unit)):value;}catch{return NaN;}};
  const ixa=(...n)=>{ for(const x of n){ const k=ix(x); if(k>=0) return k; } return -1; };
  if(ix('Ref ATW Number')>=0){
    const ci={date:ix('Date'),sro:ix('SRO Number'),atw:ix('Ref ATW Number'),type:ix('Type of Sugar'),client:ix('Client'),permit:ix('SRA Permit No.'),waybill:ix('Mill Waybill Number'),batch:ix('Batch Codes'),qty:ix('Quantity per Batch Code'),bol:ixa('Bill of Lading No.','Bill of Lading #','Bill of Lading','B/L No.'),vessel:ix('Vessel'),voy:ixa('Voy No.','Voy No','Voyage No.'),sail:ix('Sailing Date'),van:ixa('Van # / Truck Plate #','Van #','Truck Plate #','Van/Truck Plate #')};
    if(ci.date<0||ci.sro<0||ci.qty<0) return 'Issuance CSV needs Date, SRO Number and Quantity per Batch Code columns.';
    let n=0,skip=0; const g=(r,k)=>ci[k]>=0?String(r[ci[k]]||'').trim():'';
    rows.slice(1).forEach(r=>{ const qty=importedQty(r,ci.qty), sro=g(r,'sro'), date=normDate(r[ci.date]);
      if(!sro||!(qty>0)||!date){ skip++; return; }
      S.issues.push({id:uid(),seq:++S.seq,date,sro,atw:g(r,'atw'),type:g(r,'type'),client:g(r,'client'),permit:g(r,'permit'),waybill:g(r,'waybill'),van:g(r,'van'),batch:g(r,'batch'),qty,bol:g(r,'bol'),vessel:g(r,'vessel'),voy:g(r,'voy'),sail:(ci.sail>=0&&String(r[ci.sail]||'').trim())?normDate(r[ci.sail]):''}); n++;
      const cl=g(r,'client'); if(cl&&!S.clients.includes(cl)) S.clients.push(cl); });
    if(!await save()) return; return 'Imported '+n+' issuance line'+(n===1?'':'s')+(skip?', skipped '+skip+' incomplete':'')+'.';
  }
  const ci={date:ix('SRO Date'),sro:ix('SRO Number'),type:ix('Type of Sugar'),mill:ix('Mill Source'),qty:ix('Quantity'),crop:ix('Crop Year')};
  if(ci.date<0||ci.sro<0||ci.qty<0) return 'SRO quantity CSV needs SRO Date, SRO Number and Quantity columns.';
  let n=0,skip=0,dup=0; const g=(r,k)=>ci[k]>=0?String(r[ci[k]]||'').trim():'';
  rows.slice(1).forEach(r=>{ const qty=importedQty(r,ci.qty), sro=g(r,'sro'), date=normDate(r[ci.date]);
    if(!sro||!(qty>=0)||!date){ skip++; return; }
    if(S.receipts.some(x=>x.sro===sro)){ dup++; return; }
    S.receipts.push({id:uid(),date,sro,type:g(r,'type'),mill:g(r,'mill'),qty,crop:g(r,'crop')}); n++; });
  if(!await save()) return; return 'Imported '+n+' SRO'+(n===1?'':'s')+(dup?', skipped '+dup+' duplicate SRO':'')+(skip?', skipped '+skip+' incomplete':'')+'.';
}
let fileMode='',fileTarget=null;
function pickFile(mode,accept){ fileMode=mode;fileTarget={owner:accountId,company:CO,scope:transferScope}; const f=$('#file'); f.accept=accept; f.value=''; f.click(); }
$('#file').addEventListener('change',async e=>{
 if(!ready||saving||readOnly)return;
 const file=e.target.files&&e.target.files[0];if(!file)return;
 const mode=fileMode;
 const target=fileTarget||{owner:accountId,company:CO,scope:transferScope};
 const current=()=>target.owner===accountId&&target.company===CO&&ready&&!readOnly&&!saving;
 let text;try{text=await file.text();}catch{toast('Could not read that file.');return;}
 if(!current()){toast('The account or company changed. Open import or restore again.');return;}
 if(mode==='import'){const message=await importCSV(text);if(message)toast(message);render();return;}
 if(mode!=='restore')return;
 let fileData,prepared;
 try{fileData=JSON.parse(text);prepared=prepareScopedRestore(fileData,CO,target.scope,blank);}
 catch(error){toast(error instanceof SyntaxError?'That is not a valid JSON backup.':error.message);return;}
 const describe=(inventory)=>inventory.receipts.length+' SRO quantities and '+inventory.issues.length+' withdrawal lines';
 const message=target.scope==='both'?'Replace BOTH company inventories? '+COMPANIES.map(company=>company.name+': '+describe(companyInventory(prepared.document,company.id,blank))).join('; ')+'.':
  'Replace only '+companyName(CO)+' with '+describe(prepared.inventory)+'? '+companyName(CO==='oil'?'sugar':'oil')+' stays unchanged.';
 if(!await ask('Restore backup',message,'Restore',true))return;
 if(!current()){toast('The account or company changed. Open restore again.');return;}
 S=prepared.inventory;
 if(!await save({operation:'json_restore',document:prepared.document}))return;
 render();toast(target.scope==='both'?'Both company inventories restored':'Company backup restored');
});

/* ---------- sample data ---------- */
async function loadSample(){
  const R=[['2026-09-01','SRO-2026-001','Raw Sugar','Mill A',10000],['2026-09-03','SRO-2026-002','Refined Sugar','Mill B',8000],['2026-09-08','SRO-2026-003','Washed Sugar','Mill C',6000],['2026-09-10','SRO-2026-004','Raw Sugar','Mill A',12000],['2026-09-15','SRO-2026-005','Refined Sugar','Mill D',5000],['2026-09-18','SRO-2026-006','Raw Sugar','Mill B',9000],['2026-09-22','SRO-2026-007','Washed Sugar','Mill C',4000],['2026-09-25','SRO-2026-008','Refined Sugar','Mill A',7000]];
  const T=Object.create(null); R.forEach(r=>T[r[1]]=r[2]);
  const I=[['09-02','001','0001','Client A',[['B-0901-A',1500],['B-0901-B',1500]]],['09-04','002','0002','Client B',[['B-0903-A',2000],['B-0903-B',1000]]],['09-05','001','0003','Client C',[['B-0901-C',2000]]],['09-09','003','0004','Client A',[['B-0908-A',1200],['B-0908-B',1300]]],['09-12','004','0005','Client D',[['B-0910-A',3000],['B-0910-B',2500]]],['09-14','002','0006','Client E',[['B-0903-C',1800]]],['09-16','005','0007','Client B',[['B-0915-A',2500],['B-0915-B',2500]]],['09-19','006','0008','Client C',[['B-0918-A',2000],['B-0918-B',1500]]],['09-20','001','0009','Client D',[['B-0901-D',1000]]],['09-23','004','0010','Client A',[['B-0910-C',2000]]],['09-24','003','0011','Client F',[['B-0908-C',1500]]],['09-26','006','0012','Client E',[['B-0918-C',2500]]],['09-27','007','0013','Client B',[['B-0922-A',1000],['B-0922-B',1000]]],['09-28','002','0014','Client F',[['B-0903-D',1200]]],['09-29','008','0015','Client C',[['B-0925-A',1500]]],['09-30','004','0016','Client E',[['B-0910-D',1500]]],['09-30','001','0017','Client B',[['B-0901-E',1000]]]];
  const SH={'0005':{bol:'BL-MNL-88101',vessel:'MV Pacific Star',voy:'V.012',sail:'2026-09-15'},'0010':{bol:'BL-MNL-88117',vessel:'MV Visayas Trader',voy:'V.044',sail:'2026-09-25'},'0016':{bol:'BL-MNL-88130',vessel:'MV Pacific Star',voy:'V.013',sail:'2026-10-03'}};
  S=blank();
  R.forEach(r=>S.receipts.push({id:uid(),date:r[0],crop:'2026-2027',sro:r[1],type:r[2],mill:r[3],qty:r[4]}));
  I.forEach(x=>{ const sro='SRO-2026-'+x[1]; x[4].forEach(b=>S.issues.push(Object.assign({id:uid(),seq:++S.seq,date:'2026-'+x[0],sro,atw:'ATW-2026-'+x[2],type:T[sro],client:x[3],permit:'SRA-P-'+x[2],waybill:'WB-'+(1000+ +x[2]),batch:b[0],qty:b[1]},SH[x[2]]||{}))); if(!S.clients.includes(x[3])) S.clients.push(x[3]); });
  if(!await save()) return false; render(); return true;
}

/* ---------- overview, reporting and directory ---------- */
let deliveryFilter={query:'',from:'',to:'',client:''}, clientQuery='';
let reportFilter={from:today().slice(0,7)+'-01',to:today(),type:''};
function refreshPreservingInput(id){
 const input=$('#'+id), position=input.selectionStart;
 render(); const next=$('#'+id); next.focus(); if(position!==null)next.setSelectionRange(position,position);
}
const options=(values,selected,empty)=>'<option value="">'+empty+'</option>'+values.map(v=>'<option value="'+esc(v)+'"'+(v===selected?' selected':'')+'>'+esc(v)+'</option>').join('');
function deliveryFilters(){
 return '<div class="filter-panel"><label class="f wide">Find deliveries<input id="deliveryQuery" type="search" value="'+esc(deliveryFilter.query)+'" placeholder="ATW, SRO, client, batch, vessel…"></label><label class="f">From<input type="date" data-delivery="from" value="'+esc(deliveryFilter.from)+'"></label><label class="f">To<input type="date" data-delivery="to" value="'+esc(deliveryFilter.to)+'"></label><label class="f wide">Client<select data-delivery="client">'+options(knownClients(),deliveryFilter.client,'All clients')+'</select></label><button class="btn" data-act="resetDelivery">Clear filters</button></div>';
}
function vDashboard(){
 const rows=readOnly?[]:atwRows(S);
 const unshipped=rows.filter(row=>!row.shipped);
 const shippedCount=rows.length-unshipped.length;
 const atwCard=(key,label,count)=>'<button type="button" class="tc'+(key==='pending'?' warn':'')+'" data-act="gotoAtw" data-filter="'+key+'"><b>'+label+'</b><span class="num">'+count+'</span><small>ATW'+(count===1?'':'s')+' · tap to view</small></button>';
 return '<section id="inventoryCharts" class="admin-statistics" aria-label="Dashboard charts"></section>'+
   (rows.length?'<section class="atw-registry" aria-label="ATW shipping summary"><div class="sec"><h2>ATW shipping summary</h2><button class="btn" data-act="tab" data-tab="atw">Open ATW Registry</button></div>'+
     '<div class="tcards">'+atwCard('pending','Not shipped',unshipped.length)+atwCard('shipped','Shipped',shippedCount)+'</div>'+
     '<div id="atwMillChart"></div>'+
     '<div class="sec"><h3 class="atw-ns-heading">ATWs not shipped</h3></div>'+
     (unshipped.length?'<div class="card atw-ns-card"><div class="tabwrap" tabindex="0" role="region" aria-label="ATWs not shipped"><table class="led"><thead><tr><th>ATW No.</th><th>Source mill</th><th class="r">ATW qty</th><th>DR #</th></tr></thead><tbody>'+
       unshipped.slice(0,8).map(a=>'<tr data-act="editAtw" data-id="'+esc(a.id)+'"><td><b>'+esc(a.atw)+'</b></td><td>'+esc(a.mill||'-')+'</td><td class="r">'+nf(a.quantity)+'</td><td>'+esc(a.dr||'-')+'</td></tr>').join('')+
       '</tbody></table></div>'+(unshipped.length>8?'<div class="atw-ns-more"><button type="button" class="btn" data-act="gotoAtw" data-filter="pending">View all '+unshipped.length+' not shipped</button></div>':'')+'</div>':
       '<div class="card atw-all-shipped">All ATWs have been shipped.</div>')+
     '</section>':'');
}

let atwFilter='all', atwQuery='';
function vAtw(){
 const rows=atwRows(S), pending=rows.filter(row=>!row.shipped).length;
 const filter=(key,label,count)=>'<button type="button" class="tc'+(key==='pending'?' warn':'')+(key===atwFilter?' on':'')+'" data-act="atwFilter" data-filter="'+key+'" aria-pressed="'+(key===atwFilter)+'"><b>'+label+'</b><span class="num">'+count+'</span></button>';
 return '<section class="atw-registry" aria-label="ATW Registry">'+
   '<button class="btn primary block" type="button" data-act="newAtw">New ATW</button>'+
   '<div class="sec"><h2>ATW Registry</h2><span class="hint">'+rows.length+' logged</span></div>'+
   (rows.length?'<div class="tcards">'+filter('pending','Not shipped',pending)+filter('shipped','Shipped',rows.length-pending)+
   (atwFilter==='all'?'':filter('all','Show all',rows.length))+'</div>'+
   '<div class="search"><input id="atwQuery" type="search" aria-label="Search ATW registry" placeholder="Search ATW no., mill, DR #" value="'+esc(atwQuery)+'"></div>'+
   '<div id="atwList" class="atw-list" role="region" aria-label="ATW records">'+atwCards(rows)+'</div>':
   '<div class="empty"><b>No ATWs recorded yet.</b>Add an ATW to track its source mill, quantity, DR #, shipping date, and sailing date.</div>')+'</section>';
}

function formatSailingDates(dates){
 return (dates||[]).map(date=>/^\d{4}-\d{2}-\d{2}$/.test(date)?fd(date):date).join(', ');
}

function atwCards(rows){
 const needle=atwQuery.trim().toLowerCase();
 const matches=rows.filter(row=>(atwFilter==='all'||!!row.shipped===(atwFilter==='shipped'))&&
   [row.atw,row.mill,row.dr,row.ship,...row.sailingDates,formatSailingDates(row.sailingDates)].join(' ').toLowerCase().includes(needle));
 if(!matches.length)return '<div class="empty">No ATW matches.</div>';
 return matches.map(row=>{
   const sailingLabel=row.sail?fd(row.sail)+(row.sailingDates.length>1?' (+'+(row.sailingDates.length-1)+' more)':''):'Not yet';
   return '<button type="button" class="card atw-card'+(row.shipped?'':' atw-pending')+'" data-act="editAtw" data-id="'+esc(row.id)+'" aria-label="Edit ATW '+esc(row.atw)+'">'+
     '<div class="row"><span class="sro-no">'+esc(row.atw)+'</span><span class="chip '+(!row.shipped?'over':row.balance>0?'low':'ok')+'">'+esc(row.status)+'</span></div>'+
     '<div class="sub">'+esc(row.mill||'No source mill')+' · DR # '+esc(row.dr||'—')+' · '+(row.ship?'Shipped '+fd(row.ship):'Not yet shipped')+'</div>'+
     '<div class="nums"><div><span>Total ATW qty</span><b>'+nf(row.quantity)+'</b></div>'+
     '<div><span>Withdrawal qty</span><b>'+nf(row.withdrawn)+'</b></div>'+
     '<div class="bal"><span>Balance</span><b>'+nf(row.balance)+'</b></div></div>'+
     '<div class="kv"><span>Manual <b>'+nf(row.manual)+'</b></span><span>From Withdrawal tab <b>'+nf(row.linked)+'</b></span><span>Sailing date <b>'+esc(sailingLabel)+'</b></span></div></button>';
 }).join('');
}

function updateAtwForm(form){
 if(!form)return;
 const summary=withdrawalSummaryForAtw(S.issues,form.elements.atw.value);
 const qty=Number(form.elements.qty.value)||0;
 const manual=Number(form.elements.wd.value)||0;
 const out=Number((manual+summary.linked).toFixed(6));
 const balance=Number((qty-out).toFixed(6));
 const shipped=!!form.elements.ship.value;
 const sailing=formatSailingDates(summary.sailingDates);
 form.elements.linkedQty.value=nf(summary.linked);
 form.elements.totalQty.value=nf(out);
 form.elements.balanceQty.value=nf(balance);
 form.elements.sailingDates.value=sailing||'None yet';
 const info=$('#atwBalance');
 info.className='info'+((shipped&&balance>=0)?'':' bad');
 info.innerHTML='Status: <b>'+(shipped?'Shipped':'NOT SHIPPED')+'</b>'+(balance<0?' · withdrawal is more than the total ATW quantity':'')+'<br><span class="hint">Total withdrawal = manual quantity + Withdrawal-tab lines that use this Ref ATW number. Balance = total ATW quantity less total withdrawal.</span>';
}

function openAtw(id){
 const row=atwRows(S).find(item=>item.id===id);
 if(id&&!row)return;
 openSheet(sheetHead(row?'Edit ATW':'New ATW')+
   '<form id="fAtw" data-id="'+esc(id||'')+'">'+
   '<label class="f">ATW No.<input name="atw" required value="'+esc(row?.atw)+'"></label>'+
   '<label class="f">Source mill<input name="mill" value="'+esc(row?.mill)+'"></label>'+
   '<div class="two"><label class="f">Total ATW Quantity<input name="qty" type="number" min="0" step="any" required value="'+esc(row?.qty)+'"></label>'+
   '<label class="f">DR #<input name="dr" value="'+esc(row?.dr)+'"></label></div>'+
   '<label class="f">Shipping date<input type="date" name="ship" value="'+esc(row?.ship)+'"></label>'+
   '<p class="hint">Leave the shipping date blank for an ATW that has yet to ship.</p>'+
   '<div class="two"><label class="f">Withdrawal qty (manual)<input name="wd" type="number" min="0" step="any" value="'+esc(row?.manual?row.manual:'')+'" placeholder="0"></label>'+
   '<label class="f">From Withdrawal tab (auto)<input name="linkedQty" type="text" readonly tabindex="-1"></label></div>'+
   '<div class="two"><label class="f">Total withdrawal (auto)<input name="totalQty" type="text" readonly tabindex="-1"></label>'+
   '<label class="f">Balance (auto)<input name="balanceQty" type="text" readonly tabindex="-1"></label></div>'+
   '<label class="f">Sailing date (auto, from Withdrawal tab)<input name="sailingDates" type="text" readonly tabindex="-1"></label>'+
   '<div class="info" id="atwBalance" role="status"></div>'+
   '<div class="err" role="alert" id="atwError"></div><div class="btns">'+
   (row?'<button type="button" class="btn danger" data-act="deleteAtw" data-id="'+esc(id)+'">Delete ATW</button>':'')+
   '<button class="btn primary" type="submit">Save ATW</button></div></form>');
 updateAtwForm($('#fAtw'));
}

async function saveAtw(form){
 const fields=new FormData(form);
 const field=name=>String(fields.get(name)??'').trim();
 const id=form.dataset.id||uid();
 const atw=field('atw'), qty=Number(field('qty'));
 const wd=field('wd')===''?0:Number(field('wd'));
 const summary=withdrawalSummaryForAtw(S.issues,atw);
 const rows=atwRows(S);
 const existing=rows.find(row=>row.id===form.dataset.id);
 if(form.dataset.id&&!existing){
   $('#atwError').textContent='This ATW was removed. Close this form and add a new ATW if needed.';
   return;
 }
 if(!atw||!field('qty')||!Number.isFinite(qty)||qty<0){
   $('#atwError').textContent='Enter an ATW number and a valid quantity.';
   return;
 }
 if(!Number.isFinite(wd)||wd<0){
   $('#atwError').textContent='Enter a manual withdrawal quantity of zero or more.';
   return;
 }
 const sameNumber=row=>String(row.atw).trim().toUpperCase()===atw.toUpperCase();
 const duplicate=(!existing||!sameNumber(existing))&&rows.some(row=>row.id!==id&&sameNumber(row));
 if(duplicate&&!await ask('Duplicate ATW No.',
   atw+' is already in this registry. Save another record with this number?','Save anyway'))return;
 const totalOut=Number((wd+summary.linked).toFixed(6));
 if(totalOut>qty&&!await ask('Withdrawal exceeds total',
   'This ATW will have a negative balance of '+nf(qty-totalOut)+'. Save anyway?','Save anyway'))return;
 const stored=Array.isArray(S.atws)?S.atws:[];
 S.atws=[...stored.filter(row=>row?.id!==id),
   {id,atw,mill:field('mill'),qty,wd,dr:field('dr'),ship:field('ship')}];
 const saved=await save();
 if(!saved){
   if(form.isConnected)$('#atwError').textContent='The ATW was not saved. Your entries are still here. Select Save ATW to retry.';
   return;
 }
 atwFilter='all';atwQuery='';
 closeSheet();render();toast('ATW saved');
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')void activity.flush();});
window.addEventListener('pagehide',()=>void activity.flush());
window.addEventListener('pageshow',e=>{if(e.persisted)trackPage(activityPage);});
window.addEventListener('online',()=>void activity.flush());
/* ---------- events ---------- */
document.addEventListener('click',async e=>{
  if(!ready||saving) return; const t=e.target.closest('[data-act]'); if(!t) return; const a=t.dataset.act, d=t.dataset;
  if(readOnly&&!['tab','filter','sro','client','company','setCompany','close','resetDelivery','xlsx'].includes(a))return;
  switch(a){
    case 'atwFilter': atwFilter=d.filter;render();$('#main [data-filter="'+atwFilter+'"]')?.focus();break;
    case 'gotoAtw': if(readOnly)break; atwFilter=d.filter||'all'; tab='atw'; adminView=false; rememberNavigation(); closeSheet(); render(); trackPage(tab); window.scrollTo(0,0); break;
    case 'newAtw': openAtw();break;
    case 'editAtw': openAtw(d.id);break;
    case 'deleteAtw': {
      const row=atwRows(S).find(item=>item.id===d.id);
      if(!row||!await ask('Delete ATW',row.atw+' will be removed from the registry. Withdrawal lines are kept.','Delete ATW',true))break;
      S.atws=S.atws.filter(item=>item.id!==row.id);
      if(await save()){closeSheet();render();toast('ATW deleted');}
      break;
    }
    case 'company': companySheet(t);break;
    case 'setCompany': await setCompany(d.company);break;
    case 'delType': {
      const rows=registryRows(S,{type:rtype,crop:rcrop,query:rq});if(rtype==='all'||!rows.length)break;
      const ids=new Set(rows.map(r=>r.id)),sros=new Set(rows.map(r=>r.sro));
      const removedSros=new Set([...sros].filter(sro=>!S.receipts.some(r=>r.sro===sro&&!ids.has(r.id))));
      const withdrawals=S.issues.filter(i=>removedSros.has(i.sro)).length;
      if(await ask('Delete filtered SRO quantities','Delete '+rows.length+' '+rtype+' SRO quantities from '+companyName(CO)+'? '+withdrawals+' associated withdrawal lines will also be deleted.','Delete SRO quantities',true)){S.receipts=S.receipts.filter(r=>!ids.has(r.id));S.issues=S.issues.filter(i=>!removedSros.has(i.sro));if(await save()){render();toast('SRO quantities deleted');}}
      break;
    }
    case 'saveSlug': await editSharingCode(true);break;
    case 'toggleSharing': await updateSharing({enabled:!shareSettings.enabled}); break;
    case 'rotateSharing': if(await ask('Replace public link','The previous link will stop working. A new random 6-character address will replace it. Your sharing setting stays the same.','Replace link'))await replaceSharingLink(); break;
    case 'copySharing': try{await navigator.clipboard.writeText(publicLink());toast('View-only link copied');}catch{ $('#publicLink').select();toast('Select and copy the link above.');} break;
    case 'superadmin': if(!isSuperadmin||readOnly)return;if(spreadsheetView&&!await spreadsheetView.canLeave())return; tab='more';adminView=true;rememberNavigation();render();track('admin.view');break;
    case 'navMenu': openSheet(sheetHead('Menu')+'<div class="section-menu">'+['receive','atw','clients','more'].map(k=>'<button class="btn" data-act="tab" data-tab="'+k+'"'+(tab===k?' aria-current="page"':'')+'>'+ICON[k]+'<span>'+TITLES[k]+'</span></button>').join('')+'</div>');break;
    case 'delClient': {const name=d.name,match=i=>((i.client||'').trim()||'(no client)')===name,lines=S.issues.filter(match);if(await ask('Delete '+name,'Delete '+lines.length+' withdrawal lines for this client? Their quantities return to the SRO balances.','Delete client',true)){S.issues=S.issues.filter(i=>!match(i));S.clients=S.clients.filter(n=>n!==name);if(await save()){closeSheet();render();toast('Client deleted');}}break;}
    case 'resetDelivery': deliveryFilter={query:'',from:'',to:'',client:''}; render(); break;
    case 'tab': if(spreadsheetView&&!await spreadsheetView.canLeave())return;if(readOnly&&!['dashboard','stock','issue','clients'].includes(d.tab))return; tab=d.tab;adminView=false;rememberNavigation(); if(tab==='more')await loadSharing(); closeSheet(); render();trackPage(tab); window.scrollTo(0,0); break;
    case 'stockType': stockType=d.all==='true'?null:d.t;updateList();$('#stockTypeTabs [aria-selected="true"]')?.focus({preventScroll:true});break;
    case 'filter': filter=d.f; updateList(); break;
    case 'rcrop': rcrop=d.c; updateRList(); break;
    case 'rtype': rtype=(rtype===d.t&&d.t!=='all')?'all':d.t; updateRList(); if(rtype!=='all'){ const el=$('#rList'); if(el) el.scrollIntoView({behavior:'smooth',block:'start'}); } break;
    case 'close': closeSheet(); break;
    case 'sro': sroSheet(d.id); break;
    case 'newReceipt': receiptSheet(); break;
    case 'editReceipt': if(d.id) receiptSheet(d.id); break;
    case 'newIssue': issueSheet({sro:d.sro||''}); break;
    case 'editIssue': { const i=S.issues.find(x=>x.id===d.id); if(i) issueSheet({edit:i}); break; }
    case 'client': clientSheet(d.name); break;
    case 'addBatch': $('#batches').insertAdjacentHTML('beforeend',batchRow()); break;
    case 'rmBatch': { const b=$('#batches'); if(b.children.length>1){ t.closest('.batch').remove(); updateIssueInfo(); updateAtwLink(); } break; }
    case 'delReceipt': { const r=S.receipts.find(x=>x.id===d.id); if(!r) break; const n=S.issues.filter(i=>i.sro===r.sro).length;
      if(await ask('Delete SRO quantity',(n?n+' issuance line'+(n>1?'s':'')+' refer to '+r.sro+' and will be flagged as unmatched. ':'')+'Delete '+r.sro+'?','Delete',true)){ S.receipts=S.receipts.filter(x=>x.id!==r.id); if(!await save()) return; closeSheet(); render(); toast('SRO quantity deleted'); } break; }
    case 'delIssue': { if(await ask('Delete issuance line','This removes the batch line permanently.','Delete',true)){ S.issues=S.issues.filter(x=>x.id!==d.id); if(!await save()) return; closeSheet(); render(); toast('Line deleted'); } break; }
    case 'xlsx': exportXlsx(d.company||CO); break;
    case 'atwx': exportXlsx(d.company||CO,true); break;
    case 'csvRec': saveFile('SRO_Quantity_'+stamp()+'.csv',csv([[...REC_H,'Unit'],...recRows().map(r=>[...r,S.unit])])); break;
    case 'csvIss': saveFile('Issuance_'+stamp()+'.csv',csv([[...ISS_H,'Unit'],...issRows().map(r=>[...r,S.unit])])); break;
    case 'transferScope': if(['company','both'].includes(d.scope)){transferScope=d.scope;render();}break;
    case 'backup': {const backup=createScopedBackup(saveCompany(cloudDocument,CO,S),CO,transferScope,blank);saveFile((transferScope==='both'?'Wilmar Sugar and Edible Oil - Both companies':companyName(CO))+' - Inventory backup - '+stamp()+'.json',JSON.stringify(backup,null,2));break;}
    case 'restore': pickFile('restore','.json,application/json'); break;
    case 'import': pickFile('import','.csv,text/csv'); break;
    case 'sample':
      if(!S.receipts.length&&!S.issues.length&&!atwRows(S).length || await ask('Load sample data','This replaces your current data with fictitious examples.','Replace',true)){ if(await loadSample()) toast('Sample data loaded'); } break;
    case 'clear':
      if(await ask('Delete all data','All SRO quantities, withdrawals and ATWs in '+companyName(CO)+' will be removed. Save a backup first if you need one.','Delete everything',true)){ S=blank(); if(!await save()) return; render(); toast('All data deleted'); } break;
  }
});
document.addEventListener('submit',e=>{ e.preventDefault(); if(!ready||saving||readOnly) return; if(e.target.id==='fRec') saveReceipt(e.target); if(e.target.id==='fIss') saveIssue(e.target); if(e.target.id==='fAtw') saveAtw(e.target); });
document.addEventListener('input',async e=>{
  if(e.target.id==='publicCode'){
   codeRequest++;clearTimeout(codeTimer);e.target.removeAttribute('aria-invalid');
   const code=e.target.value.trim(),status=$('#codeStatus');
   if(!/^[a-zA-Z0-9]{3,6}$/.test(code)){status.textContent=code?'Use 3–6 letters or numbers.':'';}
   else{status.textContent='Checking availability…';codeTimer=setTimeout(()=>editSharingCode(false),350);}
  }
  else if(e.target.id==='deliveryQuery'){ deliveryFilter.query=e.target.value; refreshPreservingInput('deliveryQuery'); }
  else if(e.target.id==='clientQuery'){clientQuery=e.target.value;$('#clientResults').innerHTML=clientResults();}
  else if(e.target.closest&&e.target.closest('#fRec')){
    const f=$('#fRec');
    if(e.target.name==='crop') e.target.dataset.manual='1';
    else if(e.target.name==='date'&&!f.dataset.id&&f.elements.crop&&!f.elements.crop.dataset.manual&&e.target.value) f.elements.crop.value=cropOf(e.target.value);
  }
  else if(e.target.id==='q'){ q=e.target.value; updateList(); }
  else if(e.target.id==='atwQuery'){atwQuery=e.target.value;$('#atwList').innerHTML=atwCards(atwRows(S));}
  else if(e.target.id==='rq'){ rq=e.target.value; updateRList(); }
  
  else if(e.target.form?.id==='fAtw'&&['atw','qty','wd','ship'].includes(e.target.name)) updateAtwForm(e.target.form);
  else if(e.target.closest&&e.target.closest('#fIss')){ updateIssueInfo(); updateAtwLink(); }
});
document.addEventListener('change',async e=>{ if(!ready||saving) return; if(readOnly&&!e.target.dataset.delivery&&!e.target.dataset.report)return; if(e.target.id==='appearance'){applyTheme(e.target.value);return;}
 if(e.target.id==='unit'){const unit=e.target.value.trim();if(!unit){e.target.value=S.unit;toast('Enter a quantity unit.');return;}S.unit=unit;if(await save())render();return;}
 if(e.target.id==='lowStockPercent'){const value=Number(e.target.value); if(!Number.isFinite(value)||value<0||value>100){toast('Enter a percentage from 0 to 100.');e.target.value=threshold(S);return;} S.lowStockPercent=value;if(!await save())return;render();}
 if(e.target.dataset.delivery){deliveryFilter[e.target.dataset.delivery]=e.target.value;render();}
 if(e.target.dataset.report){reportFilter[e.target.dataset.report]=e.target.value;render();}
 if(e.target.closest&&e.target.closest('#fIss')){ updateIssueInfo(); updateAtwLink(); } });
document.addEventListener('keydown',modalKeyboard,true);

function restrictPublicControls(){
 const allowed=['tab','filter','sro','client','company','setCompany','close','resetDelivery','xlsx'];
 document.querySelectorAll('[data-act]').forEach(el=>{
  if(['editIssue','editReceipt'].includes(el.dataset.act)){
   if(el.tagName==='BUTTON'){const display=document.createElement('div');display.className=el.className;display.innerHTML=el.innerHTML;el.replaceWith(display);}
   else{el.removeAttribute('data-act');el.removeAttribute('data-id');}
  }else if(!allowed.includes(el.dataset.act))el.remove();
 });
}
function publicLink(){const company=CO==='sugar'?'?company=sugar':'';return shareSettings.slug?window.location.origin+'/view/'+shareSettings.slug+company:window.location.origin+'/'+company+'#view='+shareSettings.token;}
async function loadSharing(){
 const {data,error}=await db.from('inventory_shares').select('token,enabled,slug').eq('owner_id',accountId).single();
 shareSettings=data; shareError=error?'Public sharing could not be loaded. Try refreshing your inventory.':'';
}
function sharingPanel(){
 return '<section class="setting"><h2>Public view-only sharing</h2><p>Anyone with the link can switch between Sugar and Edible Oil and view both companies’ stock, client names, quantities and delivery references. The sharing controls below apply to both companies. Client contacts, notes and change history stay private. Visitors can save an Excel copy but cannot edit records.</p>'+(shareError?'<p role="status">'+esc(shareError)+'</p>':!shareSettings?'<p>Open More again to load sharing settings.</p>':'<p><strong>'+(shareSettings.enabled?'Sharing is enabled':'Sharing is disabled')+'</strong></p>'+(shareSettings.enabled?'<label class="f">View-only link<input id="publicLink" readonly value="'+esc(publicLink())+'"></label><button class="btn" data-act="copySharing">Copy public link</button>':'')+'<label class="f">Public link code<input id="publicCode" maxlength="6" minlength="3" value="'+esc(shareSettings.slug||'')+'" autocapitalize="none" autocomplete="off" spellcheck="false" aria-describedby="codeHelp codeStatus"></label><p class="hint" id="codeHelp">Use 3–6 letters or numbers. Availability updates as you type. Saving a different code invalidates your previous link. Sharing stays off until you enable it.</p><div class="btns"><button class="btn" data-act="saveSlug">Save code</button></div><p id="codeStatus" role="status" class="hint"></p><div class="btns"><button class="btn" data-act="toggleSharing">'+(shareSettings.enabled?'Disable public sharing':'Enable public sharing')+'</button><button class="btn" data-act="rotateSharing">Replace link</button></div>')+'</section>';
}
let codeRequest=0,codeTimer;
async function editSharingCode(saveCode){
 const input=$('#publicCode'),status=$('#codeStatus');
 if(readOnly||!ready||saving||!shareSettings||!input)return;
 const code=input.value.trim().toLowerCase();if(saveCode)input.value=code;
 if(!/^[a-z0-9]{3,6}$/.test(code)){status.textContent='Use 3–6 letters or numbers.';input.setAttribute('aria-invalid','true');input.focus();return;}
 input.removeAttribute('aria-invalid');
 const request=++codeRequest;status.textContent=saveCode?'Saving code…':'Checking availability…';
 if(saveCode){saving=true;lock(true);}
 try{
  const {data,error}=await db.rpc(saveCode?'set_inventory_slug':'inventory_slug_available',{requested_slug:code});
  if(!status.isConnected||request!==codeRequest||input.value.trim().toLowerCase()!==code)return;
  if(error){status.textContent=error.code==='23505'?'This code is taken. Try another.':saveCode?'Code could not be saved. Please retry.':'Availability could not be checked. Please retry.';return;}
  if(!saveCode){status.textContent=data?'This code is available.':'This code is taken. Try another.';return;}
  await loadSharing();render();$('#codeStatus').textContent=shareError||'Code saved. Your sharing setting is unchanged.';
 }catch{if(status.isConnected)status.textContent='Could not complete the request. Please retry.';}
 finally{if(saveCode){saving=false;lock(false);}}
}
async function replaceSharingLink(){
 if(readOnly||!ready||saving||!shareSettings)return;
 saving=true;lock(true);
 try{const {error}=await db.rpc('replace_inventory_link');if(error)throw error;await loadSharing();render();toast(shareError||'Public link replaced');}
 catch(error){toast('Link could not be replaced: '+error.message);}
 finally{saving=false;lock(false);}
}
async function updateSharing(changes){
 if(readOnly||!ready||saving||!shareSettings)return;
 saving=true;lock(true);
 try{const {data,error}=await db.from('inventory_shares').update(changes).eq('owner_id',accountId).select('token,enabled,slug').single();if(error)throw error;shareSettings=data;render();toast(data.enabled?'Public link is ready':'Public sharing disabled');}
 catch(error){toast('Sharing could not be updated: '+error.message);}
 finally{saving=false;lock(false);}
}
async function showPublic(background=false){
 const cacheKey='inventory-public-view:'+ (slugPath?'slug:'+publicSlug:'token:'+publicToken);
 const display=data=>{cloudDocument=data;CO=new URL(location.href).searchParams.get('company')==='sugar'?'sugar':'oil';S=companyInventory(cloudDocument,CO,blank);committed=structuredClone(S);ready=true;restoreNavigation();$('#nav').hidden=false;$('#main').hidden=false;render();lock(false);document.documentElement.classList.remove('public-pending','session-pending');};
 if(!ready)try{const cached=JSON.parse(sessionStorage.getItem(cacheKey));if(cached&&Array.isArray(cached.receipts)&&Array.isArray(cached.issues))display(cached);}catch{}
 document.body.classList.remove('login-screen');
 const refreshing=ready;
 if(!background){
 $('#account').hidden=true;$('#signOut').hidden=true;
 $('#nav').hidden=!refreshing;$('#main').hidden=!refreshing;
 $('#reloadCloud').disabled=true;
 $('#cloudStatus').hidden=!refreshing;$('#cloudStatus').textContent='Public view · Read only';
 $('#main').setAttribute('aria-busy','true');
 }
 try{
  if(slugPath&&!validSlug(publicSlug))throw new Error('This sharing address is invalid.');
  if(!slugPath&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(publicToken))throw new Error('This sharing link is invalid.');
  const {data,error}=await db.rpc(slugPath?'get_public_inventory_by_slug':'get_public_inventory',slugPath?{share_slug:publicSlug}:{share_token:publicToken});
  if(error&&background)return;
  if(error)throw new Error('Public sharing is not available. Ask the owner to finish sharing setup.');
  if(!data)throw new Error('This link is disabled or has been replaced. Ask the owner for a new link.');
  if(background&&(!canRefreshInventory()||JSON.stringify(data)===JSON.stringify(cloudDocument)))return;
  try{sessionStorage.setItem(cacheKey,JSON.stringify(data));}catch{}
  display(data);if(background)return;
  await activity.stop();startGuest(tab,{slug:publicSlug,shareToken:publicToken});
 }catch(error){try{sessionStorage.removeItem(cacheKey);}catch{}document.documentElement.classList.remove('public-pending');ready=false;$('#nav').hidden=true;$('#main').hidden=false;trackPage('public-unavailable');$('#main').innerHTML='<div class="empty"><b>Shared inventory unavailable</b>'+esc(error.message)+'</div>';$('#cloudStatus').textContent='Public view unavailable';}
 finally{if(!background){$('#reloadCloud').disabled=false;$('#main').removeAttribute('aria-busy');}}
}

// Use the same authorized inventory reads as Refresh, without interrupting edits.
function canRefreshInventory(){
 return ready&&!saving&&!document.hidden&&!adminView&&tab!=='more'&&
  !modalOpen('sheet')&&!modalOpen('dlg')&&!$('#companyDropdown')&&
  !document.activeElement?.matches('#main input,#main select,#main textarea');
}
let refreshingInventory=false;
async function refreshInventory(){
 if(!db||refreshingInventory||!canRefreshInventory()||$('#reloadCloud').disabled)return;
 refreshingInventory=true;
 const owner=accountId,startingRevision=revision;
 try{
  if(readOnly){await showPublic(true);return;}
  const {data,error}=await db.from('inventory').select('data,revision').eq('owner_id',owner).single();
  if(error||!canRefreshInventory()||accountId!==owner||revision!==startingRevision||data.revision===revision)return;
  cloudDocument=data.data;
  S=companyInventory(cloudDocument,CO,blank);
  revision=data.revision;
  committed=structuredClone(S);
  cacheAccount();
  render();
 }catch{}finally{refreshingInventory=false;}
}

function setAuthMode(mode){
 authMode=mode; const signup=mode==='signup';syncPageTitle();
 $('#accountTitle').textContent=signup?'Create your account':'Sign in to Sugar Inventory Monitoring';
 $('#loginButton').textContent=signup?'Create account':'Sign in';
 $('#switchAuth').textContent=signup?'Already registered? Sign in':'Create an account';
 $('#signupNote').hidden=!signup;
 $('#password').autocomplete=signup?'new-password':'current-password';
 $('#password').minLength=signup?8:0;
 $('#accountMessage').textContent=signup?'Register with your email and a password of at least 8 characters.':'Sign in with your inventory account.';
 $('#password').value='';
 trackPage(signup?'signup':'signin');
}
$('#switchAuth').addEventListener('click',()=>{if(!authBusy)setAuthMode(authMode==='signup'?'signin':'signup');});
$('#loginForm').addEventListener('submit',async e=>{
 e.preventDefault(); if(!db||authBusy||readOnly)return;
 const signup=authMode==='signup'; authBusy=true;
 const button=$('#loginButton');button.disabled=true;$('#switchAuth').disabled=true;
 $('#accountMessage').textContent=signup?'Creating account…':'Signing in…';
 try{
  const credentials={email:$('#email').value.trim(),password:$('#password').value};
  const {data,error}=signup?await db.auth.signUp({...credentials,options:{emailRedirectTo:window.location.origin+'/'} }):await db.auth.signInWithPassword(credentials);
  if(error)throw error;
  track('auth.result',{action:signup?'signup':'signin',outcome:'success'});
  $('#password').value='';
  if(signup&&!data.session){setAuthMode('signin');$('#accountMessage').textContent='Check your email for a confirmation link. After confirming, sign in to open your own private inventory.';}
  else await showAccount(data.session);
 }catch(error){track('auth.result',{action:signup?'signup':'signin',outcome:'failed'});$('#accountMessage').textContent=error.message;}
 finally{authBusy=false;button.disabled=false;$('#switchAuth').disabled=false;}
});
$('#signOut').addEventListener('click',async()=>{ if(saving||!db) return;if(spreadsheetView&&!await spreadsheetView.canLeave())return;track('session.end',{reason:'sign_out'});await activity.stop(); const {error}=await db.auth.signOut({scope:'local'}); if(error){toast(error.message);return;} await showAccount(null); });
$('#reloadCloud').addEventListener('click',async()=>{ if(!db||saving||refreshingInventory) return;if(spreadsheetView&&!await spreadsheetView.canLeave())return; if(readOnly){await showPublic();return;} const {data,error}=await db.auth.getSession(); if(error){toast(error.message);return;} await showAccount(data.session); });
syncThemeControl();
$('#themeToggle').addEventListener('click',()=>applyTheme(effectiveDark()?'light':'dark'));
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change',syncThemeControl);
render();
if(!db){ $('#accountMessage').textContent='Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY before building.'; $('#loginButton').disabled=true; }
else if(readOnly){await showPublic();}
else {
 db.auth.onAuthStateChange((event,session)=>{ if(event==='SIGNED_OUT') setTimeout(()=>showAccount(null),0); });
 const {data,error}=await db.auth.getSession();
 if(error){startGuest('signin');$('#accountMessage').textContent=error.message;}
 else await showAccount(data.session);
 $('#loginButton').disabled=false;$('#switchAuth').disabled=false;
}
document.documentElement.classList.remove('session-pending');
window.addEventListener('focus',refreshInventory);
document.addEventListener('visibilitychange',refreshInventory);
setInterval(refreshInventory,5000);
})();

document.addEventListener('keydown',e=>{
 const button=e.target.closest?.('#stockTypeTabs [role="tab"]');
 if(!button||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
 e.preventDefault();const buttons=[...document.querySelectorAll('#stockTypeTabs [role="tab"]')],index=buttons.indexOf(button);
 const next=e.key==='Home'?0:e.key==='End'?buttons.length-1:(index+(e.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;
 buttons[next]?.click();
});
