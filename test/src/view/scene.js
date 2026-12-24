// 场景层：微缩剖面娃娃屋主场景（A8）
// 绘制顺序：背景（含墙/地/窗/墙脚阴影） → drawWorld（墙挂 → 按 footY 排序的部件/家具/鼠 + 跑轮内外层 + 纸箱内外层） → 前缘矮栏 → 光照 → 名牌/HUD
window.HZ = window.HZ || {};

HZ.Scene = (function () {
  const VW = 640;
  const VH = 360;

  // 场景分区（A8 微缩剖面娃娃屋：后墙 y=48..138，地面 y=138..328，前缘矮栏 y=317..332）
  const BANDS = {
    wallBottom: 138,    // 后墙脚与木屑地面交界
    fenceTop: 317,      // 前景矮栏立柱顶端
    grassTop: 332,      // 草地起始行
    groundLine: 266     // 鼠鼠默认落地线
  };

  // 固定物件摆放表：保留 A1/A4 的 h 与 w/h 比例（66/29/18/78/61 宽不变）
  // hit：A4 独立热区 spec，不随视觉微调改动
  const PLACEMENTS = [
    { id: 'wheel',   asset: 'wheel',   h: 84,  cx: 106, baseY: 218, standX: 154, standY: 226, label: '跑轮',
      hit: { shape: 'ellipse', x: 0.02, y: 0.02, w: 0.96, h: 0.94 } },
    { id: 'bowl',    asset: 'bowl',    h: 23,  cx: 200, baseY: 268, standX: 158, standY: 280, label: '食盆',
      hit: { shape: 'ellipse', x: 0.05, y: 0.05, w: 0.90, h: 0.90, minW: 44, minH: 44 } },
    { id: 'bottle',  asset: 'bottle',  h: 59,  cx: 296, baseY: 218, standX: 256, standY: 230, label: '水瓶',
      hit: { shape: 'rect', x: 0.18, y: 0.02, w: 0.64, h: 0.96, minW: 44, minH: 44 } },
    { id: 'hideout', asset: 'hideout', h: 83,  cx: 520, baseY: 256, standX: 512, standY: 270, label: '纸箱窝',
      hit: { shape: 'rect', x: 0.05, y: 0.02, w: 0.90, h: 0.96 } },
    { id: 'balls',   asset: 'balls',   h: 30,  cx: 568, baseY: 288, standX: 520, standY: 298, label: '玩具球',
      hit: { shape: 'rect', x: 0.04, y: 0.02, w: 0.92, h: 0.96, minW: 44, minH: 44 } }
  ];

  let objects = [];
  let backdrop = null;
  let lightLayer = null;

  function buildBackdrop() {
    const cv = document.createElement('canvas');
    cv.width = VW;
    cv.height = VH;
    const g = cv.getContext('2d');
    g.imageSmoothingEnabled = false;
    const bg = HZ.Assets.get('bg');
    if (bg && (bg.naturalWidth || bg.width)) {
      g.drawImage(bg, 0, 0, VW, VH);
    } else {
      g.fillStyle = '#8c5e3c';
      g.fillRect(0, 0, VW, 138);
      g.fillStyle = '#efd39b';
      g.fillRect(0, 138, VW, VH - 138);
    }
    return cv;
  }

  // 硬边像素暗角 + 窗口暖光轻叠层（无模糊渐变）
  function buildLight() {
    const cv = document.createElement('canvas');
    cv.width = VW;
    cv.height = VH;
    const g = cv.getContext('2d');
    g.imageSmoothingEnabled = false;
    // 四角 2x2 像素块棋盘式渐暗（只在最边缘 26px 内）
    for (let y = 0; y < VH; y += 2) {
      for (let x = 0; x < VW; x += 2) {
        const dx = Math.min(x, VW - x) / VW;
        const dy = Math.min(y, VH - y) / VH;
        const edge = Math.min(dx * 1.4, dy);
        if (edge >= 0.055) continue;
        const strength = (0.055 - edge) / 0.055;
        const checker = ((x / 2 + y / 2) % 2 === 0);
        if (strength > 0.55 || (strength > 0.25 && checker)) {
          g.fillStyle = 'rgba(42,28,18,' + (0.08 + strength * 0.10).toFixed(3) + ')';
          g.fillRect(x, y, 2, 2);
        }
      }
    }
    return cv;
  }

  function init() {
    backdrop = buildBackdrop();
    lightLayer = buildLight();

    const cfgLayout = (HZ.CONFIG && HZ.CONFIG.economy && HZ.CONFIG.economy.fixedLayout) || null;
    const layout = (Array.isArray(cfgLayout) && cfgLayout.length === PLACEMENTS.length) ? cfgLayout : PLACEMENTS;
    objects = layout.map(function (p, idx) {
      const fallback = PLACEMENTS[idx] || {};
      const hit = p.hit || fallback.hit;
      const asset = p.asset || fallback.asset;
      const img = HZ.Assets.get(asset);
      const iw = img ? (img.naturalWidth || img.width || 1) : 1;
      const ih = img ? (img.naturalHeight || img.height || 1) : 1;
      const w = Math.round(p.h * iw / ih);
      const x = Math.round(p.cx - w / 2);
      const y = Math.round(p.baseY - p.h);
      const o = {
        id: p.id,
        asset: asset,
        label: p.label,
        x: x,
        y: y,
        w: w,
        h: p.h,
        cx: p.cx,
        baseY: p.baseY,
        standX: p.standX,
        standY: p.standY,
        hitShape: HZ.Hit.build({ x: x, y: y, w: w, h: p.h }, hit)
      };
      if (HZ.RoomNav && HZ.RoomNav.fixedFootprint) {
        o.footprint = HZ.RoomNav.fixedFootprint(o);
      }
      if (p.id === 'wheel') {
        // A8 大直径立式封闭跑轮：独立前后部件 92×108，底座接地点 = baseY
        o.partW = 92;
        o.partH = 108;
        o.partX = Math.round(p.cx - 45);
        o.partY = Math.round(p.baseY - 101);
        o.wheelCX = o.partX + 45;
        o.wheelCY = o.partY + 40;
        o.wheelRadius = 28;
        o.wheelFootY = o.partY + 67;
        o.wheelScale = 0.66;
        o.entryX = p.standX;
        o.entryY = p.standY;
      } else if (p.id === 'hideout') {
        // 门洞（hideout-front.png 78×83：透明净孔 x=20..58、y=26..78，中心 x=39，净宽 39、净高 53）
        // 拆件绘制与门洞锚点统一按 cx/baseY 取整，保证任意素材尺寸桩下门洞中心恒等于纸箱中心
        o.partW = 78;
        o.partH = 83;
        o.partX = Math.round(o.cx - 39);
        o.partY = Math.round(o.baseY - 83);
        o.doorX = o.partX + 39;
        o.doorHalfW = 19;
        o.doorTop = o.partY + 26;
        o.doorBottom = o.partY + 78;
        o.insideX = o.doorX;
        o.insideY = o.doorBottom - 12;
      }
      return o;
    });
  }

  function drawBg(ctx) {
    if (ctx.imageSmoothingEnabled !== undefined) ctx.imageSmoothingEnabled = false;
    if (backdrop) ctx.drawImage(backdrop, 0, 0);
    else {
      const bg = HZ.Assets.get('bg');
      if (bg) ctx.drawImage(bg, 0, 0, VW, VH);
    }
  }

  function drawFence(ctx) {
    const fg = HZ.Assets.get('fence');
    if (fg) ctx.drawImage(fg, 0, 0, VW, VH);
  }

  function drawLight(ctx) {
    if (lightLayer) ctx.drawImage(lightLayer, 0, 0);
  }

  function currentAsset(o, state, now) {
    const st = (state && state.stats) || {};
    if (o.id === 'bottle') {
      return st.thirst < 30 ? 'bottleLow' : 'bottle';
    }
    if (o.id === 'bowl') {
      return st.satiety < 25 ? 'bowlEmpty' : 'bowl';
    }
    return o.asset;
  }

  // 接触阴影贴地：用底座 footprint 画扁平方块投影，不用大椭圆
  function drawContactShadow(ctx, x, y, w, h) {
    ctx.save();
    ctx.fillStyle = 'rgba(96,60,30,0.14)';
    ctx.fillRect(Math.round(x - w / 2) - 4, Math.round(y) + 1, Math.round(w) + 8, Math.max(1, Math.round(h) - 2));
    ctx.fillStyle = 'rgba(88,52,24,0.22)';
    ctx.fillRect(Math.round(x - w / 2) - 1, Math.round(y), Math.round(w) + 2, Math.max(1, Math.round(h) - 3));
    ctx.fillStyle = 'rgba(72,42,20,0.24)';
    ctx.fillRect(Math.round(x - w * 0.34), Math.round(y) + 1, Math.round(w * 0.68), Math.max(1, Math.round(h * 0.4)));
    ctx.restore();
  }

  // 跑轮后层：底座/后支架 + 后挡板 + 随角度旋转的跑道防滑刻度（像素点/短线）
  function drawWheelBack(ctx, o, state, now, worldFx) {
    const fp = o.footprint || { x: o.cx - 40, y: o.baseY - 7, w: 80, h: 10 };
    drawContactShadow(ctx, fp.x + fp.w / 2, fp.y + 1, fp.w + 4, fp.h);
    const back = HZ.Assets.get('wheelBack');
    if (back) {
      ctx.drawImage(back, o.partX, o.partY, o.partW, o.partH);
    } else {
      const img = HZ.Assets.get('wheel') || HZ.Assets.get(o.asset);
      if (img) ctx.drawImage(img, o.x, o.y, o.w, o.h);
    }

    const angle = (worldFx && typeof worldFx.wheelAngle === 'number') ? worldFx.wheelAngle : 0;
    // 跑道内侧防滑刻度（半径 23..25 画 12 段像素短弧，画在后挡板上）
    const cy = o.wheelCY !== undefined ? o.wheelCY : (o.y + 36);
    const cx = o.wheelCX !== undefined ? o.wheelCX : (o.cx !== undefined ? o.cx : (o.x + 33));
    ctx.save();
    for (let i = 0; i < 12; i++) {
      const a = angle + (i / 12) * Math.PI * 2;
      for (let r = 23; r <= 25; r += 2) {
        const px = Math.round(cx + Math.cos(a) * r);
        const py = Math.round(cy + Math.sin(a) * r);
        ctx.fillStyle = (r === 23) ? '#b39e79' : '#f6ebd8';
        ctx.fillRect(px, py, 2, 2);
      }
    }
    ctx.restore();
  }

  // 跑轮前框：中空外圈 + 前支脚 + 铭牌（内孔完全透明不挡轮内鼠）+ 随轮旋转的外圈铆钉
  function drawWheelFront(ctx, o, worldFx) {
    const front = HZ.Assets.get('wheelFront');
    if (front) {
      ctx.drawImage(front, o.partX !== undefined ? o.partX : o.x, o.partY !== undefined ? o.partY : o.y,
        o.partW || o.w, o.partH || o.h);
    } else {
      const img = HZ.Assets.get('wheelF2') || HZ.Assets.get(o.asset);
      if (img && !(HZ.Assets.get('wheel') === img)) ctx.drawImage(img, o.x, o.y, o.w, o.h);
    }
    // 轮圈环带上的 12 颗防滑铆点随 wheelAngle 转动（半径 wheelRadius+2.5 在环带内），支架与底座不动
    const angle = (worldFx && typeof worldFx.wheelAngle === 'number') ? worldFx.wheelAngle : 0;
    const cx = o.wheelCX !== undefined ? o.wheelCX : (o.cx !== undefined ? o.cx : (o.x + 33));
    const cy = o.wheelCY !== undefined ? o.wheelCY : (o.y + 36);
    const rr = o.wheelRadius ? o.wheelRadius + 2.5 : 27.5;
    ctx.save();
    for (let i = 0; i < 12; i++) {
      const a = angle + (i / 12) * Math.PI * 2;
      const px = Math.round(cx + Math.cos(a) * rr);
      const py = Math.round(cy + Math.sin(a) * rr);
      ctx.fillStyle = '#7d3f2c';
      ctx.fillRect(px - 1, py - 1, 2, 2);
    }
    ctx.restore();
  }

  // 纸箱后壳 + 内部软垫（有鼠在箱内或正在入箱时软垫轻微下陷）
  function drawHideoutBack(ctx, o, state, worldFx) {
    const fp = o.footprint || { x: o.cx - 33, y: o.baseY - 14, w: 66, h: 18 };
    drawContactShadow(ctx, fp.x + fp.w / 2, fp.y + 2, fp.w + 6, fp.h);
    const backImg = HZ.Assets.get('hideoutBack') || HZ.Assets.get('hideout');
    if (backImg) {
      if (HZ.Assets.get('hideoutBack') || o.partX === undefined) {
        ctx.drawImage(backImg, o.partX !== undefined ? o.partX : o.x, o.partY !== undefined ? o.partY : o.y, o.partW || o.w, o.partH || o.h);
      } else {
        ctx.drawImage(backImg, o.x, o.y, o.w, o.h);
      }
    }

    const occupants = (state && state.room && Array.isArray(state.room.miceInBox)) ? state.room.miceInBox.length : 0;
    const transitIn = worldFx && worldFx.boxTransit && worldFx.boxTransit.dir === 'in' && worldFx.boxTransit.phase !== 'walk';
    const sink = Math.min(2, (occupants > 0 ? 1 : 0) + (transitIn ? 1 : 0));
    // 门洞里能看到的一点软垫前沿（在后壳上补两笔软垫厚度）
    if (o.doorX !== undefined) {
      ctx.save();
      ctx.fillStyle = '#b89b6c';
      ctx.fillRect(o.doorX - 16, o.doorBottom - 4 + sink, 33, 4);
      ctx.fillStyle = '#e3cda6';
      ctx.fillRect(o.doorX - 15, o.doorBottom - 5 + sink, 31, 2);
      ctx.restore();
    }
  }

  // 纸箱前壳：含透明门洞的前板（钻入中的鼠画在它下面、从门洞露出）
  function drawHideoutFront(ctx, o) {
    const front = HZ.Assets.get('hideoutFront');
    if (front) {
      ctx.drawImage(front, o.partX !== undefined ? o.partX : o.x, o.partY !== undefined ? o.partY : o.y, o.partW || o.w, o.partH || o.h);
    } else {
      const base = HZ.Assets.get('hideout');
      if (base) ctx.drawImage(base, o.x, o.y, o.w, o.h);
    }
  }

  // 钻入/出箱过渡鼠：裁剪在门洞窗口内，身体逐渐被门框遮住，再随 alpha 收尾
  function drawBoxTransitActor(ctx, o, bt, now) {
    if (!bt || !bt.actor || bt.phase === 'walk' || bt.phase === 'done') return;
    const actor = bt.actor;
    const doorX = o.doorX !== undefined ? o.doorX : (o.x + o.w / 2);
    const doorTop = o.doorTop !== undefined ? o.doorTop : (o.y + 26);
    const doorBottom = o.doorBottom !== undefined ? o.doorBottom : (o.y + 78);
    const alpha = bt.alpha !== undefined ? bt.alpha : 1;
    const scale = bt.scale || 0.76;
    const anim = bt.anim || 'walk';
    const px = typeof bt.drawX === 'number' ? bt.drawX : actor.x;
    const py = typeof bt.drawY === 'number' ? bt.drawY : actor.y;

    ctx.save();
    if (bt.inPlane && ctx.clip) {
      ctx.beginPath();
      ctx.rect(Math.round(doorX - (o.doorHalfW || 19)), Math.round(doorTop),
        Math.round((o.doorHalfW || 19) * 2 + 1), Math.round(doorBottom - doorTop + 1));
      ctx.clip();
    }
    HZ.Mouse.draw(ctx, actor, now, { x: px, y: py, scale: scale, alpha: alpha, anim: anim, noShadow: true });
    ctx.restore();
  }

  function drawSimpleObject(ctx, state, now, o) {
    const fp = o.footprint || { x: o.x, y: o.baseY - 6, w: o.w, h: 8 };
    drawContactShadow(ctx, fp.x + fp.w / 2, fp.y + 1, fp.w + 2, Math.min(8, fp.h));
    const img = HZ.Assets.get(currentAsset(o, state, now)) || HZ.Assets.get(o.asset);
    if (img) ctx.drawImage(img, o.x, o.y, o.w, o.h);
  }

  // 生活感地面小物：食盆旁碎屑、水瓶偶发小水滴、垫料拨动短暂轨迹
  function drawGroundDetails(ctx, o, state, now, worldFx) {
    if (o.id === 'bowl') {
      const crumbs = [[o.cx + 18, o.baseY - 3], [o.cx + 22, o.baseY], [o.cx + 15, o.baseY + 2], [o.cx - 20, o.baseY - 1], [o.cx - 17, o.baseY + 3], [o.cx + 25, o.baseY + 3]];
      ctx.fillStyle = '#9c6b45';
      crumbs.forEach(function (c) { ctx.fillRect(c[0], c[1], 2, 1); });
      ctx.fillStyle = '#d9a45b';
      crumbs.forEach(function (c) { ctx.fillRect(c[0], c[1] - 1, 1, 1); });
    } else if (o.id === 'bottle') {
      // 每 4.2s 一滴水：从出水嘴 (cx-3, baseY-5) 落到 baseY+8
      const cycle = ((now % 4200) + 4200) % 4200;
      const nx = (o.cx !== undefined ? o.cx : o.x + 9) - 3;
      if (cycle < 900) {
        const k = cycle / 900;
        const dy = Math.round(k * k * 13);
        ctx.fillStyle = '#5fa8d3';
        ctx.fillRect(nx, o.baseY - 6 + dy, 2, 2);
        ctx.fillStyle = '#dff6ff';
        ctx.fillRect(nx, o.baseY - 6 + dy, 1, 1);
      } else if (cycle < 1400) {
        // 落地极短暂小水花
        const w = Math.min(3, Math.floor((cycle - 900) / 150));
        ctx.fillStyle = '#8fd0e8';
        ctx.fillRect(nx + 1 - w, o.baseY + 7, 2 + w * 2, 1);
        ctx.fillStyle = '#dff6ff';
        ctx.fillRect(nx + 1 - Math.max(0, w - 1), o.baseY + 7, Math.max(1, w * 2), 1);
      }
    }
  }

  // 跑轮内奔跑：步态帧序直接绑定轮角（约 6.5 步/秒 @ speed=9），配呼吸起伏与轻量速度线，避免步频过快糊成站桩
  function drawWheelRunner(ctx, rv, wheelAngle) {
    const scale = rv.drawScale || 0.66;
    const cx = typeof rv.drawX === 'number' ? rv.drawX : rv.x;
    const footY = typeof rv.drawY === 'number' ? rv.drawY : rv.y;
    const stepIdx = Math.floor(Math.max(0, wheelAngle || 0) * 0.72) % 4;
    const bobY = (stepIdx === 1 || stepIdx === 3) ? -1.5 : 0;
    const copy = {};
    for (const k in rv) copy[k] = rv[k];
    copy.x = cx;
    copy.y = footY + bobY;
    copy.facing = 1;
    copy.animT = stepIdx / 12;
    HZ.Mouse.draw(ctx, copy, 0, {
      scale: scale,
      x: cx,
      y: footY + bobY,
      anim: 'walk',
      noShadow: true
    });
    // 轮内左侧 3 粒淡木屑/速度短线，随步态交替闪烁（克制、不盖鼠身）
    const phase = Math.floor(Math.max(0, wheelAngle || 0) * 1.1) % 3;
    ctx.save();
    ctx.fillStyle = 'rgba(214,184,132,0.85)';
    const marks = [[-23, -14, 4], [-26, -7, 5], [-21, -3, 3]];
    marks.forEach(function (mk, i) {
      if (i !== phase) ctx.fillRect(Math.round(cx + mk[0]), Math.round(footY + mk[1]), mk[2], 1);
    });
    ctx.restore();
  }

  function drawTrails(ctx, worldFx) {
    if (!worldFx || !Array.isArray(worldFx.trails)) return;
    worldFx.trails.forEach(function (tr) {
      const lifeK = Math.max(0, 1 - tr.age / tr.life);
      ctx.save();
      ctx.globalAlpha = lifeK * 0.85;
      ctx.fillStyle = '#c99b58';
      ctx.fillRect(Math.round(tr.x - 3 + tr.d1), Math.round(tr.y - 2), 3, 1);
      ctx.fillRect(Math.round(tr.x + 2 - tr.d1), Math.round(tr.y), 2, 1);
      ctx.fillStyle = '#f8e6bc';
      ctx.fillRect(Math.round(tr.x - 1), Math.round(tr.y - 1), 2, 1);
      ctx.restore();
    });
  }

  // 统一 footY 绘制：家具/固定件部件/鼠都以脚底/底座接地点排序
  // worldFx（A8 可选第 8 参）：{ wheelAngle, wheelRiders:[view], boxTransit, trails, hideoutOccupied }
  function drawWorld(ctx, state, now, mouse, skipUid, swingFx, extraMice, worldFx) {
    if (ctx.imageSmoothingEnabled !== undefined) ctx.imageSmoothingEnabled = false;
    const drawables = [];
    let seq = 0;
    function add(footY, draw) {
      drawables.push({ footY: footY, seq: seq++, draw: draw });
    }

    const fx = worldFx || {};

    // 生活感地面细节（木屑拨动轨迹画在所有物件/鼠下面，贴地）
    const wheelObj = byId('wheel');
    add(BANDS.wallBottom - 1, function () { drawTrails(ctx, fx); });

    // 墙挂件：画在后墙层（地面物件与鼠之前），不再在鼠之后盖鼠头
    const room = state.room || {};
    const placed = Array.isArray(room.placed) ? room.placed : [];
    placed.forEach(function (p) {
      if (!p || typeof p !== 'object') return;
      if (skipUid && p.uid === skipUid) return;
      const def = HZ.Furniture.def(p.itemId);
      if (def && def.wall) {
        HZ.Furniture.draw(ctx, p.itemId, p.x, p.y);
      }
    });

    // 固定物件：跑轮与纸箱拆前后壳，其余单件贴地绘制
    objects.forEach(function (o) {
      if (o.id === 'wheel') {
        add(o.baseY - 2, function () { drawWheelBack(ctx, o, state, now, fx); });
        const riders = Array.isArray(fx.wheelRiders) ? fx.wheelRiders : [];
        if (riders.length) {
          add(o.baseY - 1.8, function () {
            riders.forEach(function (rv) {
              if (rv && !rv.away) {
                drawWheelRunner(ctx, rv, fx.wheelAngle);
              }
            });
          });
        }
        add(o.baseY - 1, function () { drawWheelFront(ctx, o, fx); });
      } else if (o.id === 'hideout') {
        add(o.baseY - 2, function () { drawHideoutBack(ctx, o, state, fx); });
        if (fx.boxTransit && fx.boxTransit.phase !== 'walk') {
          const bt = fx.boxTransit;
          const inPlane = !!bt.inPlane;
          add(inPlane ? o.baseY - 1.5 : o.baseY + 2, function () { drawBoxTransitActor(ctx, o, bt, now); });
        }
        add(o.baseY - 1, function () { drawHideoutFront(ctx, o); });
      } else {
        add(o.baseY, function () {
          drawSimpleObject(ctx, state, now, o);
          drawGroundDetails(ctx, o, state, now, fx);
        });
      }
    });

    // 已摆地面家具按底座 p.y 排序（秋千按座面 y 保持 A2 局部关系）
    placed.forEach(function (p) {
      if (!p || typeof p !== 'object') return;
      if (skipUid && p.uid === skipUid) return;
      const def = HZ.Furniture.def(p.itemId);
      if (!def || def.wall) return;
      const fxS = swingFx && swingFx.uid === p.uid ? swingFx : null;
      const swing = HZ.Furniture.isSwing(p.itemId);
      const footY = swing ? HZ.Furniture.swingSeat(p, fxS ? fxS.angle : 0).y - 0.01 : p.y;
      add(footY, function () {
        HZ.Furniture.draw(ctx, p.itemId, p.x, p.y, fxS ? { swingAngle: fxS.angle } : null);
      });
    });

    // 所有主房间鼠视图：away / 在纸箱内(inBox) / 正在轮内(wheelInside) / 正在钻箱过渡(boxHiding) 的不进普通层
    const mice = Array.isArray(extraMice) ? extraMice.slice() : [mouse];
    if (mouse && mice.indexOf(mouse) < 0) mice.push(mouse);
    const seen = [];
    mice.forEach(function (v) {
      if (!v || typeof v !== 'object' || v.away || v.inBox || v.wheelInside || v.boxHiding) return;
      if (seen.indexOf(v) >= 0) return;
      seen.push(v);
      add(v.y, function () {
        const opts = (v.drawScale && v.drawScale !== 1)
          ? { scale: v.drawScale, x: v.drawX, y: v.drawY, anim: v.animOverride || undefined }
          : null;
        HZ.Mouse.draw(ctx, v, now, opts);
      });
    });

    drawables.sort(function (a, b) {
      return (a.footY - b.footY) || (a.seq - b.seq);
    });
    drawables.forEach(function (item) { item.draw(); });
  }

  function byId(id) {
    return objects.find(function (o) { return o.id === id; }) || null;
  }

  // 命中检测：按 baseY 从高到低；若家具选中浮标遮挡局部由 main 先判 UI
  function hitObject(x, y) {
    const sorted = objects.slice().sort(function (a, b) { return b.baseY - a.baseY; });
    for (let i = 0; i < sorted.length; i++) {
      const o = sorted[i];
      const hit = o.hitShape || { shape: 'rect', x: o.x, y: o.y, w: o.w, h: o.h };
      if (HZ.Hit.contains(hit, x, y)) return o;
    }
    return null;
  }

  return {
    VW: VW,
    VH: VH,
    BANDS: BANDS,
    init: init,
    drawBg: drawBg,
    drawFence: drawFence,
    drawLight: drawLight,
    drawWorld: drawWorld,
    drawWheelFront: drawWheelFront,
    hitObject: hitObject,
    byId: byId,
    objects: function () { return objects; }
  };
})();
