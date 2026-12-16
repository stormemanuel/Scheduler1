import {HOURLY_OUT_CHANGE} from './hourly-out-changes';
import { OVERTIME_CHANGE } from './overtime-changes';
import { PAID_CANCELLATION_CODE } from "./paid-cancellation";
import type {AssignmentNoteRecord,AssignmentRecord} from './events-types';
export const HALF_DAY_AVAILABILITY='els_half_day_availability';
export const HALF_DAY_EXTENSION='els_half_day_extension';
export type HalfDayAvailability={kind:'availability';canStay:'unknown'|'yes'|'no';note:string;at:string;by:string};
export type HalfDayExtension={kind:'extension';state:'pending'|'completed'|'failed';assignmentId:string;crewId:string;date:string;name:string;area:string;po:string;position:string;location:string;originalStart:string;originalEnd:string;newStart:string;newEnd:string;at:string;by:string;note:string};
export function isHalfDayChangeNote(note:{note_code:string}){return note.note_code===HALF_DAY_AVAILABILITY||note.note_code===HALF_DAY_EXTENSION;}
export function isProtectedChangeNote(note:{note_code:string}){return isHalfDayChangeNote(note)||note.note_code===PAID_CANCELLATION_CODE||note.note_code===OVERTIME_CHANGE||note.note_code===HOURLY_OUT_CHANGE;}
export function readHalfDayChange(note:Pick<AssignmentNoteRecord,'note_code'|'custom_note'>):HalfDayAvailability|HalfDayExtension|null{
 if(!isHalfDayChangeNote(note))return null;
 try{const value=JSON.parse(note.custom_note);if(value.kind==='availability'&&['unknown','yes','no'].includes(value.canStay)&&typeof value.at==='string'&&typeof value.note==='string'&&typeof value.by==='string')return value;if(value.kind==='extension'&&['pending','completed','failed'].includes(value.state)&&typeof value.assignmentId==='string'&&typeof value.originalStart==='string'&&typeof value.originalEnd==='string'&&typeof value.newStart==='string'&&typeof value.newEnd==='string'&&typeof value.at==='string'&&['crewId','date','name','area','po','position','location','by','note'].every(key=>typeof value[key]==='string'))return value;}catch{}return null;
}
export function shiftHours(start:string,end:string){
 const minutes=(value:string)=>{const m=/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value);return m&&+m[1]<24&&+m[2]<60?+m[1]*60 + +m[2]:NaN;};
 const a=minutes(start),b=minutes(end);return Number.isFinite(a)&&Number.isFinite(b)?((b-a+1440)%1440||1440)/60:NaN;
}
export function defaultFullDayEnd(start:string){const m=/^(\d{1,2}):(\d{2})/.exec(start);return m?`${String((+m[1]+10)%24).padStart(2,'0')}:${m[2]}`:'';}
export function extensionIsApplied(change:HalfDayExtension,current?:Pick<AssignmentRecord,'id'|'start_time'|'end_time'>){return change.state==='completed'||change.state==='pending'&&current?.id===change.assignmentId&&current.start_time?.slice(0,5)===change.newStart.slice(0,5)&&current.end_time?.slice(0,5)===change.newEnd.slice(0,5);}
