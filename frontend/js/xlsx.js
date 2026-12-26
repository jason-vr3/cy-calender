// Dedicated worker. A small, write-only OOXML subset with no remote library or user formulas.
"use strict";
const enc = new TextEncoder();
const ns = "http://schemas.openxmlformats.org/";
const rel = ns + "officeDocument/2006/relationships";
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const main = ns + "spreadsheetml/2006/main";
const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const weekdays = ["周日","周一","周二","周三","周四","周五","周六"];
const weekday = date => weekdays[new Date(date).getUTCDay()];
const categories = {work:"日常工作",urgent:"重要紧急",personal:"个人事务",cycle:"周期例项"};
const repeats = {daily:"每天",workday:"工作日",weekly:"每周",monthly:"每月",yearly:"每年"};

const crcTable = Uint32Array.from({length:256},(_,i)=>{
  for (let n=0; n<8; n++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1;
  return i;
});
function crc32(bytes) {
  let crc = -1;
  for (const b of bytes) crc = crcTable[(crc^b)&255] ^ (crc>>>8);
  return (crc^-1)>>>0;
}
function header(size, fields) {
  const v = new DataView(new ArrayBuffer(size));
  for (const [offset,value,wide] of fields) {
    if (wide) v.setUint32(offset,value,true);
    else v.setUint16(offset,value,true);
  }
  return v.buffer;
}
async function zip(parts) {
  const files = [], directory = [];
  let offset=0, length=0;
  for (const [name,generate] of parts) {
    const key = enc.encode(name);
    const raw = enc.encode(generate());
    let data = raw, method = 0;
    if (raw.length>512 && typeof CompressionStream !== "undefined") {
      let stream;
      try { stream = new CompressionStream("deflate-raw"); } catch { /* Store on older browsers. */ }
      if (stream) {
        data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(stream)).arrayBuffer());
        method = 8;
      }
    }
    const crc = crc32(raw);
    const common = [[4,20],[8,method],[12,33],[14,crc,true],[18,data.length,true],[22,raw.length,true],[26,key.length]];
    files.push(header(30,[[0,0x04034b50,true],...common]),key,data);
    directory.push(header(46,[[0,0x02014b50,true],[4,20],...common.map(([o,...rest])=>[o+2,...rest]),[42,offset,true]]),key);
    length += 46 + key.length;
    offset += 30 + key.length + data.length;
    if (offset+length>=0xffffffff) throw Error("导出文件过大，请缩小日期范围");
  }
  const end = header(22,[[0,0x06054b50,true],[8,parts.length],[10,parts.length],[12,length,true],[16,offset,true]]);
  return new Blob([...files,...directory,end],{type:mime+".sheet"});
}

function escapeText(value) {
  const s = String(value ?? "");
  if (s.length > 32767) throw Error("单格文字超过 Excel 的 32767 字限制，请使用 JSON 备份或缩小范围");
  return s.replace(/_x([0-9a-f]{4})_/gi,"_x005F_x$1_")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g,"�")
    .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
}

