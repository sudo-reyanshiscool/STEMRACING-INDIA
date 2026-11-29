import {afterAll,beforeAll,beforeEach,expect,it} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {as,EMAIL,ids,makeDb,seedWorld,type Who,type World} from './harness';

// Migration 0062: organisers, and team managers for their own team, manage team accounts; organisers import a sheet.

let db:PGlite,w:World;
const DENIED={code:'42501'};
const BAD={code:'22023'};
beforeAll(async()=>{db=await makeDb();});
beforeEach(async()=>{w=await seedWorld(db);await db.query("update platform_organisers set scope='competition' where user_id=$1",[ids.invitee]);});
afterAll(async()=>{await db.close();});

type Row={row:number;team:string;name:string;email:string;role:string};
const R=(row:number,team:string,name:string,email:string,role=''):Row=>({row,team,name,email,role});
const imp=async(rows:unknown,dry:boolean,who:Who='organiser')=>(await as(db,who,q=>q('select import_team_accounts($1,$2::jsonb,$3) r',[w.eventId,JSON.stringify(rows),dry]))).rows[0].r;
const call=async<T=any>(who:Who|null,sql:string,params:unknown[]=[]):Promise<T>=>(await as(db,who,q=>q(`select ${sql} r`,params))).rows[0].r;
const save=(who:Who,team:string,account:string|null,name:string,email:string)=>call<string>(who,'save_team_account($1,$2,$3,$4,$5)',[w.eventId,team,account,name,email]);
const remove=(who:Who,account:string)=>call(who,'remove_team_account($1)',[account]);
const list=(who:Who,team:string|null=null)=>call<any[]>(who,'list_team_accounts($1,$2)',[w.eventId,team]);
const addAccount=async(email:string,team=w.team1,name='Asha Rao',user:string|null=null)=>(await db.query<{id:string}>(
 'insert into team_accounts(event_id,team_id,email,name,user_id,created_by) values($1,$2,$3,$4,$5,$6) returning id',[w.eventId,team,email,name,user,ids.organiser])).rows[0].id;
const invite=(email:string,team=w.team1,coordinator=false)=>db.query("insert into invitations(event_id,email,role,team_id,coordinator) values($1,$2,'team_manager',$3,$4)",[w.eventId,email,team,coordinator]);
/** Everything an import may write, to show a refused import wrote nothing. */
const state=async()=>({
 accounts:(await db.query('select team_id,email,name,user_id from team_accounts where event_id=$1 order by email',[w.eventId])).rows,
 invitations:(await db.query('select team_id,email,role,coordinator from invitations where event_id=$1 order by email,team_id',[w.eventId])).rows,
 roles:(await db.query("select team_id,user_id,coordinator from event_roles where event_id=$1 and role='team_manager' order by user_id,team_id",[w.eventId])).rows,
});
const teamNo=(n:number)=>String(n);
async function moreTeams(upTo:number){
 for(let n=3;n<=upTo;n++)await db.query('insert into teams(event_id,number,name) values($1,$2,$3)',[w.eventId,teamNo(n),`Team ${n}`]);
}
/** A dry run reports exactly these errors; a real run raises and writes nothing. */
async function refused(rows:Row[],errors:{row:number;message:string}[]){
 const dry=await imp(rows,true);
 expect(dry.errors).toEqual(errors);
 const before=await state();
 await expect(imp(rows,false)).rejects.toMatchObject(BAD);
 expect(await state()).toEqual(before);
}
const sheet=()=>[
 R(1,'1','Asha Rao','asha@x.test'),
 R(2,'1','Ravi Kumar','ravi@x.test'),
 R(3,'1','Hema Lead','head@x.test','manager'),
 R(4,'1','Ms Iyer','teacher@x.test','coordinator'),
];

