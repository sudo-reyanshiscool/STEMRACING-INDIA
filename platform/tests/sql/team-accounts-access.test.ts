import {afterAll,beforeAll,beforeEach,describe,expect,it} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {as,EMAIL,ids,makeDb,seedWorld,type Who,type World} from './harness';
import {emptySchedule,allocateStreams,scheduleTimeIso,type ScheduleDoc} from '../../src/scheduling';

// Migration 0062: a member reads what their team manager reads for their own team, and nothing else.

let db:PGlite,w:World;
const DENIED={code:'42501'};
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const jpeg=Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(60,7)]).toString('base64');
const pdf=(kind='design_portfolio')=>({kind,name:'portfolio.pdf',mime:'application/pdf',base64:btoa('%PDF-1.4\nportfolio\n%%EOF')});
const svg={name:'school.svg',mime:'image/svg+xml',base64:Buffer.from('<svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg>').toString('base64')};
const photo={name:'team.png',mime:'image/png',base64:png,mediaConsent:true};

beforeAll(async()=>{db=await makeDb();});
beforeEach(async()=>{w=await seedWorld(db);await account('member1',w.team1,'Asha K');await account('member2',w.team2,'Ravi M');});
afterAll(async()=>{await db.close();});

const account=(who:Who,team:string,name:string,event=w.eventId)=>db.query(
 'insert into team_accounts(event_id,team_id,email,name,user_id,created_by) values($1,$2,$3,$4,$5,$6)',[event,team,EMAIL[who].toLowerCase(),name,ids[who],ids.mgr1]);
const call=async<T=any>(who:Who|null,sql:string,params:unknown[]=[]):Promise<T>=>(await as(db,who,q=>q(`select ${sql} r`,params))).rows[0].r;
const rows=async(who:Who|null,sql:string,params:unknown[]=[])=>(await as(db,who,q=>q(sql,params))).rows;
/** A helper no signed-in user may call directly, asked on behalf of `who`. */
const helper=async<T=any>(who:Who,sql:string,params:unknown[]=[]):Promise<T>=>{
 await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:ids[who]})]);
 try{return (await db.query<{r:T}>(`select ${sql} r`,params)).rows[0].r;}finally{await db.query("select set_config('request.jwt.claims','',false)");}
};
/** Release as the Chair would: the latest ranking republished against the current racing and inspections. */
const release=async()=>{
 const v=(await db.query<{v:string}>('select racing_version($1) v',[w.eventId])).rows[0].v;
 const last=(await db.query<{rows:unknown}>('select rows from ranking_snapshots where event_id=$1 order by created_at desc,id desc limit 1',[w.eventId])).rows[0];
 await as(db,'chair',q=>q("insert into ranking_snapshots(event_id,ruleset_id,input_hash,inputs,rows) values($1,'india-national-finals-2026',$2,$3::jsonb,$4::jsonb)",[w.eventId,'c'.repeat(64),JSON.stringify({racingVersion:v}),JSON.stringify(last?.rows??[])]));
 await db.query('update events set results_released=true where id=$1',[w.eventId]);
};
const teamsOf=(list:any[],key='teamId')=>[...new Set(list.map(r=>r[key]))].sort();

async function scorecard(team:string,text:string){
 const c=(await db.query<{id:string}>("insert into scorecards(event_id,team_id,area_id,panel,judge_id) values($1,$2,'verbal-technique','verbal',$3) returning id",[w.eventId,team,ids.judgeV])).rows[0].id;
 await db.query("insert into scorecard_scores(scorecard_id,criterion_id,score,comment) values($1,'team-contribution',12,$2),($1,'engagement-presentation-dynamics',14,'')",[c,`${text} SCORE`]);
 await as(db,'judgeV',q=>q('select save_card_review($1,$2)',[c,{overall:text,strengths:'s',improvements:'i',internalNotes:'PRIVATE',criterionNotes:{},nominations:[]}]));
 await as(db,'judgeV',q=>q("update scorecards set status='submitted' where id=$1",[c]));
 return c;
}
const penalty=(team:string,reason:string)=>as(db,'chair',q=>q('insert into penalties(event_id,team_id,points,reason) values($1,$2,5,$3)',[w.eventId,team,reason]));
const inspection=(team:string)=>db.query("insert into technical_inspections(event_id,team_id,car,inspector_id,status,ruleset_id,submitted_at) values($1,$2,'A',$3,'submitted','india-nationals-2026-technical',now())",[w.eventId,team,ids.judgeD]);
const snapshot=()=>as(db,'chair',q=>q(`insert into ranking_snapshots(event_id,ruleset_id,input_hash,inputs,rows) values($1,'india-national-finals-2026',$2,'{}',$3::jsonb)`,[w.eventId,'b'.repeat(64),
 JSON.stringify([{rank:1,teamId:w.team1,number:'1',name:'Team One',total:10,tied:false},{rank:2,teamId:w.team2,number:'2',name:'Team Two',total:5,tied:false}])]));
