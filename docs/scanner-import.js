'use strict';
function scannerFieldMap(){
  const mapping={
    room_th:["Accelerator room temp (°C)","Accelerator room RH (%)"],
    bt_th:["BT temp (°C)","BT RH (%)"],
    power_th:["Power supply room temp (°C)","Power supply room RH (%)"],
    coil:["Upper coil A (K)","Upper coil B (K)","Upper coil C (K)","Upper coil D (K)"],
    lead:["Power lead P (K)","Power lead N (K)"],
    vacuum_a:["Vacuum before startup (Pa)"],
    vacuum_ba:["Pressure difference B-A (Pa)"],
    sector:["Sector temp (°C)"],
    filament:["Filament current (A)","Filament operation (min)"],
    cryo_a:["Cryopump A 2nd (K)","Cryopump A 1st (K)"],
    cryo_b:["Cryopump B 2nd (K)","Cryopump B 1st (K)"],
    cryo_flow:["Cryopump flow (L/min)"],
    cooler_flow:["Cryocooler A (L/min)","Cryocooler B (L/min)","Cryocooler C (L/min)","Cryocooler D (L/min)"],
    vacuum_gas:["Vacuum with gas (Pa)"]
  };
  mapping.coil_stop=mapping.coil; mapping.lead_stop=mapping.lead;
  mapping.cryo_a_stop=mapping.cryo_a; mapping.cryo_b_stop=mapping.cryo_b;
  return mapping;
}
function scannerImportModel(row, type, deps) {
  const { common, startup, shutdown, measurementFor, standardWarnings } = deps;
  const s = v => String(v ?? "").trim();
  const errors = [], warnings = [], omissions = [];
  const dateRaw = row["Record Date"], timeRaw = row["Record Time"];
  let date = "", time = "";
  if (typeof dateRaw === "number" && Number.isInteger(dateRaw) && dateRaw >= 61 && dateRaw < 2958466) {
    date = new Date(Date.UTC(1899,11,30)+dateRaw*86400000).toISOString().slice(0,10);
  } else {
    const m = s(dateRaw).match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if(m) date = m[1]+"-"+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0");
  }
  if (!date || !Number.isFinite(Date.parse(date+"T00:00:00Z")) || new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date) errors.push("Invalid Record Date");
  if(typeof timeRaw==="number" && timeRaw>=0 && timeRaw<1) {
    const minutes=Math.round(timeRaw*1440);
    if(minutes<1440 && Math.abs(timeRaw*1440-minutes)<0.00001) time=String(Math.floor(minutes/60)).padStart(2,"0")+":"+String(minutes%60).padStart(2,"0");
  } else {
    const m=s(timeRaw).match(/^(\d{1,2}):(\d{2})(?::00)?$/);
    if(m&&Number(m[1])<24&&Number(m[2])<60) time=m[1].padStart(2,"0")+":"+m[2];
  }
  if(!time) errors.push("Invalid Record Time (minute precision required)");
  if(s(row["Inspection Type"]).toLowerCase()!==type.toLowerCase()) errors.push("Inspection Type does not match worksheet");
  if(s(row["Review Status"]).toLowerCase()!=="verified") errors.push("Pending: verify original paper in the editor");
  const op1=s(row["Operator 1"]), op2=s(row["Operator 2"]);
  if(!op1) errors.push("Operator 1 missing");
  if([op1,op2].some(v=>/^[=+\-@]/.test(v)||/[\r\n]/.test(v)||v.length>120)) errors.push("Unsafe operator text");
  const mapping=scannerFieldMap();
  const measurements=[];
  for(const item of [...common,...(type==="Startup"?startup:shutdown)]) {
    const fields=mapping[item[0]];
    if(!fields){errors.push("Unknown parameter "+item[0]);continue;}
    const raw=fields.map(k=>s(row[k]));
    const blank=raw.map(v=>["","-","—","–"].includes(v));
    const missing=fields.filter((k,i)=>blank[i]);
    const invalid=fields.filter((k,i)=>!blank[i]&&(!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(raw[i])||!Number.isFinite(Number(raw[i]))));
    if(invalid.length){errors.push("Invalid numeric value: "+invalid.join(", "));continue;}
    const reasons=row._missing||{};
    const unconfirmed=missing.filter(k=>!["Not recorded on paper","Illegible on paper","Not applicable"].includes(reasons[k]));
    if(unconfirmed.length){errors.push("Missing — confirm reason: "+unconfirmed.join(", "));continue;}
    const notes=missing.map(k=>k+": "+reasons[k]);
    omissions.push(...notes);
    try {
      // Build schema metadata with safe placeholders, then explicitly clear unmeasured slots.
      // Placeholders are never serialized to the backend.
      const slots={room_th:[2,1],bt_th:[2,1],power_th:[2,1],coil:[3,4,5,6],coil_stop:[3,4,5,6],lead:[7,8],lead_stop:[7,8],vacuum_a:[17],vacuum_ba:[17],vacuum_gas:[17],sector:[2],filament:[11,12],cryo_a:[9,10],cryo_b:[9,10],cryo_a_stop:[9,10],cryo_b_stop:[9,10],cryo_flow:[13],cooler_flow:[13,14,15,16]}[item[0]];
      const neutral={1:40,2:24,3:4,4:4,5:4,6:4,7:40,8:40,9:10,10:70,11:100,12:100,13:10,14:10,15:10,16:10,17:0.000001};
      const temp=raw.map((v,i)=>blank[i]?neutral[slots[i]]:Number(v));
      const measurement=measurementFor(item,temp.join(" / "),"Historical paper import"+(notes.length?"; "+notes.join("; "):""));
      const abnormal=standardWarnings(measurement);
      warnings.push(...abnormal);
      blank.forEach((v,i)=>{if(v)measurement["value"+slots[i]]="";});
      measurement.recordedValue=raw.map((v,i)=>blank[i]?"N/A":String(Number(v))).join(" / ");
      measurement.status=notes.length?(abnormal.length?"MISSING_AND_OUT_OF_STANDARD_CONFIRMED":"MISSING_CONFIRMED"):(abnormal.length?"OUT_OF_STANDARD_CONFIRMED":"WITHIN_STANDARD");
      measurements.push(measurement);
    } catch(e){errors.push(e.message);}
  }
  if(!measurements.some(m=>Array.from({length:17},(_,i)=>m["value"+(i+1)]).some(v=>typeof v==="number"&&Number.isFinite(v)))) errors.push("At least one measured value is required");
  return {date,time,type,source:s(row["Source PDF"]),page:s(row["Source Page"]),review:s(row["Review Status"]),errors,warnings,omissions,
    key:date+"|"+time+"|"+type,
    payload:{valueSchemaVersion:3,inspectionDate:date,completionTime:time,inspectionType:type,workMode:op2?"Two operators":"Single operator",operator1:op1,operator2:op2,measurements}};
}

