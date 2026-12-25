// Interactive viewer and dialogs adapted from the portal prototype.
/* eslint-disable */
;(function (window, document) {
  'use strict';
  const specs = window.BVStationSpecs = {
    mini: {name:'Mini', size:[12,12,4], storage:'32GB 内存 / 6TB 存储', capacity:'支持 10～15 份标书同时撰写', team:'适合小型团队'},
    pro: {name:'Pro', size:[18,18,10], storage:'64GB 内存 / 30TB 存储', capacity:'支持 30～40 份标书同时撰写', team:'适合中大型团队'}
  };
  const labels = {both:'双机', mini:specs.mini.name, pro:specs.pro.name};
  const validModel = value => Object.hasOwn(labels, value) ? value : 'both';
  const instances = new WeakMap();
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const degrees = Math.PI / 180;
  const grain = document.createElement('canvas');
  // Same horizontal YIJU outline as the recessed mark on both 2026-12-19 lids.
  const stamp = new Path2D([
    'M0 74 H135 L243 248 L351 74 H486 L302 348 V519 H184 V348 Z',
    'M549 74 H667 V519 H549 Z',
    'M730 352 H841 C844 404 872 428 921 428 C969 428 994 404 994 348 V74 H1112 V345 C1112 467 1044 526 921 526 C799 526 730 467 730 352 Z',
    'M1175 74 H1293 V324 C1293 394 1328 428 1391 428 C1453 428 1488 394 1488 324 V74 H1606 V324 C1606 456 1530 526 1391 526 C1252 526 1175 456 1175 324 Z',
    'M1721 0 H2666 V600 H1721 Z',
    'M1763 31 H1952 L2066 208 L2180 31 H2369 C2299 146 2221 247 2147 352 V569 H1975 V345 Z',
    'M2414 31 H2624 V392 C2624 490 2545 569 2447 569 H2187 L2264 423 H2406 C2437 423 2452 403 2452 368 V190 H2315 Z',
  ].join(' '));
  let grainPattern;
  function prepareTextures() {
    if (grainPattern) return;
    grain.width = grain.height = 192;
    const ctx = grain.getContext('2d');
    const pixels = ctx.createImageData(192, 192);
    let seed = 12;
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const value = seed >>> 31 ? 255 : 0;
      pixels.data.set([value,value,value,(seed >> 16) & 7],i);
    }
    ctx.putImageData(pixels,0,0);
    grainPattern = ctx.createPattern(grain, 'repeat');
  }

  // Local coordinates in the horizontal XZ plane. +Z points toward the front panel.
  // Each point carries the outward normal, including along the rounded corners.
  function outline(radius, inset = 0, step = 12, fins = false) {
    const points = [];
    const r = radius - inset, w = 200 - radius, d = 187 - radius;
    const corners = [[w,d],[w,-d],[-w,-d],[-w,d]];
    for (let j = 0; j < corners.length; j++) {
      const [x,z] = corners[j], [nextX,nextZ] = corners[(j+1)%4];
      const count = Math.ceil(r * Math.PI / 2 / (fins ? step : 3.2));
      function add(t, cx, cz) {
        const a = (j + t) * Math.PI / 2;
        const nx = Math.sin(a), nz = Math.cos(a);
        points.push({x:cx+nx*r, z:cz+nz*r, nx, nz});
      }
      for (let i=0; i<count; i++) add(i/count,x,z);
      const intervals = Math.ceil(Math.hypot(x-nextX,z-nextZ) / step);
      for (let i=0; i<intervals; i++) add(1,x+(nextX-x)*i/intervals,z+(nextZ-z)*i/intervals);
    }
    return points;
  }
  function geometry(pro) {
    const r = pro ? 33 : 80;
    const {size} = specs[pro?'pro':'mini'];
    const fins=pro?outline(r,3,6.6,true):[];
    const cut=p => pro ? 43 + (p.z+187)/374 * (28 + 54*Math.sin(p.x/161)) : 22;
    const d=1.8;
    for (const p of fins) {
      p.left={x:p.x-d*p.nz,z:p.z+d*p.nx};
      p.right={x:p.x+d*p.nz,z:p.z-d*p.nx};
      p.height=cut(p);
    }
    return {
      // X bounds are ±200. Normalize Z and Y to the physical chassis dimensions.
      pro, h:400 * size[2] / size[0],
      shell:outline(r), bottom:pro?outline(r,6):outline(186,60),
      vent:outline(r,pro?3:17), fins, cut
    };
  }
  const devices = {mini:geometry(false), pro:geometry(true)};

  function polygon(points) {
    const path = new Path2D();
    path.moveTo(...points[0]);
    for (let i=1; i<points.length; i++) path.lineTo(...points[i]);
    path.closePath();
    return path;
  }
  function gradient(g, x, y, u, v, stops) {
    const grad = g.createLinearGradient(x,y,u,v);
    for (const [at,c] of stops) grad.addColorStop(at,c);
    return grad;
  }
  function halo(g,x,y,w,h,colors) {
    g.save();
    g.translate(x,y);
    g.scale(w,h);
    const grad = g.createRadialGradient(0,0,0,0,0,1);
    for (const [at,c] of colors) grad.addColorStop(at,c);
    g.fillStyle=grad;
    g.fillRect(-1,-1,2,2);
    g.restore();
  }

  function contactShadow(g,pro,cx,baseline,scale,span,yaw,pitch,dpr) {
    const angle=yaw*degrees, c=Math.cos(angle), s=Math.sin(angle);
    const depth=Math.max(.045,Math.sin(pitch*degrees));
    // Project the Mini's 84 mm circular plinth or Pro's rounded 180 mm base
    // onto the floor. The contact edge rotates with the machine.
    const half=scale*(pro ? .09 : .042);
    const radius=pro ? .015*scale : half;
    const extent=(half-radius)*(Math.abs(c)+Math.abs(s))+radius;
    const y=baseline-depth*extent;
    halo(g,cx,y,span*.62,depth*extent+span*.09,[[0,'#010405ff'],[.53,'#030607b0'],[1,'#03060900']]);
    g.save();
    g.transform(c,-s*depth,s,c*depth,cx,y);
    g.beginPath();
    g.roundRect(-half,-half,half*2,half*2,radius);
    g.fillStyle='#010304eb';
    g.shadowColor='#000000f5';
    g.shadowBlur=Math.max(5,span*.032)*dpr;
    g.fill();
    g.restore();
  }

  // Match the WebGL camera while the model loads or WebGL is unavailable.
  function projectDevice(device, yaw, pitch) {
    const angle = -yaw*degrees, elevation = pitch*degrees;
    const c=Math.cos(angle), s=Math.sin(angle), cp=Math.cos(elevation), sp=Math.sin(elevation);
    function project(x,y,z) {
      z *= 200/187;
      return [x*c-z*s, (x*s+z*c)*sp-y*cp];
    }
    const {shell, h}=device;
    const half = h/2;
    const at = (p,y) => project(p.x,y,p.z);
    const visible = p => s*p.nx+c*p.nz > 0;
    const top=[];
    let left=Infinity,right=-Infinity,up=Infinity,down=-Infinity;
    for (const p of shell) {
      const a=at(p,half), b=at(p,-half);
      top.push(a);
      left=Math.min(left,a[0],b[0]); right=Math.max(right,a[0],b[0]);
      up=Math.min(up,a[1],b[1]); down=Math.max(down,a[1],b[1]);
    }
    return {cos:c,sin:s,device,half,project,at,visible,top,showTop:sp>0,showBottom:sp<0,
      left,right,up,down};
  }

  function paintDevice(g, scene) {
    const {device,half,project,at,visible,top,showTop,showBottom,left,right,up,down}=scene;
    const {pro,shell,vent,bottom,cut}=device;
    const fill = (path,style) => {g.fillStyle=style;g.fill(path)};
    const edge = (path,style,size) => {g.strokeStyle=style;g.lineWidth=size;g.stroke(path)};
    const wall = (ring,low,high) => polygon(ring.map(p=>at(p,high(p))).concat(ring.map(p=>at(p,low(p))).reverse()));
    // Walk the visible perimeter from left to right across the seam.
    function front(ring) {
      const start = ring.findIndex((p,i)=>visible(p) && !visible(ring[(i+ring.length-1)%ring.length]));
      const result=[];
      for (let i=0; i<ring.length; i++) {
        const p=ring[(start+i)%ring.length];
        if (!visible(p)) break;
        result.push(p);
      }
      return result;
    }
    if (!showTop) fill(polygon(shell.map(p=>at(p,cut(p)-half))),'#141515');
    const ankle = polygon(bottom.map(p=>at(p,-half+7)));
    const foot=wall(front(bottom),()=>-half,()=>-half+9);
    fill(ankle,'#090a0b');
    fill(foot,gradient(g,left,0,right,0,[[0,'#090a0a'],[.16,'#262628'],[.42,'#101010'],[1,'#040505']]));
    edge(foot,'#080809',1.6);
    const ribs=front(vent);
    const grill=wall(ribs,()=>-half+6,p=>cut(p)-half+9);
    fill(grill,'#08090a');
    edge(grill,'#090a0a',3);
    // A single normalized gradient follows each rib's projected height.
    const shade=device.ribShade ??= gradient(g,0,0,0,1,[[0,'#131415'],[.35,'#242526'],[.61,'#424244'],[.83,'#1a1b1d'],[1,'#08090a']]);
    const highlights=new Path2D();
    g.fillStyle=shade;
    for (const p of device.fins) {
      if (!visible(p)) continue;
      const b=7-half, a=b+p.height;
      const [x,y]=at(p.left,b),[u,v]=at(p.right,b);
      if (u-x<.48) continue;
      const [tx,ty]=at(p.left,a);
      g.save();
      g.transform(u-x,v-y,tx-x,ty-y,x,y);
      g.fillRect(0,0,1,1);
      g.restore();
      highlights.moveTo(x,y);
      highlights.lineTo(tx,ty);
    }
    edge(highlights,'#77797970',1);
    if (showBottom) {
      const sole=polygon(bottom.map(p=>at(p,-half)));
      fill(sole,'#151617');
      edge(sole,'#373838',1);
    }

    const face=front(shell);
    const body=wall(face,p=>cut(p)-half,()=>half);

    const start=at(face[0],0)[0],end=at(face.at(-1),0)[0];
    const side=g.createLinearGradient(start,0,end,0);
    const span=end-start;
    for (const p of face) {
      const t=clamp((at(p,0)[0]-start)/span,0,1);
      // A large left softbox and two narrow strip lights pick up the machined radii.
      const normal = (p.nx*scene.cos - p.nz*scene.sin);
      const shine = Math.exp(-Math.pow((normal+.79)/.18,2))*52
        + Math.exp(-Math.pow((normal-.64)/.15,2))*31;
      const k=Math.round(40+22*(1-t)**3+10*t**6+shine+9*Math.abs(normal)**6);
      side.addColorStop(t,'rgb('+k+','+(k+4)+','+(k+8)+')');
    }
    fill(body,side);
    edge(body,side,1.2);
    fill(body,gradient(g,0,up,0,down,[[0,'#e1fbff1a'],[.48,'#24242514'],[.75,'#00000038'],[1,'#9398981f']]));
    fill(body,grainPattern);
    if (Math.abs(scene.cos)>.05) {
      const back=scene.cos<0;
      // Restrict the controls to the flat face at grazing angles.
      g.save();
      g.clip(body);
      paintPorts(g,project,back,pro);
      g.restore();
    }
    if (showTop) {
      const cap=polygon(top);
      const lid=gradient(g,left,up,right,down,[[0,'#686e73'],[.16,'#50565a'],[.41,'#33393c'],[.68,'#292d30'],[1,'#40474d']]);
      fill(cap,lid);
      fill(cap,grainPattern);
      const light=gradient(g,left,0,right,0,[[0,'#fffcf9d9'],[.27,'#e7e9ec80'],[.72,'#a3adb156'],[1,'#e3eeeab3']]);
      g.save();
      g.clip(cap);
      edge(cap,'#eef6ff10',10);
      edge(cap,'#f2fffe1f',4);
      g.restore();
      edge(cap,light,1.25);
      {
        const [x,y]=project(0,half,0), [u,v]=project(1,half,0), [w,h]=project(0,half,187/200);
        const k=400*(32/120)/2666;
        g.save();
        g.transform((u-x)*k,(v-y)*k,(w-x)*k,(h-y)*k,x,y);
        g.translate(-1333,-300);
        g.fillStyle='#1a1a1a99';
        g.fill(stamp,'evenodd');
        g.restore();
      }
    }
  }

  function paintPorts(g, project, back, pro) {
    const sign=back?-1:1, z=sign*187;
    function place(x,y,draw) {
      const [cx,cy]=project(x*sign,y,z);
      const [ux,uy]=project((x+1)*sign,y,z);
      const [vx,vy]=project(x*sign,y-1,z);
      g.save();
      g.transform(ux-cx,uy-cy,vx-cx,vy-cy,cx,cy);
      draw();
      g.restore();
    }
    function box(x,y,w,h,r,color,stroke) {
      g.beginPath();
      g.roundRect(x,y,w,h,r);
      g.fillStyle=color;
      g.fill();
      if (stroke) {
        g.lineWidth=1.2;
        g.strokeStyle=stroke;
        g.stroke();
      }
    }
    const bevel=gradient(g,0,-12,0,12,[[0,'#030405'],[.5,'#494743'],[1,'#928778']]);
    const black='#040405';
    function usbC(vertical) {
      if (vertical) g.rotate(Math.PI/2);
      box(-13,-5,26,10,4.8,black,vertical?'#555353':bevel);
      box(-9,-1.2,18,2.4,1.2,'#494747');
    }
    if (!back) {
      if (!pro) {
        for (const x of [-112,-65]) place(x,7,()=>usbC(true));
      }
      place(pro?-160:67,pro?-54:7,()=>{
        const r=pro?10:12;
        g.beginPath();
        g.arc(0,0,r,0,Math.PI*2);
        g.fillStyle=gradient(g,0,-r,0,r,[[0,'#242323'],[1,'#393838']]);
        g.fill();
        g.lineWidth=1.45;
        g.strokeStyle=gradient(g,0,-r,0,r,[[0,'#0b0b0b'],[.68,'#171616'],[1,'#696767']]);
        g.stroke();
        g.beginPath();
        g.arc(0,.45,r*.38,-Math.PI*.3,Math.PI*1.3);
        g.moveTo(0,-r*.49);
        g.lineTo(0,-r*.03);
        g.lineCap='round';
        g.lineWidth=1.25;
        g.strokeStyle='#c3c0bb';
        g.stroke();
      });
      return;
    }
    const y=pro?-7:10;
    if (pro) place(0,y,()=>box(-145,-26,290,52,5,'#17171864','#121213'));
    place(-119,y,()=>{
      box(-12,-12,24,24,12,black,bevel);
      box(-3.5,-3.5,7,7,4,'#837a69');
      box(-1.8,-2.4,3,3,1.5,'#eee1cf');
    });
    place(-62,y,()=>{
      const hdmi=polygon([[-22,-8],[22,-8],[22,3],[15,9],[-15,9],[-22,3]]);
      g.fillStyle=black;
      g.fill(hdmi);
      g.lineWidth=1.6;
      g.strokeStyle='#847d72';
      g.stroke(hdmi);
      box(-16,-3,32,3,1,'#484339');
    });
    place(-4,y,()=>usbC(false));
    place(51,y,()=>{
      box(-22,-10,44,20,2,black,'#746e64');
      box(-18,-5,36,5,1,'#383537');
      for (const x of [-12,-6,6,12]) box(x,5,2,1,0,'#a28862');
    });
    place(115,y,()=>{
      box(-22,-16,44,32,2,'#191a1b',bevel);
      box(-18,-9,36,22,1,black);
      box(-9,-15,18,15,1,black);
      for (let x=-14;x<16;x+=4) box(x,7,1.4,5,0,'#a38a6e');
    });
  }

  function dialogBox(kind,title,contents) {
    const dialog=document.createElement('dialog');
    dialog.className='bvx-dialog bvx-'+kind;
    dialog.setAttribute('aria-label',title);
    dialog.innerHTML='<div class="bvx-inner"><button type="button" class="bvx-close" aria-label="关闭">×</button>'+contents+'</div>';
    document.body.append(dialog);
    dialog.querySelector('.bvx-close').onclick=()=>dialog.close();
    dialog.addEventListener('click',e=>{if (e.target===dialog) dialog.close()});
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.showModal();
    return dialog;
  }
  const models=['mini','pro'];
  const origin={mini:19,pro:-19};
  const mix=(a,b,t)=>a+(b-a)*t;
  let guideSeen=false;

  // Optional synchronous projection and draw hooks. Until the GLB is ready, the
  // canvas illustration uses the same physical scale, pose and contact baseline.
  let glbFactory=null;
  function registerGlbRenderer(factory) {
    if (factory!==null && typeof factory!=='function') throw new TypeError('Expected a renderer factory or null');
    glbFactory=factory;
  }
  function mount(host, options={}) {
    instances.get(host)?.destroy();
    const assets=window.BVBoxAssets;
    const rendered=new Set();
    const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
    const events=new AbortController();
    const listen=(el,type,fn)=>el.addEventListener(type,fn,{signal:events.signal});
    const pose=key=>({yaw:origin[key],pitch:15,targetYaw:origin[key],targetPitch:15,vx:0,vy:0});
    const poses={mini:pose('mini'),pro:pose('pro')};
    let focus=validModel(options.initialModel ?? options.model);
    const compact=options.compact && focus!=='both';
    let turn=null;
    let selected=focus==='both'?'mini':focus;
    const amount=key=>Number(key===focus);
    const blend={mini:amount('mini'),pro:amount('pro')};
    const drags=new Map();
    let zoom=1, targetZoom=1, pinch=null;
    let transition=null, tap=null, ignoreDoubleUntil=0;
    let width=0,height=0,dpr=1,raf=0,last=0,dead=false,glb=null;
    const wrap=document.createElement('div');
    wrap.className='bvx-viewer'+(options.theme==='dark'?'':' bvx-panel');
    wrap.draggable=false;
    wrap.innerHTML=compact ? `
      <div class="bvx-scene" draggable="false">
        <canvas draggable="false" tabindex="0" aria-label="${labels[focus]} 三维模型，拖动或按方向键旋转，Home 复位"></canvas>
        <span class="bvx-hint">拖动可 360° 查看</span>
      </div>` : `
      <div class="bvx-scene" draggable="false">
        <canvas draggable="false" tabindex="0" aria-label="拖动旋转，双击切换单机。按 1 或 2 选择 Mini 或 Pro，方向键旋转，回车放大，Esc 返回，Home 复位"></canvas>
        <div class="bvx-captions">${models.map(key=>
          `<span data-device="${key}">弈举投标工作站 ${labels[key]}<small>${specs[key].size.join(' × ')} cm</small></span>`).join('')}</div>
        ${models.map(key=>`<button type="button" class="bvx-lens" data-device="${key}" aria-label="放大查看 ${labels[key]}" title="放大查看 ${labels[key]}">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6M7 10h6m-3-3v6"/></svg></button>`).join('')}
        <div class="bvx-guide"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 17C-3 12 3 6 12 6s15 6 6 11c-3 1-5 1-9 1m4-4-4 4 4 4M9 2l4 4-4 4"/></svg>拖动分别旋转 · 双击或滚轮放大查看</div>
      </div>
      <div class="bvx-tools" role="group" aria-label="单机缩放" hidden>
        <button type="button" aria-label="缩小" data-step="-0.1">−</button>
        <button type="button" title="重置缩放" data-step="0">100%</button>
        <button type="button" aria-label="放大" data-step="0.1">+</button>
        <button type="button" class="bvx-back" data-bvx-back>← 返回双机对比</button>
      </div>`;
    host.replaceChildren(wrap);
    const scene=wrap.querySelector('.bvx-scene');
    const canvas=scene.querySelector('canvas'), ctx=canvas.getContext('2d');
    const names=scene.querySelectorAll('.bvx-captions span');
    const lenses=scene.querySelectorAll('.bvx-lens');
    const controls=wrap.querySelector('.bvx-tools');
    const percent=controls?.querySelector('[data-step="0"]');
    const back=wrap.querySelector('.bvx-back');
    Object.assign(host.dataset,{glbMini:assets.glbSlots.mini,glbPro:assets.glbSlots.pro,
      glbCoord:assets.glbContract.coord,glbLoaded:'',guideVisible:String(!guideSeen && focus==='both'),view:compact?'front':'3d'});
    function markView(view) {
      if (host.dataset.view===view) return;
      host.dataset.view=view;
      options.onViewChange?.(view);
    }
    function dismissGuide() {
      if (host.dataset.guideVisible==='true') {
        guideSeen=true;
        host.dataset.guideVisible='false';
      }
    }
    function sync(key) {
      const p=poses[key];
      // Keep the residual angle continuous across a full revolution.
      const turns=Math.trunc(p.yaw/360)*360;
      p.yaw-=turns;
      p.targetYaw-=turns;
      p.pitch=clamp(p.pitch,-12,55);
      host.dataset[key+'Yaw']=p.yaw.toFixed(2);
      host.dataset[key+'Pitch']=p.pitch.toFixed(2);
      if (key===selected) {
        host.dataset.yaw=p.yaw.toFixed(2);
        host.dataset.pitch=p.pitch.toFixed(2);
      }
    }
    function syncFocus() {
      host.dataset.focus=host.dataset.model=focus;
      if (controls) controls.hidden=focus==='both';
      for (const lens of lenses) lens.hidden=focus!=='both';
      delete scene.dataset.hover;
      syncZoom();
      for (const key of models) sync(key);
    }
    function syncZoom() {
      host.dataset.zoom=zoom.toFixed(2);
      if (percent) percent.textContent=Math.round(zoom*100)+'%';
    }
    function changeZoom(value) {
      dismissGuide();
      tap=null;
      targetZoom=focus==='both'?clamp(value,.9,1.5):clamp(value,.85,2.25);
      invalidate();
    }
    function renderGlb(key,cx,baseline,bounds,scale) {
      if (!glb) return false;
      const {yaw,pitch,targetYaw,targetPitch,vx,vy}=poses[key];
      // Supersample the fine grille once at rest. During interaction, keep
      // the native pixel ratio for responsive dragging on standard displays.
      const settled=!transition && !turn && zoom===targetZoom && !drags.has(key) &&
        yaw===targetYaw && pitch===targetPitch && !vx && !vy;
      const renderDpr=settled && bounds.width*scale<900 ? 2 : dpr;
      // Leave an antialiasing gutter around the projected silhouette.
      const w=bounds.width*scale+6, h=bounds.height*scale+6;
      ctx.save();
      try {
        ctx.translate(cx-w/2,baseline-h+3);
        if (renderDpr>dpr) ctx.imageSmoothingQuality='high';
        return glb.render({ctx,width:w,height:h,model:key,yaw,pitch,zoom,focus,scale,dpr:renderDpr})===true;
      } catch (error) {
        console.warn('GLB 渲染失败，继续展示交互示意',error);
        glb.destroy?.();
        glb=null;
        rendered.clear();
        return false;
      } finally {ctx.restore()}
    }
    function draw() {
      if (dead || !width || !height) return;
      ctx.setTransform(canvas.width/width,0,0,canvas.height/height,0,0);
      ctx.clearRect(0,0,width,height);
      halo(ctx,width*.5,height*.46,width*.54,height*.48,[[0,'#51988840'],[.65,'#28645f21'],[1,'#1b574c00']]);
      const captionGap=clamp(width*.035,12,24);
      const pairBase=Math.min(height*.64,height-captionGap-78);
      const fullBase=compact?height-40:height-captionGap-48;
      const top=compact?14:54;
      // Fixed metres-to-pixels ratio for both machines, even at independent angles.
      // A 180 mm square with R15 corners spans at most 243 mm on the diagonal.
      const pairScale=Math.max(1,Math.min(width*.47/.244,(pairBase-10)/.268));
      scene.style.setProperty('--guide-y',Math.min(height-14,pairBase+captionGap+61)+'px');
      models.forEach((key,i)=>{
        const name=names[i], t=blend[key], other=blend[models[1-i]];
        const opacity=clamp(1-other*1.65,0,1);
        if (name) name.hidden=!opacity;
        if (!opacity) return;
        const {yaw,pitch}=poses[key];
        const cx=width*(.5+(i?1:-1)*.25*(1-t));
        const projected=glb?.measure?.(key,yaw,pitch);
        const metres=specs[key].size[0]/100/400;
        const fallback=projected?null:projectDevice(devices[key],yaw,pitch);
        const bounds=projected??{width:(fallback.right-fallback.left)*metres,
          height:(fallback.down-fallback.up)*metres};
        const fit=Math.max(1,Math.min(width*.94/bounds.width,(fullBase-top)/bounds.height));
        // Reserve room for magnification. The final 225% step fills the available
        // viewport without sacrificing the corners or covering the captions.
        // Give each standalone card a stable close-up while turning. The home
        // comparison keeps the common physical scale above.
        const cardScale=Math.min(width*.86,(fullBase-top)*1.52)/(key==='mini' ? .17 : .205);
        const full=compact ? Math.min(fit,cardScale)
          : fit*(zoom<=1 ? .78*zoom : mix(.78,1,(zoom-1)/1.25));
        const pair=pairScale*mix(1,1.04,clamp((zoom-1)/.35,0,1));
        const scale=mix(pair,full,t)*(1-other*.2);
        const baseline=mix(pairBase,(top+fullBase+full*bounds.height)/2,t);
        const span=scale*bounds.width;
        const base=mix(pairBase,fullBase,t);
        if (name) {
          name.style.transform='translateX(-50%) translate('+cx+'px,'+(base+captionGap)+'px)';
          name.style.opacity=opacity;
        }
        ctx.save();
        ctx.globalAlpha=opacity;
        contactShadow(ctx,key==='pro',cx,baseline,scale,span,yaw,pitch,dpr);
        if (renderGlb(key,cx,baseline,bounds,scale)) {
          rendered.add(key);
        } else {
          rendered.delete(key);
          prepareTextures();
          const s=fallback??projectDevice(devices[key],yaw,pitch);
          const factor=scale*metres;
          ctx.translate(cx-(s.left+s.right)*factor/2,baseline-s.down*factor);
          ctx.scale(factor,factor);
          paintDevice(ctx,s);
        }
        ctx.restore();
      });
      host.dataset.glbLoaded=models.filter(key=>rendered.has(key)).join(',');
    }
    function tick(time) {
      raf=0;
      if (dead) return;
      const dt=last?clamp((time-last)/1000,0,.064):1/60;
      const follow=1-Math.exp(-28*dt), decay=Math.exp(-5.2*dt);
      last=time;
      if (zoom!==targetZoom) {
        zoom=motion.matches?targetZoom:mix(zoom,targetZoom,1-Math.exp(-dt/.072));
        if (Math.abs(targetZoom-zoom)<.001) zoom=targetZoom;
        else invalidate();
        syncZoom();
      }
      if (transition) {
        const t=clamp((time-transition.start)/480,0,1);
        for (const key of models) blend[key]=mix(transition[key],amount(key),t*t*(3-2*t));
        if (t===1) transition=null;
        else invalidate();
      }
      if (turn) {
        const t=clamp((time-turn.start)/620,0,1);
        const eased=t*t*(3-2*t), p=poses[focus];
        p.yaw=t===1?turn.target:mix(turn.yaw,turn.endYaw,eased);
        p.pitch=mix(turn.pitch,turn.endPitch,eased);
        halt(p);
        sync(focus);
        if (t===1) turn=null;
        else invalidate();
      }
      for (const key of models) {
        const p=poses[key];
        const dragging=drags.has(key);
        if (!dragging && (p.vx || p.vy)) {
          // Integrate the exponential exactly, including the last part of a flick.
          const travel=(1-decay)/5.2;
          p.targetYaw+=p.vx*travel;
          p.targetPitch=tilt(p.targetPitch,p.vy*travel);
          p.vx*=decay; p.vy*=decay;
          if (Math.hypot(p.vx,p.vy)<.25) p.vx=p.vy=0;
        }
        if (p.yaw===p.targetYaw && p.pitch===p.targetPitch && (dragging || (!p.vx && !p.vy))) continue;
        p.yaw+=(p.targetYaw-p.yaw)*follow;
        p.pitch+=(p.targetPitch-p.pitch)*follow;
        if (Math.abs(p.targetYaw-p.yaw)+Math.abs(p.targetPitch-p.pitch)<.004) {
          p.yaw=p.targetYaw; p.pitch=p.targetPitch;
        } else invalidate();
        if (!dragging && (p.vx || p.vy)) invalidate();
        sync(key);
      }
      draw();
      if (!raf) last=0;
    }
    function invalidate() {
      if (!dead && !raf) raf=requestAnimationFrame(tick);
    }
    function resize() {
      width=scene.clientWidth;
      height=scene.clientHeight;
      dpr=Math.min(window.devicePixelRatio||1,2);
      canvas.width=Math.round(width*dpr);
      canvas.height=Math.round(height*dpr);
      invalidate();
    }
    function halt(p) {
      p.vx=p.vy=0;
      p.targetYaw=p.yaw;
      p.targetPitch=p.pitch;
    }
    function tilt(angle,delta) {
      const room=delta>0?55-angle:angle+12;
      return clamp(angle+delta*Math.min(1,room/11),-12,55);
    }
    function stop() {
      for (const {id} of drags.values()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      if (pinch && canvas.hasPointerCapture(pinch.id)) canvas.releasePointerCapture(pinch.id);
      pinch=null;
      drags.clear();
      tap=null;
      for (const key of models) halt(poses[key]);
    }
    function reset() {
      if (dead) return;
      stop();
      turn=null;
      markView(compact?'front':'3d');
      targetZoom=1;
      for (const key of models) {
        if (focus==='both' || focus===key) poses[key]=pose(key);
        sync(key);
      }
      invalidate();
    }
    function setModel(value) {
      if (dead || compact) return;
      const next=validModel(value);
      if (next===focus) return;
      stop();
      dismissGuide();
      focus=next;
      targetZoom=1;
      if (focus!=='both') selected=focus;
      syncFocus();
      transition=motion.matches?null:{...blend,start:performance.now()};
      if (!transition) for (const key of models) blend[key]=amount(key);
      invalidate();
    }
    // Keep the programmatic front / back shortcuts without adding a second UI.
    function setView(value) {
      if (dead || !['front','back','3d'].includes(value)) return;
      if (value==='3d') return reset();
      stop();
      markView(value);
      if (compact) {
        const {yaw,pitch}=poses[focus];
        const target=value==='front'?origin[focus]:180;
        // Choose the shorter arc, also when resuming from a free spin.
        const delta=((target-yaw+540)%360)-180;
        turn={yaw,pitch,target,endYaw:yaw+delta,endPitch:value==='front'?15:9,
          start:performance.now()-(motion.matches?620:0)};
        invalidate();
        return;
      }
      for (const key of models) if (focus==='both' || focus===key) {
        Object.assign(poses[key],{yaw:value==='front'?0:180,pitch:5});
        halt(poses[key]);
        sync(key);
      }
      invalidate();
    }
    function hit(e) {
      if (focus!=='both') return focus;
      const device=e.target.closest('[data-device]')?.dataset.device;
      if (device) return device;
      const rect=canvas.getBoundingClientRect();
      return e.clientX<rect.left+rect.width/2?'mini':'pro';
    }
    function toggle(key) {setModel(focus==='both'?key:'both')}
    if (back) listen(back,'click',()=>{setModel('both');canvas.focus({preventScroll:true})});
    for (const lens of lenses) listen(lens,'click',()=>setModel(lens.dataset.device));
    for (const button of wrap.querySelectorAll('[data-step]')) {
      const step=Number(button.dataset.step);
      listen(button,'click',()=>changeZoom(step?targetZoom+step:1));
    }
    if (!compact) wrap.addEventListener('wheel',e=>{
      if (!e.deltaY) return;
      const both=focus==='both';
      if (both && e.deltaY>0 && targetZoom<=1) return;
      e.preventDefault();
      const pixels=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?height:1);
      const next=targetZoom*Math.exp(clamp(-pixels*.0015,-.25,.25));
      if (both && next>1.35) setModel(hit(e));
      else changeZoom(both?Math.max(1,next):next);
    },{passive:false,signal:events.signal});
    listen(scene,'pointerleave',()=>delete scene.dataset.hover);
    if (!compact) listen(scene,'dblclick',e=>{
      if (e.target.closest('button')) return;
      e.preventDefault();
      if (performance.now()>=ignoreDoubleUntil) toggle(hit(e));
    });
    function capture(e) {
      try { canvas.setPointerCapture(e.pointerId); }
      catch { /* Window listeners keep the gesture alive without capture. */ }
    }
    listen(wrap,'dragstart',e=>e.preventDefault());
    listen(window,'blur',stop);
    listen(scene,'pointerdown',e=>{
      if (e.button!==0 || e.target.closest('button')) return;
      const key=hit(e);
      const first=drags.get(key);
      if (first) {
        if (compact || focus==='both' || pinch || e.pointerType!=='touch' || !first.touch) return;
        capture(e);
        pinch={id:e.pointerId,x:e.clientX,y:e.clientY,zoom:targetZoom,
          distance:Math.max(1,Math.hypot(first.x-e.clientX,first.y-e.clientY))};
        poses[key].vx=poses[key].vy=0;
        tap=null;
        dismissGuide();
        return;
      }
      delete scene.dataset.hover;
      // Catch any residual spin before starting a new gesture on the other half.
      for (const id of models) if (!drags.has(id)) halt(poses[id]);
      selected=key;
      capture(e);
      drags.set(key,{id:e.pointerId,x:e.clientX,y:e.clientY,sx:e.clientX,sy:e.clientY,
        time:e.timeStamp,touch:e.pointerType==='touch',moved:false});
    });
    const activeKey=e=>models.find(key=>drags.get(key)?.id===e.pointerId);
    listen(window,'pointermove',e=>{
      if (pinch && (e.pointerId===pinch.id || activeKey(e))) {
        const first=drags.get(focus);
        const point=e.pointerId===pinch.id?pinch:first;
        point.x=e.clientX; point.y=e.clientY;
        changeZoom(pinch.zoom*Math.hypot(first.x-pinch.x,first.y-pinch.y)/pinch.distance);
        return;
      }
      if (!drags.size && focus==='both' && e.pointerType!=='touch' && scene.contains(e.target)) scene.dataset.hover=hit(e);
      const key=activeKey(e);
      if (!key) return;
      const drag=drags.get(key), p=poses[key];
      if (!drag.moved) {
        if (Math.hypot(e.clientX-drag.sx,e.clientY-drag.sy)<(drag.touch?6:2)) return;
        drag.moved=true;
        turn=null;
        markView('3d');
        tap=null;
        dismissGuide();
      }
      const dt=clamp((e.timeStamp-drag.time)/1000,.001,.08);
      const dx=(e.clientX-drag.x)*.51, dy=(e.clientY-drag.y)*.32;
      p.targetYaw+=dx;
      p.targetPitch=tilt(p.targetPitch,dy);
      const alpha=1-Math.exp(-dt/.046);
      p.vx=mix(p.vx,clamp(dx/dt,-510,510),alpha);
      p.vy=mix(p.vy,clamp(dy/dt,-200,200),alpha);
      drag.x=e.clientX; drag.y=e.clientY; drag.time=e.timeStamp;
      invalidate();
    });
    function release(e) {
      const key=activeKey(e);
      if (pinch && (key || e.pointerId===pinch.id)) {
        ignoreDoubleUntil=performance.now()+500;
        stop();
        return;
      }
      if (!key) return;
      const drag=drags.get(key),p=poses[key];
      drags.delete(key);
      const coast=e.type==='pointerup' && !motion.matches
        ? Math.exp(-Math.max(0,e.timeStamp-drag.time-24)/52) : 0;
      p.vx*=coast; p.vy*=coast;
      const now=performance.now();
      const click=!drag.moved && e.type==='pointerup' && Math.hypot(e.clientX-drag.sx,e.clientY-drag.sy)<=14;
      if (!click) {
        tap=null;
        ignoreDoubleUntil=now+420;
      } else if (tap?.key===key && e.timeStamp-tap.time<=420 && Math.hypot(tap.x-e.clientX,tap.y-e.clientY)<=14) {
        // The browser may emit dblclick immediately after this second pointerup.
        ignoreDoubleUntil=now+500;
        toggle(key);
      } else tap={key,x:e.clientX,y:e.clientY,time:e.timeStamp};
      invalidate();
    }
    for (const event of ['pointerup','pointercancel','lostpointercapture']) listen(window,event,release);
    if (!compact) listen(document,'keydown',e=>{
      if (e.key==='Escape' && focus!=='both' && !document.querySelector('dialog[open]')) setModel('both');
    });
    listen(canvas,'keydown',e=>{
      if (e.key==='1' || e.key==='2') return setModel(e.key==='1'?'mini':'pro');
      if (e.key==='Enter') return toggle(selected);
      if (e.key==='Home') {e.preventDefault();return reset()}
      const delta={ArrowLeft:[-10,0],ArrowRight:[10,0],ArrowUp:[0,5],ArrowDown:[0,-5]}[e.key];
      if (!delta) return;
      e.preventDefault();
      stop();
      turn=null;
      markView('3d');
      dismissGuide();
      poses[selected].yaw+=delta[0];
      poses[selected].pitch=clamp(poses[selected].pitch+delta[1],-12,55);
      halt(poses[selected]);
      sync(selected);
      invalidate();
    });
    if (glbFactory) {
      try { glb=glbFactory({slots:assets.glbSlots,contract:assets.glbContract,invalidate}) }
      catch (error) { console.warn('GLB 初始化失败，继续展示交互示意',error) }
    }
    const observer=new ResizeObserver(resize);
    observer.observe(scene);
    syncFocus();
    resize();
    const instance={
      reset,setModel,setView,
      destroy() {
        if (dead) return;
        dead=true;
        stop();
        cancelAnimationFrame(raf);
        events.abort();
        observer.disconnect();
        wrap.remove();
        for (const key of ['yaw','pitch','model','view','miniYaw','miniPitch','proYaw','proPitch',
          'focus','zoom','guideVisible','glbMini','glbPro','glbCoord','glbLoaded']) delete host.dataset[key];
        instances.delete(host);
        glb?.destroy?.();
      }
    };
    instances.set(host,instance);
    return instance;
  }
  window.BVBox3D={mount,registerGlbRenderer};

  let currentDialog=null;
  const storeKey='bv.box.purchaseIntents';
  function saveIntent(record) {
    try {
      const items=JSON.parse(localStorage.getItem(storeKey)||'[]');
      if (!Array.isArray(items)) return false;
      items.push(record);
      localStorage.setItem(storeKey,JSON.stringify(items));
      return true;
    } catch {return false}
  }
  function createRequestId() {
    if (typeof crypto!=='undefined' && typeof crypto.randomUUID==='function') {
      return crypto.randomUUID();
    }
    return 'req-'+Date.now().toString(36)+'-'+String(crypto.getRandomValues(new Uint32Array(1))[0].toString(16)).padStart(8,'0');
  }
  const storageApiBase=(import.meta.env?.VITE_STORAGE_API_BASE || '').trim().replace(/\/+$/,'');
  function receipt(dialog,record,serverReceiptNo,serverMsg,assets) {
    const form=dialog.querySelector('form');
    const displayNo=serverReceiptNo||record.id;
    form.innerHTML=[
      '<div class="bvx-result" role="status"><span class="bvx-check">✓</span><h2 tabindex="-1">'+(serverReceiptNo?'已收到您的购买咨询':'请联系顾问确认预约')+'</h2>',
      record.modelName ? '<p>'+record.modelName+'</p>' : '',
      '<p>'+(serverReceiptNo?'咨询回执号 ':'意向编号 ')+'<strong>'+displayNo+'</strong></p>',
      '<p>'+(serverMsg||'意向已保存，请联系顾问确认（仅预约沟通，尚未下单或扣款）')+'</p>',
      '<img alt="官方微信客服码"><div>官方微信客服码</div>',
      '<a href="tel:'+assets.hotline+'">'+assets.hotline+'</a>',
      '<button class="bvx-primary" type="button">复制联系方式</button><span aria-live="polite"></span></div>'
    ].join('');
    form.querySelector('img').src=assets.supportQr;
    form.querySelector('h2').focus();
    form.querySelector('button').onclick=async ()=>{
      const status=form.querySelector('[aria-live]');
      try {
        await navigator.clipboard.writeText(assets.hotline);
        status.textContent='已复制咨询热线';
      } catch {
        const sel=window.getSelection();
        sel.selectAllChildren(form.querySelector('a'));
        let ok=false;
        try {ok=document.execCommand('copy')} catch {}
        status.textContent=ok?'已复制咨询热线':'请手动复制上方号码';
      }
    };
  }
  function open(defaultModel='both', plan='api') {
    const model=validModel(defaultModel);
    const assets=window.BVBoxAssets;
    if (currentDialog?.open) {
      currentDialog.querySelector('input[value="'+model+'"]')?.click();
      if (model==='pro') currentDialog.querySelector('input[name="plan"][value="'+(plan==='local'?'local':'api')+'"]')?.click();
      return currentDialog;
    }
    const choices=['mini','pro','both'].map(id=>{
      const title=id==='both'?'暂不确定，请顾问推荐':'弈举投标工作站 '+labels[id];
      const station=specs[id];
      const desc=id==='pro' ? '适合中大型团队<br>可选官方 API / 本地模型版<br>具体配置联系顾问确认' : station ? [station.storage,station.capacity,station.size.join(' × ')+' cm',station.team].join('<br>') : '根据团队场景沟通选型';
      return '<label><input type="radio" name="model" value="'+id+'" '+(id===model?'checked':'')+'>'+
        (id==='both'?'<span class="bvx-help" aria-hidden="true">?</span>':'<img alt="'+labels[id]+'正面设计图" src="'+assets[id+'Front']+'">')+
        '<strong>'+title+'</strong><small>'+desc+'</small></label>';
    }).join('');
    const dialog=dialogBox('buy','立即购买 / 预约部署咨询',[
      '<form><div class="bvx-kicker">弈举投标工作站</div><h2>立即购买 / 预约部署咨询</h2>',
      '<p>联系顾问获取报价</p>',
      '<div class="bvx-choices" role="radiogroup" aria-label="意向机型">'+choices+'</div>',
      '<div class="bvx-plans"><fieldset disabled><legend>Pro 模型部署方案 <em>*</em></legend>',
      '<label><input type="radio" name="plan" value="api" checked required>官方 API 版<small>调用弈举统一多模型 API，即开即用</small></label>',
      '<label><input type="radio" name="plan" value="local">本地模型版<small>支持内网本地部署算力模型，数据与推理不出内网</small></label>',
      '</fieldset></div>',
      '<div class="bvx-fields"><label>企业名称 <em>*</em><input name="company" autocomplete="organization" required maxlength="120" placeholder="请输入企业名称"></label>',
      '<label>联系人 <em>*</em><input name="contact" autocomplete="name" required maxlength="50" placeholder="您的称呼"></label>',
      '<label>联系电话 <em>*</em><input name="phone" type="tel" autocomplete="tel" required maxlength="32" placeholder="手机或固定电话"></label>',
      '<label>预计使用人数 / 场景备注（选填）<textarea name="notes" maxlength="500" rows="2" placeholder="例如，约 10 人协同编审标书"></textarea></label></div>',
      '<div class="bvx-note">'+(storageApiBase?'提交将生成咨询回执号，仅用于顾问回访沟通':'意向仅保存在本机，请联系顾问确认')+'</div>',
      '<div class="bvx-submit-error" role="alert" hidden></div>',
      '<div class="bvx-actions"><a href="tel:'+assets.hotline+'">官方咨询热线 <b>'+assets.hotline+'</b></a>',
      '<button type="submit" class="bvx-primary">保存购买 / 部署意向</button></div></form>'
    ].join(''));
    currentDialog=dialog;
    dialog.addEventListener('close',()=>{if (currentDialog===dialog) currentDialog=null},{once:true});
    const form=dialog.querySelector('form');
    const errorBox=form.querySelector('.bvx-submit-error');
    const submitBtn=form.querySelector('button[type="submit"]');
    let pendingRequestId='';
    let submitting=false;
    function clearError() {
      if (errorBox) {
        errorBox.textContent='';
        errorBox.hidden=true;
      }
    }
    function showError(msg) {
      if (errorBox) {
        errorBox.textContent=msg;
        errorBox.hidden=false;
        errorBox.style.color='#b91c1c';
        errorBox.style.fontSize='13px';
        errorBox.style.marginTop='8px';
      }
    }
    const plans=form.querySelector('.bvx-plans');
    const fieldset=plans.querySelector('fieldset');
    const syncPlans=()=>{
      const isPro=form.elements.model.value==='pro';
      plans.style.display=isPro?'':'none';
      fieldset.disabled=!isPro;
      if (!isPro) fieldset.querySelector('input[value="api"]').checked=true;
    };
    if (plan==='local') fieldset.querySelector('input[value="local"]').checked=true;
    syncPlans();
    form.querySelector('.bvx-choices').addEventListener('change',syncPlans);
    form.addEventListener('input',e=>{
      e.target.setCustomValidity('');
      pendingRequestId='';
      clearError();
    });
    form.addEventListener('change',()=>{
      pendingRequestId='';
      clearError();
    });
    form.addEventListener('submit',async e=>{
      e.preventDefault();
      if (submitting) return;
      clearError();
      for (const input of form.querySelectorAll('[required]')) {
        input.value=input.value.trim();
        if (!input.value) input.setCustomValidity('请填写'+input.parentElement.firstChild.textContent.trim());
        else if (input.type==='tel' && (!/^\+?[\d ()-]+(?:转\d+)?$/.test(input.value) || input.value.replace(/\D/g,'').length<6)) {
          input.setCustomValidity('请输入有效的联系电话');
        }
      }
      if (!form.reportValidity()) return;
      const formObj=Object.fromEntries(new FormData(form));
      const deployMode=formObj.model==='pro' ? (formObj.plan==='local' ? 'local_model' : 'api') : null;
      const requestId=pendingRequestId||createRequestId();
      pendingRequestId=requestId;
      const record={
        ...formObj,
        deploy_mode:deployMode,
        notes:String(formObj.notes||'').trim(),
        createdAt:new Date().toISOString(),
        id:'BV-'+Date.now().toString(36).toUpperCase()+'-'+String(crypto.getRandomValues(new Uint16Array(1))[0]).padStart(5,'0'),
      };
      if (record.model==='pro') {
        record.modelName='弈举投标工作站 Pro（'+(deployMode==='local_model'?'本地模型版':'官方 API 版')+'）';
      }
      if (!storageApiBase) {
        const saved=saveIntent(record);
        pendingRequestId='';
        receipt(
          dialog,
          record,
          '',
          saved ? '意向仅保存在本机，请联系顾问确认' : '本机保存失败，请联系顾问确认',
          assets
        );
        return;
      }
      submitting=true;
      const prevBtnText=submitBtn?submitBtn.textContent:'保存购买 / 部署意向';
      if (submitBtn) {
        submitBtn.disabled=true;
        submitBtn.textContent='提交中…';
      }
      try {
        const resp=await fetch(storageApiBase+'/purchase-inquiries',{
          method:'POST',
          headers:{
            'Content-Type':'application/json',
            'Idempotency-Key':requestId,
          },
          cache:'no-store',
          credentials:'omit',
          body:JSON.stringify({
            request_id:requestId,
            model:record.model,
            deploy_mode:deployMode,
            company:record.company,
            contact:record.contact,
            phone:record.phone,
            notes:record.notes,
            client_intent_id:record.id,
            client_created_at:record.createdAt,
          }),
        });
        const data=await resp.json().catch(()=>({}));
        if (!resp.ok || !data?.ok || !data?.receipt_no) {
          showError('提交失败：'+(data?.error||('服务返回 HTTP '+resp.status))+'。您的输入已保留，请检查后重试。');
          return;
        }
        record.receipt_no=data.receipt_no;
        saveIntent(record);
        pendingRequestId='';
        receipt(dialog,record,data.receipt_no,data.message,assets);
      } catch {
        showError('提交失败：暂时无法连接咨询登记服务，您的输入已保留，请稍后重试。');
      } finally {
        submitting=false;
        if (submitBtn && dialog.contains(submitBtn)) {
          submitBtn.disabled=false;
          submitBtn.textContent=prevBtnText;
        }
      }
    });
    return dialog;
  }
  window.BVBuyModal={open,close:()=>currentDialog?.close()};
  // The demo is a function of playback time, so seeking and pausing also control
  // the animations inside the product, including the file list and typed response.
  const chapters=[
    ['标讯与解压','免费查标 & 助手自动拆包'],
    ['招标解析','招标解析 & 否决项自动预警'],
    ['选材核稿','6 步选材 & 目录智能核稿'],
    ['智能撰写','标书智能撰写 & 原文同屏对照']
  ];
  const chapterLength=12, duration=chapters.length*chapterLength;
  const timecode=seconds=>'00:'+String(Math.floor(seconds)).padStart(2,'0');
  const unit=n=>clamp(n,0,1);
  const steps=['选择产品及厂家','拟派人员','选定业绩','补充材料','确认主观章节','核稿并确认目录'];
  const files=['招标公告及投标邀请书.pdf','投标人须知及评标办法.pdf','商务合同通用及专用条款.docx',
    '包 16 专用技术规范书.docx','分项报价明细表.xlsx'];
  const response='我方采用统一解析引擎处理流式与版式文档，结合规则匹配与上下文识别，对复合涉密特征逐项检测。验收时按不低于 99.2% 的检出率要求进行验证。';
  function demoScene(index) {
    switch (index) {
      case 0: return `
        <div class="bvx-market">
          <strong>国网标讯大厅</strong>
          <div class="bvx-query"><span>482613</span><b>搜索标讯</b></div>
          <div data-at="1.4"><small>招标公告　 /　 482613</small>
            <strong>国网信通中心 2026 年第五次物资公开招标采购</strong>
            <div class="bvx-row">482613-2303　安全软件</div>
            <div class="bvx-row bvx-chosen">包 16　保密检查技术完善提升</div>
          </div>
        </div>
        <div class="bvx-extract">
          <strong>弈举投标助手 <small>办公电脑端</small></strong>
          <div class="bvx-status"><b data-count></b><div class="bvx-meter"><i></i></div></div>
          <b>⌄　包 16.zip　/　采购文件</b>
          ${files.map((f,i)=>`<div class="bvx-file" data-at="${4.7+i*1.18}"><span>✓</span>${f}</div>`).join('')}
        </div>`;
      case 1: return `
        <div class="bvx-compare">
          <strong>标包对比 <small>482613-2303　安全软件</small></strong>
          <div class="bvx-pack"><b>包 15　 终端敏感数据态势监测</b>
            交付周期　10 个月　　 质保期　36 个月</div>
          <div class="bvx-pack"><b>包 16　 保密检查技术完善提升</b>
            交付周期　12 个月　　 质保期　36 个月</div>
          <div class="bvx-warning" data-at="3.5">★ 否决项　 强制参数负偏离</div>
        </div>
        <div class="bvx-proof">
          <strong>招标文件原文 <small>评标办法</small></strong>
          <div data-at=".6">包 15　终端敏感文件实时识别率 ≥98.5%，CPU 峰值占用率 ≤5%。</div>
          <div data-at="2.6">包 16　<mark data-mark="4">4 项 ★ 强制参数任一负偏离</mark>或<mark data-mark="7">缺电子签章《投标承诺函》</mark>均直接否决投标。</div>
        </div>`;
      case 2: return `
        <div class="bvx-steps"><strong>选材与目录</strong>
          ${steps.map((step,i)=>`<div class="bvx-row"><b>${i+1}</b>${step}</div>`).join('')}
        </div>
        <div class="bvx-library">
          <strong>企业资料库 <small>包 16　/　按匹配度排序</small></strong>
          <div class="bvx-row" data-at=".2">保密审查引擎组件 <b>匹配度 99%</b></div>
          <div class="bvx-row" data-at="2">技术负责人 · 数据安全 <b>匹配度 94%</b></div>
          <div class="bvx-row" data-at="4">保密检查系统验收证明 <b>匹配度 89%</b></div>
          <div class="bvx-upload" data-at="5.4">第三方检测报告 <b></b></div>
          <div class="bvx-status" data-at="9.6">✓　目录核稿完成　 /　 商务文件 · 技术文件 · 报价文件</div>
        </div>`;
      case 3: return `
        <div class="bvx-paper"><small>技术响应文件　　　　　　　　　　　包 16</small>
          <strong>2.3　涉密特征检出率</strong>
          <div data-response></div><span class="bvx-bookmark">原文</span>
        </div>
        <div class="bvx-source">
          <strong>招标原文</strong>
          <small>第三卷　 /　 专用技术规范书</small>
          <div><mark data-mark=".5">★ 2　流式 / 版式文档复合涉密特征检出率 ≥99.2%。</mark></div>
          <b data-at="9.8">✓　已定位对应条款</b>
        </div>`;
    }
  }
  function paintDemo(frame,index,local,reduced) {
    const find=sel=>frame.querySelector(sel);
    const all=sel=>frame.querySelectorAll(sel);
    const entrance=reduced?1:unit(local/.68);
    frame.style.setProperty('--entry',entrance);
    for (const el of all('[data-at]')) {
      const t=unit((local-Number(el.dataset.at))/.5);
      el.style.opacity=t;
      if (!reduced) el.style.transform='translateY('+((1-t)**2*1.2)+'cqw)';
    }
    for (const el of all('[data-mark]')) {
      el.style.backgroundSize=(unit((local-Number(el.dataset.mark))/1.7)*100)+'% 100%';
    }
    if (index===0) {
      const done=clamp(Math.floor((local-4.7)/1.18)+1,0,5);
      find('.bvx-query span').textContent='482613'.slice(0,Math.min(6,1+Math.floor(local*5)));
      find('[data-count]').textContent=local<2.4?'正在连接弈举投标助手':local<4.7?'助手已连接　·　下载中':
        done===5?'多层解压完成　·　5 份文件':'多层解压中　·　'+done+' / 5';
      find('.bvx-meter i').style.transform='scaleX('+unit((local-2.4)/7)+')';
    } else if (index===1) {
      all('.bvx-pack').forEach((el,i)=>el.classList.toggle('bvx-chosen',i===Number(local>=2.6)));
    } else if (index===2) {
      const step=Math.min(5,Math.floor(local/2));
      all('.bvx-steps .bvx-row').forEach((el,i)=>{
        el.classList.toggle('bvx-chosen',i===step);
        el.firstChild.textContent=i<step?'✓':i+1;
      });
      find('.bvx-upload').classList.toggle('bvx-warning',local<7.8);
      find('.bvx-upload b').textContent=local<7.8?'● 缺件　补传 ↑':'✓ 已补传';
    } else {
      find('[data-response]').textContent=response.slice(0,Math.ceil(response.length*unit((local-.6)/8.9)));
    }
  }
  function startDemo(root,startChapter) {
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
    root.innerHTML=`
      <div class="bvx-film">
        <div class="bvx-stamp">弈举投标工作站　/　产品介绍视频</div>
        <div class="bvx-frame"></div>
      </div>
      <div class="bvx-transport">
        <button type="button" class="bvx-play" aria-label="暂停"></button>
        <input aria-label="播放进度" type="range" min="0" max="${duration}" step="0.01" value="0">
        <span class="bvx-clock"></span>
      </div>
      <div class="bvx-chapters" role="group" aria-label="跳转章节">
        ${chapters.map(([label],i)=>`<button type="button" data-chapter="${i}"><span>${timecode(i*chapterLength)}</span>${label}</button>`).join('')}
      </div>`;
    const frame=root.querySelector('.bvx-frame'), play=root.querySelector('.bvx-play');
    const bar=root.querySelector('input'), clock=root.querySelector('.bvx-clock');
    const buttons=root.querySelectorAll('[data-chapter]');
    let position=startChapter*chapterLength, active=-1, originTime, raf=0, playing=false, scrubbing=false;
    function paint() {
      const index=Math.min(chapters.length-1,Math.floor(position/chapterLength));
      if (index!==active) {
        active=index;
        root.dataset.activeChapter=index;
        buttons.forEach((btn,i)=>btn.setAttribute('aria-pressed',String(i===index)));
        frame.innerHTML=`<div class="bvx-headline"><span>0${index+1}</span>${chapters[index][1]}</div>
          <div class="bvx-demo">${demoScene(index)}</div>`;
      }
      paintDemo(frame,index,position-index*chapterLength,reduced);
      const time=timecode(position)+' / '+timecode(duration);
      if (clock.textContent!==time) {
        clock.textContent=time;
        bar.setAttribute('aria-valuetext',time);
      }
      bar.value=position;
      bar.style.setProperty('--pos',(position/duration*100)+'%');
    }
    function tick(now) {
      raf=0;
      position=clamp((now-originTime)/1000,0,duration);
      paint();
      if (position>=duration) setPlaying(false);
      else raf=requestAnimationFrame(tick);
    }
    function schedule() {
      cancelAnimationFrame(raf);
      originTime=performance.now()-position*1000;
      if (playing && !scrubbing) raf=requestAnimationFrame(tick);
    }
    function setPlaying(value) {
      playing=value;
      root.dataset.playing=String(value);
      play.setAttribute('aria-label',value?'暂停':position===duration?'重新播放':'播放');
      play.innerHTML='<svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="'+
        (value?'M4 3h4v14H4zM12 3h4v14h-4z':'M5 2v16l13-8z')+'"/></svg>';
      schedule();
    }
    function toggle() {
      if (!playing && position>=duration) {position=0;paint()}
      setPlaying(!playing);
    }
    play.onclick=toggle;
    frame.onclick=toggle;
    bar.onpointerdown=e=>{
      if (e.button!==0) return;
      bar.setPointerCapture(e.pointerId);
      scrubbing=true;
      schedule();
    };
    function resume() {scrubbing=false;schedule()}
    bar.onpointerup=bar.onpointercancel=bar.onlostpointercapture=resume;
    bar.oninput=()=>{position=Number(bar.value);paint();setPlaying(playing && position<duration)};
    buttons.forEach((btn,i)=>btn.onclick=()=>{
      position=i*chapterLength;
      paint();
      setPlaying(true);
    });
    paint();
    setPlaying(true);
    return ()=>cancelAnimationFrame(raf);
  }

  let theater=null,videoSrc='';
  function closeVideo() {
    if (!theater) return;
    const {dialog,stop}=theater;
    theater.stop=()=>{};
    theater=null;
    stop();
    dialog.close();
  }
  function openVideo(startChapter=0) {
    const index=clamp(Math.trunc(Number(startChapter))||0,0,chapters.length-1);
    if (!theater?.dialog.open) {
      const dialog=dialogBox('video','产品介绍视频',
        '<div class="bvx-player"></div><button type="button" class="bvx-purchase">立即购买</button>');
      const session={dialog,stop:()=>{}};
      theater=session;
      dialog.addEventListener('close',()=>{
        session.stop();
        if (theater===session) theater=null;
      },{once:true});
      dialog.querySelector('.bvx-purchase').onclick=()=>{closeVideo();window.BVBuyModal.open('both')};
    }
    const {dialog,stop}=theater;
    stop();
    const root=dialog.querySelector('.bvx-player');
    dialog.classList.toggle('bvx-native',!!videoSrc);
    if (videoSrc) {
      root.innerHTML='<video controls autoplay playsinline aria-label="产品介绍视频"></video>';
      delete root.dataset.activeChapter;
      delete root.dataset.playing;
      const video=root.firstChild;
      if (index) video.onloadedmetadata=()=>{video.currentTime=Math.min(video.duration,index*chapterLength)};
      video.onerror=()=>{
        if (theater?.dialog!==dialog || root.firstChild!==video) return;
        const chapter=video.currentTime?Math.min(chapters.length-1,Math.floor(video.currentTime/chapterLength)):index;
        theater.stop();
        dialog.classList.remove('bvx-native');
        theater.stop=startDemo(root,chapter);
      };
      theater.stop=()=>{
        video.onerror=video.onloadedmetadata=null;
        video.pause();
        video.removeAttribute('src');
        video.load();
      };
      video.src=videoSrc;
    } else theater.stop=startDemo(root,index);
    return dialog;
  }
  function setVideoSrc(url) {
    videoSrc=String(url??'').trim();
    if (theater?.dialog.open) openVideo();
  }
  window.BVVideoModal={open:openVideo,close:closeVideo,setVideoSrc};
  // A standalone product page may be mounted without the core video callback.
  document.addEventListener('click',e=>{
    if (!e.defaultPrevented && !theater?.dialog.open && e.target.closest?.('.bvp-product-root button[data-video]')) openVideo();
  });
})(window,document);