it('an import adds members, a manager and a coordinator',async()=>{
 const before=await state();
 expect(await imp(sheet(),true)).toEqual({added:4,changed:0,unchanged:0,demoted:[],errors:[]});
 expect(await state()).toEqual(before);
 expect(await imp(sheet(),null as unknown as boolean)).toMatchObject({added:4});
 expect(await state()).toEqual(before);
 expect(await imp(sheet(),false)).toEqual({added:4,changed:0,unchanged:0,demoted:[],errors:[]});
 const s=await state();
 expect(s.accounts).toEqual([
  {team_id:w.team1,email:'asha@x.test',name:'Asha Rao',user_id:null},
  {team_id:w.team1,email:'head@x.test',name:'Hema Lead',user_id:null},
  {team_id:w.team1,email:'ravi@x.test',name:'Ravi Kumar',user_id:null},
 ]);
 expect(s.invitations).toEqual([
  {team_id:w.team1,email:'head@x.test',role:'team_manager',coordinator:false},
  {team_id:w.team1,email:'teacher@x.test',role:'team_manager',coordinator:true},
 ]);
 const team1=await list('organiser',w.team1);
 expect(team1.map(a=>[a.kind,a.name,a.email,a.signedIn,a.accountId===null])).toEqual([
  ['coordinator','Ms Iyer','teacher@x.test',false,true],
  ['manager','','mgr1@x.test',true,true],
  ['manager','Hema Lead','head@x.test',false,false],
  ['member','Asha Rao','asha@x.test',false,false],
  ['member','Ravi Kumar','ravi@x.test',false,false],
 ]);
});

it('a second upload changes nothing',async()=>{
 await imp(sheet(),false);
 const before=await state();
 expect(await imp(sheet(),false)).toEqual({added:0,changed:0,unchanged:4,demoted:[],errors:[]});
 expect(await state()).toEqual(before);
 const renamed=sheet();renamed[1].name='Ravi K';
 expect(await imp(renamed,true)).toMatchObject({added:0,changed:1,unchanged:3});
});

it('an unknown team is an error',async()=>{
 await refused([R(1,'1','A','a@x.test'),R(2,' 99 ','B','b@x.test')],[{row:2,message:'Team 99 is not in this event.'}]);
});

it('team numbers match whatever the case and spacing',async()=>{
 await db.query("update teams set number='A7' where id=$1",[w.team1]);
 expect(await imp([R(1,' a7 ','A','a@x.test')],true)).toMatchObject({added:1,errors:[]});
});

it('an address that is not an email address is an error',async()=>{
 await refused([R(1,'1','A','not-an-address'),R(2,'1','B',`${'a'.repeat(250)}@x.test`)],[
  {row:1,message:'Row has an address that is not an email address.'},
  {row:2,message:'Row has an address that is not an email address.'},
 ]);
});

it('the same address twice for one team is an error',async()=>{
 await refused([R(1,'1','A','a@x.test'),R(2,'1','A again',' A@X.test ')],[{row:2,message:'This address appears twice for team 1.'}]);
});

it('a student on two teams is an error, in the file or against existing accounts',async()=>{
 await refused([R(1,'1','A','a@x.test'),R(2,'2','A','a@x.test')],[{row:2,message:'This address is already on team 1.'}]);
 await addAccount('b@x.test',w.team2);
 await refused([R(1,'1','B','b@x.test')],[{row:1,message:'This address is already on team 2.'}]);
});

it('more than 12 students on a team is an error, counting accounts not in the file',async()=>{
 for(let i=1;i<=10;i++)await addAccount(`s${i}@x.test`,w.team1,`Student ${i}`);
 const kept=Array.from({length:10},(_,i)=>R(i+1,'1',`Student ${i+1}`,`s${i+1}@x.test`));
 expect(await imp([...kept,R(11,'1','New 1','n1@x.test'),R(12,'1','New 2','n2@x.test')],true)).toMatchObject({added:2,unchanged:10,errors:[]});
 await refused([R(1,'1','New 1','n1@x.test'),R(2,'1','New 2','n2@x.test'),R(3,'1','New 3','n3@x.test',),R(4,'1','Teacher','t@x.test','coordinator')],[
  {row:1,message:'Team 1 would have more than 12 students.'},
  {row:2,message:'Team 1 would have more than 12 students.'},
  {row:3,message:'Team 1 would have more than 12 students.'},
 ]);
});

it('an address that is already event staff is an error',async()=>{
 await db.query("insert into invitations(event_id,email,role,panel,display_name) values($1,'judge2@x.test','judge','verbal','Judge Two')",[w.eventId]);
 await refused([R(1,'1','V',EMAIL.judgeV),R(2,'2','J2','judge2@x.test','coordinator'),R(3,'1','Chair',EMAIL.chair,'manager')],[
  {row:1,message:'This address is already event staff.'},
  {row:2,message:'This address is already event staff.'},
  {row:3,message:'This address is already event staff.'},
 ]);
});

