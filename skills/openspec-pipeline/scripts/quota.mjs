// Never infer a reset from a successful assistant response or from a generic error.
export function resetAt(event,now=Date.now()) {
  if(!event||event.cancelled||event.permission_required||event.permission_denials?.length) return;
  const text=event.last_assistant_message??event.error_details??event.result;
  if(event.status!==429 && event.error!=='rate_limit' &&
     !(event.is_error===true && /^API Error: Request rejected \(429\)/.test(text))) return;
  const limit=8*86400000;
  const ms=event.retryAfterMs;
  if(Number.isSafeInteger(ms)&&ms>0&&ms<=limit) return now+ms;
  const match=typeof text==='string' && text.match(/限额将在\s*(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\s*重置/);
  if(!match) return;
  const target=Date.parse(match[1]+'T'+match[2]);
  if(target>now&&target-now<=limit) return target+30000;
}