function styles() {
  const fonts = ["17233E","FFFFFF","087557","B15610"].map((color,i)=>
    '<font>'+(i?"<b/>":"")+'<sz val="11"/><color rgb="FF'+color+'"/><name val="Microsoft YaHei"/></font>');
  const fills = ["405AD2","E1F6EB","FFF1D9"].map(c=>'<fill><patternFill patternType="solid"><fgColor rgb="FF'+c+'"/><bgColor indexed="64"/></patternFill></fill>');
  const formats = [[0,0,0],[1,2,0],[0,0,164],[2,3,0],[3,4,0],[0,0,10],[0,0,20]].map(([font,fill,num])=>
    '<xf xfId="0" fontId="'+font+'" fillId="'+fill+'" borderId="0" numFmtId="'+num+'" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>');
  return xml+'<styleSheet xmlns="'+main+'"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>'+
    '<fonts count="4">'+fonts.join("")+'</fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+fills.join("")+'</fills>'+
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'+
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
    '<cellXfs count="7">'+formats.join("")+'</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}
const col = i => String.fromCharCode(65+i);
function sheet({headers,widths,rows}) {
  if (rows.length>1048575) throw Error("超过工作表行数限制，请缩小日期范围");
  const out = [xml,'<worksheet xmlns="'+main+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>'];
  widths.forEach((w,i)=>out.push('<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+w+'" customWidth="1"/>'));
  out.push("</cols><sheetData>");
  for(let n=0;n<=rows.length;n++){
    const row=n?rows[n-1]:headers;
    out.push('<row r="'+(n+1)+'"'+(n?'':' ht="25" customHeight="1"')+'>');
    row.forEach((v,i)=>{
      let s=n?0:1;
      if (n && headers[i]==="日期" && v>="1900-03-01") { v=Date.parse(v)/86400000+25569; s=2; }
      if (n && ["时间","记录时间"].includes(headers[i]) && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)) {
        v=(+v.slice(0,2)*60 + +v.slice(3))/1440; s=6;
      }
      if (n && headers[i]==="状态") s=v==="已完成"?3:4;
      if (n && row[0]==="完成率" && i===1) s=5;
      const cell='<c r="'+col(i)+(n+1)+'" s="'+s+'"';
      // Explicit text cells keep leading =, +, - and @ as literal user content.
      out.push(typeof v==="number" ? cell+'><v>'+v+'</v></c>' :
        cell+' t="inlineStr"><is><t xml:space="preserve">'+escapeText(v)+'</t></is></c>');
    });
    out.push("</row>");
  }
  out.push('</sheetData><autoFilter ref="A1:'+col(headers.length-1)+(rows.length+1)+'"/></worksheet>');
  return out.join("");
}
function workbook(sheets) {
  const types = ['<Override PartName="/xl/workbook.xml" ContentType="'+mime+'.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="'+mime+'.styles+xml"/>'];
  const relations = (pairs) => xml+'<Relationships xmlns="'+ns+'package/2006/relationships">'+
    pairs.map(([type,path],i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+rel+'/'+type+'" Target="'+path+'"/>').join("")+"</Relationships>";
  const paths = [], book = [], parts = [];
  sheets.forEach((s,i)=>{
    const id=i+1, file="worksheets/sheet"+id+".xml";
    types.push('<Override PartName="/xl/'+file+'" ContentType="'+mime+'.worksheet+xml"/>');
    paths.push(["worksheet",file]);
    book.push('<sheet name="'+s.name+'" sheetId="'+id+'" r:id="rId'+id+'"/>');
    parts.push(["xl/"+file,()=>sheet(s)]);
  });
  paths.push(["styles","styles.xml"]);
  return zip([
    ["[Content_Types].xml",()=>xml+'<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+types.join("")+"</Types>"],
    ["_rels/.rels",()=>relations([["officeDocument","xl/workbook.xml"]])],
    ["xl/_rels/workbook.xml.rels",()=>relations(paths)],
    ["xl/workbook.xml",()=>xml+'<workbook xmlns="'+main+'" xmlns:r="'+rel+'"><sheets>'+book.join("")+'</sheets></workbook>'],
    ["xl/styles.xml",styles],...parts
  ]);
}

async function build(job) {
  if (job.rows) return workbook([{name:"公众假期",headers:job.headers,rows:job.rows,widths:[16,10,...job.headers.slice(2).map(()=>32)]}]);
  const res=await fetch("/api/calendar/export?"+job.query,{headers:{Authorization:"Bearer "+job.token},cache:"no-store"});
  if (!res.ok) throw Error("读取数据失败，请确认登录状态后重试");
  const data=await res.json(), sheets=[], summary=[["日期范围",job.range]];
  if (job.plans) {
    const plans=data.plans.filter(p=>job.done||!p.done);
    const done=plans.filter(p=>p.done).length;
    const reminder = v=>v===""?"不提醒":Number(v)===0?"准点":"提前"+v+"分钟";
    sheets.push({name:"工作计划",headers:["日期","星期","时间","工作内容","分类","状态","提醒","重复","备注"],
      widths:[16,10,12,42,16,13,18,12,48],
      rows:plans.map(p=>[p.date,weekday(p.date),p.time||"全天",p.title,categories[p.cat]||p.cat,p.done?"已完成":"未完成",reminder(p.remind),repeats[p.repeat]||"单次",p.details])});
    summary.push(["工作计划总数",plans.length],["已完成",done],["未完成",plans.length-done],["完成率",plans.length?done/plans.length:0]);
  }
  if (job.notes) {
    data.notes.sort((a,b)=>a.date.localeCompare(b.date)||a.time_label.localeCompare(b.time_label));
    sheets.push({name:"随手记",headers:["日期","星期","记录时间","随手记内容"],widths:[16,10,16,68],
      rows:data.notes.map(n=>[n.date,weekday(n.date),n.time_label,n.content])});
    summary.push(["随手记数量",data.notes.length]);
  }
  if (job.summary) sheets.push({name:"统计汇总",headers:["统计项目","数值"],widths:[24,34],rows:summary});
  return workbook(sheets);
}
self.onmessage=async({data})=>{
  try { self.postMessage({blob:await build(data)}); }
  catch (error) { self.postMessage({error:error.message || "导出失败，请缩小日期范围后重试"}); }
};
