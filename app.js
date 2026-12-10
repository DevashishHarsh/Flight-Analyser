(() => {
  const $ = id => document.getElementById(id);
  const count = n => new Intl.NumberFormat().format(n);
  const n = Plot.number;
  const INTEREST = [
    ['Altitude', ['POS.RelHomeAlt','CTUN.Alt','CTUN.DAlt','RFND[0].Dist','GPS[0].Alt']],
    ['Attitude', ['ATT.Roll','ATT.DesRoll','ATT.Pitch','ATT.DesPitch']],
    ['Speed', ['GPS[0].Spd','XKF1[0].VN','XKF1[0].VE','XKF1[0].VD']],
    ['Power', ['BAT[0].Volt','BAT[0].Curr','BAT[0].CurrTot','BAT[0].RemPct']],
    ['GPS quality', ['GPS[0].Status','GPS[0].NSats','GPS[0].HDop','GPA[0].HAcc']],
    ['Position comparison', ['Derived.GPSPositionSeparation','GPS[0].Spd','POS.RelHomeAlt']],
    ['Optical flow', ['OF.Qual','OF.flowX','OF.flowY','OF.bodyX']],
    ['EKF innovations', ['XKF3[0].IVN','XKF3[0].IVE','XKF3[0].IPN','XKF3[0].IPE']],
    ['Range & landing', ['RFND[0].Dist','RFND[0].Stat','PL.TAcq','PL.pX']],
    ['RC inputs', ['RCIN.C1','RCIN.C2','RCIN.C3','RCIN.C4']],
    ['PX4 position', ['vehicle_global_position[0].alt','vehicle_local_position[0].x','vehicle_local_position[0].y','vehicle_local_position[0].z']],
    ['PX4 velocity', ['sensor_gps[0].vel_m_s','vehicle_local_position[0].vx','vehicle_local_position[0].vy','vehicle_local_position[0].vz']],
    ['PX4 power', ['battery_status[0].voltage_v','battery_status[0].current_a','battery_status[0].remaining']]
  ];
  const LABEL = {
    'POS.RelHomeAlt':'Altitude above home', 'CTUN.Alt':'Controller altitude', 'CTUN.DAlt':'Target altitude',
    'GPS[0].Spd':'GPS ground speed', 'GPS[0].NSats':'GPS satellites', 'GPS[0].HDop':'GPS HDOP',
    'BAT[0].Volt':'Battery voltage', 'BAT[0].Curr':'Battery current', 'ATT.Roll':'Roll', 'ATT.Pitch':'Pitch',
    'RFND[0].Dist':'Rangefinder distance', 'OF.Qual':'Optical flow quality',
    'vehicle_global_position[0].alt':'Estimated altitude', 'sensor_gps[0].vel_m_s':'GPS ground speed',
    'battery_status[0].voltage_v':'Battery voltage', 'vehicle_local_position[0].z':'Local vertical position',
    'Derived.GPSPositionSeparation':'GPS-to-estimate separation'
  };
  const KINDS = ['Critical','Error','Warning','Recovery','Activity','Info'];
  let worker, model, tab, range, cursor, cursorPosition, selected=[], overview=[], visibleRoutes=new Set(), activePreset='';
  let plots=[], messageId=0, pending=null, wanted=null, lastResult=null, pathView=[], shortReport=null;
  let healthConfig=null, healthResult=null, reportDraws=[];
  let eventPage=0, paramPage=0, cursorFrame=0;
  const map = Plot.map($('map'),setCursor);

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  }

  function button(text, fn, cls='button small') {
    const node = el('button',text,cls);
    node.addEventListener('click',fn);
    return node;
  }

  function option(value,label=value) {
    const node=el('option',label);
    node.value=value;
    return node;
  }

  function externalLink(label,href) {
    const link=el('a',label);
    link.href=href;
    link.target='_blank';
    link.rel='noopener noreferrer';
    return link;
  }

  function severityPill(severity) {
    return el('span',severity,'pill '+severity.toLowerCase());
  }

  function empty(container,message) {
    container.replaceChildren(el('p',message,'empty'));
  }

  function table(container, headers, rows, message) {
    if (!rows.length) { empty(container,message); return; }
    const node=el('table'), head=el('thead'), body=el('tbody'), header=el('tr');
    for (const h of headers) {
      const cell=el('th',h);
      cell.scope='col';
      header.append(cell);
    }
    head.append(header);
    for (const row of rows) {
      const tr=el('tr');
      for (const v of row) {
        const cell=el('td');
        if (v instanceof Node) cell.append(v); else cell.textContent=v ?? '—';
        tr.append(cell);
      }
      body.append(tr);
    }
    node.append(head,body);
    container.replaceChildren(node);
  }

  function time(t, precision=2) {
    if (!Number.isFinite(t)) return '—';
    return model?.timeLabel === 'Record number' ? '#'+count(t) : t.toFixed(precision)+' s';
  }

  function duration(t) {
    const minutes=Math.floor(t/60);
    return minutes ? `${minutes}m ${Math.floor(t%60)}s` : `${Math.max(0,t).toFixed(t < 10 ? 1 : 0)}s`;
  }

  function size(bytes) {
    if (bytes < 1024) return `${count(bytes)} B`;
    if (bytes < 1024**2) return `${(bytes/1024).toFixed(1)} KiB`;
    return `${(bytes/1024**2).toFixed(1)} MiB`;
  }

  function setStatus(message, progress=null, problem=false) {
    $('status').hidden=!message;
    $('status').classList.toggle('problem',problem);
    $('status-text').textContent=message;
    $('progress').hidden=progress === null;
    if (progress !== null) $('progress').value=progress;
  }

  function open(file) {
    if (!file) return;
    worker?.terminate();
    model=null;
    pending=wanted=lastResult=shortReport=null;
    healthConfig=healthResult=null;
    reportDraws=[];
    plots=[];
    $('workspace').hidden=true;
    $('welcome').hidden=false;
    setStatus(`Reading ${file.name} · ${size(file.size)}`,0);
    const url=URL.createObjectURL(new Blob([`(${logWorker.toString()})(self);`],{type:'text/javascript'}));
    const instance=new Worker(url);
    worker=instance;
    let revoked=false;
    function revoke() { if (!revoked) { URL.revokeObjectURL(url); revoked=true; } }
    const id=++messageId;
    instance.onmessage=({data:response}) => {
      revoke();
      if (instance !== worker) return;
      if (response.kind === 'progress') {
        if (!model && response.id === id) $('progress').value=response.ratio;
      } else if (response.kind === 'summary') {
        setStatus('');
        load(response.data);
      } else if (response.kind === 'series') {
        if (response.id !== pending?.id) return;
        const finished=pending;
        pending=null;
        if (finished.type==='health') {
          healthResult=FlightHealth.create(model,response.data,healthConfig);
          if (['report','health'].includes(tab)) requestSeries();
        } else if (wanted?.key === finished.key) {
          lastResult={key:finished.key,data:response.data};
          renderSeries(response.data);
        }
        dispatchSeries();
      } else if (response.kind === 'error') {
        if (response.id === pending?.id) {
          const {key,type}=pending;
          pending=null;
          if (type==='health') {
            healthResult=FlightHealth.create(model,[],healthConfig,response.message);
            if (['report','health'].includes(tab)) requestSeries();
          } else if (key === wanted?.key) {
            wanted=null;
            if (tab === 'report') renderReport([],response.message);
            else empty(tab === 'overview' ? $('overview-plots') : $('signal-plots'),response.message);
          }
          dispatchSeries();
        } else setStatus(response.message,null,true);
      }
    };
    instance.onerror = event => {
      revoke();
      if (instance === worker) setStatus(event.message || 'The browser could not start the log reader.',null,true);
    };
    instance.postMessage({id,kind:'open',file});
  }

  function load(data) {
    model=data;
    const exists=new Set(data.signals.map(signal => signal.id));
    const suggested=data.kind === 'PX4 ULog'
      ? ['vehicle_global_position[0].alt','sensor_gps[0].vel_m_s','battery_status[0].voltage_v','vehicle_local_position[0].z']
      : ['POS.RelHomeAlt','GPS[0].Spd','BAT[0].Volt','Derived.GPSPositionSeparation','OF.Qual'];
    const keySignals=suggested.filter(id=>exists.has(id)).slice(0,4);
    const alternatives=data.signals.filter(signal => !/^(time|timestamp|lat|lng)/i.test(signal.field));
    overview=(keySignals.length ? keySignals : alternatives.slice(0,4).map(signal => signal.id));
    selected=[...overview.slice(0,2)];
    activePreset='';
    range=[data.start,data.end];
    cursor=null;
    cursorPosition=null;
    $('cursor').textContent='';
    $('event-filter').value='';
    $('severity').value='All';
    $('param-filter').value='';
    $('changed').checked=false;
    $('signal-filter').value='';
    eventPage=paramPage=0;
    $('format').textContent=data.kind;
    $('file-name').textContent=data.name;
    $('file-meta').textContent=[size(data.bytes),`${count(data.count)} records`,data.firmware].filter(Boolean).join('  ·  ');
    $('event-badge').textContent=data.totals.Critical+data.totals.Error+data.totals.Warning || '';
    $('range-label').textContent=data.timeLabel === 'Record number' ? 'Record range' : 'Elapsed seconds';
    const notices=[];
    if (data.skipped) notices.push(`${count(data.skipped)} bytes outside readable DataFlash packets`);
    if (data.undecoded) notices.push(`${count(data.undecoded)} packets with unsupported layouts`);
    if (data.dropped) notices.push(`${count(data.dropped)} records dropped as reported by the flight controller`);
    if (data.malformed) notices.push(`${count(data.malformed)} malformed or irregular text records`);
    if (data.events.length < data.eventCount) notices.push(`Timeline shows ${count(data.events.length)} of ${count(data.eventCount)} events. Severity totals cover the full log.`);
    if (data.timestamped && data.timeLabel === 'Record number') notices.push('Some records lack a recognized timestamp. The horizontal axis uses record numbers.');
    $('notice').textContent=notices.join(' · ');
    $('notice').hidden=!notices.length;
    $('armed-select').replaceChildren(option('','Choose interval'));
    data.armedWindows.forEach(([a,b,open],i) => $('armed-select').append(option(i,`#${i+1} · ${time(a)}–${time(b)}${open ? ' (open)' : ''}`)));
    $('armed-select-label').hidden=!data.armedWindows.length;
    $('stream').replaceChildren(option('','All messages'),...data.streams.map(s =>
      option(s.name,s.count === null ? s.name : `${s.name} · ${count(s.count)}`)));
    visibleRoutes=new Set(data.routes.map(r => r.name));
    buildMapControls();
    $('welcome').hidden=true;
    $('workspace').hidden=false;
    updateInputs();
    switchTab('overview');
  }

  function updateInputs() {
    for (const [id,i] of [['from',0],['to',1]]) {
      const box=$(id);
      box.value=Number(range[i].toFixed(6));
      box.min=model.start;
      box.max=model.end;
      box.step=model.timeLabel === 'Record number' ? 1 : 'any';
    }
    $('armed-select').value='';
  }

  function setRange(next) {
    if (!model || next.some(v => !Number.isFinite(v))) return;
    const bounds=[model.start,model.end];
    const candidate=next.map(v=>Math.min(bounds[1],Math.max(bounds[0],model.timeLabel === 'Record number' ? Math.round(v) : v))).sort((a,b)=>a-b);
    if (candidate[0] === candidate[1] && bounds[0] !== bounds[1]) { updateInputs(); return; }
    range=candidate;
    eventPage=0;
    updateInputs();
    if (tab === 'overview') refreshOverview();
    else if (tab === 'events') renderTimeline();
    if (tab === 'overview' || tab === 'signals') requestSeries();
  }

  function switchTab(value) {
    tab=value;
    wanted=null;
    reportDraws=[];
    for (const control of document.querySelectorAll('#tabs [data-tab]')) {
      if (control.dataset.tab === tab) control.setAttribute('aria-current','page');
      else control.removeAttribute('aria-current');
    }
    for (const page of document.querySelectorAll('[data-page]')) page.hidden=page.dataset.page !== tab;
    document.querySelector('.rangebar').hidden=['report','health'].includes(tab);
    document.body.dataset.view=tab;
    plots=[];
    if (tab === 'overview') { refreshOverview(); requestSeries(); }
    else if (tab === 'events') { renderGroups(); renderTimeline(); }
    else if (tab === 'signals') { renderSignalCatalog(); requestSeries(); }
    else if (tab === 'report' || tab === 'health') requestSeries();
    else renderParameters();
  }

  function setCursor(t, point=null) {
    cursor=t;
    cursorPosition=point;
    if (cursorFrame) return;
    cursorFrame=requestAnimationFrame(() => {
      cursorFrame=0;
      $('cursor').textContent=Number.isFinite(cursor)
        ? `${time(cursor,3)}${cursorPosition ? ` · ${cursorPosition[1].toFixed(6)}°, ${cursorPosition[2].toFixed(6)}°${cursorPosition[3] === null ? '' : ` · alt ${n(cursorPosition[3],5)} (source datum)`}` : ''}`
        : '';
      for (const plot of plots) plot.cursor(cursor);
      if (tab === 'overview') map.cursor(cursor);
    });
  }

  function metric(label,value,foot,kind='',action) {
    const node=action ? button('',action,'metric '+kind) : el('div',null,'metric '+kind);
    node.append(el('span',label),el('strong',value),el('small',foot));
    return node;
  }

  function openEvents(severity='All', filter='') {
    $('severity').value=severity;
    $('event-filter').value=filter;
    eventPage=0;
    switchTab('events');
  }

  function refreshOverview() {
    const {totals, armedWindows} = model;
    const issues = totals.Critical+totals.Error;
    const armed = armedWindows.reduce((sum,[a,b])=>sum+b-a,0);
    $('metrics').replaceChildren(
      metric('Errors',count(issues),`${count(totals.Critical)} critical · full log`,'issue',() => openEvents('Errors')),
      metric('Warnings',count(totals.Warning),'Full log','warning',() => openEvents('Warning')),
      metric(model.timeLabel === 'Record number' ? 'Records' : 'Duration',
        model.timeLabel === 'Record number' ? count(model.count) : duration(model.end),
        model.bootStart === null ? 'Full log' : `First boot stamp ${model.bootStart.toFixed(3)} s`),
      metric('Armed time',armedWindows.length ? duration(armed) : '—',
        armedWindows.length ? `${armedWindows.length} interval${armedWindows.length===1 ? '' : 's'}` : 'No arm transition recorded')
    );
    const order = s => KINDS.indexOf(s);
    const items=[...model.groups].sort((a,b) => order(a.severity)-order(b.severity) || b.count-a.count).slice(0,6);
    const highlights=$('highlights');
    highlights.replaceChildren();
    for (const g of items) {
      const item=button('',() => {
        if (Number.isFinite(g.first) && (g.first<range[0] || g.first>range[1])) setRange([model.start,model.end]);
        openEvents(g.severity,g.filter || g.raw || g.message);
      },'incident');
      item.append(el('span',g.message,'incident-title'),severityPill(g.severity),
        el('small',`${count(g.count)} logged · ${g.source}${g.first === null ? '' : ` · first at ${time(g.first)}`}`));
      highlights.append(item);
    }
    if (!items.length) highlights.append(el('p','No fault or warning entries were identified in this file.','empty'));
    if (armedWindows.length) {
      const list=el('div',null,'armed-list');
      list.append(el('p','Zoom to armed interval'));
      armedWindows.slice(0,5).forEach(([a,b,incomplete],i) => {
        const item=button('',() => setRange([a,b]),'armed-item');
        item.append(el('span',`#${i+1}   ${time(a)} → ${time(b)}`),el('span',duration(b-a)+(incomplete?' · log ended':'')));
        list.append(item);
      });
      highlights.append(list);
    }
    renderMap();
  }

  function routeColor(index,name) {
    if (name === 'FC position estimate') return '#fff2f4';
    if (name === 'Receiver GPS 0') return '#ff5669';
    return ['#d5c5ce','#ff9aa6','#c7a5ae'][index%3];
  }

  function buildMapControls() {
    const controls=$('map-controls');
    controls.replaceChildren();
    const names=model.routes.map((route,i) => [route.name,routeColor(i,route.name)]);
    if (model.mission.length) names.push(['Mission waypoints','#e6b9c2']);
    for (const [name,color] of names) {
      const label=el('label'), check=el('input');
      check.type='checkbox';
      check.checked=visibleRoutes.has(name);
      check.style.accentColor=color;
      check.addEventListener('change',() => {
        if (check.checked) visibleRoutes.add(name); else visibleRoutes.delete(name);
        renderMap();
      });
      label.append(check,el('span',name));
      controls.append(label);
    }
    if (names.length) {
      const nav=el('div',null,'map-nav');
      const plus=button('+',()=>map.zoom(1.5)), minus=button('−',()=>map.zoom(1/1.5));
      plus.setAttribute('aria-label','Zoom route in'); minus.setAttribute('aria-label','Zoom route out');
      nav.append(plus,minus,button('Fit',map.fit));
      controls.append(nav);
    }
  }

  function renderMap() {
    pathView=model.routes.map((route,i) => ({
      ...route, visible:visibleRoutes.has(route.name), color:routeColor(i,route.name),
      points:route.points.filter(p => p[0] >= range[0] && p[0] <= range[1]).sort((a,b)=>a[0]-b[0])
    }));
    if (model.mission.length) pathView.push({
      name:'Mission waypoints',visible:visibleRoutes.has('Mission waypoints'),color:'#e6b9c2',mission:true,
      points:model.mission.map(p => [null,p.lat,p.lon,p.alt,0,p.seq])
    });
    map.update({routes:pathView,recordAxis:model.timeLabel === 'Record number'});
    map.cursor(cursor);
    const first=pathView.find(r=>r.visible && r.points.length)?.points[0];
    const full=range[0] === model.start && range[1] === model.end;
    const summary=pathView.filter(r=>r.visible && r.points.length && !r.mission).map(route => {
      const measure=full ? `${n(route.distance,5)} m` : `${count(route.points.length)} displayed points`;
      return `${route.name} · ${measure}`;
    }).join('  /  ');
    $('route-stats').textContent=summary || (first ? 'Recorded mission items' : 'No coordinates in this view');
    $('route-export').disabled=!first;
    $('open-map').hidden=!first;
    if (first) {
      const [,lat,lon]=first;
      $('open-map').href=`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`;
    }
  }

  function renderGroups() {
    const rows=model.groups.slice(0,500).map(g => {
      const detail=el('div');
      detail.append(button(g.message,() => {
        $('severity').value=g.severity;
        $('event-filter').value=g.filter || g.raw || g.message;
        eventPage=0;
        if (g.first !== null && (g.first < range[0] || g.first > range[1])) setRange([model.start,model.end]);
        renderTimeline();
      },'text-link'));
      if (g.raw) detail.append(el('small',g.raw));
      return [severityPill(g.severity),detail,g.source,count(g.count),time(g.first),time(g.last)];
    });
    table($('groups'),['Severity','Issue · full log','Record','Count','First','Last'],rows,'No grouped faults, warnings, or recovery entries.');
    if (model.groups.length>500) $('groups').append(el('p','Showing the first 500 groups by count. The report includes more groups.','quiet'));
  }

  function timelineRows() {
    const query=$('event-filter').value.trim().toLowerCase();
    const severity=$('severity').value;
    return model.events.filter(e => (severity === 'All' || severity === e.severity
        || (severity === 'Errors' && ['Critical','Error'].includes(e.severity)))
      && (e.t === null || (e.t >= range[0] && e.t <= range[1]))
      && (!query || `${e.source} ${e.message} ${e.raw}`.toLowerCase().includes(query)));
  }

  function paginate(container,length,index,onPage,pageSize=65) {
    container.replaceChildren();
    if (!length) return;
    const previous=button('Previous',()=>onPage(index-1));
    const next=button('Next',()=>onPage(index+1));
    previous.disabled=index===0;
    next.disabled=(index+1)*pageSize>=length;
    container.append(previous,el('span',`${count(index*pageSize+1)}–${count(Math.min((index+1)*pageSize,length))} of ${count(length)}`),next);
  }

  function renderTimeline() {
    const list=timelineRows();
    eventPage=Math.min(eventPage,Math.max(0,Math.ceil(list.length/65)-1));
    const rows=list.slice(eventPage*65,(eventPage+1)*65).map(e => {
      const detail=el('div',e.message);
      if (e.raw) detail.append(el('small',e.raw));
      return [e.t === null ? '—' : button(time(e.t,3),() => {
        setCursor(e.t);
        switchTab('overview');
      },'text-link'),severityPill(e.severity),e.source,detail];
    });
    table($('event-list'),['Time','Severity','Record','Details'],rows,'No events match the current filters and time range.');
    paginate($('event-pagination'),list.length,eventPage,i=>{eventPage=i;renderTimeline();});
    $('export-events').disabled=!list.length;
  }

  function renderSignalCatalog() {
    const query=$('signal-filter').value.trim().toLowerCase();
    const stream=$('stream').value;
    const all=model.signals.filter(signal => (!stream || stream === signal.stream)
      && (!query || [signal.id,signal.unit,Guidance.field(signal.id)?.[0]].join(' ').toLowerCase().includes(query)));
    const list=$('signal-list');
    const presets=$('presets');
    presets.replaceChildren();
    for (const [label,ids] of INTEREST) {
      const present=ids.filter(id => model.signals.some(s => s.id === id)).slice(0,4);
      if (!present.length) continue;
      const shortcut=button(label,() => {
        activePreset=label;
        selected=present;
        renderSignalCatalog();
        requestSeries();
      },'chip');
      shortcut.setAttribute('aria-pressed',String(activePreset===label));
      presets.append(shortcut);
    }
    $('shortcuts').hidden=!presets.childElementCount;
    $('preset-help').textContent=Guidance.presets[activePreset] || '';
    $('preset-help').hidden=!activePreset;
    const frag=document.createDocumentFragment();
    for (const signal of all.slice(0,240)) {
      const row=el('label',null,'signal-row'), check=el('input');
      check.type='checkbox';
      check.checked=selected.includes(signal.id);
      check.disabled=!check.checked && selected.length >= 4;
      check.addEventListener('change',() => {
        activePreset='';
        if (check.checked) selected.push(signal.id);
        else selected=selected.filter(id=>id!==signal.id);
        renderSignalCatalog();
        requestSeries();
      });
      row.append(check,el('code',signal.id),el('small',signal.unit));
      frag.append(row);
    }
    list.replaceChildren(frag);
    if (!all.length) empty(list,'No fields match the current filters.');
    else if (all.length>240) list.append(el('p',`Showing 240 of ${count(all.length)} fields. Search or choose a message to narrow the list.`,'empty'));
    $('chosen').replaceChildren(...selected.map(id => {
      const control=button(id+' ×',() => {
        activePreset='';
        selected=selected.filter(item=>item!==id);
        renderSignalCatalog();
        requestSeries();
      },'chip');
      control.setAttribute('aria-label',`Remove ${id} from the plots`);
      return control;
    }));
  }

  function requestSeries() {
    if (['health','report'].includes(tab) && !healthResult) {
      healthConfig ||= FlightHealth.plan(model);
      if (healthConfig.signals.length) {
        const box=tab==='health' ? $('health-content') : $('report-content');
        empty(box,'Checking battery, sensors, and logged faults…');
        $('health-pdf').disabled=true;
        $('report-text').disabled=true;
        $('report-pdf').disabled=true;
        wanted={key:'health',type:'health',signals:healthConfig.signals,range:healthConfig.range,options:healthConfig.options};
        dispatchSeries();
        return;
      }
      healthResult=FlightHealth.create(model,[],healthConfig);
    }
    if (tab==='health') {
      wanted=null;
      renderHealth();
      return;
    }
    if (tab==='report') {
      const signals=LogReport.signals(model), full=[model.start,model.end];
      const key=JSON.stringify(['report',signals.map(s=>s.id),full]);
      if (!signals.length) { wanted=null; renderReport([]); return; }
      wanted={key,signals,range:full};
      if (lastResult?.key===key) { renderReport(lastResult.data); return; }
      for (const id of ['report-text','report-pdf']) $(id).disabled=true;
      empty($('report-content'),'Preparing full-log statistics…');
      dispatchSeries();
      return;
    }
    const idList=tab === 'overview' ? overview : selected;
    const signals=idList.map(id=>model.signals.find(s=>s.id===id)).filter(Boolean);
    const key=JSON.stringify([signals.map(s=>s.id),range]);
    wanted=signals.length ? { key,signals,range:[...range] } : null;
    const box=tab === 'overview' ? $('overview-plots') : $('signal-plots');
    if (!wanted) {
      empty(box,'No numeric samples selected.');
      $('signal-stats').replaceChildren();
      $('export-plots').disabled=true;
      return;
    }
    if (lastResult?.key === key) {
      renderSeries(lastResult.data);
      return;
    }
    plots=[];
    empty(box,'Reading samples in this time range…');
    if (tab === 'signals') {
      $('signal-stats').replaceChildren();
      $('export-plots').disabled=true;
    }
    dispatchSeries();
  }

  function dispatchSeries() {
    if (!worker || pending || !wanted || wanted.key === lastResult?.key) return;
    pending={...wanted,id:++messageId};
    worker.postMessage({...pending,kind:'series'});
  }

  function renderSeries(data) {
    if (tab==='report') { renderReport(data); return; }
    if (!['overview','signals'].includes(tab)) return;
    const box=tab==='overview' ? $('overview-plots') : $('signal-plots');
    box.replaceChildren();
    plots=[];
    for (const [index,series] of data.entries()) {
      const block=el('div',null,'plot-block');
      const canvas=el('canvas');
      canvas.tabIndex=0;
      const identity=series.signal.id;
      const info=Guidance.field(identity);
      const title=info?.[0] || LABEL[identity] || identity;
      block.append(el('h3',`${title}${series.signal.unit ? ' ('+series.signal.unit+')' : ''}`),canvas);
      if (tab==='signals' && info) {
        const note=el('p',null,'plot-note');
        note.append(el('code',identity),document.createTextNode(' · '+info[1]));
        block.append(note);
      }
      canvas.setAttribute('aria-label',`${title} over ${model.timeLabel.toLowerCase()}. Use left and right arrows for the cursor.`);
      box.append(block);
      const plot=Plot.chart(canvas,series,{
        color:Plot.COLORS[index % Plot.COLORS.length], armed:model.armedWindows, range:[...range], cursor,
        onRange:setRange, onCursor:setCursor, recordAxis:model.timeLabel === 'Record number'
      });
      plots.push(plot);
      plot.draw();
    }
    if (tab === 'signals') {
      table($('signal-stats'),['Field','Valid','Missing','Min','Max','Mean','Std. dev.'],data.map(s=>[
        s.signal.id,count(s.count),count(s.missing),n(s.min,6),n(s.max,6),n(s.mean,6),n(s.sd,6)
      ]),'No statistics are available.');
      $('export-plots').disabled=!data.some(series=>series.points.length);
      const docs=Guidance.fieldDocs(model.kind);
      if (docs) {
        const help=el('p',null,'quiet inset');
        help.append(externalLink('ArduPilot onboard log field reference ↗',docs));
        $('signal-stats').append(help);
      }
    }
  }

  function filteredParameters() {
    const query=$('param-filter').value.trim().toLowerCase();
    return model.parameters.filter(param => (!query || param.name.toLowerCase().includes(query))
      && (!$('changed').checked || param.changes > 0));
  }

  function renderParameters() {
    const params=filteredParameters();
    $('parameter-help').hidden=model.kind!=='ArduPilot DataFlash' || !model.parameters.length;
    paramPage=Math.min(paramPage,Math.max(0,Math.ceil(params.length/65)-1));
    const rows=params.slice(paramPage*65,(paramPage+1)*65).map(p => {
      let changes=String(p.changes);
      if (p.changes) {
        changes=el('details');
        changes.append(el('summary',`${p.changes} · show history`));
        for (const [t,v] of p.history) changes.append(el('small',`${time(t,3)}  →  ${n(v,8)}`));
        if (p.history.length < p.changes+1) changes.append(el('small','First 100 values shown.'));
      }
      const info=Guidance.parameter(model,p);
      const name=el('div');
      name.append(el('code',p.name));
      if (info) {
        const details=el('details',null,'parameter-details');
        details.name='parameter-guide';
        details.append(el('summary','Meaning & docs'));
        if (info.meaning) details.append(el('p',info.meaning));
        if (info.value) details.append(el('p',`Last logged value ${n(p.value,8)} · ${info.value}`,'parameter-value'));
        details.append(externalLink(info.label+' ↗',info.href));
        name.append(details);
      }
      return [name,n(p.first,8),n(p.value,8),n(p.defaultValue,8),changes];
    });
    table($('param-list'),['Parameter','First logged','Last logged','Logged default','Changes'],rows,
      model.parameters.length ? 'No parameters match the filters.' : 'No parameter records in this file.');
    paginate($('param-pagination'),params.length,paramPage,i=>{paramPage=i;renderParameters();});
    $('export-parameters').disabled=!params.length;
  }

  function download(contents, extension, type) {
    const url=URL.createObjectURL(new Blob([contents],{type}));
    const anchor=el('a');
    anchor.href=url;
    anchor.download=model.name.replace(/\.[^.]*$/,'')+extension;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }

  function exportCsv(rows,extension) {
    const escape = value => {
      if (value === null || value === undefined) return '';
      if (typeof value === 'number') return value.toString();
      let text=String(value);
      if (/^[\s\uFEFF]*[=+@-]|^[\t\r]/.test(text)) text="'"+text;
      return '"'+text.replaceAll('"','""')+'"';
    };
    download(rows.map(row=>row.map(escape).join(',')).join('\r\n')+'\r\n',extension,'text/csv;charset=utf-8');
  }

  function report() {
    const {signals,routes, ...summary}=model;
    const health=healthResult ? {scope:healthResult.scope,groups:healthResult.groups} : undefined;
    const out={ ...summary, numericFields:signals.length, viewRange:range,health,
      routes:routes.map(({name,count,distance}) => ({name,count,distanceMeters:distance})) };
    download(JSON.stringify(out,null,2),'-report.json','application/json');
  }

  function renderReport(series, error) {
    shortReport=LogReport.create(model,series);
    if (healthResult?.summary.length) {
      const telemetry=shortReport.sections.find(section=>section.title==='Telemetry');
      if (telemetry) {
        telemetry.title='Flight health & telemetry';
        const hasPower=healthResult.charts.some(chart=>chart.signal.unit==='V');
        if (hasPower) telemetry.items=telemetry.items.filter(item=>!item.startsWith('Battery voltage ·'));
        telemetry.items.unshift(...healthResult.summary);
      } else {
        shortReport.sections.push({title:'Flight health',items:healthResult.summary});
      }
    }
    reportDraws=[];
    if (error) {
      let evidence=shortReport.sections.find(section=>section.title==='Evidence limits');
      if (!evidence) {
        evidence={title:'Evidence limits',items:[]};
        shortReport.sections.push(evidence);
      }
      evidence.items.push('Telemetry scan unavailable. '+error);
    }
    const panel=$('report-content');
    panel.replaceChildren(el('p','Flight Analyser · Flight and log report','print-title'),
      el('h3',shortReport.title),el('p',shortReport.lead,'report-lead'));
    const charts=el('div',null,'report-figures');
    if (shortReport.timeline.armed.length || shortReport.timeline.modes.length ||
        shortReport.timeline.faults.some(f=>Number.isFinite(f.t))) {
      const figure=el('figure'), canvas=el('canvas');
      figure.append(el('figcaption','Flight and fault timeline'),canvas,
        el('p','Shaded band · armed   |   Upper tick · mode   |   Lower tick · EKF source   |   Pale dot · warning   |   Red dot · error or critical'));
      canvas.setAttribute('aria-label','Timeline of armed intervals, mode changes and faults');
      charts.append(figure);
      drawReportChart(print=>LogReport.drawTimeline(canvas,shortReport.timeline,print));
    }
    if (shortReport.chart) {
      const figure=el('figure'), canvas=el('canvas'), signal=shortReport.chart.signal;
      const label=(LABEL[signal.id] || signal.id)+(signal.unit?' ('+signal.unit+')':'');
      figure.append(el('figcaption',label),canvas);
      canvas.setAttribute('aria-label',label+' across the full recording');
      charts.append(figure);
      drawReportChart(print=>LogReport.drawChart(canvas,shortReport.timeline,shortReport.chart,print));
    }
    if (charts.childElementCount) panel.append(charts);
    const body=el('div',null,'report-body');
    for (const {title,items} of shortReport.sections) {
      const section=el('section'), list=el('ul');
      list.append(...items.map(text=>el('li',text)));
      section.append(el('h4',title),list);
      body.append(section);
    }
    panel.append(body);
    for (const id of ['report-text','report-pdf']) $(id).disabled=false;
  }

  function drawReportChart(draw) {
    reportDraws.push(draw);
    draw(false);
  }

  function renderHealth() {
    reportDraws=[];
    const {scope,groups,charts,statuses}=healthResult;
    const panel=$('health-content');
    $('health-scope').textContent=scope;
    const lead=el('div',null,'health-lead');
    lead.append(el('h3',model.name),el('p',scope+'. Findings are based on recorded telemetry and log messages.','quiet'));
    panel.replaceChildren(el('p','Flight Analyser · Health report','print-title'),lead);
    if (charts.length) {
      const figures=el('div',null,'report-figures health-figures');
      const armed=model.armedWindows;
      const axis={start:armed[0]?.[0] ?? model.start,end:armed.at(-1)?.[1] ?? model.end,armed,axis:model.timeLabel};
      for (const series of charts) {
        const unit=series.signal.unit;
        const label=unit==='V'?'Battery voltage (V)':'Battery current (A)';
        const figure=el('figure'), canvas=el('canvas');
        canvas.setAttribute('aria-label',label+' for the assessed intervals');
        figure.append(el('figcaption',label),canvas);
        figures.append(figure);
        drawReportChart(print=>LogReport.drawChart(canvas,axis,series,print));
      }
      panel.append(figures);
    }
    const grid=el('div',null,'health-grid');
    for (const {title,status,items,fields,doc} of groups) {
      const card=el('section',null,'health-card');
      const head=el('div',null,'health-card-head');
      head.append(el('h4',title),el('span',statuses[status],'pill health-'+status));
      const list=el('ul');
      list.append(...items.map(item=>el('li',item)));
      card.append(head,list);
      const actions=el('div',null,'health-actions');
      if (fields.length) actions.append(button('View signals',() => {
        selected=fields.slice(0,4);
        activePreset='';
        switchTab('signals');
      },'text-link'));
      if (doc) actions.append(externalLink('ArduPilot guide ↗',doc));
      if (actions.childElementCount) card.append(actions);
      grid.append(card);
    }
    panel.append(grid);
    $('health-pdf').disabled=false;
  }

  function geojson() {
    const features=[];
    for (const route of pathView.filter(r=>r.visible)) {
      const chunks=new Map();
      for (const point of route.points) {
        if (!chunks.has(point[4])) chunks.set(point[4],[]);
        chunks.get(point[4]).push(point);
      }
      if (route.mission) {
        for (const p of route.points) features.push({
          type:'Feature',properties:{ source:route.name, sequence:p[5], ...model.mission.find(item=>item.seq===p[5]) },
          geometry:{type:'Point',coordinates:[p[2],p[1]]}
        });
      } else {
        for (const points of chunks.values()) {
          const coords=points.map(p=>[p[2],p[1]]);
          features.push({ type:'Feature',
            properties:{ source:route.name,axis:model.timeLabel,sampleTimes:points.map(p=>p[0]),sourceAltitudes:points.map(p=>p[3]) },
            geometry:coords.length===1 ? {type:'Point',coordinates:coords[0]} : {type:'LineString',coordinates:coords} });
        }
      }
    }
    download(JSON.stringify({type:'FeatureCollection',features}),'-routes.geojson','application/geo+json');
  }

  $('open').onclick=$('drop').onclick=()=>$('file').click();
  $('file').onchange=event=>{open(event.target.files[0]);event.target.value='';};
  document.addEventListener('dragover',event=>{
    if (![...event.dataTransfer.types].includes('Files')) return;
    event.preventDefault();
    document.body.classList.add('dragging');
  });
  document.addEventListener('dragleave',event=>{if (!event.relatedTarget) document.body.classList.remove('dragging');});
  document.addEventListener('drop',event=>{
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    document.body.classList.remove('dragging');
    open(event.dataTransfer.files[0]);
  });
  $('tabs').addEventListener('click',event=>{const btn=event.target.closest('[data-tab]');if (btn) switchTab(btn.dataset.tab);});
  $('full').onclick=()=>setRange([model.start,model.end]);
  $('apply').onclick=()=>setRange([$('from').valueAsNumber,$('to').valueAsNumber]);
  for (const id of ['from','to']) $(id).onkeydown=e=>{if(e.key==='Enter') $('apply').click();};
  $('armed-select').onchange=e=>{if(e.target.value!=='') setRange(model.armedWindows[Number(e.target.value)].slice(0,2));};
  $('all-events').onclick=()=>openEvents();
  $('explore').onclick=()=>switchTab('signals');
  $('event-filter').oninput=$('severity').onchange=()=>{eventPage=0;renderTimeline();};
  $('param-filter').oninput=$('changed').onchange=()=>{paramPage=0;renderParameters();};
  $('signal-filter').oninput=$('stream').onchange=renderSignalCatalog;
  $('route-export').onclick=geojson;
  $('report').onclick=()=>switchTab('report');
  $('report-json').onclick=report;
  $('report-text').onclick=()=>download(LogReport.markdown(shortReport),'-flight-report.md','text/markdown;charset=utf-8');
  $('report-pdf').onclick=()=>window.print();
  $('health-pdf').onclick=()=>window.print();
  window.addEventListener('beforeprint',()=>reportDraws.forEach(draw=>draw(true)));
  window.addEventListener('afterprint',()=>reportDraws.forEach(draw=>draw(false)));
  $('export-events').onclick=()=>exportCsv([
    [model.timeLabel,'Severity','Record','Message','Raw'],...timelineRows().map(e=>[e.t,e.severity,e.source,e.message,e.raw])
  ],'-events.csv');
  $('export-parameters').onclick=()=>exportCsv([
    ['Parameter','First','Last','Default','Changes'],...filteredParameters().map(p=>[p.name,p.first,p.value,p.defaultValue,p.changes])
  ],'-parameters.csv');
  $('export-plots').onclick=()=>{
    if (!lastResult || lastResult.key!==wanted?.key) return;
    exportCsv([[model.timeLabel,'Field','Unit','Value'],...lastResult.data.flatMap(s=>s.points.map(p=>[p[0],s.signal.id,s.signal.unit,p[1]]))],'-plotted.csv');
  };
  new ResizeObserver(()=>{
    if (!model) return;
    if (tab==='overview') map.fit();
    for (const plot of plots) plot.draw();
  }).observe(document.querySelector('main'));
})();