async function schedule(){
 const at=(t:string)=>scheduleTimeIso(`2027-06-01T${t}`,'Asia/Kolkata');
 const slot=(id:string,title:string,team:string,start:string,end:string)=>({id,title,kind:'activity' as const,scope:'teams' as const,streamId:null,teamIds:[team],panel:null,start:at(start),end:at(end),point:false,resourceIds:[],location:'Hall 1'});
 const doc:ScheduleDoc={...emptySchedule(),days:[{date:'2027-06-01',opens:'08:00',closes:'18:00'}],...allocateStreams([w.team1,w.team2]),
  activities:[slot('a1','Team one slot',w.team1,'10:00','10:20'),slot('a2','Team two slot',w.team2,'11:00','11:20')]};
 await as(db,'organiser',q=>q('select save_schedule($1,0,$2)',[w.eventId,JSON.stringify(doc)]));
 await as(db,'organiser',q=>q('select publish_schedule($1,1)',[w.eventId]));
}
const upload=(who:Who,team:string,input:unknown=pdf(),revision=0)=>as(db,who,q=>q('select upload_team_file($1,$2,$3,$4)',[w.eventId,team,revision,JSON.stringify(input)]));
const uploadPhoto=(team:string)=>as(db,'organiser',q=>q('select upload_team_photo($1,$2,0,$3::jsonb)',[w.eventId,team,JSON.stringify(photo)]));
const concern=(who:Who,team:string,message:string)=>as(db,who,q=>q("select submit_team_concern($1,$2,'verbal',$3)",[w.eventId,team,message]));

