import {checkEventDates,MAX_EVENT_DAYS,type EventRow} from '../api';
import {reportActionError} from './actions';
import {buttonBusy} from './button-busy';
import type {Ctx} from './ctx';
import {h} from './dom';
import {eventDates} from './shell';

/** Organisers and Chairs set the first and last day. A blank last day is a single-day event; an event runs for at most a week. */
export function eventDatesControl(ctx:Ctx,event:EventRow):HTMLElement{
  let alive=true,busy=false;
  ctx.onLeave(()=>{alive=false;});
  const open=h('button',{class:'btn btn--ghost',type:'button','aria-expanded':'false'},'Change dates');
  const first=h('input',{name:'startsOn',type:'date',required:true,value:event.startsOn??''});
  const last=h('input',{name:'endsOn',type:'date',value:event.endsOn??''});
  const error=h('p',{class:'alert',role:'alert',hidden:true});
  const save=h('button',{class:'btn btn--primary',type:'submit'},'Save dates');
  const cancel=h('button',{class:'btn btn--ghost',type:'button'},'Cancel');
  const form=h('form',{class:'stack',hidden:true,novalidate:true},
    h('label',{class:'field'},h('span',{class:'field__label'},'First day'),first),
    h('label',{class:'field'},h('span',{class:'field__label'},'Last day'),last,h('span',{class:'small muted'},`Leave blank for a one-day event. An event can run for up to ${MAX_EVENT_DAYS} days.`)),
    error,h('div',{class:'actions'},save,cancel));
  // The date picker only offers last days from the first day up to a week on.
  first.addEventListener('change',()=>{last.min=first.value;last.max=addDays(first.value,MAX_EVENT_DAYS-1);});
  first.dispatchEvent(new Event('change'));
  open.addEventListener('click',()=>{form.hidden=false;open.hidden=true;open.setAttribute('aria-expanded','true');first.focus();});
  cancel.addEventListener('click',()=>{if(busy)return;form.hidden=true;open.hidden=false;open.setAttribute('aria-expanded','false');error.hidden=true;open.focus();});
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(busy)return;error.hidden=true;
    const bad=checkEventDates(first.value,last.value||null);
    if(bad){error.textContent=bad;error.hidden=false;(bad.startsWith('Enter the first')?first:last).focus();return;}
    busy=true;const finish=buttonBusy(save,'Saving…');
    try{
      await ctx.api.setEventDates(event.id,{startsOn:first.value,endsOn:last.value&&last.value!==first.value?last.value:null});
      if(alive)ctx.rerender();
    }catch(err){if(alive)reportActionError(ctx,error,err,{forbidden:'Only an organiser or Chair of this event can change its dates.'});}
    finally{busy=false;finish();}
  });
  return h('section',{class:'section event-dates','aria-label':'Event dates'},h('h2',null,'Event dates'),
    h('p',null,h('strong',null,event.startsOn?eventDates(event.startsOn,event.endsOn):'No dates set yet')),open,form);
}

function addDays(iso:string,n:number):string{
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);if(!m)return '';
  return new Date(Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3])+n)).toISOString().slice(0,10);
}
