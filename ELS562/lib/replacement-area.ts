export function replacementAreaPreset(area:unknown):'onsite'|'call_next'|''{
 const value=String(area||'').toLowerCase().replace(/[-_]+/g,' ').replace(/\s+/g,' ').trim();
 if(/^(?:on site|onsite) replacement$/.test(value))return 'onsite';
 if(/^(?:call next|on call) replacement$/.test(value))return 'call_next';
 return '';
}
export function replacementAreaFields(preset:'onsite'|'call_next'|''){
 return preset==='onsite'?{area:'Onsite Replacement',role_name:'On-site Replacement',master_rate_id:''}:preset==='call_next'?{area:'Call Next Replacement',role_name:'On-call Replacement',master_rate_id:''}:{area:'',role_name:'',master_rate_id:''};
}