describe('each read a member gets, for their own team only',()=>{
 it('teams: their own team, as their manager sees it',async()=>{
  const ofTeam=(who:Who)=>rows(who,'select id from teams where event_id=$1 order by id',[w.eventId]);
  expect(await ofTeam('member1')).toEqual([{id:w.team1}]);
  expect(await ofTeam('member1')).toEqual(await ofTeam('mgr1'));
  expect(await ofTeam('member2')).toEqual([{id:w.team2}]);
 });

 it('scorecards, their scores and their feedback: the released cards of their own team',async()=>{
  const own=await scorecard(w.team1,'OWN FEEDBACK');const other=await scorecard(w.team2,'OTHER FEEDBACK');await release();
  const cards=(who:Who)=>rows(who,'select id from scorecards where event_id=$1',[w.eventId]);
  expect(await cards('member1')).toEqual([{id:own}]);
  expect(await cards('member1')).toEqual(await cards('mgr1'));
  expect(await cards('member2')).toEqual([{id:other}]);
  const scores=(who:Who)=>rows(who,'select scorecard_id,comment from scorecard_scores where scorecard_id in ($1,$2) and comment<>\'\'',[own,other]);
  expect(await scores('member1')).toEqual([{scorecard_id:own,comment:'OWN FEEDBACK SCORE'}]);
  expect(await scores('member1')).toEqual(await scores('mgr1'));
  const feedback=(who:Who)=>rows(who,'select scorecard_id from scorecard_feedback where scorecard_id in ($1,$2)',[own,other]);
  expect(await feedback('member1')).toEqual([{scorecard_id:own}]);
  expect(await feedback('member1')).toEqual(await feedback('mgr1'));
  expect(await rows('member1','select * from scorecard_private_reviews')).toEqual([]);
 });

 it('before release a member sees no results',async()=>{
  await scorecard(w.team1,'OWN');await penalty(w.team1,'Late');await inspection(w.team1);await snapshot();
  expect(await call('member1','released_results($1)',[w.eventId])).toBeNull();
  for(const t of ['scorecards','penalties','technical_inspections'])expect(await rows('member1',`select id from ${t} where event_id=$1`,[w.eventId]),t).toEqual([]);
  expect(await rows('member1','select * from list_event_penalties($1)',[w.eventId])).toEqual([]);
 });

 it('penalties: their own team’s, once released',async()=>{
  await penalty(w.team1,'Own penalty');await penalty(w.team2,'Other penalty');await release();
  const read=(who:Who)=>rows(who,'select team_id,reason from penalties where event_id=$1',[w.eventId]);
  expect(await read('member1')).toEqual([{team_id:w.team1,reason:'Own penalty'}]);
  expect(await read('member1')).toEqual(await read('mgr1'));
  expect(await read('member2')).toEqual([{team_id:w.team2,reason:'Other penalty'}]);
 });

 it('technical inspections: their own team’s, once released',async()=>{
  await inspection(w.team1);await inspection(w.team2);await release();
  const read=(who:Who)=>rows(who,'select team_id from technical_inspections where event_id=$1',[w.eventId]);
  expect(await read('member1')).toEqual([{team_id:w.team1}]);
  expect(await read('member1')).toEqual(await read('mgr1'));
 });

 it('released_results: their own team’s row',async()=>{
  await snapshot();await release();
  const read=async(who:Who)=>(await call(who,'released_results($1)',[w.eventId]));
  expect((await read('member1')).rows.map((r:any)=>r.teamId)).toEqual([w.team1]);
  expect(await read('member1')).toEqual(await read('mgr1'));
  expect((await read('member2')).rows.map((r:any)=>r.teamId)).toEqual([w.team2]);
 });

 it('list_event_penalties: their own team’s submission penalties, and the rest once released',async()=>{
  const rules=['design_portfolio','enterprise_portfolio','project_portfolio'].map(kind=>({kind,deadline:kind==='design_portfolio'?new Date(Date.now()-65*60000).toISOString():null,pointsPerHour:5}));
  await as(db,'organiser',q=>q('select save_submission_rules($1,0,$2)',[w.eventId,JSON.stringify(rules)]));
  const read=(who:Who)=>rows(who,'select id,team_id,points from list_event_penalties($1) order by id',[w.eventId]);
  expect(teamsOf(await read('member1'),'team_id')).toEqual([w.team1]);
  expect(await read('member1')).toEqual(await read('mgr1'));
  expect(teamsOf(await read('member2'),'team_id')).toEqual([w.team2]);
 });

 it('my_schedule: their own team’s published schedule; others are refused',async()=>{
  await schedule();
  const read=(who:Who)=>call(who,'my_schedule($1)',[w.eventId]);
  const mine=await read('member1');
  expect(mine.teams.map((t:any)=>t.teamId)).toEqual([w.team1]);
  expect(mine.teams[0].activities.map((a:any)=>a.title)).toEqual(['Team one slot']);
  expect(mine).toEqual(await read('mgr1'));
  expect((await read('member2')).teams[0].activities.map((a:any)=>a.title)).toEqual(['Team two slot']);
  for(const who of ['outsider','judgeV'] as const)await expect(read(who)).rejects.toMatchObject({...DENIED,message:'team account required'});
 });

 it('submission_state: their own team’s rows',async()=>{
  await upload('mgr1',w.team1);await upload('mgr2',w.team2);
  const read=(who:Who)=>call(who,'submission_state($1)',[w.eventId]);
  expect(teamsOf((await read('member1')).rows)).toEqual([w.team1]);
  expect(await read('member1')).toEqual(await read('mgr1'));
  expect(teamsOf((await read('member2')).rows)).toEqual([w.team2]);
 });

 it('team files: their own team’s list and downloads',async()=>{
  await upload('mgr1',w.team1);await upload('mgr2',w.team2);
  const list=(who:Who)=>rows(who,'select * from list_team_files($1)',[w.eventId]);
  const mine=await list('member1');
  expect(teamsOf(mine)).toEqual([w.team1]);
  expect(mine).toEqual(await list('mgr1'));
  expect((await call('member1','download_team_file($1,$2)',[w.eventId,mine[0].id])).base64).toBe(pdf().base64);
  const theirs=(await list('member2'))[0].id;
  for(const who of ['member1','mgr1'] as const)await expect(call(who,'download_team_file($1,$2)',[w.eventId,theirs])).rejects.toMatchObject(DENIED);
  expect(await helper('member1','reads_team_file($1,$2,$3)',[w.eventId,w.team1,'design_portfolio'])).toBe(true);
  expect(await helper('member1','reads_team_file($1,$2,$3)',[w.eventId,w.team2,'design_portfolio'])).toBe(false);
 });

 it('media details: read for their own team; writing and other teams are refused',async()=>{
  await as(db,'mgr1',q=>q("select save_team_media_details($1,$2,'team_colours',$3::jsonb,null)",[w.eventId,w.team1,JSON.stringify({primary:'#E6007E',secondary:'#312783',accent:'#FCBC00'})]));
  const read=(who:Who,team=w.team1)=>call(who,'get_compulsory_assets($1,$2)',[w.eventId,team]);
  expect(await read('member1')).toEqual(await read('mgr1'));
  expect((await read('member1')).teamColours.primary).toBe('#E6007E');
  for(const who of ['member1','mgr1'] as const)await expect(read(who,w.team2)).rejects.toMatchObject(DENIED);
  await helper('member1','media_access($1,$2,false)',[w.eventId,w.team1]);
  await expect(helper('member1','media_access($1,$2,false)',[w.eventId,w.team2])).rejects.toMatchObject(DENIED);
  await expect(helper('member1','media_access($1,$2,true)',[w.eventId,w.team1])).rejects.toMatchObject(DENIED);
  await helper('mgr1','media_access($1,$2,true)',[w.eventId,w.team1]);
 });

 it('team photos: their own team’s list and photograph',async()=>{
  await uploadPhoto(w.team1);await uploadPhoto(w.team2);
  expect(await helper('member1','reads_team_photo($1,$2)',[w.eventId,w.team1])).toBe(true);
  expect(await helper('member1','reads_team_photo($1,$2)',[w.eventId,w.team2])).toBe(false);
  const list=(who:Who)=>rows(who,'select * from list_team_photos($1)',[w.eventId]);
  expect(teamsOf(await list('member1'))).toEqual([w.team1]);
  expect(await list('member1')).toEqual(await list('mgr1'));
  expect((await call('member1',"download_team_photo($1,$2,'original')",[w.eventId,w.team1])).base64).toBe(png);
  for(const who of ['member1','mgr1'] as const)await expect(call(who,"download_team_photo($1,$2,'original')",[w.eventId,w.team2])).rejects.toMatchObject(DENIED);
  await expect(call('outsider','list_team_photos($1)',[w.eventId])).rejects.toMatchObject(DENIED);
 });

 it('team feedback: send and read for their own team only',async()=>{
  await concern('member1',w.team1,'Own concern');await concern('mgr2',w.team2,'Other concern');
  await expect(concern('member1',w.team2,'Forged')).rejects.toMatchObject(DENIED);
  const read=(who:Who)=>rows(who,'select * from list_team_concerns($1) order by message',[w.eventId]);
  expect((await read('member1')).map(r=>r.message)).toEqual(['Own concern']);
  expect(await read('member1')).toEqual(await read('mgr1'));
  expect((await read('member2')).map(r=>r.message)).toEqual(['Other concern']);
  await expect(read('outsider')).rejects.toMatchObject(DENIED);
 });

 it('feedback carries the sender’s name',async()=>{
  await db.query("update event_roles set display_name='Priya Manager' where event_id=$1 and user_id=$2",[w.eventId,ids.mgr2]);
  await concern('member1',w.team1,'From a student');await concern('mgr1',w.team1,'From the manager');await concern('mgr2',w.team2,'Named manager');
  const sent=async(who:Who)=>Object.fromEntries((await rows(who,'select message,"sentBy" from list_team_concerns($1)',[w.eventId])).map(r=>[r.message,r.sentBy]));
  expect(await sent('organiser')).toEqual({'From a student':'Asha K','From the manager':'Team manager','Named manager':'Priya Manager'});
  expect(await sent('mgr1')).toEqual({'From a student':'Asha K','From the manager':'Team manager'});
  expect(await sent('member2')).toEqual({'Named manager':'Priya Manager'});
 });

 it('a sender who has left the team is a former team member',async()=>{
  await concern('member1',w.team1,'From a student');await concern('mgr1',w.team1,'From the manager');
  await db.query('delete from team_accounts where event_id=$1 and user_id=$2',[w.eventId,ids.member1]);
  await db.query("delete from event_roles where event_id=$1 and user_id=$2 and role='team_manager'",[w.eventId,ids.mgr1]);
  const sent=Object.fromEntries((await rows('organiser','select message,"sentBy" from list_team_concerns($1)',[w.eventId])).map(r=>[r.message,r.sentBy]));
  expect(sent).toEqual({'From a student':'Former team member','From the manager':'Former team member'});
 });

 it('deleted and restored event: the schedule stops and comes back',async()=>{
  await schedule();
  await as(db,'organiser',q=>q("select delete_event($1,'Test event')",[w.eventId]));
  await expect(call('member1','my_schedule($1)',[w.eventId])).rejects.toMatchObject(DENIED);
  expect(await call('member1','on_team($1,$2)',[w.eventId,w.team1])).toBe(false);
  await as(db,'organiser',q=>q('select restore_event($1)',[w.eventId]));
  expect((await call('member1','my_schedule($1)',[w.eventId])).teams.map((t:any)=>t.teamId)).toEqual([w.team1]);
 });
});

