import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { inflateRawSync, crc32 } from "node:zlib";

function writer(data, compressed) {
  return vm.runInNewContext(readFileSync("frontend/js/xlsx.js","utf8")+";build", {
    self:{}, TextEncoder, Blob, Response, CompressionStream:compressed ? CompressionStream : undefined,
    fetch:async(url,options)=>{
      assert.equal(url,"/api/calendar/export?lists=both");
      assert.equal(options.headers.Authorization,"Bearer test");
      return Response.json(data);
    }
  });
}

// Read local ZIP records independently of the writer, including uncompressed fallback.
async function unpack(blob) {
  const b=Buffer.from(await blob.arrayBuffer()), files={};
  let pos=0;
  while(b.readUInt32LE(pos)===0x04034b50) {
    const size=b.readUInt32LE(pos+18), nameLength=b.readUInt16LE(pos+26);
    const start=pos+30+nameLength+b.readUInt16LE(pos+28);
    const key=b.toString("utf8",pos+30,pos+30+nameLength);
    const bytes=b.subarray(start,start+size);
    const data=b.readUInt16LE(pos+8)===8?inflateRawSync(bytes):bytes;
    assert.equal(crc32(data),b.readUInt32LE(pos+14));
    assert.equal(data.length,b.readUInt32LE(pos+22));
    files[key]=data.toString();
    pos=start+size;
  }
  assert.equal(b.readUInt32LE(b.length-6),pos);
  assert.equal(b.readUInt16LE(b.length-12),Object.keys(files).length);
  return files;
}

for (const compressed of [false,true]) {
  test("Excel cell types, literal text, filters, summary and completion option, compression="+compressed,async()=>{
    const item={date:"2026-12-01",time:"12:00",cat:"work",title:"=1+2",remind:"0"};
    const build=writer({plans:[item,{...item,title:"finished",done:true}],notes:[
      {date:item.date,time_label:"09:00",content:"中文 <&>\n第二行"}
    ]},compressed);
    const job={plans:true,notes:true,done:true,summary:true,query:"lists=both",token:"test",range:"全部"};
    const files=await unpack(await build(job));
    const plans=files["xl/worksheets/sheet1.xml"];
    assert.match(plans,/t="inlineStr"><is><t xml:space="preserve">=1\+2</);
    assert.doesNotMatch(plans,/<f>/);
    assert.match(plans,/s="6"><v>0\.5</);
    assert.match(plans,/autoFilter ref="A1:I3"/);
    assert.match(files["xl/worksheets/sheet2.xml"],/中文 &lt;&amp;&gt;\n第二行/);
    assert.match(files["xl/worksheets/sheet3.xml"],/s="5"><v>0\.5</);
    const only=await unpack(await build({...job,done:false,summary:false,notes:false}));
    assert.doesNotMatch(only["xl/worksheets/sheet1.xml"],/finished/);
    assert.equal(only["xl/worksheets/sheet2.xml"],undefined);
  });
}
