import {afterEach,beforeEach,expect,it} from 'vitest';
import type {PGlite} from '@electric-sql/pglite';
import {as,EMAIL,ids,makeDb,seedWorld,type Who,type World} from './harness';

// Migration 0062: every student on a team gets their own login.

let db:PGlite,w:World;
beforeEach(async()=>{db=await makeDb();w=await seedWorld(db);});
afterEach(async()=>{await db.close();});

const addAccount=(email:string,team=w.team1,user:string|null=null,name='Asha Rao')=>db.query(
 'insert into team_accounts(event_id,team_id,email,name,user_id,created_by) values($1,$2,$3,$4,$5,$6)',[w.eventId,team,email,name,user,ids.mgr1]);
const call=async<T=any>(who:Who|null,sql:string,params:unknown[]=[]):Promise<T>=>(await as(db,who,q=>q(`select ${sql} r`,params))).rows[0].r;

it('a signed-in member is on their own team and no other',async()=>{
 await addAccount(EMAIL.member1,w.team1,ids.member1);
 expect(await call('member1','on_team($1,$2)',[w.eventId,w.team1])).toBe(true);
 expect(await call('member1','on_team($1,$2)',[w.eventId,w.team2])).toBe(false);
 expect(await call('member1','manages_team($1,$2)',[w.eventId,w.team1])).toBe(false);
 expect(await call('member1','sees_all_teams($1)',[w.eventId])).toBe(false);
 expect(await call('member1','team_side($1)',[w.eventId])).toBe(true);
 expect(await call('member1','is_member($1)',[w.eventId])).toBe(true);
 expect((await as(db,'member1',q=>q('select * from my_team_memberships($1)',[w.eventId]))).rows).toEqual([{teamId:w.team1,name:'Asha Rao'}]);
});

it('an account that has not signed in is nobody',async()=>{
 await addAccount(EMAIL.member1);
 expect(await call('member1','on_team($1,$2)',[w.eventId,w.team1])).toBe(false);
 expect(await call('member1','team_side($1)',[w.eventId])).toBe(false);
});

it('claiming fills in the user on first sign-in, whatever the spelling',async()=>{
 await addAccount('member1@x.test');
 await db.query('update auth.users set email=$2 where id=$1',[ids.member1,'Member1@X.TEST ']);
 expect(await call('member1','claim_invitations()')).toBeGreaterThanOrEqual(1);
 expect((await db.query('select user_id from team_accounts where event_id=$1',[w.eventId])).rows).toEqual([{user_id:ids.member1}]);
});

it('an unverified address claims nothing',async()=>{
 await addAccount(EMAIL.unverified);
 expect(await call('unverified','claim_invitations()')).toBe(0);
 expect((await db.query('select user_id from team_accounts where event_id=$1',[w.eventId])).rows).toEqual([{user_id:null}]);
});

it('a coordinator invitation becomes a coordinator role',async()=>{
 await db.query("insert into invitations(event_id,email,role,team_id,coordinator) values($1,$2,'team_manager',$3,true)",[w.eventId,EMAIL.coord,w.team1]);
 expect(await call('coord','claim_invitations()')).toBe(1);
 expect((await db.query('select role,team_id,coordinator from event_roles where event_id=$1 and user_id=$2',[w.eventId,ids.coord])).rows)
  .toEqual([{role:'team_manager',team_id:w.team1,coordinator:true}]);
});

it('existing roles still read after the migration',async()=>{
 const mgr=(await as(db,'mgr1',q=>q('select * from effective_event_roles($1)',[w.eventId]))).rows;
 expect(mgr).toHaveLength(1);
 expect(mgr[0]).toMatchObject({role:'team_manager',team_id:w.team1,coordinator:false});
 const org=(await as(db,'organiser',q=>q('select * from effective_event_roles($1)',[w.eventId]))).rows;
 expect(org.map(r=>r.role)).toContain('organiser');
});

it('the table is closed',async()=>{
 await addAccount(EMAIL.member1,w.team1,ids.member1);
 await expect(as(db,'member1',q=>q('select * from team_accounts'))).rejects.toThrow(/permission denied/);
 await expect(as(db,null,q=>q('select * from team_accounts'))).rejects.toThrow(/permission denied/);
});

it('a deleted event shuts a member out and a restored one lets them back',async()=>{
 await addAccount(EMAIL.member1,w.team1,ids.member1);
 await db.query('update events set deleted_at=now() where id=$1',[w.eventId]);
 expect(await call('member1','on_team($1,$2)',[w.eventId,w.team1])).toBe(false);
 expect(await call('member1','is_member($1)',[w.eventId])).toBe(false);
 await db.query('update events set deleted_at=null where id=$1',[w.eventId]);
 expect(await call('member1','on_team($1,$2)',[w.eventId,w.team1])).toBe(true);
 expect(await call('member1','is_member($1)',[w.eventId])).toBe(true);
});

it('the mark is only for team managers',async()=>{
 await expect(db.query("insert into event_roles(event_id,user_id,role,panel,coordinator) values($1,$2,'judge','verbal',true)",[w.eventId,ids.coord]))
  .rejects.toThrow(/check constraint/);
});

it('an address longer than 254 characters is refused',async()=>{
 await expect(addAccount(`${'a'.repeat(248)}@x.test`)).rejects.toThrow(/check constraint/);
 await addAccount(`${'a'.repeat(247)}@x.test`);
});

it('a claim does not take over an account another user already holds',async()=>{
 await addAccount(EMAIL.member1,w.team1,ids.member1b);
 await call('member1','claim_invitations()');
 expect((await db.query('select user_id from team_accounts where event_id=$1',[w.eventId])).rows).toEqual([{user_id:ids.member1b}]);
});

it('a claim skips accounts in a deleted event',async()=>{
 await addAccount(EMAIL.member1);
 await db.query('update events set deleted_at=now() where id=$1',[w.eventId]);
 expect(await call('member1','claim_invitations()')).toBe(0);
 expect((await db.query('select user_id from team_accounts where event_id=$1',[w.eventId])).rows).toEqual([{user_id:null}]);
 await db.query('update events set deleted_at=null where id=$1',[w.eventId]);
 expect(await call('member1','claim_invitations()')).toBe(1);
 expect((await db.query('select user_id from team_accounts where event_id=$1',[w.eventId])).rows).toEqual([{user_id:ids.member1}]);
});
