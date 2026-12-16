// 只写入无公式的内联文本和数字。ZIP 使用 STORE，兼容没有压缩 API 的基础库。
function utf8(value) {
  const bytes=[];
  for (const ch of value) {
    const n=ch.codePointAt(0);
    if (n<128) bytes.push(n);
    else if (n<2048) bytes.push(192|(n>>6),128|(n&63));
    else if (n<65536) bytes.push(224|(n>>12),128|((n>>6)&63),128|(n&63));
    else bytes.push(240|(n>>18),128|((n>>12)&63),128|((n>>6)&63),128|(n&63));
  }
  return new Uint8Array(bytes);
}

function zip(files) {
  const parts=[], directory=[];
  let offset=0;
  function short(n) { return [n&255,(n>>>8)&255]; }
  function long(n) { return [...short(n),...short(n>>>16)]; }
  for (const [name,xml] of Object.entries(files)) {
    const body=utf8(xml), path=utf8(name);
    let crc=-1;
    for (const byte of body) {
      crc^=byte;
      for(let i=0;i<8;i++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
    }
    const meta=[...short(20),...long(0),...short(0),...short(33),...long(~crc),
      ...long(body.length),...long(body.length),...short(path.length),...short(0)];
    const header=[...long(0x04034b50),...meta,...path];
    parts.push(header,body);
    directory.push(...long(0x02014b50),...short(20),...meta,...long(0),...short(0),...long(0),...long(offset),...path);
    offset+=header.length+body.length;
  }
  const count=Object.keys(files).length;
  parts.push(directory,[...long(0x06054b50),...long(0),...short(count),...short(count),...long(directory.length),...long(offset),0,0]);
  const result=new Uint8Array(offset+directory.length+22);
  let cursor=0;
  for (const part of parts) { result.set(part,cursor); cursor+=part.length; }
  return result.buffer;
}

function escape(value) {
  return String(value ?? "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,"").replace(/&/g,"&amp;")
    .replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function workbook(tables) {
  const root="http://schemas.openxmlformats.org/";
  const rel=root+"officeDocument/2006/relationships";
  const main=root+"spreadsheetml/2006/main";
  const mime="application/vnd.openxmlformats-officedocument.";
  const relationships=items=>'<Relationships xmlns="'+root+'package/2006/relationships">'+items+'</Relationships>';
  const files={"_rels/.rels":relationships('<Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/>')};
  let sheets="",links="",types="";
  Object.entries(tables).forEach(([name,rows],index)=>{
    const id=index+1,path="worksheets/sheet"+id+".xml";
    sheets+='<sheet name="'+escape(name)+'" sheetId="'+id+'" r:id="rId'+id+'"/>';
    links+='<Relationship Id="rId'+id+'" Type="'+rel+'/worksheet" Target="'+path+'"/>';
    types+='<Override PartName="/xl/'+path+'" ContentType="'+mime+'spreadsheetml.worksheet+xml"/>';
    const data=rows.map(row=>"<row>"+row.map(v=>Number.isFinite(v) ? "<c><v>"+v+"</v></c>" :
      '<c t="inlineStr"><is><t xml:space="preserve">'+escape(v)+'</t></is></c>').join("")+"</row>").join("");
    files["xl/"+path]='<worksheet xmlns="'+main+'"><cols><col min="1" max="16" width="22" customWidth="1"/></cols><sheetData>'+data+'</sheetData></worksheet>';
  });
  files["xl/workbook.xml"]='<workbook xmlns="'+main+'" xmlns:r="'+rel+'"><sheets>'+sheets+'</sheets></workbook>';
  files["xl/_rels/workbook.xml.rels"]=relationships(links);
  files["[Content_Types].xml"]='<Types xmlns="'+root+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="'+mime+'spreadsheetml.sheet.main+xml"/>'+types+'</Types>';
  return zip(files);
}

function daily(r) {
  const outputs=[["炉号","班次","产品","称重时间","产量 kg","备注"]];
  for (const f of r.furnaceReports) for (const s of f.shifts)
    for (const i of s.items) if (i.kind==="weight") outputs.push([f.furnaceCode,s.shiftName,i.productCode,i.recordedAt,i.weightKg,i.note]);
  return workbook({
    日报:[["生产日","班次","产量 kg","气耗 m³"],...r.shiftSummaries.map(s=>[r.bizDate,s.name,s.totalWeightKg,s.hasEnergy?s.gasM3:"缺报"])],
    称重:outputs,
    测温:[["炉号","时间","实际温度","炉温","平均炉温","备注"],...r.temperatures.map(t=>[t.furnaceCode,t.measuredAt,t.actualTemp,t.furnaceTemp,t.avgFurnaceTemp,t.note])],
    工艺:[["炉号","时间","事件","说明"],...r.events.map(e=>[e.furnaceCode,e.eventTime,e.eventType,e.detail])],
  });
}

function monthly(r) {
  return workbook({区间汇总:[["开始","结束","筛选","产量 kg","气耗 m³","缺报班次","已录成本 元"],
    [r.start,r.end,r.options.map(o=>o.label).join(" / "),r.total,r.energy?.gas,r.energy?.missing,r.costs?.sum]],
    每日明细:[["生产日","称重笔数","产量 kg","已录气耗 m³","缺报班次"],...r.days.map(d=>[d.date,d.count,d.kg,d.gas,d.missing])]});
}

function share(name,data,ext="xlsx") {
  if (!wx.shareFileMessage) throw new Error("当前微信不支持文件转发");
  const filePath=wx.env.USER_DATA_PATH+"/report."+ext;
  const fs=wx.getFileSystemManager();
  if (ext==="json") fs.writeFileSync(filePath,data,"utf8");
  else fs.writeFileSync(filePath,data);
  wx.shareFileMessage({filePath,fileName:name+"."+ext,fail:e=>{
    if (!/cancel/i.test(e.errMsg || "")) wx.showToast({title:"文件转发失败",icon:"none"});
  }});
}
module.exports={workbook,daily,monthly,share};
