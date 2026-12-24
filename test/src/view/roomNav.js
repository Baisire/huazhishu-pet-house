// 主房间全地面导航、摆放区域与避障寻路（A8）
// 与视觉框、交互热区分开：这里只定义「地面可行走梯形」「底座占地 footprint」与「A* 绕障」。
window.HZ = window.HZ || {};

HZ.RoomNav = (function () {
  const WALK = {
    wallBottom: 138,   // 后墙脚地面起始线（视觉边界）
    yMin: 146,         // 角色脚底可行走最上沿
    yMax: 314,         // 前缘可行走最下沿（低矮前栏立柱在 y=317 起）
    leftBack: 49,      // y=138 处左安全边界（贴合侧墙内缘内缩约 7px）
    rightBack: 591,    // y=138 处右安全边界
    leftFront: 27,     // y=330 处左安全边界
    rightFront: 613,   // y=330 处右安全边界
    frontRefY: 330
  };
  const CELL = 8;
  const COLS = Math.ceil(640 / CELL);
  const ROWS = Math.ceil((340 - WALK.wallBottom) / CELL);
  const Y0 = WALK.wallBottom;

  function boundsAt(y) {
    const t = Math.max(0, Math.min(1, (y - WALK.wallBottom) / (WALK.frontRefY - WALK.wallBottom)));
    return {
      left: WALK.leftBack + (WALK.leftFront - WALK.leftBack) * t,
      right: WALK.rightBack + (WALK.rightFront - WALK.rightBack) * t
    };
  }

  function canWalkArea(x, y) {
    if (!isFinite(x) || !isFinite(y)) return false;
    if (y < WALK.yMin || y > WALK.yMax) return false;
    const b = boundsAt(y);
    return x >= b.left && x <= b.right;
  }

  function clampArea(x, y) {
    const cy = Math.max(WALK.yMin, Math.min(WALK.yMax, isFinite(y) ? y : WALK.yMin));
    const b = boundsAt(cy);
    return {
      x: Math.max(b.left, Math.min(b.right, isFinite(x) ? x : (b.left + b.right) / 2)),
      y: cy
    };
  }

  // 摆放区域检查（只看边界，不看物件碰撞）：
  // 墙面只允许墙挂，地面家具只能落在地面梯形内；后墙脚到前缘均可摆。
  function canPlaceArea(itemId, x, y) {
    const d = HZ.Furniture.def(itemId);
    if (!d || !isFinite(x) || !isFinite(y)) return { ok: false, reason: '未知家具' };
    const b = (HZ.CONFIG.economy && HZ.CONFIG.economy.furnitureBounds) || {
      x: { min: 8, max: 632 },
      wall: { yMin: 92, yMax: 130, topMin: 52 },
      ground: { yMin: 150, yMax: 308, topMin: 56 }
    };
    const half = d.w / 2;
    if (d.wall) {
      // 贴墙件：后墙面 x 范围（不挂到侧墙/画布外），底边在后墙上
      if (x - half < 42 || x + half > 598) return { ok: false, reason: '挂画只能挂在后墙上' };
      const z = b.wall;
      if (y < z.yMin || y > z.yMax || y - d.h < z.topMin) return { ok: false, reason: '挂画只能挂在后墙上' };
      return { ok: true };
    }
    const z = b.ground;
    if (y < z.yMin || y > z.yMax || y - d.h < z.topMin) {
      return { ok: false, reason: '这里放不下（超出可摆地面）' };
    }
    // 底座四角必须在地面梯形内（避免贴侧墙悬空或压前栏）
    const fp = placementFootprint(itemId, x, y);
    if (fp.y < 142) return { ok: false, reason: '太靠近后墙，留出通道' };
    const side = boundsAt(y);
    if (x - half * 0.72 < side.left - 6 || x + half * 0.72 > side.right + 6) {
      return { ok: false, reason: '太靠近侧墙了' };
    }
    return { ok: true };
  }

  // 已摆家具「摆放底座占地」（比纯碰撞略贴合底座，用于家具间防重叠）
  function placementFootprint(itemId, x, y) {
    const d = HZ.Furniture.def(itemId);
    if (!d) return { x: x, y: y, w: 0, h: 0 };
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

  // 已摆家具「行走障碍」（薄软垫坐垫/毛毯可踩上去不挡路；高家具/秋千架底座挡路）
  function walkObstacleList(itemId, x, y) {
    switch (itemId) {
      case 'f_201':
      case 'f_204':
      case 'f_203':
        return []; // 软垫可踩、墙挂不挡地面
      case 'f_202': return [{ x: x - 11, y: y - 8, w: 22, h: 10 }];
      case 'f_205': return [{ x: x - 18, y: y - 7, w: 36, h: 10 }];
      // 秋千只有左右两根木立柱是地面障碍（座板悬空在 seatY=y-10），中间与座前点可正常站立走动
      case 'f_206': return [
        { x: x - 31, y: y - 7, w: 10, h: 10 },
        { x: x + 21, y: y - 7, w: 10, h: 10 }
      ];
      case 'f_207': return [{ x: x - 24, y: y - 11, w: 48, h: 13 }];
      case 'f_208': return [{ x: x - 22, y: y - 8, w: 44, h: 10 }];
      default: return [{ x: x - 16, y: y - 7, w: 32, h: 10 }];
    }
  }

  function walkObstaclePlaced(itemId, x, y) {
    const list = walkObstacleList(itemId, x, y);
    return list.length ? list[0] : null;
  }

  // 固定物件「底座占地」：只包贴地部分，鼠可以绕到跑轮/纸箱/水瓶后面而不被高轮廓挡住
  function fixedFootprint(o) {
    if (!o) return null;
    const cx = o.cx !== undefined ? o.cx : (o.x + o.w / 2);
    const by = o.baseY !== undefined ? o.baseY : (o.y + o.h);
    switch (o.id) {
      case 'wheel':   return { x: cx - 40, y: by - 7, w: 80, h: 10 };
      case 'bowl':    return { x: cx - 14, y: by - 7, w: 28, h: 10 };
      case 'bottle':  return { x: cx - 7, y: by - 5, w: 14, h: 9 };
      case 'hideout': return { x: cx - 33, y: by - 14, w: 66, h: 18 };
      case 'balls':   return { x: cx - 26, y: by - 9, w: 52, h: 12 };
      default: return { x: o.x, y: by - 8, w: o.w, h: 10 };
    }
  }

  function fixedPlacementFootprint(o) {
    const fp = fixedFootprint(o);
    if (!fp) return null;
    // 摆放防重叠时按底座略外扩 2px，保证视觉也不穿插
    return { x: fp.x - 2, y: fp.y - 1, w: fp.w + 4, h: fp.h + 2 };
  }

  // 不依赖 Scene.init 的固定设施占位列表（存档归一化启动早期可用）
  function fallbackFixedList() {
    const cfgList = HZ.CONFIG && HZ.CONFIG.economy && HZ.CONFIG.economy.fixedLayout;
    if (Array.isArray(cfgList) && cfgList.length) {
      return cfgList.map(function (p) {
        const fp = fixedFootprint({ id: p.id, cx: p.cx, baseY: p.baseY });
        return { id: p.id, cx: p.cx, baseY: p.baseY, x: fp.x, y: fp.y, w: fp.w, h: fp.h, footprint: fp };
      });
    }
    return [
      { id: 'wheel', cx: 106, baseY: 218, w: 66, h: 84 },
      { id: 'bowl', cx: 160, baseY: 272, w: 29, h: 23 },
      { id: 'bottle', cx: 466, baseY: 214, w: 18, h: 59 },
      { id: 'hideout', cx: 520, baseY: 256, w: 78, h: 83 },
      { id: 'balls', cx: 568, baseY: 288, w: 61, h: 30 }
    ];
  }

  function intersects(a, b, pad) {
    const p = pad || 0;
    return a.x - p < b.x + b.w && a.x + a.w + p > b.x &&
      a.y - p < b.y + b.h && a.y + a.h + p > b.y;
  }

  function obstacles(state, ignoreUid) {
    const out = [];
    // Scene 存在时尊重其返回值（含单测显式桩成 [] 的空房间）；未加载 Scene 时才用回退表
    const list = (HZ.Scene && HZ.Scene.objects) ? (HZ.Scene.objects() || []) : fallbackFixedList();
    list.forEach(function (o) {
      const fp = fixedFootprint(o);
      if (fp) out.push(fp);
    });
    const placed = (state && state.room && Array.isArray(state.room.placed)) ? state.room.placed : [];
    placed.forEach(function (p) {
      if (!p || (ignoreUid && p.uid === ignoreUid)) return;
      walkObstacleList(p.itemId, p.x, p.y).forEach(function (ob) { out.push(ob); });
    });
    return out;
  }

  // 角色占地位：以脚底为中心 12×8 的小盒做避障，能贴近底座绕行又不穿模
  // opts.pad 供寻路内部加安全余量（默认 1，寻路/拉直用 2.5 防擦角）
  function canStand(state, x, y, opts) {
    opts = opts || {};
    if (!canWalkArea(x, y)) return false;
    const box = { x: x - 6, y: y - 5, w: 12, h: 8 };
    const obs = obstacles(state, opts.ignoreUid);
    const pad = opts.pad !== undefined ? opts.pad : 1;
    for (let i = 0; i < obs.length; i++) {
      if (intersects(box, obs[i], pad)) return false;
    }
    return true;
  }

  function nearestWalkable(state, x, y, opts) {
    opts = opts || {};
    const c = clampArea(x, y);
    if (canStand(state, c.x, c.y, opts)) return c;
    for (let r = 6; r <= 180; r += 6) {
      const steps = Math.max(8, Math.ceil(r * 0.9));
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const px = Math.round(c.x + Math.cos(a) * r);
        const py = Math.round(c.y + Math.sin(a) * r * 0.72);
        if (canStand(state, px, py, opts)) return { x: px, y: py };
      }
    }
    return c;
  }

  function cellIndex(cx, cy) {
    return cy * COLS + cx;
  }

  function toCell(x, y) {
    return {
      cx: Math.max(0, Math.min(COLS - 1, Math.floor(x / CELL))),
      cy: Math.max(0, Math.min(ROWS - 1, Math.floor((y - Y0) / CELL)))
    };
  }

  function cellPoint(cx, cy) {
    return { x: cx * CELL + CELL / 2, y: Y0 + cy * CELL + CELL / 2 };
  }

  function lineClear(state, ax, ay, bx, by, opts) {
    const dx = bx - ax, dy = by - ay;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const steps = Math.max(1, Math.ceil(dist / 1.5));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (!canStand(state, ax + dx * t, ay + dy * t, opts)) return false;
    }
    return true;
  }

  function nearestFreeCell(state, cx, cy, opts) {
    if (isWalkableCell(state, cx, cy, opts)) return { cx: cx, cy: cy };
    for (let r = 1; r <= 18; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) continue;
          if (isWalkableCell(state, nx, ny, opts)) return { cx: nx, cy: ny };
        }
      }
    }
    return { cx: cx, cy: cy };
  }

  function isWalkableCell(state, cx, cy, opts) {
    const p = cellPoint(cx, cy);
    return canStand(state, p.x, p.y, opts);
  }

  // A* 网格寻路（8 邻接，禁斜穿障碍角）+ 视线拉直；不可达终点退到最近可达格。
  function findPath(state, sx, sy, tx, ty, opts) {
    opts = opts || {};
    // 规划统一加安全余量，保证拉直后的路径相对真实障碍（pad=1）仍有净空
    const pOpts = Object.assign({}, opts, { pad: Math.max(2.5, opts.pad || 0) });
    const startC = clampArea(sx, sy);
    const endRaw = clampArea(tx, ty);
    const endC = nearestWalkable(state, endRaw.x, endRaw.y, pOpts);

    // A8 起点受困保护：若角色当前位置恰在障碍边沿/刚落定的拥挤点（canStand(pad=2.5) 为 false），
    // 先用不带宽 pad 的净空路线退到最近可站格点，再以该点为 A* 起点，绝不因 safe 列表为空退化成直达终点直线穿障碍。
    let effStart = startC;
    const prePoints = [];
    if (!canStand(state, startC.x, startC.y, pOpts)) {
      const safeStart = nearestWalkable(state, startC.x, startC.y, pOpts);
      effStart = safeStart;
      if (Math.hypot(safeStart.x - startC.x, safeStart.y - startC.y) > 2) {
        prePoints.push({ x: Math.round(safeStart.x), y: Math.round(safeStart.y) });
      }
    }

    if (lineClear(state, effStart.x, effStart.y, endC.x, endC.y, pOpts)) {
      if (prePoints.length && Math.hypot(prePoints[0].x - endC.x, prePoints[0].y - endC.y) > 4) {
        return prePoints.concat([{ x: Math.round(endC.x), y: Math.round(endC.y) }]);
      }
      return [{ x: Math.round(endC.x), y: Math.round(endC.y) }];
    }

    const sc0 = toCell(effStart.x, effStart.y);
    const tc0 = toCell(endC.x, endC.y);
    const sc = nearestFreeCell(state, sc0.cx, sc0.cy, pOpts);
    const tc = nearestFreeCell(state, tc0.cx, tc0.cy, pOpts);
    const startIdx = cellIndex(sc.cx, sc.cy);
    const goalIdx = cellIndex(tc.cx, tc.cy);

    const total = COLS * ROWS;
    const gScore = new Float32Array(total);
    const fScore = new Float32Array(total);
    const came = new Int32Array(total);
    const closed = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      gScore[i] = Infinity;
      fScore[i] = Infinity;
      came[i] = -1;
    }
    const open = [startIdx];
    gScore[startIdx] = 0;
    fScore[startIdx] = Math.abs(tc.cx - sc.cx) + Math.abs(tc.cy - sc.cy);

    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    let guard = 0;
    while (open.length && guard++ < total * 4) {
      let bestPos = 0;
      for (let i = 1; i < open.length; i++) {
        if (fScore[open[i]] < fScore[open[bestPos]]) bestPos = i;
      }
      const cur = open[bestPos];
      open[bestPos] = open[open.length - 1];
      open.pop();
      if (cur === goalIdx) break;
      if (closed[cur]) continue;
      closed[cur] = 1;

      const cx = cur % COLS;
      const cy = Math.floor(cur / COLS);
      for (let d = 0; d < dirs.length; d++) {
        const dx = dirs[d][0], dy = dirs[d][1];
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) continue;
        if (!isWalkableCell(state, nx, ny, pOpts)) continue;
        if (dx !== 0 && dy !== 0) {
          if (!isWalkableCell(state, cx + dx, cy, pOpts) || !isWalkableCell(state, cx, cy + dy, pOpts)) continue;
        }
        const ni = cellIndex(nx, ny);
        if (closed[ni]) continue;
        const stepCost = (dx !== 0 && dy !== 0) ? 1.414 : 1;
        const ng = gScore[cur] + stepCost;
        if (ng < gScore[ni]) {
          came[ni] = cur;
          gScore[ni] = ng;
          fScore[ni] = ng + Math.hypot(tc.cx - nx, tc.cy - ny);
          if (open.indexOf(ni) < 0) open.push(ni);
        }
      }
    }

    // 回溯：若没到达 goal（极端封死），退回到离 goal 最近的 closed 节点
    let node = goalIdx;
    if (came[node] === -1 && node !== startIdx) {
      let bestD = Infinity;
      for (let i = 0; i < total; i++) {
        if (!closed[i]) continue;
        const ix = i % COLS, iy = Math.floor(i / COLS);
        const dd = Math.hypot(tc.cx - ix, tc.cy - iy);
        if (dd < bestD) { bestD = dd; node = i; }
      }
    }
    const cells = [];
    let curNode = node;
    while (curNode !== -1 && curNode !== startIdx) {
      cells.push({ x: (curNode % COLS) * CELL + CELL / 2, y: Y0 + Math.floor(curNode / COLS) * CELL + CELL / 2 });
      curNode = came[curNode];
      if (cells.length > total) break;
    }
    cells.reverse();
    // 终点微调为精确最近可达点（若与末端网格点几乎重合则不重复加）
    if (lineClear(state, cells.length ? cells[cells.length - 1].x : effStart.x, cells.length ? cells[cells.length - 1].y : effStart.y,
      endC.x, endC.y, pOpts)) {
      if (!cells.length || Math.hypot(cells[cells.length - 1].x - endC.x, cells[cells.length - 1].y - endC.y) > 4) {
        cells.push({ x: Math.round(endC.x), y: Math.round(endC.y) });
      } else {
        cells[cells.length - 1] = { x: Math.round(endC.x), y: Math.round(endC.y) };
      }
    }

    // 视线拉直（减少锯齿折线，让绕行自然）；拉直结果逐段复核，任一不通则退回保守序列
    const out = [];
    let ax = effStart.x, ay = effStart.y;
    let i = 0;
    while (i < cells.length) {
      let far = i;
      for (let j = Math.min(cells.length - 1, i + 12); j > i; j--) {
        if (lineClear(state, ax, ay, cells[j].x, cells[j].y, pOpts)) { far = j; break; }
      }
      out.push({ x: cells[far].x, y: cells[far].y });
      ax = cells[far].x;
      ay = cells[far].y;
      i = far + 1;
    }
    let px = effStart.x, py = effStart.y;
    let verified = out.length > 0;
    for (let k = 0; k < out.length; k++) {
      if (!lineClear(state, px, py, out[k].x, out[k].y, pOpts)) { verified = false; break; }
      px = out[k].x; py = out[k].y;
    }
    if (verified) return out;
    // 保守回退：只输出与前一输出点连线清晰的原始网格点（跳过会碰障的锯齿点，不跨障碍跳点）
    const safe = [];
    let lx = effStart.x, ly = effStart.y;
    for (let k = 0; k < cells.length; k++) {
      const c = cells[k];
      if (lineClear(state, lx, ly, c.x, c.y, pOpts)) {
        safe.push({ x: Math.round(c.x), y: Math.round(c.y) });
        lx = c.x; ly = c.y;
      }
    }
    const merged = prePoints.concat(safe);
    if (merged.length) return merged;
    // 极端兜底（例如终点被完全围死且起点也出不来）：只走到最近可站点，绝不直接穿障碍去 endC
    return [{ x: Math.round(effStart.x), y: Math.round(effStart.y) }];
  }

  function cancel(v) {
    if (!v) return;
    v.navQueue = null;
    v.navDone = null;
    v.navState = null;
    v.onArrive = null;
  }

  // 绕障行走：沿路径点串行调用 Mouse.walkTo；带卡住重规划兜底。
  function walkTo(state, v, tx, ty, onArrive, opts) {
    if (!v) return [];
    cancel(v);
    // 防止未播完的动作 actT 阻塞 Mouse.update 行走分支导致原地不动
    v.actT = 0;
    const end = nearestWalkable(state, tx, ty, opts || {});
    const pts = findPath(state, v.x, v.y, end.x, end.y, opts || {});
    if (!pts.length) {
      v.x = end.x; v.y = end.y;
      v.targetX = end.x; v.targetY = end.y;
      HZ.Mouse.act(v, 'idle', 0);
      if (onArrive) onArrive();
      return [{ x: end.x, y: end.y }];
    }
    v.navQueue = pts.slice();
    v.navDone = onArrive || null;
    v.navState = state;
    v.navRetries = 0;
    v.navStuckT = 0;
    v.navLastX = v.x;
    v.navLastY = v.y;
    nextSegment(v, onArrive);
    return pts;
  }

  function nextSegment(v) {
    const q = v.navQueue;
    if (!q || !q.length) {
      const cb = v.navDone;
      v.navQueue = null;
      v.navDone = null;
      v.navState = null;
      if (cb) cb();
      return;
    }
    const pt = q[0];
    HZ.Mouse.walkTo(v, pt.x, pt.y, function () {
      // 若中途被外部打断（navQueue 被清空或替换），丢弃本段后续
      if (v.navQueue !== q) return;
      v.navQueue.shift();
      v.navStuckT = 0;
      v.navLastX = v.x;
      v.navLastY = v.y;
      nextSegment(v);
    });
  }

  function update(state, v, dt) {
    if (!v || !v.navQueue || !v.navQueue.length || v.away || v.inBox) return;
    if (v.state !== 'walk') return;
    v.navStuckT = (v.navStuckT || 0) + dt;
    if (v.navStuckT < 0.9) return;
    const moved = Math.hypot(v.x - (v.navLastX || v.x), v.y - (v.navLastY || v.y));
    v.navStuckT = 0;
    v.navLastX = v.x;
    v.navLastY = v.y;
    if (moved >= 3) return;
    // 0.9s 几乎没挪动：重新寻路恢复，最多 2 次后安全落在最近可达点
    v.navRetries = (v.navRetries || 0) + 1;
    const curTarget = v.navQueue[v.navQueue.length - 1];
    if (v.navRetries > 2) {
      const safe = nearestWalkable(state, v.x, v.y);
      const done = v.navDone;
      cancel(v);
      v.x = safe.x; v.y = safe.y;
      HZ.Mouse.act(v, 'idle', 0);
      if (done) done();
      return;
    }
    const done = v.navDone;
    cancel(v);
    HZ.Mouse.act(v, 'idle', 0);
    walkTo(state, v, curTarget.x, curTarget.y, function () {
      if (done) done();
    }, {});
  }

  return {
    WALK: WALK,
    boundsAt: boundsAt,
    canWalkArea: canWalkArea,
    clampArea: clampArea,
    canPlaceArea: canPlaceArea,
    placementFootprint: placementFootprint,
    walkObstaclePlaced: walkObstaclePlaced,
    fixedFootprint: fixedFootprint,
    fixedPlacementFootprint: fixedPlacementFootprint,
    fallbackFixedList: fallbackFixedList,
    intersects: intersects,
    obstacles: obstacles,
    canStand: canStand,
    nearestWalkable: nearestWalkable,
    findPath: findPath,
    walkTo: walkTo,
    cancel: cancel,
    update: update
  };
})();
