// 家具视图层：占位绘制、摆放合法性（边界 + AABB 碰撞）、幽灵件
// 只读 state/CONFIG，不写存档；碰撞框与 scene.js 现有物件共用同一套坐标。
window.HZ = window.HZ || {};

HZ.Furniture = (function () {
  const VW = 640;
  const OUTLINE = '#5A3A24';   // 占位家具统一深色描边

  // 边界与存档夹紧共用 config（core 不 import view）
  function bounds() {
    return (HZ.CONFIG.economy && HZ.CONFIG.economy.furnitureBounds) || {
      x: { min: 8, max: VW - 8 },
      wall: { yMin: 92, yMax: 130, topMin: 52 },
      ground: { yMin: 158, yMax: 308, topMin: 56 }
    };
  }

  function all() {
    return HZ.CONFIG.economy.furniture;
  }

  function def(itemId) {
    return all().find(function (f) { return f.id === itemId; }) || null;
  }

  // x/y 为脚底中心锚点
  function boxOf(d, x, y) {
    return { x: x - d.w / 2, y: y - d.h, w: d.w, h: d.h };
  }

  // ---------------- 秋千几何（A2） ----------------
  // 与摆放点 p（底边中心）绑定，单位是 640×360 逻辑坐标；与绘制/命中/骑乘共用。
  const SWING = {
    pivotUp: 87,       // 摆轴高度：顶梁底边，p.y - 87
    ropeLen: 77,       // 摆轴到静止座板上沿的距离（静止座面 = p.y - 10）
    maxDeg: 14,        // 摆幅上限 ±14°
    period: 2.8,       // 摆荡周期（秒）
    boardW: 46,        // 座板宽
    boardH: 7,         // 座板高
    beamH: 7,          // 顶梁高
    approachDrop: 18,  // 座前点在静止座面下方 18px
    groundYMax: 320    // 与 mouse.js GROUND.yMax 一致，座前点不越过
  };
  const SWING_ID = 'f_206';

  function isSwing(itemId) {
    return itemId === SWING_ID;
  }

  // 实时座面（座板上沿中心）：seatX 水平位移，seatY 抬升后仍保持水平座板
  function swingSeat(placed, angle) {
    const a = (typeof angle === 'number' && isFinite(angle)) ? angle : 0;
    const pivotY = placed.y - SWING.pivotUp;
    return {
      x: placed.x + Math.sin(a) * SWING.ropeLen,
      y: pivotY + Math.cos(a) * SWING.ropeLen
    };
  }

  // 座前点：上座前站的位置，也是下座落点
  function swingApproach(placed) {
    const seat = swingSeat(placed, 0);
    return { x: placed.x, y: Math.min(SWING.groundYMax, seat.y + SWING.approachDrop) };
  }

  // 摆角：t 秒的 sin 摆，t=0 静止；返回弧度
  function swingAngle(tSec) {
    const t = (typeof tSec === 'number' && isFinite(tSec)) ? tSec : 0;
    return Math.sin(t * Math.PI * 2 / SWING.period) * (SWING.maxDeg * Math.PI / 180);
  }

  function intersect(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  // 底座占地表（与 RoomNav.placementFootprint 一致，供未加载 roomNav 的模块独立使用）
  function placementFootprintLocal(itemId, x, y) {
    if (HZ.RoomNav && HZ.RoomNav.placementFootprint) return HZ.RoomNav.placementFootprint(itemId, x, y);
    const d = def(itemId) || { w: 30 };
    switch (itemId) {
      case 'f_201': return { x: x - 24, y: y - 8, w: 48, h: 8 };
      case 'f_202': return { x: x - 12, y: y - 7, w: 24, h: 8 };
      case 'f_204': return { x: x - 33, y: y - 9, w: 66, h: 9 };
      case 'f_205': return { x: x - 20, y: y - 7, w: 40, h: 8 };
      case 'f_206': return { x: x - 26, y: y - 7, w: 52, h: 7 };
      case 'f_207': return { x: x - 26, y: y - 13, w: 52, h: 13 };
      case 'f_208': return { x: x - 23, y: y - 8, w: 46, h: 9 };
      default: return { x: x - d.w * 0.4, y: y - 8, w: d.w * 0.8, h: 8 };
    }
  }

  function fixedPlacementFootprintLocal(o) {
    if (HZ.RoomNav && HZ.RoomNav.fixedPlacementFootprint) return HZ.RoomNav.fixedPlacementFootprint(o);
    const cx = o.cx !== undefined ? o.cx : (o.x + o.w / 2);
    const by = o.baseY !== undefined ? o.baseY : (o.y + o.h);
    let fp;
    switch (o.id) {
      case 'wheel':   fp = { x: cx - 40, y: by - 7, w: 80, h: 10 }; break;
      case 'bowl':    fp = { x: cx - 14, y: by - 7, w: 28, h: 10 }; break;
      case 'bottle':  fp = { x: cx - 7, y: by - 5, w: 14, h: 9 }; break;
      case 'hideout': fp = { x: cx - 33, y: by - 14, w: 66, h: 18 }; break;
      case 'balls':   fp = { x: cx - 26, y: by - 9, w: 52, h: 12 }; break;
      default:        fp = { x: o.x, y: by - 8, w: o.w, h: 10 };
    }
    return { x: fp.x - 2, y: fp.y - 1, w: fp.w + 4, h: fp.h + 2 };
  }

  // 摆放合法性：出界、压到固定物件、压到已摆家具、容量超限都判非法
  function validate(state, itemId, x, y, opts) {
    opts = opts || {};
    const d = def(itemId);
    if (!d) return { ok: false, reason: '未知家具' };

    const b = bounds();
    if (HZ.RoomNav && HZ.RoomNav.canPlaceArea) {
      const area = HZ.RoomNav.canPlaceArea(itemId, x, y);
      if (!area.ok) return area;
    } else {
      const box = boxOf(d, x, y);
      if (box.x < b.x.min || box.x + box.w > b.x.max) return { ok: false, reason: '这里放不下' };
      if (d.wall) {
        const z = b.wall;
        if (y < z.yMin || y > z.yMax || y - d.h < z.topMin) return { ok: false, reason: '这里放不下' };
      } else {
        const z = b.ground;
        if (y < z.yMin || y > z.yMax || y - d.h < z.topMin) return { ok: false, reason: '这里放不下' };
      }
    }

    // A8：碰撞看「底座占地 footprint」而不是整张高轮廓 AABB。
    // 墙挂件不与地面件互撞；地面件只比底座（未加载 roomNav 的单测环境也用同一底座表）。
    const fpOf = function (id, px, py) { return placementFootprintLocal(id, px, py); };
    const selfFp = fpOf(itemId, x, y);

    const fixed = HZ.Scene.objects();
    for (let i = 0; i < fixed.length; i++) {
      if (d.wall) break;
      const fFp = fixedPlacementFootprintLocal(fixed[i]);
      if (fFp && intersect(selfFp, fFp)) return { ok: false, reason: '和别的东西挤到了' };
    }

    // A8 脚位深度间隔：非贴地软垫的家具若底座与前/后方固定设施底座相差 <14px 且横向相交，会站在同一平面互相穿插。
    // 相差 >=14px 属于正常前后排纵深（按 footY 排序自然遮挡），不额外禁摆。
    const selfIsFlat = !d.wall && d.h <= 24;
    if (!d.wall && !selfIsFlat) {
      for (let fi = 0; fi < fixed.length; fi++) {
        const fo = fixed[fi];
        const fBy = fo.baseY !== undefined ? fo.baseY : (fo.y + fo.h);
        const fHalf = Math.max(8, (fo.footprint && fo.footprint.w ? fo.footprint.w : fo.w) * 0.42);
        const selfHalf = Math.max(8, selfFp.w * 0.45);
        if (Math.abs(x - (fo.cx !== undefined ? fo.cx : fo.x + fo.w / 2)) < (fHalf + selfHalf) && Math.abs(y - fBy) < 14) {
          return { ok: false, reason: '底座和固定设施太近，前后错开些吧' };
        }
      }
    }

    const room = state.room || {};
    const placedList = Array.isArray(room.placed) ? room.placed : [];
    for (let i = 0; i < placedList.length; i++) {
      const p = placedList[i];
      if (!p || typeof p !== 'object') continue;
      if (opts.ignoreUid && p.uid === opts.ignoreUid) continue;
      const pd = def(p.itemId);
      if (!pd || !!pd.wall !== !!d.wall) continue;
      if (intersect(selfFp, fpOf(p.itemId, p.x, p.y))) return { ok: false, reason: '和别的东西挤到了' };

    }

    if (opts.checkCapacity === true && placedList.length >= (HZ.CONFIG.economy.roomCap || 12)) {
      return { ok: false, reason: '房间放不下了' };
    }

    return { ok: true };
  }

  // 旧档迁移辅助：给非法摆放的秋千找第一个合法位（纯查询，不改 state）。
  // 已合法返回 null；非法则按 y 候选与 x 距原点的 8px 步长扫描，找不到也返回 null。
  function findValidSpot(state, placed) {
    if (!placed || !def(placed.itemId)) return null;
    if (validate(state, placed.itemId, placed.x, placed.y, { ignoreUid: placed.uid }).ok) return null;

    const d = def(placed.itemId);
    const b = bounds();
    const zone = d.wall ? b.wall : b.ground;
    const minX = Math.round(d.wall ? 42 + d.w / 2 : Math.max(b.x.min, 44) + d.w * 0.36);
    const maxX = Math.round(d.wall ? 598 - d.w / 2 : Math.min(b.x.max, 596) - d.w * 0.36);
    const g = b.ground || { yMin: 158, yMax: 308 };
    const rawYs = d.wall
      ? [placed.y, zone.yMin, 110, zone.yMax]
      : [placed.y, g.yMin, 172, 198, 224, 250, g.yMax];
    const ys = [];
    rawYs.forEach(function (yy) {
      const cy = Math.max(Math.max(zone.yMin, d.h + (zone.topMin || 0)), Math.min(zone.yMax, yy));
      if (ys.indexOf(cy) < 0) ys.push(cy);
    });
    for (let yi = 0; yi < ys.length; yi++) {
      const y = ys[yi];
      for (let dist = 0; dist <= 340; dist += 4) {
        const offsets = dist === 0 ? [0] : [dist, -dist];
        for (let oi = 0; oi < offsets.length; oi++) {
          const x = Math.round(placed.x + offsets[oi]);
          if (x < minX || x > maxX) continue;
          if (validate(state, placed.itemId, x, y, { ignoreUid: placed.uid }).ok) return { x: x, y: y };
        }
      }
    }
    return null;
  }

  function findSwingSpot(state, placed) {
    if (!placed || !isSwing(placed.itemId)) return null;
    return findValidSpot(state, placed);
  }

  // 命中已摆放家具：从前到后（y 大在前）。
  // 带 hit（A4）的家具用 HZ.Hit 热区（形状/最小尺寸）；没有 hit 的兜底保持整图 AABB + 3px 容差。
  function hitPlaced(state, x, y) {
    const room = state.room;
    if (!room || !Array.isArray(room.placed)) return null;
    const sorted = room.placed.filter(function (p) {
      return p && typeof p === 'object' && typeof p.y === 'number';
    }).sort(function (a, b) { return b.y - a.y; });
    const pad = 3; // 触摸/指针取整误差容忍
    for (let i = 0; i < sorted.length; i++) {
      const p = sorted[i];
      if (!p || typeof p !== 'object') continue;
      const d = def(p.itemId);
      if (!d) continue;
      const b = boxOf(d, p.x, p.y);
      if (d.hit) {
        const hit = HZ.Hit.build(b, d.hit);
        if (HZ.Hit.contains(hit, x, y)) return p;
        continue;
      }
      if (x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad) return p;
    }
    return null;
  }

  // ---------------- 占位绘制 ----------------

  function strokeBox(ctx, x, y, w, h, fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = OUTLINE;
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
    }
    ctx.closePath();
  }

  // 硬像素小工具：阶梯圆角矩形（避免抗锯齿软边）
  function pixelRoundRect(ctx, x, y, w, h, cut, fill) {
    x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
    ctx.fillStyle = fill;
    ctx.fillRect(x + cut, y, w - cut * 2, h);
    ctx.fillRect(x, y + cut, w, h - cut * 2);
  }

  function pixelBoxBody(ctx, x, y, w, h, cut, fill, outline) {
    pixelRoundRect(ctx, x - 1, y - 1, w + 2, h + 2, cut + 1, outline || OUTLINE);
    pixelRoundRect(ctx, x, y, w, h, cut, fill);
  }

  const DRAWERS = {
    f_201: function (ctx, d, x, y) {
      // A8 斜俯视圆鼓小坐垫：顶面梯形软面 + 前沿厚度（贴地、有立体感，不像横木板）
      const cx = Math.round(x), by = Math.round(y);
      polyPixel(ctx, [[cx - 24, by - 10], [cx - 20, by - 20], [cx + 20, by - 20], [cx + 24, by - 10], [cx + 21, by - 2], [cx - 21, by - 2]], '#a54d32', OUTLINE);
      polyPixel(ctx, [[cx - 23, by - 11], [cx - 18, by - 21], [cx + 18, by - 21], [cx + 23, by - 11], [cx + 19, by - 7], [cx - 19, by - 7]], d.draw.fill, OUTLINE);
      polyPixel(ctx, [[cx - 16, by - 12], [cx - 13, by - 18], [cx + 13, by - 18], [cx + 16, by - 12], [cx + 12, by - 10], [cx - 12, by - 10]], d.draw.light, null);
      // 中心单颗小扣（不画十字，避免误读成医疗包）+ 四角浅放射绗缝线
      ctx.fillStyle = '#7d3520';
      ctx.fillRect(cx - 2, by - 15, 4, 3);
      ctx.fillStyle = '#f2b49b';
      ctx.fillRect(cx - 1, by - 15, 2, 1);
      ctx.fillStyle = '#d97856';
      ctx.fillRect(cx - 12, by - 16, 5, 1);
      ctx.fillRect(cx + 7, by - 16, 5, 1);
      ctx.fillRect(cx - 12, by - 11, 5, 1);
      ctx.fillRect(cx + 7, by - 11, 5, 1);
      ctx.fillStyle = '#eba184';
      ctx.fillRect(cx - 14, by - 5, 28, 1);
    },

    f_202: function (ctx, d, x, y) {
      // 花盆（阶梯梯形硬边）
      const potTop = y - 19;
      polyPixel(ctx, [[x - 12, potTop], [x + 12, potTop], [x + 8, y], [x - 8, y]], d.draw.pot, OUTLINE);
      strokeBox(ctx, x - 14, potTop - 5, 28, 6, d.draw.pot);
      ctx.fillStyle = '#d88a63';
      ctx.fillRect(x - 10, potTop + 2, 4, 12);
      // 叶片（像素菱形簇）
      leafPixel(ctx, x - 8, potTop - 6, -7, -15, d.draw.leaf, d.draw.leafLight);
      leafPixel(ctx, x + 7, potTop - 6, 8, -18, d.draw.leaf, d.draw.leafLight);
      leafPixel(ctx, x, potTop - 5, 0, -24, d.draw.leafLight, '#c2d695');
    },
    f_203: function (ctx, d, x, y) {
      const w = d.w, h = d.h, bx = Math.round(x - w / 2), by = Math.round(y - h);
      strokeBox(ctx, bx, by, w, h, d.draw.frame);
      ctx.fillStyle = d.draw.frameLight;
      ctx.fillRect(bx + 2, by + 2, w - 4, 2);
      ctx.fillStyle = d.draw.paper;
      ctx.fillRect(bx + 6, by + 6, w - 12, h - 12);
      // 像素小风景：天光 + 太阳 + 山丘
      ctx.fillStyle = d.draw.motif;
      ctx.fillRect(bx + 6, by + 6, w - 12, Math.floor((h - 12) * 0.62));
      ctx.fillStyle = '#f2c14e';
      ctx.fillRect(bx + w - 17, by + 11, 6, 6);
      ctx.fillStyle = '#9cbb6a';
      polyPixel(ctx, [[bx + 7, by + h - 7], [bx + 20, by + 17], [bx + 33, by + h - 7]], '#9cbb6a', null);
      polyPixel(ctx, [[bx + 22, by + h - 7], [bx + 38, by + 20], [bx + w - 6, by + h - 7]], '#6f8f52', null);
    },
    f_204: function (ctx, d, x, y) {
      // A8 轻软贴地毛毯：薄铺斜俯视四边形，柔和细横条 + 低矮短绒边（避免粗竖条像遮阳棚/帐篷）
      const cx = Math.round(x), by = Math.round(y);
      // 极薄软布底边（2px 深暖陶边，不做厚墙立面）
      polyPixel(ctx, [[cx - 31, by - 13], [cx + 31, by - 13], [cx + 35, by - 2], [cx - 35, by - 2]], '#b55b3f', OUTLINE);
      polyPixel(ctx, [[cx - 30, by - 13], [cx + 30, by - 13], [cx + 33, by - 3], [cx - 33, by - 3]], d.draw.a, null);
      // 横向细奶油条纹（顺着地面横向延伸，突出“铺在地上”的方向感）
      ctx.fillStyle = d.draw.b;
      ctx.fillRect(cx - 31, by - 11, 62, 1);
      ctx.fillRect(cx - 32, by - 8, 64, 2);
      ctx.fillRect(cx - 33, by - 4, 66, 1);
      // 四边短流苏穗（贴地不描粗框，避免立墙感）
      ctx.fillStyle = '#e8c98a';
      for (let fx = cx - 30; fx <= cx + 30; fx += 5) {
        ctx.fillRect(fx, by - 1, 2, 2);
      }
      for (let fy = by - 12; fy <= by - 4; fy += 3) {
        ctx.fillRect(cx - 35, fy, 2, 1);
        ctx.fillRect(cx + 33, fy, 2, 1);
      }
    },

    f_205: function (ctx, d, x, y) {
      const w = d.w, h = d.h, bx = Math.round(x - w / 2), by = Math.round(y - h);
      const rail = 6;
      // 后倾小木梯：左右立柱略外撇（用三段阶梯近似斜柱）
      for (let seg = 0; seg < 4; seg++) {
        const sy = Math.round(by + seg * (h / 4));
        const sh = Math.ceil(h / 4);
        const off = Math.round((3 - seg) * 1.5);
        strokeBox(ctx, bx + 4 - off, sy, rail, sh + 1, d.draw.fill);
        strokeBox(ctx, bx + w - 10 + off, sy, rail, sh + 1, d.draw.fill);
      }
      for (let i = 0; i < 3; i++) {
        const ry = Math.round(by + 12 + i * ((h - 24) / 2));
        strokeBox(ctx, bx + 4, ry, w - 8, 5, '#d4a265');
      }
    },
    f_206: function (ctx, d, x, y, opts) {
      const w = d.w, h = d.h, bx = x - w / 2, by = y - h;
      const angle = (opts && typeof opts.swingAngle === 'number' && isFinite(opts.swingAngle))
        ? opts.swingAngle : 0;
      const pivotY = y - SWING.pivotUp;
      const seat = swingSeat({ x: x, y: y }, angle);
      const boardX = seat.x - SWING.boardW / 2;
      const boardY = seat.y;

      // 两侧立柱（保留 A2 前两条 strokeRect 契约）
      strokeBox(ctx, bx + 2, pivotY, 4, y - pivotY, d.draw.beam);
      strokeBox(ctx, bx + w - 6, pivotY, 4, y - pivotY, d.draw.beam);
      strokeBox(ctx, bx, by, w, SWING.beamH, d.draw.beam);
      ctx.fillStyle = '#c89b6a';
      ctx.fillRect(bx + 2, by + 1, w - 4, 1);
      // A8 外观增强：A 字斜撑脚与木纹（保留上面两条 strokeRect 与顶梁 strokeBox 的次序、几何契约）
      polyPixel(ctx, [[bx + 3, pivotY + 6], [bx - 5, y], [bx - 1, y], [bx + 7, pivotY + 6]], '#7d5432', OUTLINE);
      polyPixel(ctx, [[bx + w - 7, pivotY + 6], [bx + w + 1, y], [bx + w + 5, y], [bx + w - 3, pivotY + 6]], '#7d5432', OUTLINE);
      ctx.fillStyle = '#b5854f';
      ctx.fillRect(bx + 3, pivotY + 2, 1, y - pivotY - 6);
      ctx.fillRect(bx + w - 5, pivotY + 2, 1, y - pivotY - 6);
      ctx.fillStyle = '#5a3a24';
      ctx.fillRect(bx - 6, y - 2, 11, 3);
      ctx.fillRect(bx + w - 5, y - 2, 11, 3);
      ctx.fillStyle = '#6b4529';
      ctx.fillRect(bx - 3, by + 1, 3, 5);
      ctx.fillRect(bx + w, by + 1, 3, 5);
      ctx.fillStyle = '#b5854f';
      for (let gx = bx + 8; gx < bx + w - 10; gx += 13) ctx.fillRect(gx, by + 4, 6, 1);

      // 两根绳（整数像素描线）
      ctx.strokeStyle = d.draw.rope;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(Math.round(x - SWING.boardW / 2), Math.round(pivotY));
      ctx.lineTo(Math.round(boardX), Math.round(boardY));
      ctx.moveTo(Math.round(x + SWING.boardW / 2), Math.round(pivotY));
      ctx.lineTo(Math.round(boardX + SWING.boardW), Math.round(boardY));
      ctx.stroke();

      // 座板（保持 A2 path 起点 (seatX-23+r, seatY) 契约，改用直角路径但 r=2 起点不变）
      ctx.beginPath();
      ctx.moveTo(boardX + 2, boardY);
      ctx.lineTo(boardX + SWING.boardW - 2, boardY);
      ctx.lineTo(boardX + SWING.boardW, boardY + 2);
      ctx.lineTo(boardX + SWING.boardW, boardY + SWING.boardH - 2);
      ctx.lineTo(boardX + SWING.boardW - 2, boardY + SWING.boardH);
      ctx.lineTo(boardX + 2, boardY + SWING.boardH);
      ctx.lineTo(boardX, boardY + SWING.boardH - 2);
      ctx.lineTo(boardX, boardY + 2);
      ctx.closePath();
      ctx.fillStyle = d.draw.board;
      ctx.fill();
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = d.draw.beam;
      ctx.fillRect(x - SWING.boardW / 2 - 3, pivotY - 3, 6, 4);
      ctx.fillRect(x + SWING.boardW / 2 - 3, pivotY - 3, 6, 4);
    },
    f_207: function (ctx, d, x, y) {
      const w = d.w, h = d.h;
      // 草编窝：像素阶梯椭圆外圈 + 内凹暗窝
      pixelEllipse(ctx, x, y - h * 0.42, w / 2, h * 0.48, d.draw.straw, OUTLINE);
      pixelEllipse(ctx, x, y - h * 0.48, w * 0.32, h * 0.26, d.draw.strawDark, null);
      pixelEllipse(ctx, x, y - h * 0.44, w * 0.25, h * 0.17, '#8d6231', null);
      ctx.fillStyle = '#f0c273';
      for (let i = -3; i <= 3; i++) {
        ctx.fillRect(Math.round(x + i * 7), Math.round(y - h * 0.82), 2, 4);
        ctx.fillRect(Math.round(x + i * 7 - 3), Math.round(y - h * 0.25), 3, 2);
      }
      // 草编小球
      pixelEllipse(ctx, x + w * 0.22, y - h * 0.6, 6, 6, d.draw.ball, OUTLINE);
      ctx.fillStyle = '#b6d98e';
      ctx.fillRect(Math.round(x + w * 0.22) - 3, Math.round(y - h * 0.6) - 3, 3, 2);
    },
    f_208: function (ctx, d, x, y) {
      const w = d.w, h = d.h, bx = Math.round(x - w / 2), by = Math.round(y - h);
      strokeBox(ctx, bx, by, w, h, d.draw.fill);
      ctx.fillStyle = '#b07c50';
      ctx.fillRect(bx + 2, by + 2, w - 4, 2);
      const pad = 5;
      const innerW = w - pad * 2;
      const rows = 3;
      const rowH = Math.floor((h - pad * 2 - (rows - 1) * 3) / rows);
      for (let r = 0; r < rows; r++) {
        const ry = by + pad + r * (rowH + 3);
        ctx.fillStyle = '#4c301f';
        ctx.fillRect(bx + pad, ry, innerW, rowH);
        const colors = [d.draw.bookA, d.draw.bookB, d.draw.bookC];
        for (let i = 0; i < 4; i++) {
          const bw = 8;
          const bh = rowH - 3 - ((i + r) % 2) * 2;
          ctx.fillStyle = colors[(i + r) % colors.length];
          ctx.fillRect(bx + pad + 2 + i * (bw + 1), ry + rowH - 1 - bh, bw - 1, bh);
        }
      }
      ctx.fillStyle = d.draw.grid;
      for (let r = 1; r < rows; r++) {
        const ry = by + pad + r * (rowH + 3) - 3;
        ctx.fillRect(bx + 2, ry, w - 4, 2);
      }
    }
  };

  function polyPixel(ctx, pts, fill, outline) {
    ctx.beginPath();
    ctx.moveTo(Math.round(pts[0][0]), Math.round(pts[0][1]));
    for (let i = 1; i < pts.length; i++) ctx.lineTo(Math.round(pts[i][0]), Math.round(pts[i][1]));
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (outline) { ctx.strokeStyle = outline; ctx.lineWidth = 2; ctx.stroke(); }
  }

  function leafPixel(ctx, x, y, dx, dy, dark, light) {
    const steps = 7;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const cx = Math.round(x + dx * t);
      const cy = Math.round(y + dy * t);
      const half = i === 0 || i === steps ? 1 : (i > 2 && i < 6 ? 4 : 3);
      ctx.fillStyle = OUTLINE;
      ctx.fillRect(cx - half - 1, cy - 2, half * 2 + 2, 5);
      ctx.fillStyle = dark;
      ctx.fillRect(cx - half, cy - 1, half * 2, 3);
      ctx.fillStyle = light;
      ctx.fillRect(cx - 1, cy - 1, 2, 2);
    }
  }

  function pixelEllipse(ctx, cx, cy, rx, ry, fill, outline) {
    // 画在 1x 网格上：横向逐行填充整数像素，深棕描边
    const y0 = Math.round(cy - ry), y1 = Math.round(cy + ry);
    for (let yy = y0; yy <= y1; yy++) {
      const dy = (yy - cy) / ry;
      if (Math.abs(dy) > 1) continue;
      const hw = Math.round(Math.sqrt(1 - dy * dy) * rx);
      ctx.fillStyle = outline || fill;
      ctx.fillRect(Math.round(cx - hw - (outline ? 1 : 0)), yy, hw * 2 + (outline ? 2 : 0), 1);
    }
    if (outline) {
      for (let yy = y0 + 1; yy < y1; yy++) {
        const dy = (yy - cy) / (ry - 0.6);
        if (Math.abs(dy) >= 1) continue;
        const hw = Math.round(Math.sqrt(1 - dy * dy) * (rx - 0.6));
        ctx.fillStyle = fill;
        ctx.fillRect(Math.round(cx - hw), yy, hw * 2, 1);
      }
    }
  }

  function drawItem(ctx, itemId, x, y, opts) {
    const d = def(itemId);
    if (!d) return;
    const fn = DRAWERS[itemId];
    if (fn) {
      fn(ctx, d, x, y, opts);
    } else {
      // 兜底：色块
      strokeBox(ctx, x - d.w / 2, y - d.h, d.w, d.h, '#c9a36b');
    }
  }

  // 场景内正式绘制（含接触阴影）。opts.swingAngle 只对秋千生效（A2）
  function draw(ctx, itemId, x, y, opts) {
    const d = def(itemId);
    if (!d) return;
    if (!d.wall && !(opts && opts.shadow === false)) {
      const fp = (HZ.RoomNav && HZ.RoomNav.placementFootprint)
        ? HZ.RoomNav.placementFootprint(itemId, x, y) : { x: x - d.w * 0.42, y: y - 4, w: d.w * 0.84, h: 8 };
      ctx.save();
      ctx.fillStyle = 'rgba(90,58,36,0.28)';
      ctx.fillRect(Math.round(fp.x - 1), Math.round(fp.y), Math.round(fp.w + 2), Math.round(fp.h));
      ctx.restore();
    }
    drawItem(ctx, itemId, x, y, opts);
  }

  // 商店列表缩略图：把原生尺寸缩放塞进 maxW×maxH
  function drawPreview(ctx, itemId, cx, cy, maxW, maxH) {
    const d = def(itemId);
    if (!d) return;
    const s = Math.min(maxW / d.w, maxH / d.h, 1.5);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(s, s);
    // 锚点从底部中心换算到预览框中心
    drawItem(ctx, itemId, 0, d.h / 2);
    ctx.restore();
  }

  // 拖拽幽灵件：半透明本体 + 绿/红合法性提示
  function drawGhost(ctx, itemId, x, y, valid) {
    const d = def(itemId);
    if (!d) return;
    const box = boxOf(d, x, y);

    ctx.save();
    ctx.globalAlpha = 0.62;
    drawItem(ctx, itemId, x, y);
    ctx.restore();

    const fp = (HZ.RoomNav && HZ.RoomNav.placementFootprint)
      ? HZ.RoomNav.placementFootprint(itemId, x, y) : box;
    ctx.save();
    if (!d.wall) {
      ctx.fillStyle = valid ? 'rgba(126,231,135,0.26)' : 'rgba(230,90,80,0.30)';
      ctx.fillRect(fp.x, fp.y, fp.w, fp.h);
      ctx.strokeStyle = valid ? '#7ee787' : '#ff6b6b';
      ctx.lineWidth = 2;
      ctx.strokeRect(fp.x - 0.5, fp.y - 0.5, fp.w + 1, fp.h + 1);
    }
    ctx.strokeStyle = valid ? '#7ee787' : '#ff6b6b';
    ctx.lineWidth = 1;
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
    ctx.restore();
  }

  return {
    all: all,
    def: def,
    boxOf: boxOf,
    footprint: function (itemId, x, y) {
      return (HZ.RoomNav && HZ.RoomNav.placementFootprint)
        ? HZ.RoomNav.placementFootprint(itemId, x, y) : boxOf(def(itemId), x, y);
    },
    validate: validate,
    hitPlaced: hitPlaced,
    draw: draw,
    drawPreview: drawPreview,
    drawGhost: drawGhost,
    // 秋千（A2）：绘制/命中/骑乘共用的几何接口
    isSwing: isSwing,
    swingSeat: swingSeat,
    swingApproach: swingApproach,
    swingAngle: swingAngle,
    findValidSpot: findValidSpot,
    findSwingSpot: findSwingSpot
  };
})();
