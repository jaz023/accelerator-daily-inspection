'use strict';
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
  if(s(row["Review Status"]).toLowerCase()!=="verified") errors.push("Pending: verify original paper in Scanner first");
  const op1=s(row["Operator 1"]), op2=s(row["Operator 2"]);
  if(!op1) errors.push("Operator 1 missing");
  if([op1,op2].some(v=>/^[=+\-@]/.test(v)||/[\r\n]/.test(v)||v.length>120)) errors.push("Unsafe operator text");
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
  const measurements=[];
  for(const item of [...common,...(type==="Startup"?startup:shutdown)]) {
    const fields=mapping[item[0]];
    if(!fields||fields.some(k=>!Object.prototype.hasOwnProperty.call(row,k))) {errors.push("Missing Excel header: "+(fields||[item[0]]).join(", "));continue;}
    const raw=fields.map(k=>s(row[k]));
    if(item[0]==="vacuum_ba" && ["","-","—","–"].includes(raw[0])) {omissions.push(item[1]+" (not recorded on paper; no value written)");continue;}
    const missing=fields.filter((k,i)=>!raw[i]||!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(raw[i])||!Number.isFinite(Number(raw[i])));
    if(missing.length){errors.push("Missing/invalid: "+missing.join(", "));continue;}
    try {
      const measurement=measurementFor(item,raw.map(v=>String(Number(v))).join(" / "),"Historical paper import");
      const abnormal=standardWarnings(measurement);
      warnings.push(...abnormal);
      measurement.status=abnormal.length?"OUT_OF_STANDARD_CONFIRMED":"WITHIN_STANDARD";
      measurements.push(measurement);
    } catch(e){errors.push(e.message);}
  }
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
  const file=$("scannerFile"), preview=$("scannerPreview"), status=$("scannerStatus"), run=$("scannerSubmit"), ack=$("scannerAck");
  let records=[], busy=false, loaded=false;
  const report=(message,bad=false)=>{status.textContent=message;status.className=bad?"bad":"note";};
  function renderPreview(){
    preview.replaceChildren();
    for(const rec of records){
      const details=document.createElement("details");details.className="panel";
      const summary=document.createElement("summary");
      summary.textContent=[rec.date,rec.time,rec.type,rec.payload.operator1,rec.result|| (rec.errors.length?"BLOCKED":"READY")].join(" · ");
      details.append(summary);
      const pre=document.createElement("pre");pre.style.whiteSpace="pre-wrap";pre.style.overflowWrap="anywhere";
      pre.textContent=[`Source: ${rec.source} · Page ${rec.page}`,`Review: ${rec.review}`,
        ...rec.errors.map(x=>"BLOCKED: "+x),...rec.omissions.map(x=>"OMITTED: "+x),...rec.warnings.map(x=>"WARNING: "+x),
        ...rec.payload.measurements.map(x=>x.checkItem+": "+x.recordedValue+" "+x.unit)].join("\n");
      details.append(pre);preview.append(details);
    }
    run.disabled=busy||!loaded||!ack.checked||!records.some(r=>!r.errors.length&&!r.result);
    file.disabled=busy;ack.disabled=busy;
  }
  file.onchange=async()=>{
    if(busy)return;busy=true;loaded=false;records=[];ack.checked=false;renderPreview();
    try{
      if(!file.files.length)return;
      report("Reading XLSX locally…");
      records=(await readScannerWorkbook(file.files[0])).map(x=>scannerImportModel(x.row,x.type,deps));
      records.sort((a,b)=>a.key.localeCompare(b.key));
      const count=new Map();for(const r of records)count.set(r.key,(count.get(r.key)||0)+1);
      for(const r of records)if(count.get(r.key)>1)r.errors.push("Duplicate date/time/type in workbook; resolve before importing");
      loaded=true;report(`${records.length} records; ${records.filter(r=>!r.errors.length).length} ready. No data sent.`);
    }catch(e){records=[];report("Read failed: "+e.message,true);}
    finally{busy=false;renderPreview();}
  };
  ack.onchange=renderPreview;
  async function existingFor(rec){
    const params=new URLSearchParams({from:rec.date,to:rec.date,period:"raw"});
    const response=await fetch(API+"?"+params,{cache:"no-store"});
    if(!response.ok)throw Error("Duplicate check HTTP "+response.status);
    const out=await response.json();
    if(!out.ok||out.valueSchemaVersion!==3||!Array.isArray(out.rows))throw Error(out.error||"Backend not ready");
    return out.rows.some(r=>{
      const ts=timestamp(r);
      return Number.isFinite(ts)&&dateLabel(ts)===rec.date+" "+rec.time&&String(field(r,"Inspection Type","inspectionType")).trim().toLowerCase()===rec.type.toLowerCase();
    });
  }
  run.onclick=async()=>{
    if(busy||saving||!ack.checked)return;
    const ready=records.filter(r=>!r.errors.length&&!r.result);
    if(!ready.length||!confirm(`Write ${ready.length} verified record(s) to Google Sheet? Existing records will be skipped. Missing pressure difference remains unrecorded.`))return;
    busy=true;saving=true;$("saveButton").disabled=true;renderPreview();
    try{
      for(const rec of ready){
        report("Checking "+rec.key+"…");
        try{
          if(await existingFor(rec)){rec.result="SKIPPED — existing date/time/type";renderPreview();continue;}
          rec.payload.recordId="scanner-v1:"+rec.key;
          const response=await fetch(API,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify(rec.payload)});
          if(!response.ok)throw Error("HTTP "+response.status);
          const out=await response.json();
          if(!out.ok)throw Error(out.error||"Save rejected");
          rec.result=out.duplicate?"SKIPPED — existing record ID":`SAVED — ${out.rowsAdded} rows`+(out.trendsUpdated===false?" (chart refresh failed)":"");
        }catch(e){rec.result="STOPPED — "+e.message;report("Import stopped. Recheck Google Sheet before retrying; reload file to retry.",true);renderPreview();return;}
        renderPreview();
      }
      report("Import finished. "+records.filter(r=>r.result?.startsWith("SAVED")).length+" saved; "+records.filter(r=>r.result?.startsWith("SKIPPED")).length+" skipped.");
    }finally{busy=false;saving=false;$("saveButton").disabled=false;renderPreview();loadTrends();}
  };
}
scannerImportUI();
