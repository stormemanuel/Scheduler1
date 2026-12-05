import {workLocation} from './schedule-locations';
export function groupCallsByWorkLocation<T extends {location?:string|null}>(show:Parameters<typeof workLocation>[0],calls:T[]){
 const groups=new Map<string,{location:string;calls:T[]}>();
 for(const call of calls){const location=workLocation(show,call),key=location.replace(/\s+/g,' ').trim().toLowerCase();const group=groups.get(key)||{location,calls:[]};group.calls.push(call);groups.set(key,group);}
 const main=workLocation(show,{}).replace(/\s+/g,' ').trim().toLowerCase();return [...groups.entries()].sort(([a],[b])=>Number(a!==main)-Number(b!==main)||a.localeCompare(b)).map(([,group])=>group);
}
