import {ApiError,type Api} from './types';

/** A team's nominated driver. `removed` means the member was taken off the team's member list after nomination. */
export interface TeamDriver {memberId:string;name:string;role:string;hasPortrait:boolean;removed:boolean;nominatedAt:string}
export interface EventDriverRow {teamId:string;number:string;name:string;school:string;driver:TeamDriver|null}
export interface DriverPortrait {teamId:string;memberId:string;name:string;fileName:string;mime:string;base64:string}

/** What a driver row says to someone reading the list. */
export function driverStatus(d:TeamDriver|null):string{
 if(!d)return 'No driver nominated';
 if(d.removed)return `${d.name} was nominated but is no longer on the member list`;
 return d.hasPortrait?d.name:`${d.name} (no portrait)`;
}
/** A driver whose portrait can go in the download. */
export const downloadableDriver=(r:EventDriverRow)=>!!r.driver&&!r.driver.removed&&r.driver.hasPortrait;

const slug=(s:string)=>s.normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,70)||'x';
export const driverPortraitPath=(r:EventDriverRow,mime:string)=>`drivers/${slug(r.number)}-${slug(r.name)}_${slug(r.driver?.name??'driver')}.${mime==='image/png'?'png':'jpg'}`;
export const eventDriversArchiveName=(eventName:string)=>`STEM-Racing_${slug(eventName)}_Drivers.zip`;

type DriversApi=Pick<Api,'getEvent'|'listEventDrivers'|'downloadDriverPortrait'>;

/**
 * Every nominated driver's portrait in one ZIP, named by team number and team, with drivers.csv listing every team
 * (those without a driver or a portrait too, so the gaps are visible). Event staff only; the server checks each read.
 */
export async function buildEventDriversArchive(api:DriversApi,eventId:string,onProgress?:(message:string)=>void,signal?:AbortSignal):Promise<Uint8Array<ArrayBuffer>>{
 const stopped=()=>{if(signal?.aborted)throw new DOMException('Download cancelled','AbortError');};
 const [event,rows]=await Promise.all([api.getEvent(eventId),api.listEventDrivers(eventId)]);
 if(!event)throw new ApiError('not-found','Event not found');
 const ready=rows.filter(downloadableDriver);
 if(!ready.length)throw new ApiError('not-found','No team has nominated a driver with a portrait yet');
 const {zipSync,strToU8}=await import('fflate');
 const files:Record<string,Uint8Array>={};const paths=new Map<string,string>();
 for(let i=0;i<ready.length;i++){
  stopped();const r=ready[i];
  onProgress?.(`Driver ${i+1} of ${ready.length} · ${r.number} ${r.name}`);
  const p=await api.downloadDriverPortrait(eventId,r.teamId);
  if(p.teamId!==r.teamId||p.memberId!==r.driver!.memberId)throw new ApiError('conflict','A driver changed while downloading. Refresh and try again.');
  let path=driverPortraitPath(r,p.mime);
  for(let n=2;path in files;n++)path=driverPortraitPath(r,p.mime).replace(/(\.\w+)$/,`-${n}$1`);
  files[path]=Uint8Array.from(atob(p.base64),c=>c.charCodeAt(0));paths.set(r.teamId,path);
 }
 stopped();
 const cell=(s:string)=>/[",\n\r]/.test(s)||/^[=+\-@\t]/.test(s)?`"${(/^[=+\-@\t]/.test(s)?"'":'')+s.replace(/"/g,'""')}"`:s;
 const csv=[['Team number','Team','School','Driver','Role','Portrait file','Status'].join(','),
  ...rows.map(r=>[r.number,r.name,r.school,r.driver&&!r.driver.removed?r.driver.name:'',r.driver&&!r.driver.removed?r.driver.role:'',paths.get(r.teamId)??'',paths.has(r.teamId)?'Included':driverStatus(r.driver)].map(cell).join(','))].join('\r\n')+'\r\n';
 files['drivers.csv']=strToU8(csv);
 files['README.txt']=strToU8(`${event.name} · Team drivers\n${ready.length} of ${rows.length} teams have a driver portrait in this download.\ndrivers.csv lists every team, including those still to nominate.\nDriver portraits are private: share only with authorised event staff.\n`);
 return zipSync(files,{level:0}) as Uint8Array<ArrayBuffer>;
}