describe('what a member is refused',()=>{
 it('members are refused every write',async()=>{
  await as(db,'mgr1',q=>q('select team_passes($1,$2)',[w.eventId,w.team1]));
  const pass=async()=>(await db.query<{id:string}>("select id from passes where event_id=$1 and team_id=$2 and kind='manager' and user_id=$3",[w.eventId,w.team1,ids.mgr1])).rows[0].id;
  const brandVersion=async()=>(await call('mgr1','team_branding_profile($1,$2)',[w.eventId,w.team1])).version;
  const t1=w.team1,ev=w.eventId;
  // Each call succeeds for mgr1 unless marked staff-only; every one is refused to member1.
  const calls:Array<[string,()=>Promise<unknown[]>,('staff')?]>=[
   ['upload_team_file($1,$2,0,$3)',async()=>[ev,t1,JSON.stringify(pdf())]],
   ['reserve_submission_email($1,$2,$3,1)',async()=>[ev,t1,'design_portfolio']],
   ['upload_team_photo($1,$2,0,$3::jsonb)',async()=>[ev,t1,JSON.stringify(photo)]],
   ['delete_team_photo($1,$2)',async()=>[ev,t1]],
   ["save_team_media_details($1,$2,'team_colours',$3::jsonb,null)",async()=>[ev,t1,JSON.stringify({primary:'#E6007E',secondary:'#312783',accent:'#FCBC00'})]],
   ["upload_compulsory_asset($1,$2,'school_logo',$3::jsonb,null)",async()=>[ev,t1,JSON.stringify(svg)]],
   ['team_branding_profile($1,$2)',async()=>[ev,t1]],
   ["download_team_brand_asset($1,$2,'school_logo',$3)",async()=>[ev,t1,await brandVersion()]],
   ["delete_compulsory_asset($1,$2,'school_logo')",async()=>[ev,t1]],
   ['submission_guide_state($1)',async()=>[ev]],
   ['record_submission_guide_progress($1,0)',async()=>[ev]],
   ['team_passes($1,$2)',async()=>[ev,t1]],
   ["set_manager_pass_name($1,'Manager One')",async()=>[await pass()]],
   ['set_pass_portrait($1,$2)',async()=>[await pass(),jpeg]],
   ["set_pass_portrait($1,$2,'source')",async()=>[await pass(),jpeg]],
   ['pass_link($1)',async()=>[await pass()]],
   ['present_pass($1)',async()=>[await pass()]],
   ['reset_pass($1)',async()=>[await pass()]],
   ['pass_pulse_key($1)',async()=>[ev],'staff'],
   ['door_list($1)',async()=>[ev],'staff'],
   ['door_portraits($1,null,40)',async()=>[ev],'staff'],
   ['pass_arrivals($1)',async()=>[ev],'staff'],
   ["check_pass($1,'SRI1.X.1.X','Main gate',null,'phone')",async()=>[ev],'staff'],
   ["record_pass_checks($1,'[]'::jsonb)",async()=>[ev],'staff'],
  ];
  for(const [sql,args,staff] of calls){
   const params=await args();
   await expect(call('member1',sql,params),sql).rejects.toMatchObject(DENIED);
   if(staff)await expect(call('mgr1',sql,params),sql).rejects.toMatchObject(DENIED);
   else await call('mgr1',sql,params);
  }
 });

 it('a member is not staff',async()=>{
  await as(db,'organiser',q=>q('select set_team_contact($1,$2,$3)',[w.eventId,w.team1,'contact1@x.test']));
  expect(await call('member1','sees_all_teams($1)',[w.eventId])).toBe(false);
  expect(await call('member1','is_chair_or_organiser($1)',[w.eventId])).toBe(false);
  await expect(call('member1','pass_pulse_key($1)',[w.eventId])).rejects.toMatchObject(DENIED);
  expect(await rows('member1','select * from team_contacts')).toEqual([]);
  expect(await rows('member1','select id from invitations')).toEqual([]);
  expect(await rows('member1','select user_id from event_roles where user_id<>$1',[ids.member1])).toEqual([]);
  expect(await rows('member1','select id from audit_log')).toEqual([]);
  for(const fn of ['scheduling_state($1)','racing_state($1)','result_mail_state($1)'])await expect(call('member1',fn,[w.eventId]),fn).rejects.toMatchObject(DENIED);
  await expect(call('member1','team_results_packet($1,$2)',[w.eventId,w.team1])).rejects.toMatchObject(DENIED);
  await expect(call('member1','list_team_photo_history($1,$2)',[w.eventId,w.team1])).rejects.toMatchObject(DENIED);
 });

 it('sweep: every readable table shows a member only their own team, or what their manager sees after release',async()=>{
  await scorecard(w.team1,'OWN');await scorecard(w.team2,'OTHER');await penalty(w.team1,'Own');await penalty(w.team2,'Other');
  await inspection(w.team1);await inspection(w.team2);await upload('mgr1',w.team1);await upload('mgr2',w.team2);
  await uploadPhoto(w.team1);await uploadPhoto(w.team2);await concern('mgr1',w.team1,'Own');await concern('mgr2',w.team2,'Other');
  await schedule();await snapshot();
  const other=w;w=await seedWorld(db);await account('member2',w.team2,'Ravi M');await scorecard(w.team1,'ELSEWHERE');w=other;
  const tables=(await db.query<{s:string;t:string;c:string}>("select distinct table_schema s,table_name t,'*' c from information_schema.role_table_grants where grantee='authenticated' and privilege_type='SELECT' order by 1,2")).rows;
  expect(tables.length).toBeGreaterThan(10);
  // Tables readable only column by column (events, event_roles and others): read the granted columns too.
  const byColumn=(await db.query<{s:string;t:string;c:string}>("select table_schema s,table_name t,string_agg(quote_ident(column_name),',') c from information_schema.column_privileges where grantee='authenticated' and privilege_type='SELECT' group by 1,2 order by 1,2")).rows;
  tables.push(...byColumn.filter(x=>!tables.some(y=>y.s===x.s&&y.t===x.t)));
  // Every event in this file puts member1 on its team 1; member1 is never on any other team.
  const own=new Set((await db.query<{t:string}>('select team_id t from team_accounts where user_id=$1',[ids.member1])).rows.map(r=>r.t));
  const read=async(who:Who,s:string,t:string,c:string)=>{try{return (await rows(who,`select to_jsonb(x) j from (select ${c} from ${s}.${t}) x`)).map(r=>r.j);}catch{return [];}};
  for(const released of [false,true]){
   if(released)await release();
   const seen:string[]=[];
   for(const {s,t,c} of tables){
    const mine=await read('member1',s,t,c),manager=new Set((await read('mgr1',s,t,c)).map(r=>JSON.stringify(r)));
    for(const row of mine){
     const text=JSON.stringify(row);
     expect(text,`${t}`).not.toMatch(/member2@x\.test|mgr2@x\.test/);
     if('team_id' in row && !own.has(row.team_id))expect(released && manager.has(text),`${t} row of another team: ${text}`).toBe(true);
    }
    if(mine.length)seen.push(t);
   }
   // The sweep really reads the member's rows: their team, and their released results.
   expect(seen).toEqual(expect.arrayContaining(['events','teams',...(released?['scorecards','scorecard_scores','scorecard_feedback','penalties','technical_inspections']:[])]));
  }
 });
});

