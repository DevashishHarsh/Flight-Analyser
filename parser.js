/* Runs in a Blob worker so the app can open directly from disk. */
function logWorker(scope) {
  const decoder = new TextDecoder();
  const CHUNK = 4 * 1024 * 1024;
  const META = new Set(['FMT', 'FMTU', 'UNIT', 'MULT']);
  const ROUTES = { GPS: 'Receiver GPS', POS: 'FC position estimate', CMD: 'Mission waypoints' };
  const SEPARATION = 'Derived.GPSPositionSeparation';
  const MATCH_WINDOW = .25;
  const SUBSYSTEM = {
    1:'Main loop', 2:'Radio', 3:'Compass', 4:'Optical flow', 5:'Radio failsafe',
    6:'Battery failsafe', 7:'GPS failsafe', 8:'GCS failsafe', 9:'Fence failsafe',
    10:'Flight mode', 11:'GPS', 12:'Crash check', 13:'Flip', 14:'Autotune',
    15:'Parachute', 16:'EKF check', 17:'EKF failsafe', 18:'Barometer', 19:'CPU',
    20:'ADSB failsafe', 21:'Terrain', 22:'Navigation', 23:'Terrain failsafe',
    24:'EKF primary change', 25:'Thrust-loss check', 26:'Sensor failsafe',
    27:'Leak failsafe', 28:'Pilot input', 29:'Vibration failsafe', 30:'Internal error',
    31:'Dead reckoning failsafe'
  };
  const ERROR = {
    '1/1':'INS delay', '2/2':'Late radio frame', '11/2':'GPS glitch',
    '12/1':'Crash detected', '12/2':'Loss of control', '13/2':'Flip abandoned',
    '15/2':'Too low to deploy', '15/3':'Landed', '16/2':'Bad variance',
    '18/2':'Barometer glitch', '21/2':'Missing terrain data',
    '22/2':'Could not set destination', '22/3':'Restarted RTL', '22/4':'Circle initialisation failed',
    '22/5':'Destination outside fence', '22/6':'RTL missing rangefinder', '30/1':'Internal error detected'
  };
  const EVENT = {
    10:'Armed', 11:'Disarmed', 15:'Auto armed', 17:'Possible landing', 18:'Landing complete',
    19:'Lost GPS', 25:'Home set', 28:'Not landed', 33:'Autotune succeeded', 34:'Autotune failed',
    51:'Parachute released', 54:'Motor emergency stop', 55:'Motor emergency stop cleared',
    60:'EKF altitude reset', 61:'Landing cancelled by pilot', 62:'EKF yaw reset',
    67:'Primary GPS changed', 85:'EKF source set 1 (primary)', 86:'EKF source set 2 (secondary)',
    87:'EKF source set 3 (tertiary)', 90:'Primary airspeed sensor changed'
  };
  const MODE = {
    0:'Stabilize', 1:'Acro', 2:'Alt Hold', 3:'Auto', 4:'Guided', 5:'Loiter', 6:'RTL', 7:'Circle',
    9:'Land', 11:'Drift', 13:'Sport', 14:'Flip', 15:'Autotune', 16:'PosHold', 17:'Brake',
    18:'Throw', 19:'Avoid ADSB', 20:'Guided NoGPS', 21:'Smart RTL', 22:'FlowHold', 23:'Follow',
    24:'ZigZag', 25:'SystemID', 26:'Autorotate', 27:'Auto RTL', 28:'Turtle'
  };
  const MODE_REASON = {
    1:'RC command', 2:'GCS command', 3:'Radio failsafe', 4:'Battery failsafe', 5:'GCS failsafe',
    6:'EKF failsafe', 7:'GPS glitch', 8:'Mission end', 10:'Fence breach', 11:'Terrain failsafe',
    19:'Crash failsafe', 25:'Failsafe', 26:'Initialised', 31:'Startup', 32:'Scripting',
    41:'Mission command', 48:'Radio failsafe recovery', 50:'Dead reckoning failsafe'
  };
  const TYPES = {
    b:[1,'getInt8'], B:[1,'getUint8'], h:[2,'getInt16'], H:[2,'getUint16'],
    i:[4,'getInt32'], I:[4,'getUint32'], q:[8,'getBigInt64'], Q:[8,'getBigUint64'],
    f:[4,'getFloat32'], d:[8,'getFloat64'], g:[2,'half'], M:[1,'getUint8'],
    c:[2,'getInt16',.01], C:[2,'getUint16',.01], e:[4,'getInt32',.01],
    E:[4,'getUint32',.01], L:[4,'getInt32',1e-7], n:[4], N:[16], Z:[64], a:[64,'array']
  };
  const SETTINGS = new Set(['ARM','EV','ERR','MSG','MODE','GPS','POS','CMD','PARM','DSF','VER','FMTU','UNIT','MULT']);
  const BAD_EVENTS = new Set([19,34,51,54]);
  const WARNING = /\b(?:warn(?:ing)?|failsafes?|unhealthy|prearm|glitch|timed?\s*out|failed|failure)\b/i;
  const CRITICAL = /\b(?:emerg(?:ency)?|alert|critical|crit|fatal|panic)\b/i;
  const FAULT = /\b(?:errors?|err|exception|traceback)\b/i;
  const LEVEL = /(?:^|[\s\[,])(?:level\s*[=:]\s*)?(EMERGENCY|ALERT|CRITICAL|CRIT|FATAL|ERROR|ERR|WARN(?:ING)?|NOTICE|INFO|DEBUG|TRACE)(?=$|[\s\]:,])/i;
  const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
  let active;

  function classify(message, level) {
    const text = String(message);
    if (level !== undefined && level !== null && String(level).trim() !== '') {
      const label = String(level).trim();
      if (CRITICAL.test(label)) return 'Critical';
      if (FAULT.test(label)) return 'Error';
      if (WARNING.test(label)) return 'Warning';
      if (/^(?:info|information|notice|debug|trace|ok)$/i.test(label)) return 'Info';
    }
    if (/\b(?:prearm|arming)\s*:/i.test(text)) return 'Warning';
    if (/\b(?:failsafe|error|fault|glitch)\b[^.;]{0,30}\b(?:cleared|resolved|recovered)\b/i.test(text)) return 'Recovery';
    if (CRITICAL.test(text)) return 'Critical';
    if (FAULT.test(text)) return 'Error';
    if (WARNING.test(text)) return 'Warning';
    return 'Info';
  }

  function str(view, offset, size) {
    const bytes = new Uint8Array(view.buffer, view.byteOffset + offset, size);
    const end = bytes.indexOf(0);
    return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end)).trimEnd();
  }

  function schema(id, length, name, format, labels) {
    let offset = 3;
    const fields = [];
    const names = labels.split(',');
    for (const code of format) {
      if (!TYPES[code]) return { id, length, name, fields:[], invalid:true };
      const [size, method, scale = 1] = TYPES[code];
      fields.push({ name:names[fields.length] || `field_${fields.length + 1}`, offset, size, method, scale, code });
      offset += size;
    }
    if (offset !== length) return { id, length, name, fields:[], invalid:true };
    const lookup = Object.fromEntries(fields.map(field => [field.name, field]));
    const time = lookup.TimeUS || lookup.TimeMS;
    return { id, length, name, fields, lookup, time, clock:lookup.TimeUS ? 1e-6 : 1e-3 };
  }

  function fieldValue(view, offset, field, scale = field?.scale) {
    if (!field) return undefined;
    const at = offset + field.offset;
    if (!field.method) return str(view, at, field.size);
    if (field.method === 'array') return undefined;
    if (field.method === 'half') {
      const bits = view.getUint16(at, true);
      const exponent = (bits >> 10) & 31;
      const fraction = (bits & 1023) / 1024;
      const value = exponent === 31 ? (fraction ? NaN : Infinity)
        : exponent ? (1 + fraction) * 2 ** (exponent - 15) : fraction * 2 ** -14;
      return (bits & 32768 ? -value : value) * scale;
    }
    return Number(view[field.method](at, true)) * scale;
  }

  function newScan() {
    const formats = [];
    formats[128] = schema(128, 89, 'FMT', 'BBnNZ', 'Type,Length,Name,Format,Columns');
    return { formats, schemas:new Map(), descriptors:new Map(), units:new Map(), multipliers:new Map(), skipped:0 };
  }

  async function scanBinary(file, scan, visit, progress) {
    const { formats, schemas } = scan;
    let base = 0;
    while (base < file.size) {
      const end = Math.min(file.size, base + CHUNK);
      const buffer = await file.slice(base, end).arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const view = new DataView(buffer);
      let i = 0;
      for (; i + 2 < bytes.length;) {
        if (bytes[i] !== 163 || bytes[i + 1] !== 149 || !formats[bytes[i + 2]]) {
          scan.skipped++;
          i++;
          continue;
        }
        const f = formats[bytes[i + 2]];
        if (i + f.length > bytes.length) {
          if (end === file.size) {
            scan.skipped += bytes.length - i;
            i = bytes.length;
          }
          break;
        }
        if (f.id === 128) {
          const id = bytes[i + 3], length = bytes[i + 4];
          const name = str(view, i + 5, 4);
          if (length >= 3 && /^[\w ]{1,4}$/.test(name)) {
            const format = str(view, i + 9, 16), labels = str(view, i + 25, 64);
            const key = JSON.stringify([id,length,name,format,labels]);
            if (!schemas.has(key)) schemas.set(key, schema(id,length,name,format,labels));
            formats[id] = schemas.get(key);
          }
        }
        visit(f, view, i);
        i += f.length;
      }
      if (end === file.size) {
        scan.skipped += bytes.length - i;
        base = end;
      } else {
        base += i;
      }
      progress(base / file.size);
    }
  }

  function section(model, name) {
    if (!model.streams.has(name)) model.streams.set(name, { name, count:0, fields:new Map(), instances:new Set() });
    return model.streams.get(name);
  }

  function newModel(file, kind) {
    return {
      file, kind, first:Infinity, last:-Infinity, count:0, events:[], eventCount:0,
      groups:new Map(), totals:{ Critical:0, Error:0, Warning:0, Recovery:0, Info:0, Activity:0 },
      streams:new Map(), routes:new Map(), params:new Map(), arm:[], armFallback:[],
      firmware:'', skipped:0, undecoded:0, dropped:0, timeLabel:'Elapsed time (s)', mission:new Map()
    };
  }

  function clock(model, t) {
    if (!Number.isFinite(t)) return;
    model.first = Math.min(model.first, t);
    model.last = Math.max(model.last, t);
  }

  function event(model, t, severity, source, message, raw = '', groupKey = message, row) {
    model.totals[severity]++;
    model.eventCount++;
    const key = JSON.stringify([severity, source, groupKey]);
    const notable = severity !== 'Info' && severity !== 'Activity';
    if (notable) {
      let group = model.groups.get(key);
      if (!group && model.groups.size < 5000) {
        group = { severity, source, message, raw, count:0, first:null, last:null,
          ...(row === undefined ? {} : {filter:groupKey, firstRow:row, lastRow:row}) };
        model.groups.set(key, group);
      }
      if (group) {
        group.count++;
        if (row !== undefined) group.lastRow = row;
        if (Number.isFinite(t)) {
          group.first = group.first === null ? t : Math.min(t, group.first);
          group.last = group.last === null ? t : Math.max(t, group.last);
        }
      }
    }
    // Reserve room for diagnostic events even in files with many informational lines.
    const bucket = notable ? 'diagnosticEvents' : 'routineEvents';
    model[bucket] ||= [];
    if (model[bucket].length < (notable ? 15000 : 10000)) {
      model[bucket].push({ t:Number.isFinite(t) ? t : null, severity, source, message, raw, row });
    }
  }

  function dist(a, b) {
    const r = Math.PI / 180;
    const x = Math.sin((b[1] - a[1]) * r / 2) ** 2
      + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin((b[2] - a[2]) * r / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(Math.min(1, x)));
  }

  function validPosition(lat, lon) {
    return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90
      && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0);
  }

  function route(model, name, t, lat, lon, alt, gap = 5) {
    if (!validPosition(lat, lon) || !Number.isFinite(t)) return;
    if (!model.routes.has(name)) model.routes.set(name, {
      name, points:[], count:0, distance:0, last:null, step:1, segments:0
    });
    const r = model.routes.get(name);
    const split = !r.last || t < r.last[0] || t - r.last[0] > gap;
    if (split) r.segments++;
    const p = [t, lat, lon, Number.isFinite(alt) ? alt : null, r.segments];
    if (!split) r.distance += dist(r.last, p);
    if (++r.count % r.step === 0 || split) r.points.push(p);
    r.last = p;
    if (r.points.length > 12000) {
      r.points = r.points.filter((_, i) => i % 2 === 0);
      r.step *= 2;
    }
  }

  function fallbackInstance(name, lookup) {
    const label = ({GPS:'I', GPA:'I', BAT:'Inst', IMU:'I', MAG:'I', ACC:'I', GYR:'I',
      BARO:'I', RFND:'Instance', XKF1:'C', XKF2:'C', XKF3:'C', XKF4:'C', NKF1:'C',
      NKF2:'C', NKF3:'C', NKF4:'C'})[name];
    return lookup?.[label];
  }

  function instanceField(f, scan) {
    const index = scan.descriptors.get(f.id)?.unitIds.indexOf('#') ?? -1;
    return index >= 0 ? f.fields[index] : fallbackInstance(f.name, f.lookup);
  }

  async function binaryModel(file, progress) {
    const model = newModel(file, 'ArduPilot DataFlash');
    const scan = newScan();
    await scanBinary(file, scan, (f, v, i) => {
      model.count++;
      if (f.invalid) {
        model.undecoded++;
        return;
      }
      const name = f.name;
      const t = f.time ? fieldValue(v, i, f.time, 1) * f.clock : undefined;
      clock(model, t);
      if (!META.has(name)) {
        const stream = section(model, name);
        stream.count++;
        if (stream.schema !== f) {
          stream.schema = f;
          for (const field of f.fields) {
            if (field.method && field.method !== 'array') stream.fields.set(field.name, { field, id:f.id });
          }
        }
        const instance = instanceField(f, scan);
        if (instance) {
          const value = fieldValue(v, i, instance);
          if (stream.instances.size < 128) stream.instances.add(value);
        }
      }
      if (!SETTINGS.has(name)) return;
      const get = label => fieldValue(v, i, f.lookup[label]);
      if (name === 'FMTU') {
        scan.descriptors.set(get('FmtType'), { unitIds:get('UnitIds') || '', multIds:get('MultIds') || '' });
      } else if (name === 'UNIT') {
        scan.units.set(String.fromCharCode(get('Id')), get('Label'));
      } else if (name === 'MULT') {
        const multiplier = get('Mult');
        if (Number.isFinite(multiplier)) scan.multipliers.set(String.fromCharCode(get('Id')), Number(multiplier.toPrecision(7)));
      } else if (name === 'ERR') {
        const sub = get('Subsys'), code = get('ECode'), system = SUBSYSTEM[sub] || `Subsystem ${sub}`;
        const detail = code === 0 ? 'Cleared / healthy'
          : ERROR[`${sub}/${code}`] || (code === 1 && system.includes('failsafe') ? 'Failsafe triggered'
            : code === 1 && [3,11,18].includes(sub) ? 'Initialisation failed'
            : code === 4 && [3,11,18].includes(sub) ? 'Unhealthy' : `Code ${code}`);
        const severity = sub === 24 ? 'Activity' : code === 0 ? 'Recovery' : [12,30].includes(sub) ? 'Critical' : 'Error';
        event(model, t, severity, 'ERR', `${system} · ${sub === 24 ? `Lane ${code}` : detail}`, `Subsys=${sub}, ECode=${code}`);
      } else if (name === 'MSG') {
        const message = get('Message');
        if (message) {
          if (/^Ardu(?:Copter|Plane|Rover|Sub)|^Rover V/i.test(message)) model.firmware = message;
          event(model, t, classify(message), 'MSG', message);
        }
      } else if (name === 'VER') {
        const firmware = get('FWS');
        if (typeof firmware === 'string' && firmware) model.firmware ||= firmware;
      } else if (name === 'ARM') {
        const state = get('ArmState') ?? get('State');
        if (state === 0 || state === 1) {
          model.arm.push([t, state]);
          event(model, t, 'Activity', 'ARM', state ? 'Armed' : 'Disarmed', `Method=${get('Method') ?? '—'}, Forced=${get('Forced') ?? '—'}`);
        }
      } else if (name === 'EV') {
        const id = get('Id');
        if (id === 10 || id === 11) model.armFallback.push([t, Number(id === 10)]);
        else event(model, t, BAD_EVENTS.has(id) ? 'Warning' : 'Activity', 'EV', EVENT[id] || `Event ${id}`, `Id=${id}`);
      } else if (name === 'MODE') {
        const code = get('ModeNum') ?? get('Mode'), reason = get('Rsn');
        const severity = [3,4,5,6,7,10,11,19,25,50,51].includes(reason) ? 'Warning' : 'Activity';
        // Resolve vehicle-specific mode names after the firmware message is known.
        const message = `Mode ${code}${MODE_REASON[reason] ? ` · ${MODE_REASON[reason]}` : ''}`;
        event(model, t, severity, 'MODE', message, `ModeNum=${code}, Rsn=${reason}`);
      } else if (name === 'PARM') {
        const key = get('Name'), value = get('Value'), defaultValue = get('Default');
        noteParameter(model,t,key,value,defaultValue);
      } else if (name === 'GPS') {
        const id = get('I') ?? get('Instance') ?? 0;
        if ((get('Status') ?? 3) >= 2) route(model, `${ROUTES.GPS} ${id}`, t, get('Lat'), get('Lng'), get('Alt'));
      } else if (name === 'POS') {
        route(model, ROUTES.POS, t, get('Lat'), get('Lng'), get('RelHomeAlt'));
      } else if (name === 'CMD') {
        const id = get('CId'), lat = get('Lat'), lon = get('Lng'), seq = get('CNum');
        if ([16,17,18,19,21,22,31,81,82,84,85,94].includes(id) && validPosition(lat,lon) && Number.isFinite(seq)) {
          model.mission.set(seq, { seq, id, lat, lon, alt:get('Alt'), frame:get('Frame') });
        }
      } else if (name === 'DSF') {
        model.dropped = Math.max(model.dropped, get('Dp') || 0);
      }
    }, progress);
    model.skipped = scan.skipped;
    model.scan = scan;
    if (!scan.schemas.size && file.size) throw Error('The file has no readable DataFlash format definitions.');
    if (!model.arm.length) {
      model.arm = model.armFallback;
      for (const [t, state] of model.arm) event(model,t,'Activity','EV',state ? 'Armed' : 'Disarmed');
    }
    if (/^ArduCopter/i.test(model.firmware)) {
      for (const item of [...(model.routineEvents || []), ...(model.diagnosticEvents || []), ...model.groups.values()]) {
        if (item.source === 'ERR' && item.raw === 'Subsys=10, ECode=6') item.message = 'Flight mode · Could not enter RTL';
        if (item.source === 'MODE') item.message = item.message.replace(/^Mode (\d+)/, (all, num) => MODE[num] || all);
      }
    }
    return model;
  }

  const ULOG_TYPES = {
    int8_t:'b', uint8_t:'B', bool:'B', int16_t:'h', uint16_t:'H',
    int32_t:'i', uint32_t:'I', int64_t:'q', uint64_t:'Q', float:'f', double:'d', char:'B'
  };
  const PX4_LEVELS = ['Critical','Critical','Critical','Error','Warning','Info','Info','Info'];
  const PX4_MODE = {
    0:'Manual', 1:'Altitude', 2:'Position', 3:'Mission', 4:'Hold', 5:'Return',
    10:'Acro', 12:'Descend', 13:'Termination', 14:'Offboard', 15:'Stabilized',
    17:'Takeoff', 18:'Land', 19:'Follow Target', 20:'Precision Land', 21:'Orbit', 22:'VTOL Takeoff'
  };

  function ulogLayout(formats,name) {
    let offset=0;
    const fields=Object.create(null);
    function expand(type,prefix,depth) {
      const definition=formats.get(type);
      if (!definition || depth>12) throw Error('Unknown or recursive ULog format.');
      for (const item of definition.split(';')) {
        if (!item.trim()) continue;
        const match=item.trim().match(/^([\w]+)(?:\[(\d+)\])?\s+([\w]+)$/);
        if (!match) throw Error('Malformed ULog format.');
        const [,fieldType,size,label]=match, length=size ? Number(size) : 1;
        if (!length || length>4096) throw Error('ULog array is too large.');
        for (let index=0;index<length;index++) {
          const full=prefix+label+(size ? `[${index}]` : '');
          const code=ULOG_TYPES[fieldType];
          if (!code) { expand(fieldType,full+'.',depth+1); continue; }
          const [width,method]=TYPES[code];
          if (!label.startsWith('_padding') && fieldType !== 'char') fields[full]={ name:full,offset,size:width,method,scale:1 };
          offset+=width;
          if (offset>65533) throw Error('ULog message exceeds the record size limit.');
        }
      }
    }
    expand(name,'',0);
    return {fields,name};
  }

  async function scanUlog(file, visit, progress) {
    const formats=new Map(), layouts=new Map(), subscriptions=new Map();
    let base=16, skipped=0;
    while (base<file.size) {
      const end=Math.min(file.size,base+CHUNK);
      const view=new DataView(await file.slice(base,end).arrayBuffer());
      let i=0;
      while (i+3<=view.byteLength) {
        const length=view.getUint16(i,true), type=view.getUint8(i+2);
        const at=i+3;
        if (at+length>view.byteLength) break;
        if (type===66 && length>=16) {
          if ((view.getUint8(at+8)&254) || Array.from({length:7},(_,j)=>view.getUint8(at+9+j)).some(Boolean)) {
            throw Error('This ULog requires features this reader does not support.');
          }
        } else if (type===70) {
          const definition=str(view,at,length), split=definition.indexOf(':');
          if (split>0) {
            const label=definition.slice(0,split);
            formats.set(label,definition.slice(split+1));
            layouts.delete(label);
          }
        } else if (type===65 && length>=3) {
          const multi=view.getUint8(at), id=view.getUint16(at+1,true), name=str(view,at+3,length-3);
          if (!layouts.has(name)) {
            let layout=null;
            try { layout=ulogLayout(formats,name); } catch { /* Count packets for unreadable topic layouts. */ }
            layouts.set(name,layout);
          }
          subscriptions.set(id,{...layouts.get(name),name,multi});
        } else if (type===82 && length>=2) {
          subscriptions.delete(view.getUint16(at,true));
        }
        const topic=type===68 && length>=2 ? subscriptions.get(view.getUint16(at,true)) : undefined;
        visit(type,view,at,length,topic);
        i=at+length;
      }
      if (end===file.size) { skipped+=view.byteLength-i; base=end; }
      else base+=i;
      progress(base/file.size);
    }
    return skipped;
  }

  function ulogGet(v,at,length,topic,key) {
    const field=topic.fields[key];
    return field && field.offset+field.size<=length ? fieldValue(v,at,field) : undefined;
  }

  function ulogInfo(v,at,length) {
    if (length<1) return [];
    const size=v.getUint8(at), start=at+1+size;
    if (size+1>length) return [];
    const [type,key]=str(v,at+1,size).split(' ');
    if (type.startsWith('char[')) return [key,str(v,start,length-1-size)];
    const code=ULOG_TYPES[type];
    if (!code) return [];
    const [width,method]=TYPES[code];
    if (start+width>at+length) return [];
    return [key,fieldValue(v,start,{offset:0,size:width,method,scale:1})];
  }

  function noteParameter(model,t,key,value,defaultValue) {
    if (!key || !Number.isFinite(value)) return;
    if (!model.params.has(key)) {
      model.params.set(key,{name:key,first:value,value,defaultValue,changes:0,history:[[t,value]]});
      return;
    }
    const p=model.params.get(key);
    if (value !== p.value) {
      p.changes++;
      if (p.history.length<100) p.history.push([t,value]);
    }
    p.value=value;
    if (Number.isFinite(defaultValue)) p.defaultValue=defaultValue;
  }

  function assumeUnit(field) {
    if (/^(?:lat|lon)$|_(?:deg)$/.test(field)) return 'deg';
    if (/^(?:alt|terrain_alt)$|_m$/.test(field)) return 'm';
    if (/_m_s$/.test(field)) return 'm/s';
    if (/_m_s2$/.test(field)) return 'm/s²';
    if (/_rad_s$/.test(field)) return 'rad/s';
    if (/_rad$/.test(field)) return 'rad';
    if (/_v$/.test(field)) return 'V';
    if (/_a$/.test(field)) return 'A';
    if (/^timestamp/.test(field)) return 'µs';
    return '';
  }

  async function ulogModel(file,peek,progress) {
    if (peek.length<16 || peek[7]>1) throw Error('Incomplete or unsupported ULog header.');
    const model=newModel(file,'PX4 ULog');
    model.ulog=true;
    model.headerTime=Number(new DataView(peek.buffer).getBigUint64(8,true))*1e-6;
    clock(model,model.headerTime);
    const info=new Map(), defaults=new Map();
    let lastState,lastMode,failsafe=false;
    model.skipped=await scanUlog(file,(type,v,at,length,topic)=>{
      model.count++;
      if (type===68) {
        if (!topic?.fields) { model.undecoded++; return; }
        const get=key=>ulogGet(v,at+2,length-2,topic,key);
        const time=get('timestamp');
        const t=time>0 ? time*1e-6 : undefined;
        clock(model,t);
        const s=section(model,topic.name);
        s.instances.add(topic.multi);
        s.count++;
        if (s.schema!==topic.fields) {
          s.schema=topic.fields;
          for (const key of Object.keys(topic.fields)) s.fields.set(key,{unit:assumeUnit(key)});
        }
        if (topic.name==='vehicle_status' && topic.multi===0) {
          const armed=get('arming_state');
          if (armed!==undefined && armed!==lastState) {
            const current=armed===2;
            if (current || lastState===2) {
              model.arm.push([t,Number(current)]);
              event(model,t,'Activity','vehicle_status',current?'Armed':'Disarmed',`arming_state=${armed}`);
            }
            lastState=armed;
          }
          const mode=get('nav_state');
          if (mode!==undefined && mode!==lastMode) {
            event(model,t,'Activity','vehicle_status',PX4_MODE[mode] || `Mode ${mode}`,`nav_state=${mode}`);
            lastMode=mode;
          }
          const currentFailsafe=Boolean(get('failsafe'));
          if (currentFailsafe!==failsafe) {
            event(model,t,currentFailsafe?'Warning':'Recovery','vehicle_status',currentFailsafe?'Failsafe active':'Failsafe cleared');
            failsafe=currentFailsafe;
          }
        } else if (topic.name==='vehicle_global_position' && topic.multi===0 && get('lat_lon_valid')!==0) {
          route(model,ROUTES.POS,t,get('lat'),get('lon'),get('alt'));
        } else if (['sensor_gps','vehicle_gps_position'].includes(topic.name) && get('fix_type')>=2) {
          const primary=topic.name==='sensor_gps';
          const lat=get('latitude_deg') ?? get('lat')*1e-7;
          const lon=get('longitude_deg') ?? get('lon')*1e-7;
          route(model,primary?`${ROUTES.GPS} ${topic.multi}`:`PX4 GPS position ${topic.multi}`,t,
            lat,lon,get('altitude_msl_m') ?? get('alt')/1000);
        }
      } else if ((type===76 && length>=9) || (type===67 && length>=11)) {
        const tagged=type===67, skip=tagged?11:9;
        const t=Number(v.getBigUint64(at+(tagged?3:1),true))*1e-6;
        const source=tagged?`ULog tag ${v.getUint16(at+1,true)}`:'ULog';
        const message=str(v,at+skip,length-skip);
        clock(model,t);
        event(model,t,PX4_LEVELS[v.getUint8(at)-48] || classify(message),source,message);
      } else if (type===79 && length>=2) {
        const ms=v.getUint16(at,true);
        event(model,model.last,'Warning','ULog dropout',`Recorder dropout · ${ms} ms`,`${ms} ms`,'Recorder dropout');
      } else if (type===73 || type===80 || (type===81 && length>1)) {
        const isDefault=type===81;
        const [key,value]=ulogInfo(v,at+Number(isDefault),length-Number(isDefault));
        if (type===73 && key) info.set(key,value);
        if (type===80) noteParameter(model,model.last,key,value);
        if (isDefault && key && Number.isFinite(value) && (v.getUint8(at)&1)) defaults.set(key,value);
      }
    },progress);
    for (const [key,value] of defaults) if (model.params.has(key)) model.params.get(key).defaultValue=value;
    model.firmware=[info.get('sys_name') || 'PX4',String(info.get('ver_sw') || '').slice(0,12)].filter(Boolean).join(' · ');
    if (![...model.streams.values()].some(s=>s.count)) throw Error('No readable telemetry was found in this ULog.');
    return model;
  }

  function valueOf(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && NUMBER.test(value.trim())) {
      const number = Number(value);
      if (Number.isFinite(number)) return number;
    }
    return undefined;
  }

  async function* lines(file, progress) {
    const decode = new TextDecoder();
    let tail = '';
    for (let start = 0; start < file.size; start += CHUNK) {
      const end = Math.min(file.size, start + CHUNK);
      const text = tail + decode.decode(await file.slice(start,end).arrayBuffer(), { stream:end < file.size });
      const parts = text.split('\n');
      tail = parts.pop();
      if (tail.length > 8 * CHUNK) throw Error('A single text line exceeds 32 MiB. Export it as line-oriented records.');
      for (const part of parts) yield part.replace(/\r$/, '');
      progress(end / file.size);
    }
    if (tail) yield tail.replace(/\r$/, '');
  }

  function csv(line, delimiter) {
    const result = [];
    let cell = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted && ch === '"' && line[i+1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"' && (quoted || !cell)) quoted = !quoted;
      else if (!quoted && ch === delimiter) {
        result.push(cell);
        cell = '';
      } else cell += ch;
    }
    result.push(cell);
    return { result, quoted };
  }

  function flatten(record, out, prefix = '', depth = 0) {
    if (depth > 8 || Object.keys(out).length >= 1024 || !record || typeof record !== 'object') return;
    for (const [key, value] of Object.entries(record).slice(0,1024)) {
      const label = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === 'object') flatten(value,out,label,depth+1);
      else out[label] = value;
    }
  }

  function detectText(text, name) {
    const sample = text.trimStart();
    if (/\.jsonl$|\.ndjson$/i.test(name)) return { kind:'JSON Lines' };
    if (sample.startsWith('[') && /^\[\s*(?:\{|\])/s.test(sample)) return { kind:'JSON array' };
    if (sample.startsWith('{')) {
      if (/\.json$/i.test(name)) return { kind:'JSON object' };
      try { JSON.parse(sample.split('\n')[0]); return { kind:'JSON Lines' }; } catch { /* Try delimited or plain text. */ }
    }
    const first = sample.split(/\r?\n/).find(l => l.trim()) || '';
    const second = sample.split(/\r?\n/).filter(l => l.trim())[1] || '';
    const candidates = /\.tsv$/i.test(name) ? ['\t'] : [',','\t',';'];
    const counts = candidates.map(delimiter => [delimiter,csv(first,delimiter).result.length]);
    counts.sort((a,b) => b[1] - a[1]);
    const [delimiter, width] = counts[0];
    if (/\.(?:csv|tsv)$/i.test(name) || (width > 1 && width === csv(second,delimiter).result.length
      && csv(first,delimiter).result.every(v => /^[\w .()/%°+-]+$/.test(v.trim())))) {
      return {kind:delimiter === '\t' ? 'TSV' : 'Delimited text', delimiter};
    }
    return {kind:'Text log'};
  }

  const norm = key => key.toLowerCase().replace(/[^a-z0-9]/g,'');
  function timestamp(record) {
    const keys = Object.keys(record);
    for (const [pattern, scale] of [
      [/^(?:time|timestamp|elapsed|boot|sample|unix)ns$/, 1e-9],
      [/^(?:time|timestamp|elapsed|boot|sample|unix)us$/, 1e-6],
      [/^(?:time|timestamp|elapsed|boot|sample|unix)ms$/, .001],
      [/^(?:timefromstarts|bagtimes|bagt|headers|bagrecordtimes|recordtimes|times|timestamps|elapseds|seconds|secs|t)$/, 1],
      [/^(?:time|timestamp|datetime|date|@timestamp)$/, 1]
    ]) {
      const key = keys.find(k => pattern.test(norm(k)));
      if (key === undefined) continue;
      const raw = record[key], number = valueOf(raw);
      if (number !== undefined) return number * scale;
      if (typeof raw === 'string' && /^\d{4}-\d\d-\d\d[T ]/.test(raw)) {
        const epoch = Date.parse(raw);
        if (Number.isFinite(epoch)) return epoch / 1000;
      }
    }
    return undefined;
  }

  async function scanText(file, format, visit, progress) {
    let row = 0, bad = 0, headers, pending = '';
    const emit = (record, raw = '') => {
      const supplied = timestamp(record);
      visit(record, ++row, supplied, raw);
    };
    if (format.kind === 'JSON array' || format.kind === 'JSON object') {
      if (file.size > 32 * 1024 * 1024) throw Error('JSON documents are limited to 32 MiB. Export as JSON Lines for larger logs.');
      let data = JSON.parse(await file.text());
      if (data && !Array.isArray(data)) {
        data = data.records || data.events || data.data || [data];
      }
      if (!Array.isArray(data)) throw Error('Expected a JSON array of log records.');
      for (const object of data) {
        if (!object || typeof object !== 'object' || Array.isArray(object)) { bad++; continue; }
        const flat = Object.create(null);
        flatten(object,flat);
        emit(flat);
      }
      progress(1);
      return bad;
    }
    for await (const line of lines(file,progress)) {
      if (!line.trim() && !pending) continue;
      const record = Object.create(null);
      if (format.delimiter) {
        const joined = pending ? `${pending}\n${line}` : line;
        if (joined.length > 8 * CHUNK) throw Error('A CSV record exceeds 32 MiB.');
        const { result, quoted } = csv(joined,format.delimiter);
        if (quoted) { pending = joined; continue; }
        pending = '';
        if (!headers) {
          if (result.every(v => valueOf(v) !== undefined)) {
            headers = result.map((_,i) => `column_${i+1}`);
          } else {
            const used = new Set();
            headers = result.map((v,i) => {
              const label = v.trim() || `column_${i+1}`;
              let unique = label;
              for (let j = 2; used.has(unique); j++) unique = `${label}_${j}`;
              used.add(unique);
              return unique;
            });
            continue;
          }
        }
        if (result.length !== headers.length) bad++;
        for (let i = 0; i < Math.min(headers.length,result.length); i++) record[headers[i]] = result[i];
        for (let i = headers.length; i < result.length; i++) record[`extra_column_${i+1}`] = result[i];
        emit(record);
      } else if (format.kind === 'JSON Lines') {
        try {
          const object = JSON.parse(line);
          if (!object || typeof object !== 'object' || Array.isArray(object)) { bad++; continue; }
          flatten(object,record);
          emit(record);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          bad++;
        }
      } else {
        const time = line.match(/^\s*\[?(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?)/)?.[1];
        const bracketTime = line.match(/^\s*\[\s*(\d+(?:\.\d+)?)\s*\]/)?.[1];
        if (time || bracketTime) record.timestamp = time?.replace(',','.') || bracketTime;
        for (const pair of line.matchAll(/([\w.\/-]+)\s*[=:]\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(?=$|[\s,;\]}])/gi)) {
          if (!(pair[1] in record)) record[pair[1]] = pair[2];
        }
        const level = line.match(LEVEL)?.[1];
        if (level) record.level = level;
        emit(record,line);
      }
    }
    return bad + Number(Boolean(pending));
  }

  async function textModel(file, format, progress) {
    const model = newModel(file, format.kind);
    model.format = format;
    model.textClock = { stamped:0, rows:0 };
    const stream = section(model,'Log');
    const maybeRoutes = newModel(file, format.kind);
    model.malformed = await scanText(file,format,(record,row,supplied,raw) => {
      model.count++;
      stream.count++;
      model.textClock.rows = row;
      if (supplied !== undefined) model.textClock.stamped++;
      clock(model,supplied);
      const keys = Object.keys(record);
      const find = pattern => keys.find(key => pattern.test(norm(key)));
      const message = raw || record[find(/^(?:message|msg|text|description|error)$/)];
      const level = record[find(/^(?:level|severity|loglevel|priority)$/)];
      const source = String(record[find(/^(?:logger|component|source|subsystem)$/)] || 'Log').slice(0,120);
      if (message || level) {
        const body = String(message || level).slice(0,2000);
        const severity = classify(body,level);
        const key = body.replace(/^\s*\[?\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d\S*\]?\s*/, '')
          .replace(/^\s*\[\s*\d+(?:\.\d+)?\s*\]\s*/, '');
        event(model, supplied, severity, source, body, '', key || body,row);
      }
      const latKey = find(/^(?:(?:gps|gnss|position|location)(?:lat|latitude)|lat|latitude|gpslatdeg|latdeg)$/);
      const lonKey = find(/^(?:(?:gps|gnss|position|location)(?:lon|lng|long|longitude)|lon|lng|long|longitude|gpslondeg|londeg)$/);
      const alt = valueOf(record[find(/^(?:alt|altitude|altm|altitudem|gpsalt|gpsaltm)$/)]);
      const lat = valueOf(record[latKey]), lon = valueOf(record[lonKey]);
      route(maybeRoutes,'Log coordinates',row,lat,lon,alt,Infinity);
      if (supplied !== undefined) route(model,'Log coordinates',supplied,lat,lon,alt,Infinity);
      for (const key of keys) {
        if (stream.fields.size >= 2500 && !stream.fields.has(key)) continue;
        if (valueOf(record[key]) !== undefined) stream.fields.set(key,{});
      }
    },progress);
    // Mixing row numbers and clock values creates misleading charts and ordering.
    if (model.textClock.stamped !== model.textClock.rows || !model.textClock.stamped) {
      model.first = 1;
      model.last = model.textClock.rows || 1;
      model.timeLabel = 'Record number';
      model.routes = maybeRoutes.routes;
      for (const item of [...(model.routineEvents || []), ...(model.diagnosticEvents || [])]) item.t = item.row;
      for (const group of model.groups.values()) { group.first = group.firstRow; group.last = group.lastRow; }
    }
    return model;
  }

  function shownTime(model,t) {
    return Number.isFinite(t) ? (model.timeLabel === 'Record number' ? t : t - model.first) : null;
  }

  function summary(model) {
    if (!Number.isFinite(model.first)) { model.first = 0; model.last = 0; }
    const offset = t => shownTime(model,t);
    const end = offset(model.last);
    const windows = [];
    let armed = null;
    for (const [t,state] of model.arm.filter(row => Number.isFinite(row[0])).sort((a,b) => a[0]-b[0])) {
      if (state && armed === null) armed = offset(t);
      if (!state && armed !== null) { windows.push([armed,offset(t),false]); armed = null; }
    }
    if (armed !== null) windows.push([armed,end,true]);
    const events = [...(model.diagnosticEvents || []), ...(model.routineEvents || [])]
      .map(({row,...item}) => ({...item,t:offset(item.t)})).sort((a,b) => (a.t ?? Infinity)-(b.t ?? Infinity));
    const signals = [];
    const streams = [...model.streams.values()].map(s => {
      const instances = [...s.instances].sort((a,b) => a-b);
      for (const [name,metadata] of s.fields) {
        const f = metadata.field;
        const descriptor = model.scan?.descriptors.get(metadata.id);
        const fIndex = s.schema?.fields?.indexOf(f) ?? -1;
        const unit = metadata.unit || model.scan?.units.get(descriptor?.unitIds[fIndex]) || '';
        for (const instance of instances.length ? instances : [null]) {
          signals.push({ id:`${s.name}${instance === null ? '' : `[${instance}]`}.${name}`,
            stream:s.name, field:name, instance, unit:unit === 'UNKNOWN' ? '' : unit });
        }
      }
      return { name:s.name,count:s.count,instances };
    }).sort((a,b) => b.count-a.count);
    if (model.scan && model.routes.has('Receiver GPS 0') && model.routes.has(ROUTES.POS)) {
      signals.push({ id:SEPARATION, stream:'Derived', field:'GPSPositionSeparation', instance:null, unit:'m' });
      streams.push({ name:'Derived', count:null, instances:[] });
    }
    const mission = [...model.mission.values()].sort((a,b) => a.seq-b.seq);
    return {
      name:model.file.name, bytes:model.file.size, kind:model.kind, firmware:model.firmware,
      count:model.count, timeLabel:model.timeLabel, start:model.timeLabel === 'Record number' ? 1 : 0, end,
      bootStart:model.scan || model.ulog ? model.first : null, armedWindows:windows, armLogged:model.arm.length > 0,
      totals:model.totals, eventCount:model.eventCount, events,
      groups:[...model.groups.values()].map(({firstRow,lastRow,...g}) => ({...g,first:offset(g.first),last:offset(g.last)}))
        .sort((a,b) => b.count-a.count),
      parameters:[...model.params.values()].map(p => ({...p,history:p.history.map(([t,v]) => [offset(t),v])})).sort((a,b) => a.name.localeCompare(b.name)),
      routes:[...model.routes.values()].map(r => ({
        name:r.name, count:r.count, distance:r.distance,
        points:[...r.points,...(r.points.at(-1) === r.last ? [] : [r.last])].map(p => [offset(p[0]),...p.slice(1)])
      })),
      mission, streams, signals, skipped:model.skipped, undecoded:model.undecoded, dropped:model.dropped,
      malformed:model.malformed || 0, timestamped:model.textClock?.stamped ?? null
    };
  }

  function recordValue(model, f, field, view, offset) {
    const descriptor = model.scan.descriptors.get(f.id);
    const index = f.fields.indexOf(field);
    const multiplier = model.scan.multipliers.get(descriptor?.multIds[index]);
    return fieldValue(view,offset,field,Number.isFinite(multiplier) && multiplier !== 0 ? multiplier : field.scale);
  }

  function newSeries(signal, checks, collect) {
    return { signal, count:0, missing:0, min:Infinity, max:-Infinity, mean:0, m2:0, buckets:[], checks,
      health:collect ? { minTime:null, maxTime:null, maxGap:null, hits:{}, increases:0 } : null };
  }

  function appendSeries(s, t, value, range, window) {
    if (!Number.isFinite(t) || t < range[0] || t > range[1]) return;
    if (!Number.isFinite(value) || (s.checks?.positive && value<=0)
        || (s.checks?.exclude !== undefined && value===s.checks.exclude)) { s.missing++; return; }
    if (s.health) {
      const h=s.health;
      if (value<s.min) h.minTime=t;
      if (value>s.max) h.maxTime=t;
      if (s.window===window && t>s.lastTime) {
        h.maxGap=Math.max(h.maxGap ?? 0, t-s.lastTime);
        if (s.checks?.counter && value>s.lastValue) h.increases+=value-s.lastValue;
      }
      if (s.window!==window || t>=s.lastTime) {
        s.window=window;
        s.lastTime=t;
        s.lastValue=value;
      }
      for (const [key,op,threshold] of s.checks?.tests || []) {
        if ((op==='lt' && value<threshold) || (op==='gt' && value>threshold)
            || (op==='eq' && value===threshold) || (op==='ne' && value!==threshold)) {
          const hit=h.hits[key] ||= {count:0,first:t,last:t};
          hit.count++;
          hit.first=Math.min(hit.first,t);
          hit.last=Math.max(hit.last,t);
        }
      }
    }
    s.count++;
    const delta = value - s.mean;
    s.mean += delta / s.count;
    s.m2 += delta * (value - s.mean);
    s.min = Math.min(s.min,value);
    s.max = Math.max(s.max,value);
    const bucket = Math.min(799, Math.floor(800 * (t-range[0]) / (range[1]-range[0] || 1)));
    const point = [t,value];
    const b = s.buckets[bucket];
    if (!b) s.buckets[bucket] = [point,point,point,point];
    else {
      b[3] = point;
      if (value < b[1][1]) b[1] = point;
      if (value > b[2][1]) b[2] = point;
    }
  }

  function intervalAt(windows,t) {
    let lo=0, hi=windows.length;
    while (lo<hi) {
      const middle=(lo+hi)>>1;
      if (windows[middle][0]<=t) lo=middle+1; else hi=middle;
    }
    return lo>0 && t<=windows[lo-1][1] ? lo-1 : -1;
  }

  async function series(model, signals, range, progress, options={}) {
    const list = signals.map(signal=>newSeries(signal,options.checks?.[signal.id],Boolean(options.windows)));
    const add = (s,t,value) => {
      const window = options.windows ? intervalAt(options.windows,t) : 0;
      if (window>=0) appendSeries(s,t,value,range,window);
    };
    if (model.scan) {
      const byName = new Map();
      const separation = list.find(s => s.signal.id === SEPARATION);
      const gps = [], positions = [];
      for (const s of list) {
        if (s === separation) continue;
        if (!byName.has(s.signal.stream)) byName.set(s.signal.stream,[]);
        byName.get(s.signal.stream).push(s);
      }
      await scanBinary(model.file,newScan(),(f,v,i) => {
        const requested = byName.get(f.name);
        const match = separation && (f.name === 'GPS' || f.name === 'POS');
        if ((!requested && !match) || f.invalid || !f.time) return;
        const t = shownTime(model,fieldValue(v,i,f.time,1)*f.clock);
        if (t === null) return;
        if (match && t >= range[0]-MATCH_WINDOW && t <= range[1]+MATCH_WINDOW) {
          const get = name => fieldValue(v,i,f.lookup[name]);
          const lat = get('Lat'), lon = get('Lng');
          if (validPosition(lat,lon)) {
            if (f.name === 'POS') positions.push([t,lat,lon]);
            else if (t >= range[0] && t <= range[1] && (get('I') ?? get('Instance') ?? 0) === 0
                && (get('Status') ?? 3) >= 3) gps.push([t,lat,lon]);
          }
        }
        if (requested && t >= range[0] && t <= range[1]) {
          const instance = instanceField(f,model.scan);
          const instanceValue = fieldValue(v,i,instance);
          for (const s of requested) {
            if (s.signal.instance !== null && instanceValue !== s.signal.instance) continue;
            const field = f.lookup[s.signal.field];
            add(s,t,field ? recordValue(model,f,field,v,i) : undefined);
          }
        }
      },progress);
      if (separation) {
        gps.sort((a,b) => a[0]-b[0]);
        positions.sort((a,b) => a[0]-b[0]);
        let index=0;
        for (const fix of gps) {
          const t=fix[0];
          while (index+1<positions.length && Math.abs(positions[index+1][0]-t) <= Math.abs(positions[index][0]-t)) index++;
          const position=positions[index];
          add(separation,t,position && Math.abs(position[0]-t) <= MATCH_WINDOW ? dist(fix,position) : undefined);
        }
      }
    } else if (model.ulog) {
      const byTopic=new Map();
      for (const s of list) {
        const key=s.signal.stream+'['+s.signal.instance+']';
        if (!byTopic.has(key)) byTopic.set(key,[]);
        byTopic.get(key).push(s);
      }
      await scanUlog(model.file,(type,v,at,length,topic)=>{
        if (type!==68 || !topic?.fields) return;
        const requested=byTopic.get(topic.name+'['+topic.multi+']');
        if (!requested) return;
        const timestamp=ulogGet(v,at+2,length-2,topic,'timestamp');
        if (!(timestamp>0)) return;
        const t=shownTime(model,timestamp*1e-6);
        for (const s of requested) add(s,t,ulogGet(v,at+2,length-2,topic,s.signal.field));
      },progress);
    } else {
      await scanText(model.file,model.format,(record,row,t) => {
        const x = model.timeLabel === 'Record number' ? row : shownTime(model,t);
        for (const s of list) add(s,x,valueOf(record[s.signal.field]));
      },progress);
    }
    return list.map(s => ({ signal:s.signal, count:s.count, missing:s.missing, min:s.count ? s.min : null,
      max:s.count ? s.max : null, mean:s.count ? s.mean : null, sd:s.count ? Math.sqrt(Math.max(0,s.m2/s.count)) : null,
      points:s.buckets.flatMap(bucket => [...new Set(bucket)].sort((a,b) => a[0]-b[0])),
      ...(s.health ? {health:s.health} : {}) }));
  }

  async function open(file, progress = () => {}) {
    if (!file.size) throw Error('This file is empty.');
    const peek = new Uint8Array(await file.slice(0,65536).arrayBuffer());
    if ([0x55,0x4c,0x6f,0x67,0x01,0x12,0x35].every((byte,i)=>peek[i]===byte)) {
      return ulogModel(file,peek,progress);
    }
    let binary = false;
    for (let i = 0; i + 2 < peek.length; i++) {
      if (peek[i] === 163 && peek[i+1] === 149 && peek[i+2] === 128) { binary = true; break; }
    }
    if (binary) return binaryModel(file,progress);
    const utf16 = (peek[0] === 255 && peek[1] === 254) || (peek[0] === 254 && peek[1] === 255);
    if (utf16) throw Error('This is UTF-16 text. Save it as UTF-8 before opening.');
    const head = decoder.decode(peek);
    if ((/\.(?:bin|ulg|tlog|raw|db3|mcap|zip|gz)$/i.test(file.name) && peek.includes(0))
        || /[\x00-\x08\x0e-\x1f]/.test(head) || (head.match(/\uFFFD/g) || []).length > Math.max(8,head.length/50)) {
      throw Error('Unsupported binary format. Open an ArduPilot DataFlash BIN or export this log to CSV, JSON Lines, or UTF-8 text.');
    }
    return textModel(file,detectText(head,file.name),progress);
  }

  scope.onmessage = async ({data}) => {
    const { id, kind } = data;
    const progress = ratio => scope.postMessage({ id, kind:'progress', ratio });
    try {
      if (kind === 'open') {
        active = await open(data.file,progress);
        scope.postMessage({ id, kind:'summary', data:summary(active) });
      } else if (kind === 'series' && active) {
        scope.postMessage({ id, kind:'series', data:await series(active,data.signals,data.range,progress,data.options) });
      }
    } catch (error) {
      scope.postMessage({ id, kind:'error', message:error.message });
    }
  };
  return { open, summary, series };
}

if (typeof module !== 'undefined') module.exports = logWorker;
