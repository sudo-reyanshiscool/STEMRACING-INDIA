import type {Ctx} from './ctx';
import {buildBrandingArchive,buildTeamBrandingPdf,buildEventBrandingArchive,eventBrandingArchiveName,buildGraphicsPackage,graphicsPackageName,GraphicsExportError,brandingArchiveName,brandingMissingLabels,type TeamBrandingProfile} from '../api';
import {h} from './dom';
import {errorText,notFound} from './common';
import {routeHref} from './router';
import {fullTeamIds} from './staff';
import {teamPicker} from './team-picker';
import {teamDriverSection,eventDriversPanel} from './team-drivers';

export async function teamBrandingScreen(ctx:Ctx,eventId:string):Promise<HTMLElement>{
 const [event,roles,teams]=await Promise.all([ctx.api.getEvent(eventId),ctx.api.myRoles(eventId),ctx.api.listTeams(eventId)]);
 const staff=roles.some(r=>['organiser','chair','spectator'].includes(r.role));
 const managed=fullTeamIds(roles);
 const available=teams.filter(t=>staff||managed.includes(t.id));
 if(!event||!available.length)return notFound('Team branding is available to your team and event organisers.');
 let alive=true,request=0;let bulkController:AbortController|null=null;
 const drivers=staff?eventDriversPanel(ctx,event,()=>alive):null;
 ctx.onLeave(()=>{alive=false;request++;bulkController?.abort();drivers?.abort();});
 const root=h('div',{class:'stack stack--lg branding-page'},h('header',{class:'stack'},h('p',{class:'eyebrow'},'TEAM IDENTITY / BRANDING'),h('h1',null,'Your team. In full colour.'),h('p',{class:'lead'},'A living branding profile, automatically assembled from your latest submitted assets.')));
 // Several teams: the shared picker, which opens on the team chosen on the last page. One team keeps its own control.
 const picker=teamPicker(eventId,available,()=>void render());
 const select=(picker.element?.querySelector('select')??h('select',{'aria-label':'Branding team'},available.map(t=>h('option',{value:t.id},`${t.number} · ${t.name}`)))) as HTMLSelectElement;
 const body=h('div',{class:'stack stack--lg'}),status=h('p',{role:'status','aria-live':'polite'});
 const teamControl=picker.element??h('label',{class:'field'},h('span',{class:'field__label'},'Team'),select);
 root.append(teamControl,status,body);
 // Below the team's own profile, so the profile's status stays the first on the page.
 if(drivers)root.append(drivers.element);
 const save=(bytes:BlobPart,name:string,type:string)=>{const url=URL.createObjectURL(new Blob([bytes],{type}));h('a',{href:url,download:name}).click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 const allDownload=h('button',{type:'button',class:'btn btn--ghost'},'Download all team branding');
 const graphicsDownload=h('button',{type:'button',class:'btn btn--primary'},'Export graphics package (Excel + assets)');
 const cancelDownload=h('button',{type:'button',class:'btn btn--ghost',hidden:true},'Cancel download');
 cancelDownload.onclick=()=>bulkController?.abort();
 if(staff)root.insertBefore(h('div',{class:'actions'},graphicsDownload,allDownload,cancelDownload),root.children[1]);
 const exportAll=async(mode:'branding'|'graphics')=>{
  if(bulkController||(mode==='branding'?allDownload:graphicsDownload).disabled)return;
  const controller=new AbortController();bulkController=controller;
  const buttons=new Map([...root.querySelectorAll<HTMLButtonElement>('button')].map(b=>[b,b.disabled]));
  for(const b of buttons.keys())b.disabled=true;
  select.disabled=true;cancelDownload.hidden=false;cancelDownload.disabled=false;
  try{
   const build=mode==='graphics'?buildGraphicsPackage:buildEventBrandingArchive;
   const bytes=await build(ctx.api,eventId,message=>{if(alive)status.textContent=message;},{signal:controller.signal});
   if(alive&&!controller.signal.aborted){save(bytes,mode==='graphics'?graphicsPackageName(event.name):eventBrandingArchiveName(event.name),'application/zip');status.textContent=mode==='graphics'?'Graphics package ready. Includes the Teams/Members workbook, original assets in TeamID_TeamName folders and separate missing-data lists.':'All team branding is ready. Each team has its own folder with a PDF, available original assets, portraits and colour values.';}
  }catch(error){if(alive)status.textContent=controller.signal.aborted?'Download cancelled. No partial ZIP was saved.':error instanceof GraphicsExportError?error.message:errorText(error);}
  finally{bulkController=null;if(alive){for(const [b,disabled] of buttons)b.disabled=disabled;select.disabled=false;cancelDownload.hidden=true;}}
 };
 allDownload.onclick=()=>exportAll('branding');
 graphicsDownload.onclick=()=>exportAll('graphics');
 const render=async()=>{
  const current=++request;body.replaceChildren();status.textContent='Assembling your branding profile…';
  try{
   const [p,driver]=await Promise.all([ctx.api.teamBrandingProfile(eventId,select.value),ctx.api.teamDriver(eventId,select.value)]);if(!alive||current!==request)return;
   const canNominate=!event.resultsReleased&&(roles.some(r=>r.role==='organiser'||r.role==='chair')||managed.includes(p.team.id));
   status.textContent='';
   const identity=h('div',{class:'branding-identity'},h('img',{class:'branding-track',src:'/brand/track-shape-pink.svg',alt:'','aria-hidden':'true'}),h('div',{class:'stack branding-identity__copy'},h('p',{class:'eyebrow'},`${p.eventName} / TEAM ${p.team.number}`),h('h2',null,p.team.name),h('p',null,p.team.school),h('p',{class:'muted'},`${p.completedCount} of ${p.totalCount} media categories submitted`)));
   const logo=p.assets.find(a=>a.key==='team_logo');
   if(logo?.mime==='image/png'){
    const img=h('img',{class:'branding-logo',alt:`${p.team.name} logo`});identity.prepend(img);
    void ctx.api.downloadTeamBrandAsset(eventId,p.team.id,logo.key,p.version).then(f=>{if(alive&&current===request)img.src=`data:image/png;base64,${f.base64}`;}).catch(()=>{img.remove();});
   }
   const download=h('button',{type:'button',class:'btn btn--primary'},'Download branding pack');
   download.onclick=async()=>{graphicsDownload.disabled=allDownload.disabled=download.disabled=pdf.disabled=refresh.disabled=select.disabled=true;try{const bytes=await buildBrandingArchive(ctx.api,p,message=>{if(alive)status.textContent=message;});if(alive){save(bytes,brandingArchiveName(p),'application/zip');status.textContent='Branding pack ready. Includes your PDF, original assets and colour values.';}}catch(err){if(alive)status.textContent=errorText(err);}finally{if(alive){graphicsDownload.disabled=allDownload.disabled=download.disabled=pdf.disabled=refresh.disabled=select.disabled=false;}}};
   const pdf=h('button',{type:'button',class:'btn btn--primary'},'Download PDF');
   pdf.onclick=async()=>{graphicsDownload.disabled=allDownload.disabled=pdf.disabled=download.disabled=refresh.disabled=select.disabled=true;try{const bytes=await buildTeamBrandingPdf(ctx.api,p,message=>{if(alive)status.textContent=message;});if(alive){save(bytes,brandingArchiveName(p).replace('.zip','.pdf'),'application/pdf');status.textContent='Your branding PDF is ready.';}}catch(err){if(alive)status.textContent=errorText(err);}finally{if(alive)graphicsDownload.disabled=allDownload.disabled=pdf.disabled=download.disabled=refresh.disabled=select.disabled=false;}};
   const data=h('button',{type:'button',class:'btn btn--ghost'},'Download profile data');data.onclick=()=>save(JSON.stringify(p,null,2),brandingArchiveName(p).replace('.zip','.json'),'application/json');
   const refresh=h('button',{type:'button',class:'btn btn--ghost'},'Refresh profile');refresh.onclick=render;
   body.append(identity,h('div',{class:'actions'},pdf,download,data,refresh),h('p',{class:'muted'},'Download your profile as a PDF, or get the PDF and original assets together in the branding pack. Incomplete profiles can still be downloaded.'));
   if(p.missing.length)body.append(h('aside',{class:'notice stack'},h('strong',null,'Build out your team identity'),h('p',null,`Still to submit: ${brandingMissingLabels(p).join(', ')}.`),roles.some(r=>r.role!=='spectator')?h('a',{href:routeHref({name:'submissions',eventId})},'Go to submissions →'):null));
   body.append(palette(p),teamDriverSection(ctx,eventId,p,driver,canNominate,message=>{void render().then(()=>{if(alive&&!status.textContent)status.textContent=message;});drivers?.reload();}),
    h('section',{class:'stack'},h('h2',null,'Your asset library'),p.assets.length?h('div',{class:'branding-assets'},p.assets.map(a=>{const card=h('article',{class:'row stack'},h('h3',null,a.label),h('p',null,a.name),h('p',{class:'muted'},`${(a.size/1048576).toFixed(2)} MB${a.width&&a.height?` · ${a.width} × ${a.height}`:''} · revision ${a.revision}`));
     if(['image/png','image/jpeg'].includes(a.mime)){const preview=h('button',{type:'button',class:'btn btn--ghost'},'Preview image');preview.onclick=async()=>{preview.disabled=true;try{const f=await ctx.api.downloadTeamBrandAsset(eventId,p.team.id,a.key,p.version);if(alive&&current===request){card.append(h('img',{src:`data:${a.mime};base64,${f.base64}`,alt:a.label,class:'branding-asset-preview'}));preview.remove();}}catch(err){if(alive)status.textContent=errorText(err);preview.disabled=false;}};card.append(preview);}return card;})):h('p',{class:'muted'},'Upload your team assets in Submissions to populate this profile.')));
  }catch(err){if(alive&&current===request)status.textContent=errorText(err);}
 };
 if(!picker.element)select.onchange=render;await render();return root;
}
function palette(p:TeamBrandingProfile):HTMLElement{
 return h('section',{class:'stack'},h('h2',null,'Signature colours'),p.colours?h('div',{class:'branding-palette'},(['primary','secondary','accent'] as const).map(key=>h('div',{class:'branding-swatch'},h('div',{class:'branding-swatch__colour',style:`background:${/^#[0-9a-f]{6}$/i.test(p.colours![key])?p.colours![key]:'#ddd'}`}),h('strong',null,key[0].toUpperCase()+key.slice(1)),h('code',null,p.colours![key])))):h('p',{class:'muted'},'Your primary, secondary and accent colours have not been submitted.'));
}