describe('every use of is_member answers a member as it answers their manager',()=>{
 it('events, races, timing, racing, inspection scope, event branding, files, photos and the pass reference',async()=>{
  const same=async(sql:string,params:unknown[]=[w.eventId])=>{
   const ask=async(who:Who)=>{try{return {ok:(await as(db,who,q=>q(sql,params))).rows};}catch(e:any){return {code:e.code};}};
   const member=await ask('member1');expect(member,sql).toEqual(await ask('mgr1'));return member;
  };
  await uploadPhoto(w.team1);await uploadPhoto(w.team2);
  await db.query("update team_photos set approved_content=decode($2,'base64'),approval_status='approved' where event_id=$1",[w.eventId,png]);
  await upload('mgr1',w.team1,{kind:'logo',...svg,name:'logo.svg'});await upload('mgr2',w.team2,{kind:'logo',...svg,name:'logo.svg'});
  await db.query("insert into race_heats(id,event_id,heat_number,label,phase,lane1_team,lane2_team,lane1_car,lane2_car,lane1_status,lane2_status,source) values(gen_random_uuid(),$1,1,'Run','reaction',$2,$3,'A','B','pending','pending','manual')",[w.eventId,w.team1,w.team2]);
  for(const released of [false,true]){
   if(released)await release();
   expect((await same('select id from events where id=$1')).ok).toEqual([{id:w.eventId}]);
   expect((await same('select id from race_heats where event_id=$1')).ok).toHaveLength(released?1:0);
   expect((await same('select race_timing_state($1) r')).ok).toEqual([{r:null}]);
   expect(await same('select racing_state($1) r')).toEqual(DENIED);
   expect((await same('select inspection_scope($1) r')).ok).toHaveLength(1);
   expect((await same('select event_branding($1) r')).ok).toHaveLength(1);
   expect(teamsOf((await same('select * from list_team_files($1)')).ok??[])).toEqual([w.team1]);
   // The approved cutout: a manager (who holds an event role) may fetch any team's; a member only their own until release.
   const cutout=(who:Who,team:string)=>call(who,"download_team_photo($1,$2,'approved')->>'teamId'",[w.eventId,team]);
   expect(await cutout('mgr1',w.team2)).toBe(w.team2);
   expect(await cutout('member1',w.team1)).toBe(w.team1);
   if(released)expect(await cutout('member1',w.team2)).toBe(w.team2);
   else await expect(cutout('member1',w.team2)).rejects.toMatchObject(DENIED);
   // A member who also holds a real role at the event keeps that role's access.
   expect(await helper('member1','holds_event_role($1)',[w.eventId])).toBe(false);
   expect(await helper('mgr1','holds_event_role($1)',[w.eventId])).toBe(true);
   expect(await same('select pass_pulse_key($1) r')).toEqual(DENIED);
  }
  // reads_team_file's logo branch and reads_team_photo are not callable directly; ask them as each user.
  for(const who of ['member1','mgr1'] as const){
   expect(await helper(who,"reads_team_file($1,$2,'logo')",[w.eventId,w.team2]),who).toBe(false);
   expect(await helper(who,'reads_team_photo($1,$2)',[w.eventId,w.team2]),who).toBe(false);
  }
 });
});