it('a coordinator cannot also be a student on the team',async()=>{
 await addAccount('teacher@x.test');
 await refused([R(1,'1','Ms Iyer','teacher@x.test','coordinator')],[{row:1,message:'A coordinator cannot also be a student on the team.'}]);
});

it('every bad row is reported, in row order, and good rows count nothing',async()=>{
 const r=await imp([R(5,'9','A','a@x.test'),R(6,'1','B','b@x.test'),R(7,'1','C','bad'),R(8,'1','B','b@x.test')],true);
 expect(r).toEqual({added:1,changed:0,unchanged:0,demoted:[],errors:[
  {row:5,message:'Team 9 is not in this event.'},{row:7,message:'Row has an address that is not an email address.'},{row:8,message:'This address appears twice for team 1.'}]});
});

it('a blank role leaves a current manager alone',async()=>{
 const r=await imp([R(1,'1','Mgr One',EMAIL.mgr1)],false);
 expect(r).toMatchObject({added:1,demoted:[]});
 expect(await call('mgr1','manages_team($1,$2)',[w.eventId,w.team1])).toBe(true);
 expect((await list('organiser',w.team1)).find(a=>a.email===EMAIL.mgr1)).toMatchObject({kind:'manager',name:'Mgr One'});
});

it('the word member takes full access away and says so',async()=>{
 const rows=[R(1,'1','Mgr One',EMAIL.mgr1,'member')];
 expect((await imp(rows,true)).demoted).toEqual([{team:'1',name:'Mgr One',email:EMAIL.mgr1}]);
 expect(await call('mgr1','manages_team($1,$2)',[w.eventId,w.team1])).toBe(true);
 expect((await imp(rows,false)).demoted).toEqual([{team:'1',name:'Mgr One',email:EMAIL.mgr1}]);
 await call('mgr1','claim_invitations()');
 expect(await call('mgr1','manages_team($1,$2)',[w.eventId,w.team1])).toBe(false);
 expect(await call('mgr1','on_team($1,$2)',[w.eventId,w.team1])).toBe(true);
 expect((await imp(rows,false))).toMatchObject({unchanged:1,demoted:[]});
});

it('a coordinator across two teams',async()=>{
 await imp([R(1,'1','Ms Coord',EMAIL.coord,'coordinator'),R(2,'2','Ms Coord',EMAIL.coord,'coordinator')],false);
 await call('coord','claim_invitations()');
 expect(await call('coord','manages_team($1,$2)',[w.eventId,w.team1])).toBe(true);
 expect(await call('coord','manages_team($1,$2)',[w.eventId,w.team2])).toBe(true);
 expect((await db.query("select team_id,coordinator from event_roles where event_id=$1 and user_id=$2 order by team_id=$3 desc",[w.eventId,ids.coord,w.team1])).rows)
  .toEqual([{team_id:w.team1,coordinator:true},{team_id:w.team2,coordinator:true}]);
 expect((await list('organiser',w.team1)).filter(a=>a.kind==='coordinator')).toEqual([{accountId:null,teamId:w.team1,kind:'coordinator',name:'Ms Coord',email:EMAIL.coord,signedIn:true,passId:null}]);
 // The team's manager sees the coordinator without her address.
 expect((await list('mgr1',w.team1)).filter(a=>a.kind==='coordinator')).toEqual([{accountId:null,teamId:w.team1,kind:'coordinator',name:'Ms Coord',email:null,signedIn:true,passId:null}]);
});

it('an address that has already signed in gets the role at once',async()=>{
 await imp([R(1,'2','Member Two',EMAIL.member2,'manager')],false);
 expect(await call('member2','manages_team($1,$2)',[w.eventId,w.team2])).toBe(true);
 expect((await state()).invitations).toEqual([]);
});

it('only staff import',async()=>{
 await spectator();
 await db.query("insert into team_accounts(event_id,team_id,email,name,user_id,created_by) values($1,$2,$3,'M',$4,$5)",[w.eventId,w.team1,EMAIL.member1,ids.member1,ids.mgr1]);
 for(const who of ['mgr1','member1','outsider','invitee'] as Who[])await expect(imp(sheet(),true,who),who).rejects.toMatchObject(DENIED);
 expect((await imp(sheet(),true,'chair')).added).toBe(4);
 await expect(imp(Array.from({length:2001},(_,i)=>R(i+1,'1','A',`a${i}@x.test`)),true)).rejects.toMatchObject(BAD);
});

