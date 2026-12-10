const FlightHealth = (() => {
  const DOCS = {
    battery:'https://ardupilot.org/copter/docs/failsafe-battery.html',
    vibration:'https://ardupilot.org/copter/docs/common-measuring-vibration.html'
  };
  const AP = 'ArduPilot DataFlash', PX4 = 'PX4 ULog';
  const numeric = (v,d=2) => Number.isFinite(v) ? Number(v.toFixed(d)).toString() : '—';
  const groupedCount = new Intl.NumberFormat('en-US');
  const count = x => groupedCount.format(x);
  const pct = (x,n) => (100*x/n).toFixed(1)+'%';
  const issue = e => ['Critical','Error','Warning'].includes(e.severity);
  const STATUS = { fault:'Fault logged', review:'Review', data:'Recorded', missing:'No data' };

  function plan(model) {
    const ap=model.kind===AP, px4=model.kind===PX4, known=ap || px4;
    const byId=new Map(model.signals.map(s=>[s.id,s]));
    const parameters=new Map(model.parameters.map(p=>[p.name,p]));
    const saved=name=> {
      const p=parameters.get(name);
      return p?.changes===0 ? p.value : undefined;
    };
    const range=[model.start,model.end], armed=Boolean(model.armedWindows.length);
    const windows=armed ? model.armedWindows : [range];
    const signals=[], checks=Object.create(null);
    function add(ids,rules) {
      const id=ids.find(name=>byId.has(name));
      if (!id) return undefined;
      if (!signals.some(s=>s.id===id)) signals.push(byId.get(id));
      if (rules) checks[id]={...checks[id],...rules};
      return id;
    }
    const tests=(...rules)=>({tests:rules});
    const packs=[];
    const packPattern=ap ? /^BAT\[(\d+)\]\.(?:Volt|Curr)$/ : /^battery_status\[(\d+)\]\.(?:voltage_v|current_a)$/;
    const instances=[...new Set(model.signals.map(s=>s.id.match(packPattern)?.[1]).filter(n=>n!==undefined))].map(Number).sort((a,b)=>a-b);
    if (known) for (const i of instances) {
      const prefix=ap ? `BAT[${i}].` : `battery_status[${i}].`;
      const pfx=i ? `BATT${i+1}_` : 'BATT_';
      const voltage=add([prefix+(ap?'Volt':'voltage_v')],{positive:true});
      const current=add([prefix+(ap?'Curr':'current_a')],px4?{exclude:-1}:undefined);
      const pack={ i,voltage,current };
      if (ap) {
        const source=saved(pfx+'FS_VOLTSRC');
        pack.thresholds=['LOW','CRT'].map(key=>{
          const name=pfx+key+'_VOLT';
          return { key,name,value:saved(name),changed:Boolean(parameters.get(name)?.changes) };
        });
        if (source===0) pack.thresholdSignal=voltage;
        if (source===1) pack.thresholdSignal=add([prefix+'VoltR'],{positive:true});
        if (pack.thresholdSignal) checks[pack.thresholdSignal]={...checks[pack.thresholdSignal],
          tests:pack.thresholds.filter(t=>t.value>0).map(t=>[t.key,'lt',t.value])};
        pack.state=add([prefix+'H'],tests(['unhealthy','eq',0]));
      } else {
        pack.state=add([prefix+'warning'],tests(['warning','gt',0]));
        pack.connected=add([prefix+'connected'],tests(['disconnected','eq',0]));
      }
      packs.push(pack);
    }
    const vib=ap ? ['X','Y','Z'].map(axis=>add([`VIBE[0].Vibe${axis}`,`VIBE.Vibe${axis}`],
      tests(['guide','gt',30],['high','gt',60]))) : [];
    const clip=ap ? [add(['VIBE[0].Clip','VIBE.Clip0'],{counter:true}),
      add(['VIBE[1].Clip','VIBE.Clip1'],{counter:true}),add(['VIBE[2].Clip','VIBE.Clip2'],{counter:true})].filter(Boolean)
      : px4 ? [0,1,2].map(i=>add([`vehicle_imu_status[0].accel_clipping[${i}]`],{counter:true})).filter(Boolean) : [];
    return {
      signals,range,options:{windows,checks},armed,ap,px4,packs,vib,clip,
      fix:known ? add(ap?['GPS[0].Status','GPS.Status']:['sensor_gps[0].fix_type','vehicle_gps_position[0].fix_type'],
        tests(['weak','lt',3])) : undefined,
      sat:known ? add(ap?['GPS[0].NSats','GPS.NSats']:['sensor_gps[0].satellites_used','vehicle_gps_position[0].satellites_used']) : undefined,
      separation:ap ? add(['Derived.GPSPositionSeparation']) : undefined,
      flow:ap ? add(['OF.Qual'],tests(['zero','eq',0])) : undefined,
      flowEnabled:saved('FLOW_TYPE'),
      rangefinder:ap ? add(['RFND[0].Stat','RFND.Stat'],tests(['unusable','ne',4],['noData','eq',1])) : undefined,
      rail:ap ? add(['POWR.Vcc'],{positive:true}) : undefined,
      pxVibration:px4 ? add(['vehicle_imu_status[0].accel_vibration_metric']) : undefined
    };
  }

  function create(model,result,config,scanError) {
    const byId=new Map(result.map(s=>[s.signal.id,s]));
    const data=id=>byId.get(id)?.count ? byId.get(id) : null;
    const hit=(s,key)=>s?.health.hits[key];
    const t=x=>!Number.isFinite(x)?'':model.timeLabel==='Elapsed time (s)'?`${numeric(x,2)} s`:`record ${x}`;
    const eventTime=x=>t(x) ? ` at ${t(x)}` : '';
    const inScope=e=>!config.armed || (Number.isFinite(e.t) &&
      config.options.windows.some(([a,b])=>e.t>=a && e.t<=b));
    const scoped=model.events.filter(e=>issue(e) && inScope(e));
    const checked=new Set();
    const groups=[];
    function card(title,fields=[],doc) {
      const entry={ title,status:'missing',items:[],fields:fields.filter(Boolean),doc };
      groups.push(entry);
      return entry;
    }
    function mark(entry,status) {
      if (['missing','data','review','fault'].indexOf(status)>['missing','data','review','fault'].indexOf(entry.status)) entry.status=status;
    }
    function add(entry,text,status='data') {
      entry.items.push(text);
      mark(entry,status);
    }
    function addHits(entry,s,key,label,detail='') {
      const h=hit(s,key);
      if (h?.count) add(entry,`${label} in ${count(h.count)} of ${count(s.count)} samples (${pct(h.count,s.count)}), first${eventTime(h.first)}.${detail ? ' '+detail : ''}`,'review');
    }
    function peak(entry,s,label,unit,stat='max') {
      if (s) add(entry,`${label} ${numeric(s[stat])} ${unit}${eventTime(s.health[stat+'Time'])}.`);
    }
    function logEvents(entry,pattern) {
      const events=scoped.filter(e=>!checked.has(e) && pattern.test(e.message));
      const byMessage=new Map();
      for (const event of events) {
        checked.add(event);
        if (!byMessage.has(event.message)) byMessage.set(event.message,{event,count:0});
        byMessage.get(event.message).count++;
      }
      for (const {event,count:n} of [...byMessage.values()].sort((a,b)=>Number(b.event.severity!=='Warning')-Number(a.event.severity!=='Warning')).slice(0,4)) {
        add(entry,`Logged ${event.severity.toLowerCase()} · ${event.message} (${count(n)} entr${n===1?'y':'ies'}${eventTime(event.t)}).`,
          event.severity==='Warning'?'review':'fault');
      }
      if (byMessage.size>4) add(entry,`${byMessage.size-4} more message groups are available in Events.`);
    }

    const battery=[];
    for (const pack of config.packs.length ? config.packs : [{}]) {
      const entry=card(pack.i===undefined?'Battery & power':`Battery & power · monitor ${pack.i}`,
        [pack.voltage,pack.current,config.rail],config.ap?DOCS.battery:undefined);
      const v=data(pack.voltage), a=data(pack.current);
      battery.push({voltage:v,current:a});
      if (v) add(entry,`Pack voltage ${numeric(v.min)}–${numeric(v.max)} V, minimum${eventTime(v.health.minTime)}.`);
      else add(entry,'No usable battery voltage samples in this scope.','missing');
      if (a) add(entry,`Current peaked at ${numeric(a.max)} A${eventTime(a.health.maxTime)}, mean ${numeric(a.mean)} A.`);
      else add(entry,'No usable battery current samples in this scope.','missing');
      if (byId.get(pack.voltage)?.missing) {
        add(entry,`${count(byId.get(pack.voltage).missing)} battery voltage samples were non-finite or non-positive.`,'review');
      }
      if (v?.health.maxGap>1) add(entry,`Largest gap between logged voltage samples within one interval was ${numeric(v.health.maxGap)} s.`);
      const ref=data(pack.thresholdSignal);
      if (pack.thresholds?.some(threshold=>threshold.changed)) {
        add(entry,'A configured voltage threshold changed in the log. Review its parameter history before comparing flight samples.','review');
      }
      const thresholds=pack.thresholds?.filter(threshold=>threshold.value>0) || [];
      for (const {key,name,value} of thresholds) {
        if (ref) {
          const source=pack.thresholdSignal===pack.voltage?'measured':'estimated resting';
          const dips=hit(ref,key);
          add(entry,`${name} was ${numeric(value)} V. ${count(dips?.count || 0)} of ${count(ref.count)} ${source} voltage samples were below it${dips?`, first${eventTime(dips.first)}`:''}.`,
            dips?'review':'data');
        } else add(entry,`${name} was ${numeric(value)} V. A stable, usable voltage source was unavailable for comparison.`,'review');
      }
      if (thresholds.some(({key})=>hit(ref,key))) add(entry,'Check the voltage and current traces near the dips. A failsafe also depends on firmware timing, capacity, and action settings.');
      addHits(entry,data(pack.state),'unhealthy','Battery monitor reported unhealthy');
      addHits(entry,data(pack.state),'warning','PX4 battery warning active');
      addHits(entry,data(pack.connected),'disconnected','Battery monitor reported disconnected');
      if (battery.length===1) {
        peak(entry,data(config.rail),'Lowest autopilot supply voltage','V','min');
        logEvents(entry,/battery|brownout|power (?:supply|fail|fault)|voltage/i);
      }
    }

    const navigation=card('GPS & estimator',[config.fix,config.sat,config.separation]);
    const fix=data(config.fix);
    if (fix) {
      const weak=hit(fix,'weak');
      if (weak) addHits(navigation,fix,'weak','GPS was below a 3D fix','Check whether the active navigation mode expected GPS.');
      else add(navigation,`All ${count(fix.count)} recorded fix-status samples were 3D or better.`);
    } else add(navigation,'No GPS fix-status samples in this scope.','missing');
    peak(navigation,data(config.sat),'Lowest satellite count','satellites','min');
    const separation=data(config.separation);
    if (separation) add(navigation,`Peak GPS-to-estimate separation ${numeric(separation.max)} m${eventTime(separation.health.maxTime)}. This measures disagreement between the recorded positions.`);
    logEvents(navigation,/GPS|GNSS|EKF|estimator|position estimate|navigation/i);

    const sensors=card('Rangefinder & optical flow',[config.rangefinder,config.flow]);
    if (config.ap) {
      const rangefinder=data(config.rangefinder), flow=data(config.flow);
      if (rangefinder) {
        const unusable=hit(rangefinder,'unusable');
        if (unusable) addHits(sensors,rangefinder,'unusable','Rangefinder reported a status other than good','Aimed direction and sensor range can affect returns.');
        else add(sensors,`All ${count(rangefinder.count)} recorded rangefinder statuses were good.`);
        addHits(sensors,rangefinder,'noData','Rangefinder explicitly reported no data');
      } else add(sensors,'No rangefinder status samples in this scope.','missing');
      if (flow) {
        add(sensors,`Optical flow quality ${numeric(flow.min,0)}–${numeric(flow.max,0)} on the sensor’s 0–255 scale.`);
        addHits(sensors,flow,'zero','Optical flow quality was zero','Check lighting, ground texture, and whether the mission was using optical flow at that time.');
      } else if (config.flowEnabled===0) add(sensors,'The recorded FLOW_TYPE setting disabled the optical flow backend.');
      else add(sensors,'No optical flow quality samples in this scope.','missing');
    } else add(sensors,'No supported rangefinder or flow quality assessment for this format.','missing');
    logEvents(sensors,/rangefind|range finder|optical flow|precision land|landing target|baro(?:meter)?|compass|sensor failsafe/i);

    const vibration=card('IMU & vibration',[...config.vib,...config.clip,config.pxVibration],config.ap?DOCS.vibration:undefined);
    for (const [axis,id] of config.vib.entries()) {
      const s=data(id);
      if (!s) continue;
      peak(vibration,s,`Peak vibration ${'XYZ'[axis]}`,'m/s²');
      addHits(vibration,s,'guide',`Vibration ${'XYZ'[axis]} exceeded the ArduPilot 30 m/s² guide`);
      addHits(vibration,s,'high',`Vibration ${'XYZ'[axis]} exceeded 60 m/s²`);
    }
    peak(vibration,data(config.pxVibration),'Peak PX4 accelerometer vibration metric','m/s²');
    const counters=config.clip.map(data).filter(Boolean);
    if (counters.length) {
      const increases=counters.reduce((sum,s)=>sum+s.health.increases,0);
      add(vibration,`${count(increases)} accelerometer clipping counts added between consecutive samples in the same interval.`,
        increases?'review':'data');
      if (increases) add(vibration,'Clipping means the accelerometer reached its measurement limit. Compare the timing with vibration and landing events.');
    }
    if (!vibration.items.length) add(vibration,'No supported vibration or clipping samples in this scope.','missing');
    logEvents(vibration,/vibration|inertial|\bIMU\b|accelerometer|gyro/i);

    const recording=card('Control links & recording');
    logEvents(recording,/radio|\bRC\b|GCS|telemetry|link loss|connection lost|dropout|logger/i);
    const others=scoped.filter(e=>!checked.has(e));
    if (others.length) {
      const entry=card('Other recorded issues');
      for (const event of others.slice(0,4)) add(entry,`Logged ${event.severity.toLowerCase()} · ${event.message}${eventTime(event.t)}.`,
        event.severity==='Warning'?'review':'fault');
      if (others.length>4) add(entry,`${others.length-4} more unlisted entries are available in Events.`);
    }
    if (model.dropped) add(recording,`The flight controller reported ${count(model.dropped)} dropped log records over the full recording.`,'review');
    if (model.skipped || model.undecoded || model.malformed) {
      add(recording,`Full-log read limits · ${count(model.skipped || 0)} unreadable bytes, ${count(model.undecoded || 0)} unsupported packets, ${count(model.malformed || 0)} irregular text records.`);
    }
    if (model.events.length<model.eventCount) add(recording,'Timeline details were capped. Some logged faults may be missing from this view.','review');
    if (scanError) add(recording,'The health telemetry scan failed. '+scanError,'review');
    if (!recording.items.length) add(recording,'No control-link or recorder fault entries found in the assessed scope.');

    const concerns=groups.filter(entry=>['fault','review'].includes(entry.status));
    const scope=config.armed ? 'Recorded armed intervals' : 'Full recording (no armed interval recorded)';
    const lines=[];
    const firstBattery=battery.find(b=>b.voltage || b.current);
    if (firstBattery) {
      const {voltage,current}=firstBattery;
      const measured=[voltage?`minimum pack voltage ${numeric(voltage.min)} V`:'',current?`peak current ${numeric(current.max)} A`:''].filter(Boolean);
      lines.push(`${scope} · ${measured.join(', ')}.`);
    }
    if (concerns.length) lines.push('Review in Health · '+concerns.map(entry=>entry.title).join(', ')+'.');
    else if (scoped.length===0) lines.push(scope+' · no fault or warning entries identified in the assessed scope.');
    const charts=firstBattery?[firstBattery.voltage,firstBattery.current].filter(Boolean):[];
    return { scope, groups, summary:lines, charts, statuses:STATUS };
  }

  return {plan,create};
})();
if (typeof module!=='undefined') module.exports=FlightHealth;
