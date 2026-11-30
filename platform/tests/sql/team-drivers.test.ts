import {beforeAll,beforeEach,afterAll,it,expect} from 'vitest';
import {as,makeDb,seedWorld,ids,type World,type Who} from './harness';
let w:World;
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
beforeAll(async()=>{w=await seedWorld(await makeDb());});beforeEach(async()=>{w=await seedWorld(w.db);});afterAll(async()=>w.db.close());
const member=(id:string,name:string,role='Engineer')=>({id,name,role,fileName:`${id}.png`,photoMime:'image/png',photoBase64:png});
const members=(list:unknown[],who:Who='mgr1',team=w.team1)=>as(w.db,who,q=>q('select save_team_media_details($1,$2,$3,$4::jsonb)',[w.eventId,team,'member_portraits',JSON.stringify(list)]));
const nominate=async(memberId:string|null,who:Who|null='mgr1',team=w.team1)=>(await as(w.db,who,q=>q('select set_team_driver($1,$2,$3) d',[w.eventId,team,memberId]))).rows[0].d;
const driver=async(who:Who|null='mgr1',team=w.team1)=>(await as(w.db,who,q=>q('select team_driver($1,$2) d',[w.eventId,team]))).rows[0].d;
const list=async(who:Who|null='organiser')=>(await as(w.db,who,q=>q('select list_event_drivers($1) l',[w.eventId]))).rows[0].l;
const portrait=async(team=w.team1,who:Who|null='organiser')=>(await as(w.db,who,q=>q('select download_driver_portrait($1,$2) p',[w.eventId,team]))).rows[0].p;

it('lets a team manager nominate one of their members, change it and clear it',async()=>{
 await members([member('m1','Aarav Sharma'),member('m2','Diya Iyer','Driver & Graphics')]);
 expect(await driver()).toBeNull();
 expect(await nominate('m1')).toMatchObject({memberId:'m1',name:'Aarav Sharma',role:'Engineer',hasPortrait:true,removed:false});
 expect(await nominate('m2')).toMatchObject({memberId:'m2',name:'Diya Iyer',role:'Driver & Graphics'});
 expect(await driver()).toMatchObject({memberId:'m2'});
 expect(await nominate(null)).toBeNull();expect(await driver()).toBeNull();
});
it('only accepts a member the team has listed',async()=>{
 await members([member('m1','Aarav Sharma')]);
 await expect(nominate('m9')).rejects.toMatchObject({code:'22023'});
 await expect(nominate('m1',`mgr1`,w.team2)).rejects.toMatchObject({code:'42501'});
});
it('marks a nominated driver who is later removed from the member list',async()=>{
 await members([member('m1','Aarav Sharma'),member('m2','Diya Iyer')]);await nominate('m1');
 await members([member('m2','Diya Iyer')]);
 expect(await driver()).toMatchObject({memberId:'m1',name:'Aarav Sharma',removed:true,hasPortrait:false});
 await expect(portrait()).rejects.toMatchObject({code:'P0002'});
});
it('lets the Organiser and Chair nominate, but not other teams, judges, outsiders, spectators or anonymous users',async()=>{
 await members([member('m1','Aarav Sharma')]);
 expect(await nominate('m1','organiser')).toMatchObject({memberId:'m1'});
 expect(await nominate('m1','chair')).toMatchObject({memberId:'m1'});
 for(const who of ['mgr2','judgeV','leadV','outsider',null] as const)await expect(nominate('m1',who)).rejects.toMatchObject({code:'42501'});
 await w.db.query("insert into platform_organisers(user_id,email,scope,granted_by) values($1,'outsider@x.test','spectator',$2)",[ids.outsider,ids.admin]);
 try{await expect(nominate(null,'outsider')).rejects.toBeDefined();expect(await driver('outsider')).toMatchObject({memberId:'m1'});}
 finally{await w.db.query('delete from platform_organisers where user_id=$1',[ids.outsider]);}
});
it('shows event staff every team with its driver and serves the driver portraits',async()=>{
 await members([member('m1','Aarav Sharma'),member('m2','Diya Iyer')]);await nominate('m2');
 const rows=await list();
 expect(rows).toHaveLength(2);
 expect(rows.find((r:{teamId:string})=>r.teamId===w.team1)).toMatchObject({driver:{memberId:'m2',name:'Diya Iyer',hasPortrait:true}});
 expect(rows.find((r:{teamId:string})=>r.teamId===w.team2).driver).toBeNull();
 expect(JSON.stringify(rows)).not.toContain(png);
 expect(await list('chair')).toHaveLength(2);
 expect(await portrait()).toMatchObject({teamId:w.team1,memberId:'m2',name:'Diya Iyer',fileName:'m2.png',mime:'image/png',base64:png});
 expect(await portrait(w.team1,'chair')).toMatchObject({memberId:'m2'});
 await expect(portrait(w.team2)).rejects.toMatchObject({code:'P0002'});
});
it('keeps the list and portraits from team managers, judges, outsiders and anonymous users',async()=>{
 await members([member('m1','Aarav Sharma')]);await nominate('m1');
 for(const who of ['mgr1','mgr2','judgeV','leadV','outsider',null] as const){
  await expect(list(who)).rejects.toMatchObject({code:'42501'});
  await expect(portrait(w.team1,who)).rejects.toMatchObject({code:'42501'});
 }
 for(const who of ['mgr2','judgeV','outsider',null] as const)await expect(driver(who)).rejects.toMatchObject({code:'42501'});
});
it('freezes nominations once results are released but keeps them readable',async()=>{
 await members([member('m1','Aarav Sharma')]);await nominate('m1');
 await w.db.query('update events set results_released=true where id=$1',[w.eventId]);
 await expect(nominate(null)).rejects.toMatchObject({code:'55000'});
 expect((await list())[0]).toBeDefined();expect(await portrait()).toMatchObject({memberId:'m1'});
});
it('removes the nomination with the team and keeps the table closed to the API roles',async()=>{
 await members([member('m1','Aarav Sharma')]);await nominate('m1');
 await expect(as(w.db,'organiser',q=>q('select * from team_drivers'))).rejects.toBeDefined();
 await w.db.query('delete from teams where id=$1',[w.team1]);
 expect((await w.db.query<{n:number}>('select count(*)::int n from team_drivers where team_id=$1',[w.team1])).rows[0].n).toBe(0);
});