async function readScannerWorkbook(file) {
  if(file.size>20*1024*1024) throw Error("Excel exceeds 20 MB");
  const bytes=new Uint8Array(await file.arrayBuffer()), dv=new DataView(bytes.buffer);
  const u16=p=>dv.getUint16(p,true),u32=p=>dv.getUint32(p,true);
  let end=-1;
  for(let p=bytes.length-22;p>=Math.max(0,bytes.length-65557);p--) if(u32(p)===0x06054b50&&p+22+u16(p+20)===bytes.length){end=p;break;}
  if(end<0||u16(end+4)||u16(end+6)) throw Error("Unsupported XLSX ZIP");
  let pos=u32(end+16),total=0;const files=new Map();
  const decode=new TextDecoder("utf-8",{fatal:true});
  for(let i=0;i<u16(end+10);i++){
    if(u32(pos)!==0x02014b50) throw Error("Invalid ZIP directory");
    const flags=u16(pos+8),method=u16(pos+10),compressed=u32(pos+20),size=u32(pos+24),nl=u16(pos+28),xl=u16(pos+30),cl=u16(pos+32),offset=u32(pos+42);
    const name=decode.decode(bytes.slice(pos+46,pos+46+nl));pos+=46+nl+xl+cl;
    if(files.has(name)||flags&1||size>25*1024*1024||(total+=size)>60*1024*1024) throw Error("Unsupported or oversized ZIP entry");
    files.set(name,{method,compressed,size,offset});
  }
  async function xml(name){
    const e=files.get(name);if(!e)throw Error("Missing workbook entry "+name);
    if(u32(e.offset)!==0x04034b50)throw Error("Invalid ZIP local header");
    const start=e.offset+30+u16(e.offset+26)+u16(e.offset+28);
    if(start+e.compressed>bytes.length)throw Error("Truncated ZIP entry");
    let data=bytes.slice(start,start+e.compressed);
    if(e.method===8){
      const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const chunks=[];let length=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>e.size||length>25*1024*1024)throw Error("ZIP expansion exceeds declared size");chunks.push(value);}}
      finally{await reader.cancel().catch(()=>{});}
      data=new Uint8Array(length);let p=0;for(const chunk of chunks){data.set(chunk,p);p+=chunk.length;}
    } else if(e.method!==0)throw Error("Unsupported ZIP compression");
    if(data.length!==e.size)throw Error("Invalid ZIP entry size");
    const source=decode.decode(data);
    if(/<!DOCTYPE|<!ENTITY/i.test(source))throw Error("Unsupported XML declarations");
    const doc=new DOMParser().parseFromString(source,"application/xml");
    if(doc.getElementsByTagName("parsererror").length)throw Error("Invalid workbook XML");
    return doc;
  }
  const all=(el,tag)=>Array.from(el.getElementsByTagNameNS("*",tag));
  const workbook=await xml("xl/workbook.xml"), rels=await xml("xl/_rels/workbook.xml.rels");
  if(["1","true"].includes(all(workbook,"workbookPr")[0]?.getAttribute("date1904")))throw Error("1904 date system is not supported");
  const relMap=new Map(all(rels,"Relationship").filter(r=>r.getAttribute("TargetMode")!=="External").map(r=>[r.getAttribute("Id"),r.getAttribute("Target")]));
  const shared=files.has("xl/sharedStrings.xml")?all(await xml("xl/sharedStrings.xml"),"si").map(si=>all(si,"t").map(t=>t.textContent).join("")):[];
  const result=[];
  for(const type of ["Startup","Shutdown"]){
    const sheet=all(workbook,"sheet").find(e=>e.getAttribute("name")===type.toUpperCase());
    if(!sheet)throw Error("Missing "+type.toUpperCase()+" worksheet");
    const id=sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id")||sheet.getAttribute("r:id");
    const target=relMap.get(id);
    if(!target)throw Error("Worksheet relationship missing");
    const path=target.startsWith("/")?target.slice(1):"xl/"+target;
    if(!/^xl\/worksheets\/[^/]+\.xml$/.test(path))throw Error("Unsupported worksheet path");
    const doc=await xml(path), rows=all(doc,"row");if(rows.length>10001)throw Error("Too many worksheet rows");
    function cells(r){
      const out=new Map();
      for(const c of all(r,"c")){
        const col=(c.getAttribute("r")||"").match(/^([A-Z]+)\d+$/)?.[1];
        if(!col||out.has(col))throw Error("Invalid cell reference");
        if(all(c,"f").length)throw Error("Formula cells are not allowed in import sheets");
        const t=c.getAttribute("t"),v=all(c,"v")[0]?.textContent??"";
        let value=v;
        if(t==="inlineStr")value=all(c,"t").map(x=>x.textContent).join("");
        else if(t==="s"){if(!/^\d+$/.test(v)||Number(v)>=shared.length)throw Error("Invalid shared string");value=shared[Number(v)];}
        else if(!t||t==="n"){value=v===""?"":Number(v);if(value!==""&&!Number.isFinite(value))throw Error("Invalid numeric cell");}
        else if(!["str","d"].includes(t))throw Error("Unsupported cell type "+t);
        out.set(col,value);
      }
      return out;
    }
    if(!rows.length||rows[0].getAttribute("r")!=="1")throw Error("Missing header row");
    const headers=cells(rows[0]), names=[...headers.values()].filter(v=>String(v).trim());
    if(new Set(names).size!==names.length)throw Error("Duplicate Excel headers");
    for(const k of ["Record Date","Record Time","Inspection Type","Operator 1","Review Status"])if(!names.includes(k))throw Error("Missing "+k);
    for(const r of rows.slice(1)){
      const cs=cells(r);if(![...cs.values()].some(v=>v!==""&&v!=null))continue;
      const data=Object.create(null);
      for(const [col,key] of headers)if(key)data[key]=cs.get(col)??"";
      result.push({type,row:data});
    }
  }
  return result;
}