it('a member who also holds a role at the event keeps that role’s access to other teams’ cutouts',async()=>{
 await uploadPhoto(w.team2);
 await db.query("update team_photos set approved_content=decode($2,'base64'),approval_status='approved' where event_id=$1",[w.eventId,png]);
 const cutout=()=>call('member1',"download_team_photo($1,$2,'approved')->>'teamId'",[w.eventId,w.team2]);
 await expect(cutout()).rejects.toMatchObject(DENIED);
 await db.query("insert into event_roles(event_id,user_id,role,panel,team_id,email) values($1,$2,'judge','verbal',$3,$4)",[w.eventId,ids.member1,w.team2,EMAIL.member1]);
 expect(await cutout()).toBe(w.team2);
});

it('no function hands a member someone else’s address',async()=>{
 await as(db,'organiser',q=>q('select set_team_contact($1,$2,$3)',[w.eventId,w.team1,'contact1@x.test']));
 await as(db,'organiser',q=>q('select set_team_contact($1,$2,$3)',[w.eventId,w.team2,'contact2@x.test']));
 await upload('mgr1',w.team1);await uploadPhoto(w.team1);await concern('mgr1',w.team1,'From the manager');await concern('member1',w.team1,'From a student');
 await schedule();await snapshot();await release();
 const texts=[
  await call('member1','my_schedule($1)',[w.eventId]),await call('member1','submission_state($1)',[w.eventId]),
  await rows('member1','select * from list_team_files($1)',[w.eventId]),await rows('member1','select * from list_team_photos($1)',[w.eventId]),
  await rows('member1','select * from list_team_concerns($1)',[w.eventId]),await call('member1','released_results($1)',[w.eventId]),
  await call('member1','get_compulsory_assets($1,$2)',[w.eventId,w.team1]),await call('member1','get_broadcast_team_photo($1,$2)',[w.eventId,w.team1]),
 ].map(v=>JSON.stringify(v));
 for(const text of texts)expect(text.replaceAll(EMAIL.member1,'')).not.toContain('@');
});

