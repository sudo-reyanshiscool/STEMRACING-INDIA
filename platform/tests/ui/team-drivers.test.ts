// @vitest-environment jsdom
import {it,expect,vi,afterEach} from 'vitest';
import {unzipSync,strFromU8} from 'fflate';
import {teamBrandingScreen} from '../../src/ui/team-branding';
import {buildEventDriversArchive} from '../../src/api/team-drivers';
import {world,makeCtx,EMAILS} from './helpers';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
afterEach(()=>{document.body.replaceChildren();vi.restoreAllMocks();});
const member=(id:string,name:string,role='Engineer')=>({id,name,role,fileName:`${id}.png`,photoMime:'image/png' as const,photoBase64:png});
async function withMembers(){
 const w=await world();
 // The organiser adds the members (no submission guide needed), then the team's manager is signed in again.
 await w.api.signIn(EMAILS.org);
 await w.api.saveTeamMemberPortraits(w.ev.id,w.t1.id,[member('m1','Aarav Sharma'),member('m2','Diya Iyer','Driver & Graphics')]);
 await w.api.signIn(EMAILS.mgr);
 return w;
}
const button=(root:HTMLElement,text:string)=>[...root.querySelectorAll('button')].filter(b=>b.textContent===text);

it('lets a team manager nominate a driver, switch it and remove it',async()=>{
 const {api,ev,t1}=await withMembers();const root=await teamBrandingScreen(makeCtx(api).ctx,ev.id);document.body.append(root);
 expect(root.textContent).toContain('Your team has not nominated a driver');
 expect(button(root,'Nominate as driver')).toHaveLength(2);
 expect(root.textContent).not.toContain('Download all drivers');
 button(root,'Nominate as driver')[1].click();
 await vi.waitFor(()=>expect(root.textContent).toContain('Diya Iyer is now your driver.'));
 expect((await api.teamDriver(ev.id,t1.id))?.memberId).toBe('m2');
 expect(root.querySelector('.tag--pass')?.closest('article')?.textContent).toContain('Diya Iyer');
 expect(button(root,'Remove as driver')).toHaveLength(1);
 button(root,'Nominate as driver')[0].click();
 await vi.waitFor(()=>expect(root.textContent).toContain('Aarav Sharma is now your driver.'));
 button(root,'Remove as driver')[0].click();
 await vi.waitFor(()=>expect(root.textContent).toContain('Driver nomination removed.'));
 expect(await api.teamDriver(ev.id,t1.id)).toBeNull();
});

it('tells the team when its driver was taken off the member list',async()=>{
 const {api,ev,t1}=await withMembers();await api.setTeamDriver(ev.id,t1.id,'m1');
 await api.signIn(EMAILS.org);await api.saveTeamMemberPortraits(ev.id,t1.id,[member('m2','Diya Iyer')],1);await api.signIn(EMAILS.mgr);
 const root=await teamBrandingScreen(makeCtx(api).ctx,ev.id);
 expect(root.textContent).toContain('Aarav Sharma was nominated as driver but is no longer on the member list');
});

it('shows organisers every team’s driver and downloads the portraits with a list of every team',async()=>{
 const {api,ev,t1}=await withMembers();await api.setTeamDriver(ev.id,t1.id,'m2');
 await api.signIn(EMAILS.org);
 const root=await teamBrandingScreen(makeCtx(api).ctx,ev.id);document.body.append(root);
 await vi.waitFor(()=>expect(root.textContent).toContain('1 of 2 teams have nominated a driver. 1 portrait is ready to download.'));
 const table=root.querySelector('table[aria-label="Team drivers"]')!;
 expect(table.textContent).toContain('1 · One');expect(table.textContent).toContain('Diya Iyer');expect(table.textContent).toContain('2 · Two');expect(table.textContent).toContain('No driver nominated');
 expect(button(root,'Nominate as driver').length).toBeGreaterThan(0);
 const zip=unzipSync(await buildEventDriversArchive(api,ev.id));
 expect(Object.keys(zip).sort()).toEqual(['README.txt','drivers.csv','drivers/1-One_Diya-Iyer.png']);
 expect(Buffer.from(zip['drivers/1-One_Diya-Iyer.png']).toString('base64')).toBe(png);
 const csv=strFromU8(zip['drivers.csv']);
 expect(csv).toContain('1,One,,Diya Iyer,Driver & Graphics,drivers/1-One_Diya-Iyer.png,Included');
 expect(csv).toContain('2,Two,,,,,No driver nominated');
 expect(strFromU8(zip['README.txt'])).toContain('1 of 2 teams');
});

it('saves the ZIP from the Download all drivers button',async()=>{
 const {api,ev,t1}=await withMembers();await api.setTeamDriver(ev.id,t1.id,'m1');await api.signIn(EMAILS.chair);
 const created=vi.fn(()=>'blob:drivers');Object.assign(URL,{createObjectURL:created,revokeObjectURL:vi.fn()});
 const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
 const root=await teamBrandingScreen(makeCtx(api).ctx,ev.id);document.body.append(root);
 const download=button(root,'Download all drivers')[0];
 await vi.waitFor(()=>expect(download.disabled).toBe(false));
 download.click();
 await vi.waitFor(()=>expect(root.textContent).toContain('Driver portraits ready.'));
 expect(created).toHaveBeenCalledTimes(1);
 expect((click.mock.instances[0] as unknown as HTMLAnchorElement).download).toBe('STEM-Racing_Nationals_Drivers.zip');
});

it('refuses the download when no team has a driver portrait, and keeps the list from managers',async()=>{
 const {api,ev}=await withMembers();
 await expect(api.listEventDrivers(ev.id)).rejects.toMatchObject({code:'forbidden'});
 await api.signIn(EMAILS.org);
 await expect(buildEventDriversArchive(api,ev.id)).rejects.toThrow(/No team has nominated a driver/);
 const root=await teamBrandingScreen(makeCtx(api).ctx,ev.id);
 await vi.waitFor(()=>expect(button(root,'Download all drivers')[0].disabled).toBe(true));
});
