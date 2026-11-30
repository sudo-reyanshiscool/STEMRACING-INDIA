import type {Ctx} from './ctx';
import {buildEventDriversArchive,eventDriversArchiveName,driverStatus,downloadableDriver,type TeamBrandingProfile,type TeamDriver,type EventRow} from '../api';
import {h} from './dom';
import {errorText} from './common';

const save=(bytes:BlobPart,name:string)=>{const url=URL.createObjectURL(new Blob([bytes],{type:'application/zip'}));h('a',{href:url,download:name}).click();setTimeout(()=>URL.revokeObjectURL(url),1000);};

/**
 * The team's members with the driver marked. Where `canNominate`, each member has a button to make them the driver,
 * and the driver has one to clear it. `onChange` gets the confirmation after a successful change, so the page can redraw and show it.
 */
export function teamDriverSection(ctx:Ctx,eventId:string,p:TeamBrandingProfile,driver:TeamDriver|null,canNominate:boolean,onChange:(message:string)=>void):HTMLElement{
 const status=h('p',{role:'status','aria-live':'polite',class:'muted'});
 const buttons:HTMLButtonElement[]=[];
 const set=async(memberId:string|null,done:string)=>{
  for(const b of buttons)b.disabled=true;status.textContent='Saving…';
  try{await ctx.api.setTeamDriver(eventId,p.team.id,memberId);status.textContent=done;onChange(done);}
  catch(err){status.textContent=errorText(err);for(const b of buttons)b.disabled=false;}
 };
 const intro=driver?driver.removed
  ?h('aside',{class:'notice'},`${driver.name} was nominated as driver but is no longer on the member list. ${canNominate?'Nominate a driver from the members below.':'The team needs to nominate again.'}`)
  :h('p',null,'Driver: ',h('strong',null,driver.name),driver.hasPortrait?'':' (no portrait submitted yet)')
  :h('p',{class:'muted'},canNominate?'Your team has not nominated a driver. Choose one of the members below.':'This team has not nominated a driver yet.');
 const cards=p.members.map(m=>{
  const isDriver=!!driver&&!driver.removed&&driver.memberId===m.id;
  const card=h('article',{class:'row stack'},
   isDriver?h('span',{class:'tag tag--pass'},'Driver'):null,
   h('h3',null,m.name),h('p',{class:'muted'},m.role),h('span',null,m.assetKey?'Portrait included in pack':'Portrait not submitted'));
  if(canNominate){
   const b=h('button',{type:'button',class:'btn btn--ghost'},isDriver?'Remove as driver':'Nominate as driver') as HTMLButtonElement;
   b.onclick=()=>void(isDriver?set(null,'Driver nomination removed.'):set(m.id,`${m.name} is now your driver.`));
   buttons.push(b);card.append(b);
  }
  return card;
 });
 return h('section',{class:'stack'},h('h2',null,'The people behind the car'),intro,
  p.members.length?h('div',{class:'branding-members'},cards):h('p',{class:'muted'},'Member names, roles and portraits will appear here once submitted. Add members in Submissions, then nominate your driver here.'),
  status);
}

/** Event staff: every team's driver, and one ZIP with every driver's portrait. */
export function eventDriversPanel(ctx:Ctx,event:EventRow,isAlive:()=>boolean):{element:HTMLElement;abort:()=>void;reload:()=>void}{
 let controller:AbortController|null=null;
 const status=h('p',{role:'status','aria-live':'polite'});
 const download=h('button',{type:'button',class:'btn btn--primary'},'Download all drivers') as HTMLButtonElement;
 const refresh=h('button',{type:'button',class:'btn btn--ghost'},'Refresh drivers') as HTMLButtonElement;
 const summary=h('p',{class:'muted'}),table=h('div',{class:'table-wrap'});
 const load=async()=>{
  refresh.disabled=true;
  try{
   const rows=await ctx.api.listEventDrivers(event.id);if(!isAlive())return;
   const ready=rows.filter(downloadableDriver).length;
   summary.textContent=`${rows.filter(r=>r.driver&&!r.driver.removed).length} of ${rows.length} teams have nominated a driver. ${ready} ${ready===1?'portrait is':'portraits are'} ready to download.`;
   download.disabled=!ready;
   table.replaceChildren(h('table',{class:'table','aria-label':'Team drivers'},h('thead',null,h('tr',null,['Team','School','Driver','Role'].map(s=>h('th',{scope:'col'},s)))),
    h('tbody',null,rows.map(r=>h('tr',null,h('td',null,`${r.number} · ${r.name}`),h('td',null,r.school),
     h('td',null,r.driver&&!r.driver.removed?driverStatus(r.driver):h('span',{class:'tag tag--todo'},driverStatus(r.driver))),
     h('td',null,r.driver&&!r.driver.removed?r.driver.role:''))))));
  }catch(err){if(isAlive())status.textContent=errorText(err);}
  finally{refresh.disabled=false;}
 };
 download.onclick=async()=>{
  if(controller)return;controller=new AbortController();download.disabled=refresh.disabled=true;
  try{const bytes=await buildEventDriversArchive(ctx.api,event.id,m=>{if(isAlive())status.textContent=m;},controller.signal);
   if(isAlive()&&!controller.signal.aborted){save(bytes,eventDriversArchiveName(event.name));status.textContent='Driver portraits ready. drivers.csv lists every team, including those still to nominate.';}}
  catch(err){if(isAlive())status.textContent=controller.signal.aborted?'Download cancelled.':errorText(err);}
  finally{controller=null;if(isAlive()){refresh.disabled=false;await load();}}
 };
 refresh.onclick=()=>void load();
 void load();
 const element=h('section',{class:'stack','aria-label':'Team drivers'},h('h2',null,'Team drivers'),
  h('p',{class:'muted'},'Each team nominates its driver from its members on this page. Download every driver portrait in one ZIP, named by team.'),
  h('div',{class:'actions'},download,refresh),status,summary,table);
 return {element,abort:()=>controller?.abort(),reload:()=>void load()};
}