it('a team manager manages their own team’s members only',async()=>{
 const id=await save('mgr1',w.team1,null,'Asha','asha@x.test');
 expect(await save('mgr1',w.team1,id,'Asha Rao',' Asha.R@X.test ')).toBe(id);
 expect((await state()).accounts).toEqual([{team_id:w.team1,email:'asha.r@x.test',name:'Asha Rao',user_id:null}]);
 await remove('mgr1',id);
 expect((await state()).accounts).toEqual([]);
 await expect(save('mgr1',w.team2,null,'Ravi','ravi@x.test')).rejects.toMatchObject(DENIED);
 const other=await addAccount('ravi@x.test',w.team2);
 await expect(save('mgr1',w.team1,other,'Ravi','ravi@x.test')).rejects.toMatchObject(DENIED);
 await expect(remove('mgr1',other)).rejects.toMatchObject(DENIED);
 const head=await addAccount('head@x.test',w.team1,'Hema Lead');await invite('head@x.test');
 await expect(save('mgr1',w.team1,head,'Hema','head@x.test')).rejects.toMatchObject(DENIED);
 await expect(remove('mgr1',head)).rejects.toMatchObject(DENIED);
 for(let i=2;i<=12;i++)await addAccount(`s${i}@x.test`,w.team1,`Student ${i}`);
 await expect(save('mgr1',w.team1,null,'Thirteen','s13@x.test')).rejects.toMatchObject({code:'22023',message:'a team has at most 12 student accounts'});
 for(const who of ['member1','outsider','judgeV'] as Who[])await expect(save(who,w.team1,null,'X','x@x.test'),who).rejects.toMatchObject(DENIED);
});

it('saving checks the address like an import does',async()=>{
 await addAccount('ravi@x.test',w.team2);
 await expect(save('organiser',w.team1,null,'Ravi','ravi@x.test')).rejects.toMatchObject({code:'22023',message:'This address is already on team 2.'});
 await expect(save('organiser',w.team1,null,'V',EMAIL.judgeV)).rejects.toMatchObject({code:'22023',message:'This address is already event staff.'});
 await invite('teacher@x.test',w.team1,true);
 await expect(save('organiser',w.team1,null,'T','teacher@x.test')).rejects.toMatchObject({code:'22023',message:'A coordinator cannot also be a student on the team.'});
 await expect(save('mgr1',w.team1,null,'X','nope')).rejects.toMatchObject(BAD);
 await expect(save('mgr1',w.team1,null,' ','x@x.test')).rejects.toMatchObject(BAD);
});

it('a team manager cannot probe addresses on other teams or among staff',async()=>{
 const generic={code:'22023',message:'This address cannot be added to the team.'};
 await addAccount('ravi@x.test',w.team2);
 const mine=await addAccount('asha@x.test',w.team1);
 for(const attempt of [()=>save('mgr1',w.team1,null,'Ravi','ravi@x.test'),()=>save('mgr1',w.team1,null,'V',EMAIL.judgeV),
  ()=>save('mgr1',w.team1,mine,'Asha','ravi@x.test'),()=>save('mgr1',w.team1,mine,'Asha',EMAIL.chair)]){
  const e=await attempt().then(()=>null,(err:any)=>err);
  expect(e).toMatchObject(generic);
  expect(JSON.stringify({message:e.message,detail:e.detail,hint:e.hint})).not.toMatch(/team 2|staff/);
 }
});

it('correcting an address signs the old one out',async()=>{
 const id=await addAccount(EMAIL.member1,w.team1,'Asha',ids.member1);
 expect(await call('member1','on_team($1,$2)',[w.eventId,w.team1])).toBe(true);
 await save('mgr1',w.team1,id,'Asha',EMAIL.member1b);
 expect(await call('member1','on_team($1,$2)',[w.eventId,w.team1])).toBe(false);
 expect((await state()).accounts).toEqual([{team_id:w.team1,email:EMAIL.member1b,name:'Asha',user_id:null}]);
 await save('mgr1',w.team1,id,'Asha K',EMAIL.member1b);
 await call('member1b','claim_invitations()');
 expect(await call('member1b','on_team($1,$2)',[w.eventId,w.team1])).toBe(true);
 await save('mgr1',w.team1,id,'Asha Kumar',EMAIL.member1b);
 expect(await call('member1b','on_team($1,$2)',[w.eventId,w.team1])).toBe(true);
});

