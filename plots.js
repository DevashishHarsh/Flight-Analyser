const Plot = (() => {
  const COLORS = ['#ff5366','#f6eef0','#b5a9b1','#f598a5'];
  const MONO = '11px ui-monospace, Consolas, monospace';
  const TEXT = '#c9c2c8';
  const GRID = '#302b30';
  const number = (n, digits = 3) => Number.isFinite(n)
    ? (n !== 0 && (Math.abs(n) < .001 || Math.abs(n) >= 1e7) ? n.toExponential(2) : Number(n.toPrecision(digits)).toString())
    : '—';
  const clamp = (v,a,b) => Math.max(a,Math.min(b,v));

  function canvasContext(canvas) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return null;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w*dpr) || canvas.height !== Math.round(h*dpr)) {
      canvas.width = Math.round(w*dpr);
      canvas.height = Math.round(h*dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);
    ctx.font = MONO;
    ctx.lineWidth = 1;
    return {ctx,w,h};
  }

  function line(ctx,x1,y1,x2,y2,color,width=1) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x1,y1);
    ctx.lineTo(x2,y2);
    ctx.stroke();
  }

  function nearest(points,t) {
    if (!points.length || !Number.isFinite(t)) return null;
    let lo=0, hi=points.length-1;
    while (lo < hi) {
      const mid = (lo+hi)>>1;
      if (points[mid][0] < t) lo=mid+1; else hi=mid;
    }
    return lo && Math.abs(points[lo-1][0]-t) <= Math.abs(points[lo][0]-t) ? points[lo-1] : points[lo];
  }

  function ticks(min,max,divisions) {
    const raw = (max-min)/divisions;
    if (raw <= 0 || !Number.isFinite(raw)) return [min];
    const scale = 10 ** Math.floor(Math.log10(raw));
    const step = ([1,2,5,10].find(n => n >= raw/scale) || 1)*scale;
    const result = [];
    for (let i = Math.ceil(min/step); i <= Math.floor(max/step) && result.length < 32; i++) result.push(i*step);
    return result;
  }

  function chart(canvas, series, options) {
    let drag, xVal;
    let cursor = options.cursor;
    const points = series.points;
    // Typical displayed spacing is used only to avoid bridging long recording gaps.
    let typical = 0;
    if (points.length > 1) {
      const gaps = [];
      for (let i=1;i<points.length;i++) {
        const gap = points[i][0]-points[i-1][0];
        if (gap > 0) gaps.push(gap);
      }
      gaps.sort((a,b) => a-b);
      typical = gaps[gaps.length>>1] || 0;
    }
    const range = options.range;
    function draw() {
      const frame = canvasContext(canvas);
      if (!frame) return;
      const { ctx,w,h } = frame;
      const left = 52, right = w-14, top = 13, bottom = h-26;
      if (right <= left) return;
      if (!points.length) {
        ctx.fillStyle = TEXT;
        ctx.fillText('No finite samples in this range',14,h/2);
        return;
      }
      const span = Math.max(1e-9,range[1]-range[0]);
      const pad = (series.max-series.min)*.06 || Math.max(Math.abs(series.max)*.03,1e-6);
      const min = series.min-pad, max = series.max+pad;
      const px = t => left+(t-range[0])/span*(right-left);
      const py = value => bottom-(value-min)/(max-min)*(bottom-top);
      xVal = x => range[0]+clamp((x-left)/(right-left),0,1)*span;

      for (const [start,end] of options.armed) {
        if (end < range[0] || start > range[1]) continue;
        const a=clamp(px(start),left,right), b=clamp(px(end),left,right);
        ctx.fillStyle = '#ff536612';
        ctx.fillRect(a,top,b-a,bottom-top);
      }
      ctx.fillStyle = TEXT;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const v of ticks(min,max,4)) {
        const y=py(v);
        line(ctx,left,y,right,y,GRID);
        ctx.fillText(number(v,4),left-5,y);
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const v of ticks(...range,Math.max(2,Math.floor((right-left)/75)))) {
        const x=px(v);
        line(ctx,x,top,x,bottom,GRID);
        ctx.fillText(number(v,6),x,bottom+6);
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(left-1,top-1,right-left+2,bottom-top+2);
      ctx.clip();
      ctx.strokeStyle=options.color;
      ctx.fillStyle=options.color;
      ctx.lineWidth=1.55;
      ctx.beginPath();
      let prev;
      for (const [t,value] of points) {
        const x=px(t), y=py(value);
        if (prev === undefined || t-prev > Math.max(options.recordAxis ? 3 : 2,typical*12)) ctx.moveTo(x,y);
        else ctx.lineTo(x,y);
        prev=t;
      }
      ctx.stroke();
      if (points.length <= 50) {
        for (const p of points) {
          ctx.beginPath();
          ctx.arc(px(p[0]),py(p[1]),2.4,0,Math.PI*2);
          ctx.fill();
        }
      }
      if (drag) {
        ctx.fillStyle = '#ff536633';
        const a = clamp(drag[0],left,right), b=clamp(drag[1],left,right);
        ctx.fillRect(Math.min(a,b),top,Math.abs(a-b),bottom-top);
      }
      ctx.restore();
      if (Number.isFinite(cursor) && cursor >= range[0] && cursor <= range[1]) {
        const x=px(cursor);
        line(ctx,x,top,x,bottom,'#f4e9ef');
        const point=nearest(points,cursor);
        if (point) {
          const value = `${number(point[1],6)}${series.signal.unit ? ' '+series.signal.unit : ''}  @  ${number(point[0],7)}`;
          const width=ctx.measureText(value).width+12;
          const labelX=clamp(x+7,left,Math.max(left,right-width));
          ctx.fillStyle='#3a262c';
          ctx.fillRect(labelX,top+3,width,21);
          ctx.fillStyle='#fff';
          ctx.textBaseline='middle';
          ctx.textAlign='left';
          ctx.fillText(value,labelX+6,top+13.5);
          ctx.beginPath();
          ctx.fillStyle=options.color;
          ctx.arc(px(point[0]),py(point[1]),3.4,0,Math.PI*2);
          ctx.fill();
        }
      }
    }
    const mouseX = event => event.clientX - canvas.getBoundingClientRect().left;
    canvas.addEventListener('pointerdown',event => {
      if (!xVal || !points.length || event.button !== 0) return;
      drag = [mouseX(event),mouseX(event)];
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove',event => {
      if (!xVal || !points.length) return;
      const x = mouseX(event);
      if (drag) { drag[1] = x; draw(); }
      else options.onCursor(xVal(x));
    });
    canvas.addEventListener('pointerup',event => {
      if (!drag || !xVal) return;
      const first = drag[0], second = mouseX(event);
      drag = null;
      if (Math.abs(second-first) > 8) options.onRange([xVal(Math.min(first,second)),xVal(Math.max(first,second))]);
      else options.onCursor(xVal(second));
      draw();
    });
    canvas.addEventListener('pointercancel',() => { drag=null; draw(); });
    canvas.addEventListener('keydown',event => {
      if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const step = options.recordAxis ? 1 : (range[1]-range[0])/100;
      options.onCursor(clamp((cursor ?? range[0]) + (event.key === 'ArrowLeft' ? -step : step),...range));
    });
    return { draw, cursor(t) { cursor=t; draw(); } };
  }

  function map(canvas, onCursor) {
    let options, activeRoutes=[], screen=[], center, zoom=1, pan=[0,0], drag=null, moved=false, fitScale=1;
    let cursor=null;
    const earth = 6371000, rad = Math.PI/180;
    const wrapped = lon => ((lon + 540) % 360) - 180;
    function viewport() {
      const view=canvas.getBoundingClientRect();
      return [view.width, view.height];
    }
    function activePoints() {
      if (!options) return [];
      return options.routes.flatMap(r => r.visible ? r.points : []);
    }
    function project(p) {
      return [wrapped(p[2]-center.lon)*rad*earth*center.cos,(p[1]-center.lat)*rad*earth];
    }
    function fit() {
      const all = activePoints();
      zoom=1;
      pan=[0,0];
      if (!all.length) { center=null; draw(); return; }
      center={lat:all[0][1],lon:all[0][2],cos:Math.max(.001,Math.cos(all[0][1]*rad)),x:0,y:0};
      let xmin=Infinity,xmax=-Infinity,ymin=Infinity,ymax=-Infinity;
      for (const point of all) {
        const [x,y]=project(point);
        xmin=Math.min(xmin,x); xmax=Math.max(xmax,x);
        ymin=Math.min(ymin,y); ymax=Math.max(ymax,y);
      }
      center.x=(xmin+xmax)/2;
      center.y=(ymin+ymax)/2;
      const [w,h]=viewport();
      fitScale=Math.max(.000001,Math.min(Math.max(30,w-85)/Math.max(8,xmax-xmin),Math.max(30,h-80)/Math.max(8,ymax-ymin)));
      draw();
    }
    function draw() {
      const frame=canvasContext(canvas);
      if (!frame) return;
      const {ctx,w,h}=frame;
      screen=[];
      if (!center) {
        ctx.textAlign='center';
        ctx.fillStyle=TEXT;
        ctx.fillText('No valid coordinates in this view',w/2,h/2);
        return;
      }
      const scale=fitScale*zoom, originX=w/2+pan[0], originY=h/2+pan[1];
      const display = p => {
        const [x,y]=project(p);
        return [originX+(x-center.x)*scale,originY-(y-center.y)*scale];
      };
      const grid=ticks(0,320/scale,4)[1] || 80/scale;
      const step=grid*scale;
      const xStart=((originX-center.x*scale)%step+step)%step;
      const yStart=((originY+center.y*scale)%step+step)%step;
      for (let x=xStart;x<w;x+=step) line(ctx,x,0,x,h,GRID);
      for (let y=yStart;y<h;y+=step) line(ctx,0,y,w,y,GRID);
      activeRoutes = options.routes.filter(r=>r.visible && r.points.length);
      for (const route of activeRoutes) {
        const positions=route.points.map(p => [p,...display(p)]);
        ctx.strokeStyle=route.color;
        ctx.lineWidth=route.mission ? 1.6 : 2.1;
        if (route.mission) ctx.setLineDash([5,5]);
        ctx.beginPath();
        let previous;
        for (const [p,x,y] of positions) {
          if (!previous || p[4] !== previous[4]) ctx.moveTo(x,y);
          else ctx.lineTo(x,y);
          previous=p;
          if (x>=0 && y>=0 && x<=w && y<=h && p[0] !== null) screen.push([p,x,y]);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle=route.color;
        if (route.mission) {
          ctx.textAlign='left';
          for (const [p,x,y] of positions) {
            ctx.fillRect(x-3,y-3,6,6);
            ctx.fillText('WP '+p[5],x+6,y-6);
          }
        } else {
          const [,x,y]=positions[0], [,xe,ye]=positions.at(-1);
          ctx.beginPath();
          ctx.arc(x,y,4,0,Math.PI*2);
          ctx.strokeStyle=route.color;
          ctx.stroke();
          ctx.fillRect(xe-3,ye-3,6,6);
          const point=nearest(route.points,cursor);
          if (point && Math.abs(point[0]-cursor) <= (options.recordAxis ? 6 : 5)) {
            const [cx,cy]=display(point);
            ctx.fillStyle='#fff3f5';
            ctx.beginPath();
            ctx.arc(cx,cy,4.3,0,Math.PI*2);
            ctx.fill();
            ctx.strokeStyle=route.color;
            ctx.stroke();
          }
        }
      }
      ctx.fillStyle=TEXT;
      ctx.textAlign='center';
      ctx.textBaseline='middle';
      ctx.fillText('N',w-25,15);
      line(ctx,w-25,42,w-25,25,TEXT,1.4);
      line(ctx,w-25,25,w-29,31,TEXT,1.4);
      line(ctx,w-25,25,w-21,31,TEXT,1.4);
      ctx.fillStyle='#101012';
      ctx.fillRect(10,h-41,Math.max(60,step+12),32);
      line(ctx,16,h-14,16+step,h-14,TEXT,1.5);
      line(ctx,16,h-17,16,h-12,TEXT);
      line(ctx,16+step,h-17,16+step,h-12,TEXT);
      ctx.fillStyle=TEXT;
      ctx.textAlign='left';
      ctx.fillText(grid >= 1000 ? `${number(grid/1000)} km` : `${number(grid)} m`,16,h-27);
    }
    const local = e => { const b=canvas.getBoundingClientRect(); return [e.clientX-b.left,e.clientY-b.top]; };
    canvas.addEventListener('pointerdown',e => {
      if (!center || e.button !== 0) return;
      drag=[...local(e),...pan];
      moved=false;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove',e => {
      if (!drag) return;
      const [x,y]=local(e);
      if (Math.hypot(x-drag[0],y-drag[1]) > 4) moved=true;
      if (moved) { pan=[drag[2]+x-drag[0],drag[3]+y-drag[1]]; draw(); }
    });
    canvas.addEventListener('pointerup',e => {
      if (!drag) return;
      drag=null;
      if (moved) return;
      const [x,y]=local(e);
      let pick, distance=18**2;
      for (const [p,px,py] of screen) {
        const d=(px-x)**2+(py-y)**2;
        if (d<distance) { pick=p; distance=d; }
      }
      if (pick) onCursor(pick[0],pick);
    });
    canvas.addEventListener('pointercancel',() => { drag=null; });
    return {
      fit, zoom(factor) { zoom=clamp(zoom*factor,.05,120); draw(); },
      update(data) { options=data; fit(); },
      cursor(t) { cursor=t; draw(); }
    };
  }

  return { chart, map, COLORS, number };
})();
