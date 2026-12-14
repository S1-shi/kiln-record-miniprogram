function offset(value) {
  const h=Number(value.slice(11,13)),m=Number(value.slice(14,16));
  return ((h+16)%24*60+m)*600/1440;
}

function curve(report,code,field) {
  const samples=report.temperatures.filter(t=>t.furnaceCode===code && t[field]!=null && t.measuredAt);
  const values=samples.map(t=>t[field]);
  const min=values.length ? Math.min(...values) : 0, max=values.length ? Math.max(...values) : 0;
  const points=samples.map(t=>({x:offset(t.measuredAt),y:max===min?100:200*(max-t[field])/(max-min),
    value:t[field],time:t.measuredAt.slice(11,16)})).sort((a,b)=>a.x-b.x);
  const lines=points.slice(1).map((p,i)=>{
    const a=points[i], dx=p.x-a.x,dy=p.y-a.y;
    return {x:a.x,y:a.y,width:Math.sqrt(dx*dx+dy*dy),angle:Math.atan2(dy,dx)*180/Math.PI};
  });
  const events=report.events.filter(e=>e.furnaceCode===code && e.eventTime)
    .map(e=>({x:offset(e.eventTime),label:e.eventTime.slice(11,16)+" "+e.eventType})).sort((a,b)=>a.x-b.x);
  return {points,lines,events,min,max};
}
module.exports={curve};