it('staff move and remove the team manager’s access with the manager’s account',async()=>{
 const own=await addAccount(EMAIL.mgr1,w.team1,'Mgr One');
 await save('organiser',w.team1,own,'Mgr One','mgr1.new@x.test');
 expect(await call('mgr1','manages_team($1,$2)',[w.eventId,w.team1])).toBe(false);
 expect((await state()).invitations).toEqual([{team_id:w.team1,email:'mgr1.new@x.test',role:'team_manager',coordinator:false}]);
 await save('organiser',w.team1,own,'Mgr One',EMAIL.member1);
 expect((await state()).invitations).toEqual([]);
 expect(await call('member1','manages_team($1,$2)',[w.eventId,w.team1])).toBe(true);
 await remove('organiser',own);
 expect(await call('member1','manages_team($1,$2)',[w.eventId,w.team1])).toBe(false);
 expect(await call('mgr2','manages_team($1,$2)',[w.eventId,w.team2])).toBe(true);
});

it('who can read addresses',async()=>{
 await imp(sheet(),false);
 await addAccount('ravi2@x.test',w.team2,'Ravi Two');
 await spectator();
 const all=await list('organiser');
 expect(new Set(all.map(a=>a.teamId))).toEqual(new Set([w.team1,w.team2]));
 expect(all.map(a=>a.email)).toContain('ravi2@x.test');
 expect(await list('chair')).toEqual(all);
 const mine=await list('mgr1',w.team1);
 expect(mine.every(a=>a.teamId===w.team1)).toBe(true);
 expect(mine).toHaveLength(5);
 await expect(list('mgr1',w.team2)).rejects.toMatchObject(DENIED);
 await expect(list('mgr1')).rejects.toMatchObject(DENIED);
 await db.query("insert into team_accounts(event_id,team_id,email,name,user_id,created_by) values($1,$2,$3,'M',$4,$5)",[w.eventId,w.team1,EMAIL.member1,ids.member1,ids.mgr1]);
 for(const who of ['member1','judgeV','invitee','outsider'] as Who[]){
  await expect(list(who),who).rejects.toMatchObject(DENIED);
  await expect(list(who,w.team1),who).rejects.toMatchObject(DENIED);
 }
});

it('no address in the audit log',async()=>{
 const before=(await db.query<{n:string}>('select coalesce(max(id),0) n from audit_log')).rows[0].n;
 await imp(sheet(),false);
 const id=await save('mgr1',w.team1,null,'Kiran','kiran@x.test');
 await save('mgr1',w.team1,id,'Kiran','kiran.k@x.test');
 await remove('mgr1',id);
 const logged=(await db.query<{detail:string;entity:string}>('select detail::text detail,entity from audit_log where id>$1',[before])).rows;
 expect(logged.filter(l=>l.entity==='team_accounts').length).toBeGreaterThanOrEqual(4);
 expect(logged.filter(l=>l.detail?.includes('@'))).toEqual([]);
});

it('400 rows import in one call',async()=>{
 await moreTeams(50);
 const rows:Row[]=[];
 for(let t=1;t<=50;t++)for(let s=1;s<=8;s++)rows.push(R(rows.length+1,teamNo(t),`Student ${t}-${s}`,`s${t}-${s}@x.test`,s===1?'manager':''));
 const started=Date.now();
 expect(await imp(rows,false)).toMatchObject({added:400,errors:[]});
 expect(Date.now()-started).toBeLessThan(8000);
 expect(await imp(rows,true)).toMatchObject({unchanged:400});
});

/** The platform spectator `invitee`, given the organiser role too to show the spectator test is its own. */
async function spectator(){
 await db.query("update platform_organisers set scope='spectator' where user_id=$1",[ids.invitee]);
 await db.query("insert into event_roles(event_id,user_id,role,email) values($1,$2,'organiser',$3)",[w.eventId,ids.invitee,EMAIL.invitee.toLowerCase()]);
}