// Final review fixes.
it('who approved a team photograph is told to event staff only',async()=>{
 await uploadPhoto(w.team1);
 await db.query("update team_photos set approved_by=$2,approved_at=now(),approval_status='approved' where event_id=$1",[w.eventId,ids.organiser]);
 const approvedBy=async(who:Who)=>(await rows(who,'select "approvedBy" from list_team_photos($1)',[w.eventId])).map(r=>r.approvedBy);
 expect(await approvedBy('organiser')).toEqual([ids.organiser]);
 expect(await approvedBy('chair')).toEqual([ids.organiser]);
 expect(await approvedBy('mgr1')).toEqual([null]);
 expect(await approvedBy('member1')).toEqual([null]);
});

it('the hidden administrator on a team is shown to no one else, in the accounts list or as a feedback sender',async()=>{
 await db.query("insert into platform_organisers(user_id,email,scope,granted_by,display_name,hide_identity) values($1,$2,'platform',$3,'Hidden Admin',true) on conflict(user_id) do update set hide_identity=true",[ids.outsider,EMAIL.outsider,ids.admin]);
 try{
  await db.query("insert into event_roles(event_id,user_id,role,team_id,email,display_name) values($1,$2,'team_manager',$3,$4,'Hidden Admin')",[w.eventId,ids.outsider,w.team1,EMAIL.outsider]);
  await db.query("insert into invitations(event_id,email,role,team_id,display_name) values($1,$2,'team_manager',$3,'Hidden Admin')",[w.eventId,EMAIL.outsider,w.team2]);
  await account('outsider',w.team1,'Hidden Admin');
  await concern('outsider',w.team1,'From the hidden administrator');
  for(const [who,team] of [['organiser',null],['chair',null],['organiser',w.team1],['mgr1',w.team1],['mgr2',w.team2]] as [Who,string|null][]){
   const text=JSON.stringify(await call(who,'list_team_accounts($1,$2)',[w.eventId,team]));
   expect(text,`${who} ${team}`).not.toContain(EMAIL.outsider);
   expect(text,`${who} ${team}`).not.toContain('Hidden Admin');
  }
  for(const who of ['organiser','chair','mgr1','member1'] as Who[]){
   const sent=(await rows(who,'select message,"sentBy" from list_team_concerns($1)',[w.eventId])).find(r=>r.message==='From the hidden administrator');
   expect(sent?.sentBy,who).toBe('Team manager');
  }
  // They still see themselves.
  expect(JSON.stringify(await call('outsider','list_team_accounts($1,$2)',[w.eventId,w.team1]))).toContain(EMAIL.outsider);
 }finally{
  await db.query('delete from platform_organisers where user_id=$1',[ids.outsider]);
 }
});
