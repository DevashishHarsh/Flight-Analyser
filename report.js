const LogReport = (() => {
  const KEYS = ['ARMING_CHECK','ARMING_SKIPCHK','FS_EKF_ACTION','FS_EKF_THRESH','FS_THR_ENABLE','FS_GCS_ENABLE',
    'EK3_SRC1_POSXY','EK3_SRC1_VELXY','EK3_SRC2_POSXY','EK3_SRC2_VELXY','EK3_SRC3_POSXY','EK3_SRC3_VELXY',
    'FLOW_TYPE','FLOW_OPTIONS','VISO_TYPE','PLND_ENABLED','COM_ARM_WO_GPS','COM_RC_LOSS_T','NAV_RCL_ACT',
    'EKF2_GPS_CTRL','EKF2_OF_CTRL','EKF2_EV_CTRL'];
  const TELEMETRY = [
    ['POS.RelHomeAlt','Home-relative altitude','max'], ['GPS[0].Spd','Receiver ground speed','max'],
    ['BAT[0].Volt','Battery voltage','min'], ['Derived.GPSPositionSeparation','GPS-to-estimate separation','max'],
    ['vehicle_global_position[0].alt','Estimated altitude (logged datum)','max'],
    ['sensor_gps[0].vel_m_s','Receiver ground speed','max'], ['battery_status[0].voltage_v','Battery voltage','min']
  ];
  const FAILSAFE_DETECTORS = /failsafe|fence breach|gps glitch/i;
  const order = {Critical:0, Error:1, Warning:2};
  const number = x => Number.isFinite(x) ? Number(x.toPrecision(6)).toString() : '—';
  const isFault = item => Object.hasOwn(order,item.severity);
  const isMode = e => e.source === 'MODE' || (e.source === 'vehicle_status' && e.raw.startsWith('nav_state='));
  const isSource = e => e.source === 'EV' && /^EKF source set /.test(e.message);

  function signals(model) {
    const byId = new Map(model.signals.map(s=>[s.id,s]));
    const curated = TELEMETRY.map(([id])=>byId.get(id)).filter(Boolean);
    return (curated.length ? curated : model.signals.filter(s =>
      !/^(?:time|date|elapsed|(?:gps)?lat|(?:gps)?lon)/i.test(s.field))).slice(0,4);
  }

  function create(model, series) {
    const t = x => x === null ? 'time unavailable' : model.timeLabel === 'Record number' ? 'record '+x : x.toFixed(2)+' s';
    const { groups, totals, armedWindows, parameters, events } = model;
    const phase = x => {
      if (!Number.isFinite(x) || !armedWindows.length) return '';
      return armedWindows.some(([a,b])=>x>=a && x<=b) ? 'while armed'
        : x<armedWindows[0][0] ? 'before first recorded arm' : 'outside recorded armed intervals';
    };
    const modes = events.filter(isMode);
    const armedModes = modes.filter(e=>phase(e.t)==='while armed');
    const preferredModes = armedModes.length ? armedModes : modes;
    const section = (title,items) => ({title,items});
    const allFaults = events.filter(isFault);
    const timeline = armedWindows.map(([a,b,open]) => `Armed from ${t(a)} to ${t(b)} (${number(b-a)} s${open ? ', log ended while armed' : ''}).`);
    if (!timeline.length && /DataFlash|ULog/.test(model.kind)) timeline.push('No armed interval was recorded.');
    if (preferredModes.length) {
      const rows = preferredModes.filter((event,i) => i===0 || event.message!==preferredModes[i-1].message);
      const labels = rows.slice(0,10).map(e=>`${e.message} at ${t(e.t)}`);
      if (rows.length>10) labels.push(`… ${rows.length-10} additional entries in Events`);
      timeline.push(`Mode sequence${armedModes.length ? ' while armed' : ''} · ${labels.join(' → ')}.`);
    }
    const sourceSwitches=events.filter(isSource);
    if (sourceSwitches.length) {
      const labels = sourceSwitches.slice(0,6).map(e=>`set ${e.message.match(/set (\d+)/)[1]} at ${t(e.t)}`);
      if (sourceSwitches.length>6) labels.push(`… ${sourceSwitches.length-6} more`);
      timeline.push(`Logged EKF source switches · ${labels.join(' → ')}.`);
    }

    const issues = [...groups].filter(isFault).sort((a,b)=>order[a.severity]-order[b.severity] || b.count-a.count);
    const faultLines = issues.slice(0,5).map(g=>`${g.severity} · ${g.message} (${g.count} entr${g.count===1?'y':'ies'}${g.first===null?'':`, ${t(g.first)}${g.last!==null&&g.last!==g.first?` to ${t(g.last)}`:''}`}${g.raw?`, ${g.raw}`:''}).`);
    if (issues.length>5) faultLines.push(`${issues.length-5} additional issue groups are available in Events.`);
    if (!faultLines.length) faultLines.push('No critical, error, or warning entries were identified.');
    if (armedWindows.length && (totals.Critical+totals.Error)>0 && events.length===model.eventCount) {
      const armedErrors=allFaults.filter(e=>e.severity!=='Warning' && phase(e.t)==='while armed').length;
      const errorsWithoutTime=allFaults.filter(e=>e.severity!=='Warning' && e.t===null).length;
      faultLines.push(`${armedErrors} of ${totals.Critical+totals.Error} critical or error records fell within recorded armed intervals${errorsWithoutTime?` (${errorsWithoutTime} without timestamps)`:''}.`);
    }

    const observations = [];
    const triggered = modes.filter(e=>e.source==='MODE' && isFault(e) && FAILSAFE_DETECTORS.test(e.message));
    for (const e of triggered.slice(0,3)) {
      observations.push(`The controller logged “${e.message}” at ${t(e.t)}${phase(e.t)?` ${phase(e.t)}`:''}.`);
    }
    const variance = events.filter(e=>e.source==='ERR' && e.raw==='Subsys=16, ECode=2');
    const failsafes = events.filter(e=>e.source==='ERR' && e.raw==='Subsys=17, ECode=1' && Number.isFinite(e.t));
    let cursor=0, paired=0;
    for (const e of failsafes) {
      while (cursor+1<variance.length && variance[cursor+1].t!==null && variance[cursor+1].t<=e.t) cursor++;
      const v=variance[cursor];
      if (!Number.isFinite(v?.t) || e.t<v.t || e.t-v.t>1) continue;
      paired++;
      if (paired>2) continue;
      const delay=e.t-v.t;
      observations.push(`At ${t(e.t)}${phase(e.t)?` ${phase(e.t)}`:''}, an EKF failsafe record followed an EKF bad-variance record ${delay<.001?'within 1 ms':`by ${Math.round(delay*1000)} ms`}.`);
    }
    if (paired>2) observations.push(`${paired-2} additional EKF pairs matched the same timing rule.`);
    if (observations.length) observations.push('The records show event order and any reasons the controller logged. The underlying cause remains undetermined.');

    const available = new Map(parameters.map(p=>[p.name,p]));
    const changes = parameters.filter(p=>p.changes>0);
    const config = changes.slice(0,5).map(p=>`${p.name} · ${number(p.first)} → ${number(p.value)} (${p.changes} logged change${p.changes===1?'':'s'}${p.history?.length>1?`, first at ${t(p.history[1][0])}`:''}).`);
    if (changes.length>5) config.push(`${changes.length-5} more parameters changed. See Parameters for the full list.`);
    const selected = KEYS.map(key=>available.get(key)).filter(p=>p && !config.some(line=>line.startsWith(p.name+' ·')));
    for (let i=0;i<selected.length;i+=4) config.push(selected.slice(i,i+4).map(p=>`${p.name} = ${number(p.value)}`).join('  ·  '));
    if (parameters.length && !changes.length) config.unshift(`The log recorded ${parameters.length.toLocaleString('en-US')} parameters and no value changes. Selected last logged values follow.`);
    if (!parameters.length) config.push('No parameter records were available in this file.');

    const metrics = [];
    for (const s of series) {
      if (!s.count) continue;
      const row = TELEMETRY.find(([id])=>id===s.signal.id);
      const unit = s.signal.unit ? ' '+s.signal.unit : '';
      if (row) metrics.push(`${row[1]} · ${row[2]==='max'?'peak':'minimum'} ${number(s[row[2]])}${unit} (${s.signal.id}; ${s.count.toLocaleString('en-US')} samples).`);
      else metrics.push(`${s.signal.id} · ${number(s.min)} to ${number(s.max)}${unit}, mean ${number(s.mean)}${unit}.`);
    }
    const route = model.routes.find(r=>r.name==='Receiver GPS 0') ?? model.routes[0];
    if (route && route.count>1) metrics.push(`${route.name} · ${number(route.distance)} m accumulated across logged points. Distance can include stationary drift.`);
    const limitations = [];
    if (model.skipped) limitations.push(`${model.skipped} bytes fell outside readable packets.`);
    if (model.undecoded) limitations.push(`${model.undecoded} packets used unreadable layouts.`);
    if (model.dropped) limitations.push(`The recorder reported ${model.dropped} dropped records.`);
    if (model.malformed) limitations.push(`${model.malformed} text records were malformed or irregular.`);
    if (events.length<model.eventCount) limitations.push('Event detail was capped for this log. Counts use the full scan.');
    if (issues.length && !observations.length) limitations.push('The available entries establish the recorded symptoms. Root cause remains undetermined.');
    if (!/DataFlash|ULog/.test(model.kind)) limitations.push('Unlabelled text messages are classified using keywords.');

    const length = model.timeLabel==='Record number' ? `${model.count.toLocaleString('en-US')} records`
      : `${number(model.end-model.start)} s elapsed`;
    const lead = `${model.kind}${model.firmware?` · ${model.firmware}`:''} · ${length}. ${totals.Critical} critical, ${totals.Error} error, and ${totals.Warning} warning entries.`;
    return {title:model.name,lead, sections:[
      section('What happened',timeline), section('Faults and warnings',faultLines),
      section('Recorded triggers',observations), section('Telemetry',metrics),section('Recorded parameters',config),
      section('Evidence limits',limitations)
    ].filter(s=>s.items.length), timeline:{start:model.start,end:model.end,armed:armedWindows,modes,
      sources:sourceSwitches,faults:allFaults,axis:model.timeLabel}, chart:series.find(s=>s.count)};
  }

  function markdown(report) {
    const escape = value => value.replace(/[\r\n]+/g,' ').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'})[c])
      .replace(/[\\`*_\[\]]/g,'\\$&');
    return [`# Flight and log report`,escape(report.title),escape(report.lead),...report.sections.flatMap(section=>[
      `## ${section.title}`,section.items.map(item=>'- '+escape(item)).join('\n')
    ])].join('\n\n')+'\n';
  }

  function diagram(canvas,timeline,height,print) {
    const width=1000, left=84, right=975, top=10, bottom=height-32;
    canvas.width=width;
    canvas.height=height;
    const ctx=canvas.getContext('2d'), {start,end,axis}=timeline;
    const duration=end-start || 1;
    const theme=print
      ? {background:'#fff',text:'#2e272a',grid:'#c8c0c4',armed:'#f7dce1',rule:'#84777d',trace:'#aa2540',
        mode:'#5b4b54',source:'#a75b6a',warning:'#8c515d',fault:'#b01837'}
      : {background:'#141416',text:'#eee7eb',grid:'#3c353a',armed:'#391f27',rule:'#75626c',trace:'#ff6374',
        mode:'#eee0e7',source:'#aa8898',warning:'#ffd0d9',fault:'#ff4b63'};
    const x=t=>left+(t-start)/duration*(right-left);
    function line(x1,y1,x2,y2,color,weight=1) {
      ctx.beginPath();
      ctx.strokeStyle=color;
      ctx.lineWidth=weight;
      ctx.moveTo(x1,y1);
      ctx.lineTo(x2,y2);
      ctx.stroke();
    }
    ctx.fillStyle=theme.background;
    ctx.fillRect(0,0,width,height);
    for (const [a,b] of timeline.armed) {
      ctx.fillStyle=theme.armed;
      ctx.fillRect(x(a),top,Math.max(2,x(b)-x(a)),bottom-top);
    }
    ctx.font='16px system-ui';
    for (let i=0;i<6;i++) {
      const tick=start+(end-start)*i/5, px=x(tick);
      line(px,top,px,bottom,theme.grid);
      ctx.fillStyle=theme.text;
      ctx.textAlign=i===0?'left':i===5?'right':'center';
      const label=axis==='Record number' ? '#'+Math.round(tick) : number(tick)+' s';
      if (i===0 || end!==start) ctx.fillText(label,px,height-9);
    }
    line(left,bottom,right,bottom,theme.rule);
    return {ctx,left,right,top,bottom,x,line,theme};
  }

  function drawTimeline(canvas,timeline,print=false) {
    const {ctx,left,top,bottom,x,line,theme}=diagram(canvas,timeline,120,print);
    ctx.textAlign='right';
    ctx.fillStyle=theme.text;
    ctx.fillText('Modes',left-8,top+23);
    ctx.fillText('Faults',left-8,bottom-12);
    for (const e of timeline.modes) {
      if (Number.isFinite(e.t)) line(x(e.t),top+4,x(e.t),top+24,theme.mode,2.5);
    }
    for (const e of timeline.sources) {
      if (Number.isFinite(e.t)) line(x(e.t),top+26,x(e.t),top+44,theme.source,2.5);
    }
    for (const e of timeline.faults) {
      if (!Number.isFinite(e.t)) continue;
      ctx.beginPath();
      ctx.fillStyle=e.severity==='Warning'?theme.warning:theme.fault;
      ctx.arc(x(e.t),e.severity==='Warning'?bottom-9:bottom-24,4,0,Math.PI*2);
      ctx.fill();
    }
  }

  function drawChart(canvas,timeline,s,print=false) {
    const {ctx,left,right,top,bottom,x,line,theme}=diagram(canvas,timeline,182,print);
    const pad=(s.max-s.min)*.06 || Math.max(Math.abs(s.max)*.04,.001);
    const min=s.min-pad, max=s.max+pad;
    const y=v=>bottom-(v-min)/(max-min)*(bottom-top);
    ctx.textAlign='right';
    for (const v of [...new Set([s.min,(s.min+s.max)/2,s.max])]) {
      const py=y(v);
      line(left,py,right,py,theme.grid);
      ctx.fillStyle=theme.text;
      ctx.fillText(number(v),left-8,py+5);
    }
    const gaps=s.points.slice(1).map(([t],i)=>t-s.points[i][0]).filter(gap=>gap>0).sort((a,b)=>a-b);
    const gapLimit=Math.max(2,(gaps[gaps.length>>1] || 0)*12);
    ctx.beginPath();
    ctx.strokeStyle=theme.trace;
    ctx.fillStyle=theme.trace;
    ctx.lineWidth=2;
    let previous=-Infinity;
    for (const [t,v] of s.points) {
      if (t-previous>gapLimit) ctx.moveTo(x(t),y(v));
      else ctx.lineTo(x(t),y(v));
      previous=t;
    }
    ctx.stroke();
    if (s.points.length<20) for (const [t,v] of s.points) {
      ctx.beginPath();
      ctx.arc(x(t),y(v),3.5,0,Math.PI*2);
      ctx.fill();
    }
  }

  return {signals,create,markdown,drawTimeline,drawChart};
})();
if (typeof module !== 'undefined') module.exports = LogReport;