// Final review fixes.
it('a team manager reads the addresses of their team’s accounts, but not of its coordinator or other team managers',async()=>{
 await imp(sheet(),false);
 await invite('co.manager@x.test');
 const shown=(l:any[])=>l.map(a=>a.email===null?'(blank)':a.email).sort();
 const mine=await list('mgr1',w.team1);
 // The rows are kept: the coordinator, the invited co-manager and the caller's own manager row.
 expect(shown(mine.filter(a=>!a.accountId))).toEqual(['(blank)','(blank)',EMAIL.mgr1]);
 expect(mine.find(a=>a.kind==='coordinator')).toMatchObject({name:'Ms Iyer',email:null});
 expect(shown(mine.filter(a=>a.accountId))).toEqual(['asha@x.test','head@x.test','ravi@x.test']);
 const staff=await list('organiser',w.team1);
 expect(shown(staff.filter(a=>!a.accountId))).toEqual(['co.manager@x.test',EMAIL.mgr1,'teacher@x.test']);
 expect(await list('chair',w.team1)).toEqual(staff);
});

it('a team manager cannot add an account on another team manager’s address, but may on their own',async()=>{
 const generic={code:'22023',message:'This address cannot be added to the team.'};
 await invite('co.manager@x.test');
 await db.query("insert into event_roles(event_id,user_id,role,team_id,email) values($1,$2,'team_manager',$3,$4)",[w.eventId,ids.member1,w.team1,EMAIL.member1]);
 const before=await state();
 await expect(save('mgr1',w.team1,null,'Co Manager','co.manager@x.test')).rejects.toMatchObject(generic);
 await expect(save('mgr1',w.team1,null,'Member One',' Member1@X.test')).rejects.toMatchObject(generic);
 expect(await state()).toEqual(before);
 const asha=await addAccount('asha@x.test');
 await expect(save('mgr1',w.team1,asha,'Asha',EMAIL.member1)).rejects.toMatchObject(generic);
 expect(await save('mgr1',w.team1,null,'Meera Nair',EMAIL.mgr1)).toEqual(expect.any(String));
 // Staff still may.
 expect(await save('organiser',w.team1,null,'Co Manager','co.manager@x.test')).toEqual(expect.any(String));
});

it('staff are not told that a hidden administrator’s or the owner’s address is event staff',async()=>{
 const generic='This address cannot be added to the team.';
 await db.query("insert into platform_organisers(user_id,email,scope,granted_by,hide_identity) values($1,$2,'platform',$3,true) on conflict(user_id) do update set hide_identity=true",[ids.outsider,EMAIL.outsider,ids.admin]);
 try{
  await db.query("insert into event_roles(event_id,user_id,role,email) values($1,$2,'organiser',$3),($1,$4,'organiser',$5)",[w.eventId,ids.outsider,EMAIL.outsider,ids.admin,EMAIL.admin]);
  for(const addr of [EMAIL.outsider,EMAIL.admin]){
   await expect(save('organiser',w.team1,null,'X',addr),addr).rejects.toMatchObject({code:'22023',message:generic});
   expect((await imp([R(1,'1','X',addr)],true)).errors,addr).toEqual([{row:1,message:generic}]);
  }
  // A visible member of staff is still named as staff.
  await expect(save('organiser',w.team1,null,'V',EMAIL.judgeV)).rejects.toMatchObject({code:'22023',message:'This address is already event staff.'});
 }finally{
  await db.query('delete from platform_organisers where user_id=$1',[ids.outsider]);
 }
});

it('an address from the sheet in mixed case with a trailing space is claimed by a sign-in in lower case',async()=>{
 const original=(await db.query<{email:string}>('select email from auth.users where id=$1',[ids.member1])).rows[0].email;
 await db.query('update auth.users set email=$2 where id=$1',[ids.member1,'asha.k@x.test']);
 try{
  expect(await imp([R(1,'1','Asha K','Asha.K@X.test ')],false)).toMatchObject({added:1,errors:[]});
  expect((await state()).accounts).toEqual([{team_id:w.team1,email:'asha.k@x.test',name:'Asha K',user_id:null}]);
  expect(await call('member1','claim_invitations()')).toBe(1);
  expect((await state()).accounts).toEqual([{team_id:w.team1,email:'asha.k@x.test',name:'Asha K',user_id:ids.member1}]);
  expect(await call('member1','on_team($1,$2)',[w.eventId,w.team1])).toBe(true);
 }finally{
  await db.query('update auth.users set email=$2 where id=$1',[ids.member1,original]);
 }
});
