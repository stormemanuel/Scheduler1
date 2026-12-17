"use client";
import {useRef,useState} from 'react';

// Keep typing local to the editor: a large event's crew/queue tables should
// not rerender for each keystroke. Commit the draft on blur or queue.
export function EventMessageEditor({initialBody,defaultBody,busy,selectedCount,totalCount,onDraftChange,onQueue}:{initialBody:string;defaultBody:string;busy:boolean;selectedCount:number;totalCount:number;onDraftChange:(body:string)=>void;onQueue:(body:string)=>Promise<void>}){
 const [body,setBody]=useState(initialBody);
 const input=useRef<HTMLTextAreaElement|null>(null);
 const queueLabel=selectedCount===totalCount?`Queue message to all ${selectedCount} tech${selectedCount===1?'':'s'}`:`Queue message to ${selectedCount} selected tech${selectedCount===1?'':'s'}`;
 return <>
  <div className="toolbar" style={{marginTop:10}}>
   <button type="button" className="ghost" disabled={busy} onClick={()=>{setBody('');input.current?.focus();}}>Write a custom message</button>
   <button type="button" className="ghost" disabled={busy} onClick={()=>{input.current?.focus();input.current?.select();}}>Select all message text</button>
  </div>
  <label className="field inline-edit-panel" style={{marginTop:10}}>
   <span>Invoice message / custom message</span>
   <textarea ref={input} id="event-invoice-message" aria-label="Invoice message" aria-describedby="event-invoice-message-help" rows={8} value={body} placeholder="Type the message you want to send to the selected crew…" style={{userSelect:'text',WebkitUserSelect:'text'}} onChange={event=>setBody(event.target.value)} onBlur={()=>onDraftChange(body)}/>
  </label>
  <div id="event-invoice-message-help" className="small muted">This box is editable. Your message replaces the default invoice wording.</div>
  <div className="toolbar">
   <button type="button" className="primary" disabled={busy||!body.trim()||!selectedCount} onClick={()=>{onDraftChange(body);void onQueue(body);}}>{queueLabel}</button>
   <button type="button" className="ghost" disabled={busy} onClick={()=>{setBody(defaultBody);onDraftChange(defaultBody);}}>Reset default invoice message</button>
  </div>
 </>;
}