function scannerImportUI(){
  const deps={common,startup,shutdown,measurementFor,standardWarnings};
  const file=$("scannerFile"), preview=$("scannerPreview"), status=$("scannerStatus"), run=$("scannerSubmit"), ack=$("scannerAck"), progress=$("scannerProgress"), clear=$("scannerClear"), counts=$("scannerCounts");
  const storageKey="inspectionScannerReviewV12";
  let drafts=[],busy=false,openId=null,storageFailed=false;
  const report=(message,bad=false)=>{status.textContent=message;status.className=bad?"bad":"note";};
  const el=(tag,txt)=>{const n=document.createElement(tag);if(txt!==undefined)n.textContent=txt;return n;};
  const s=v=>String(v??"").trim();
  const missing=v=>["","-","—","–"].includes(s(v));
  const fieldMap=scannerFieldMap();
  const fieldsFor=t=>[...new Set([...common,...(t==="Startup"?startup:shutdown)].flatMap(i=>fieldMap[i[0]]))];
  function model(d){const r=scannerImportModel(d.row,d.type,deps);r.draft=d;return r;}
  function models(){
    const list=drafts.map(model);const keys=new Map();
    for(const r of list)if(r.date&&r.time)keys.set(r.key,(keys.get(r.key)||0)+1);
    for(const r of list)if(keys.get(r.key)>1)r.errors.push("Duplicate date/time/type in workbook; correct before importing");
    return list.sort((a,b)=>a.key.localeCompare(b.key));
  }
  function persist(){
    try{sessionStorage.setItem(storageKey,JSON.stringify({version:12,drafts,openId}));storageFailed=false;}
    catch(e){storageFailed=true;}
  }
  function invalidate(d){d.row["Review Status"]="Pending";d.result="";ack.checked=false;}
  function controls(){
    const list=models(),ready=list.filter(r=>!r.errors.length&&!r.draft.result),saved=drafts.filter(d=>d.result?.startsWith("SAVED")).length,skipped=drafts.filter(d=>d.result?.startsWith("SKIPPED")).length;
    counts.textContent=`Total ${list.length} · READY ${ready.length} · Pending / blocked ${list.filter(r=>r.errors.length&&!r.draft.result).length} · Saved ${saved} · Skipped ${skipped}`+(storageFailed?" · Temporary storage unavailable":"");
    run.disabled=busy||!ack.checked||!ready.length;
    file.disabled=busy;ack.disabled=busy;clear.disabled=busy;
  }
  function render(){
    preview.replaceChildren();
    for(const r of models()){
      const d=r.draft,details=el("details"),summary=el("summary");
      details.className="panel";details.open=d.id===openId;
      const pendingOnly=r.errors.length===1&&r.errors[0].startsWith("Pending");
      summary.textContent=[r.date||"Date missing",r.time||"Time missing",r.type,r.payload.operator1||"Operator missing",d.result||(r.errors.length?(pendingOnly?"PENDING REVIEW":"BLOCKED"):"READY")].join(" · ");
      details.append(summary);
      const info=el("p",`Source: ${r.source||"Unknown"} · Page ${r.page||"?"} · ${d.row["Review Status"]}`);
      info.className="note";details.append(info);
      const issue=el("div");issue.style.whiteSpace="pre-wrap";
      issue.textContent=[...r.errors.map(x=>"BLOCKED: "+x),...r.omissions.map(x=>"MISSING CONFIRMED: "+x),...r.warnings.map(x=>"WARNING: "+x)].join("\n");details.append(issue);
      const terminal=Boolean(d.result);
      if(!terminal&&!busy){
        const editor=el("div");editor.className="meta";
        function entry(label,key,type="text",shown){
          const wrap=el("label",label),input=el("input");input.type=type;input.value=shown===undefined?s(d.row[key]):shown;
          input.onchange=()=>{d.row[key]=input.value;if(d.row._missing)delete d.row._missing[key];invalidate(d);openId=d.id;persist();render();};
          wrap.append(input);editor.append(wrap);
          return wrap;
        }
        entry("Record Date","Record Date","date",r.date);
        entry("Record Time","Record Time","time",r.time);
        const typeLabel=el("label","Inspection Type"),select=el("select");
        for(const t of ["Startup","Shutdown"]){const o=el("option",t);o.value=t;select.append(o);}
        select.value=d.type;
        select.onchange=()=>{
          if(!confirm("Change inspection type? Shared numerical fields will be cleared to prevent assigning values to the wrong inspection. Re-enter them from the original paper.")){select.value=d.type;return;}
          for(const k of [...new Set([...fieldsFor("Startup"),...fieldsFor("Shutdown")])])d.row[k]="";
          d.row._missing={};d.type=select.value;d.row["Inspection Type"]=d.type;invalidate(d);openId=d.id;persist();render();
        };
        typeLabel.append(select);editor.append(typeLabel);
        entry("Operator 1","Operator 1");entry("Operator 2","Operator 2");
        for(const key of fieldsFor(d.type)){
          const wrap=entry(key,key);
          if(missing(d.row[key])){
            const reason=el("select");
            for(const v of ["","Not recorded on paper","Illegible on paper","Not applicable"]){const o=el("option",v||"Select missing reason");o.value=v;reason.append(o);}
            reason.value=d.row._missing?.[key]||"";
            reason.onchange=()=>{d.row._missing=d.row._missing||{};d.row._missing[key]=reason.value;invalidate(d);openId=d.id;persist();render();};
            wrap.append(reason);
          }
        }
        details.append(editor);
        const verify=el("button",d.row["Review Status"]==="Verified"?"Return to Pending":"Verify this record");
        verify.type="button";
        verify.onclick=()=>{
          if(d.row["Review Status"]==="Verified")invalidate(d);
          else{
            const test=model({...d,row:{...d.row,"Review Status":"Verified"}});
            const duplicate=models().find(x=>x.draft!==d&&x.key===test.key);
            if(test.errors.length||duplicate){report("Cannot verify: "+[...test.errors,...(duplicate?["Duplicate date/time/type"]:[])].join("; "),true);return;}
            if(!confirm("I checked this record against the original paper, including date, time, type, all measurements, missing reasons and abnormal readings."))return;
            d.row["Review Status"]="Verified";ack.checked=false;
          }
          openId=d.id;persist();render();
        };
        details.append(verify);
      }else{
        const pre=el("pre",r.payload.measurements.map(m=>m.checkItem+": "+m.recordedValue+" "+m.unit).join("\n"));pre.style.whiteSpace="pre-wrap";details.append(pre);
      }
      details.ontoggle=()=>{if(details.open){openId=d.id;persist();}};
      preview.append(details);
    }
    controls();
  }
  file.onchange=async()=>{
    if(busy||!file.files.length)return;
    if(drafts.length&&!confirm("Replace current temporary review with this workbook? Exported source Excel is unchanged.")){file.value="";return;}
    busy=true;controls();report("Reading XLSX locally…");
    try{
      const rows=await readScannerWorkbook(file.files[0]);
      drafts=rows.map((x,i)=>({id:String(i),type:x.type,row:{...x.row,"Review Status":"Pending",_missing:{}},result:""}));
      openId=null;ack.checked=false;progress.value=0;progress.max=1;
      persist();report("Workbook loaded. Review each record against the original paper; no data sent.");
    }catch(e){report("Read failed: "+e.message,true);}
    finally{busy=false;render();}
  };
  ack.onchange=controls;
  clear.onclick=()=>{
    if(busy||!confirm("Clear temporary review from this browser tab? Google Sheet is unchanged."))return;
    drafts=[];openId=null;ack.checked=false;file.value="";progress.value=0;progress.max=1;
    try{sessionStorage.removeItem(storageKey);}catch(e){}
    render();report("Temporary review cleared.");
  };
  async function request(url,opts={}){
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),45000);
    try{const response=await fetch(url,{...opts,signal:controller.signal});if(!response.ok)throw Error("HTTP "+response.status);return await response.json();}
    finally{clearTimeout(timer);}
  }
  async function existingFor(rec){
    const params=new URLSearchParams({from:rec.date,to:rec.date,period:"raw"});
    const out=await request(API+"?"+params,{cache:"no-store"});
    if(!out.ok||out.valueSchemaVersion!==3||!Array.isArray(out.rows))throw Error(out.error||"Backend not ready");
    return out.rows.some(r=>{
      const ts=timestamp(r);
      return Number.isFinite(ts)&&dateLabel(ts)===rec.date+" "+rec.time&&String(field(r,"Inspection Type","inspectionType")).trim().toLowerCase()===rec.type.toLowerCase();
    });
  }
  run.onclick=async()=>{
    if(busy||saving||!ack.checked)return;
    const ready=models().filter(r=>!r.errors.length&&!r.draft.result);
    if(!ready.length||!confirm(`Write ${ready.length} verified record(s) to Google Sheet? Existing date/time/type records will be skipped; confirmed missing slots remain blank.`))return;
    busy=true;saving=true;$("saveButton").disabled=true;progress.max=ready.length;progress.value=0;render();
    try{
      for(const rec of ready){
        report(`Importing ${progress.value+1}/${ready.length}: ${rec.key}…`);
        try{
          if(await existingFor(rec))rec.draft.result="SKIPPED — existing date/time/type";
          else{
            rec.payload.recordId="scanner-v1:"+rec.key;
            const out=await request(API,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify(rec.payload)});
            if(!out.ok)throw Error(out.error||"Save rejected");
            rec.draft.result=out.duplicate?"SKIPPED — existing record ID":`SAVED — ${out.rowsAdded} rows`+(out.trendsUpdated===false?" (chart refresh failed)":"");
          }
          progress.value++;persist();controls();
        }catch(e){report("Import stopped: "+e.message+". No automatic retry. Check Google Sheet before retrying; previous successful results are retained.",true);return;}
      }
      report(`Import complete: ${progress.value}/${ready.length} processed.`);
    }finally{busy=false;saving=false;ack.checked=false;$("saveButton").disabled=false;persist();render();loadTrends();}
  };
  try{
    const cache=JSON.parse(sessionStorage.getItem(storageKey)||"null");
    if(cache?.version===12&&Array.isArray(cache.drafts)){drafts=cache.drafts;openId=cache.openId;report("Temporary review restored from this browser tab.");}
  }catch(e){report("Temporary review could not be restored.",true);}
  render();
}
scannerImportUI();
