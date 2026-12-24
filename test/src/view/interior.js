// 纸箱窝内部小空间视图（A8）
// 主房间之外的第二场景视图：仅服务固定纸箱窝实例（boxInterior 槽位 + 在箱鼠互动），不是多房间经营。
window.HZ = window.HZ || {};

HZ.Interior = (function () {
  const VW = 640;
  const VH = 360;
  const INK = '#2a1c12';
  const WALK = { yMin: 186, yMax: 282, leftBack: 102, rightBack: 538, leftFront: 88, rightFront: 552 };

  let bgLayer = null;
  let built = false;
  let decorOpen = false;

  const DECOR_ORDER = ['cushion', 'blanket', 'dish', 'toy', 'charm'];
  const DECOR_LABELS = { cushion: '软垫', blanket: '小毯', dish: '食盆', toy: '玩具', charm: '挂饰' };

  function slotsCfg() {
    return (HZ.CONFIG && HZ.CONFIG.boxInterior && HZ.CONFIG.boxInterior.slots) || [];
  }

  function slotDef(slotId) {
    return slotsCfg().find(function (s) { return s.id === slotId; }) || null;
  }

  function readSlots(state) {
    const defSlots = slotsCfg();
    const raw = (state && state.room && state.room.boxInterior && state.room.boxInterior.slots) || {};
    const out = {};
    defSlots.forEach(function (d) {
      const n = Number(raw[d.id]);
      out[d.id] = isFinite(n) ? ((Math.floor(n) % 3 + 3) % 3) : 0;
    });
    return out;
  }

  // 切换槽位款式（返回新索引；直接改 state 内存，由 main 负责 save）
  function cycleSlot(state, slotId) {
    if (!state.room) state.room = {};
    if (HZ.Save && HZ.Save.normalizeBoxInterior) {
      state.room.boxInterior = HZ.Save.normalizeBoxInterior(state.room.boxInterior);
    } else if (!state.room.boxInterior) {
      state.room.boxInterior = { slots: {} };
    }
    const def = slotDef(slotId);
    if (!def) return -1;
    const cur = state.room.boxInterior.slots[slotId] || 0;
    const next = (cur + 1) % (def.options.length || 3);
    state.room.boxInterior.slots[slotId] = next;
    return next;
  }

  function setSlot(state, slotId, index) {
    const def = slotDef(slotId);
    if (!def) return false;
    if (HZ.Save && HZ.Save.normalizeBoxInterior) {
      state.room.boxInterior = HZ.Save.normalizeBoxInterior(state.room.boxInterior);
    }
    const n = Number(index);
    state.room.boxInterior.slots[slotId] = isFinite(n) ? ((Math.floor(n) % 3 + 3) % 3) : 0;
    return true;
  }

  // ---------------- 布局与命中（绘制/命中共用） ----------------

  function backButton() {
    return { kind: 'interiorBack', x: 322, y: 28, w: 92, h: 20 };
  }

  function placeLabel() {
    return { x: 212, y: 28, w: 102, h: 20 };
  }

  function isDecorOpen() { return decorOpen; }
  function setDecorOpen(v) { decorOpen = !!v; return decorOpen; }

  // 底部 4 个内部按钮：布置 / 抚摸 / 陪它休息 / 钻出纸箱
  function actionButtons(state) {
    const spec = [
      { action: 'decor', label: '布置', w: 78 },
      { action: 'pet', label: '抚摸', w: 78 },
      { action: 'rest', label: '陪它休息', w: 104 },
      { action: 'out', label: '钻出纸箱', w: 104 }
    ];
    const gap = 8, y = 290, h = 26;
    const total = spec.reduce(function (s, b) { return s + b.w; }, 0) + gap * (spec.length - 1);
    let x = Math.round((VW - total) / 2);
    return spec.map(function (it) {
      const b = { kind: 'interiorAct', action: it.action, label: it.label, x: x, y: y, w: it.w, h: h };
      x += it.w + gap;
      return b;
    });
  }

  function decorPanelRect() {
    return { x: 194, y: 54, w: 284, h: 174 };
  }

  function decorCloseRect() {
    const p = decorPanelRect();
    return { x: p.x + p.w - 30, y: p.y + 4, w: 22, h: 16 };
  }

  // 布置面板内 5 槽 × 3 款精准按钮（点选即设定，不用循环切换）
  function decorOptionRects() {
    const out = [];
    DECOR_ORDER.forEach(function (slotId, row) {
      const def = slotDef(slotId);
      const opts = def ? def.options : [];
      for (let j = 0; j < 3; j++) {
        out.push({
          slotId: slotId,
          index: j,
          label: opts[j] || String(j + 1),
          x: 246 + j * 72,
          y: 82 + row * 25,
          w: 68,
          h: 20
        });
      }
    });
    return out;
  }

  // 场景内槽位点击框（点家具本体也可直接换款）
  function slotHitBoxes() {
    const specs = {
      cushion: { dx: -40, dy: -16, w: 80, h: 24 },
      blanket: { dx: -46, dy: -15, w: 92, h: 26 },
      dish:    { dx: -24, dy: -12, w: 48, h: 24 },
      toy:     { dx: -16, dy: -16, w: 32, h: 26 },
      charm:   { dx: -24, dy: -12, w: 48, h: 36 }
    };
    return slotsCfg().map(function (d) {
      const sp = specs[d.id] || { dx: -20, dy: -16, w: 40, h: 20 };
      return { slotId: d.id, x: d.x + sp.dx, y: d.y + sp.dy, w: sp.w, h: sp.h };
    });
  }

  function canWalk(x, y) {
    if (y < WALK.yMin || y > WALK.yMax) return false;
    const t = (y - WALK.yMin) / (WALK.yMax - WALK.yMin);
    const l = WALK.leftBack + (WALK.leftFront - WALK.leftBack) * t;
    const r = WALK.rightBack + (WALK.rightFront - WALK.rightBack) * t;
    return x >= l && x <= r;
  }

  function clampWalk(x, y) {
    const cy = Math.max(WALK.yMin, Math.min(WALK.yMax, y));
    const t = (cy - WALK.yMin) / (WALK.yMax - WALK.yMin);
    const l = WALK.leftBack + (WALK.leftFront - WALK.leftBack) * t;
    const r = WALK.rightBack + (WALK.rightFront - WALK.rightBack) * t;
    return { x: Math.max(l, Math.min(r, x)), y: cy };
  }

  // 在箱鼠的默认休息位（按 index 稳定错开；避开全部槽位点击热区及其上方鼠身，保证进箱后直接点软垫/小毯是躺下而不是误触抚摸）
  function homeSpotFor(mouseId, index) {
    const spots = [
      { x: 252, y: 200 }, { x: 392, y: 200 }, { x: 330, y: 198 },
      { x: 108, y: 194 }, { x: 524, y: 196 }, { x: 418, y: 276 }
    ];
    const i = Math.max(0, Number(index) || 0) % spots.length;
    return { x: spots[i].x, y: spots[i].y };
  }

  // ---------------- 像素绘制 ----------------

  function box(ctx, x, y, w, h, fill, line) {
    ctx.fillStyle = line || INK;
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
  }

  function poly(ctx, pts, fill, stroke) {
    ctx.beginPath();
    ctx.moveTo(Math.round(pts[0][0]), Math.round(pts[0][1]));
    for (let i = 1; i < pts.length; i++) ctx.lineTo(Math.round(pts[i][0]), Math.round(pts[i][1]));
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); }
  }

  function buildBg() {
    const cv = document.createElement('canvas');
    cv.width = VW;
    cv.height = VH;
    const g = cv.getContext('2d');
    g.imageSmoothingEnabled = false;

    // 外部底色（箱子外的暖暗空间）
    g.fillStyle = '#3d2718';
    g.fillRect(0, 0, VW, VH);

    // 纸箱内壁后墙：梯形剖面（左后角 (86,56) 右后角 (554,56) 右前脚 (552,174) 左前脚 (88,174)）
    poly(g, [[84, 52], [556, 52], [556, 176], [84, 176]], '#a87c50');
    // 瓦楞竖纹（精致、低对比）
    for (let x = 88; x < 554; x += 4) {
      g.fillStyle = (x % 8 === 0) ? '#a27649' : '#b08358';
      g.fillRect(x, 58, 2, 116);
    }
    // 后墙上下纸板压痕线
    g.fillStyle = '#8d6231';
    g.fillRect(86, 98, 468, 2);
    g.fillStyle = '#c89b6a';
    g.fillRect(86, 100, 468, 1);
    g.fillStyle = '#6b4529';
    g.fillRect(84, 170, 472, 5);
    g.fillStyle = '#dcb383';
    g.fillRect(86, 169, 468, 1);

    // 左侧内折纸壁（厚折边）
    poly(g, [[38, 40], [84, 52], [88, 176], [36, 300]], '#8d6231');
    poly(g, [[38, 40], [50, 42], [52, 286], [36, 300]], '#a17649');
    g.lineWidth = 2;
    g.strokeStyle = INK;
    g.beginPath();
    g.moveTo(84, 52); g.lineTo(88, 176); g.lineTo(36, 300);
    g.moveTo(556, 52); g.lineTo(552, 176); g.lineTo(604, 300);
    g.stroke();

    // 右侧内折纸壁
    poly(g, [[556, 52], [602, 40], [604, 300], [552, 176]], '#7d5432');
    poly(g, [[590, 42], [602, 40], [604, 300], [590, 286]], '#9c6b45');
    g.strokeStyle = INK;
    g.beginPath();
    g.moveTo(556, 52); g.lineTo(552, 176); g.lineTo(604, 300);
    g.stroke();

    // 纸板透气圆孔（左上/右上成对小孔，经典纸箱细节）
    [132, 152, 492, 512].forEach(function (hx) {
      g.fillStyle = INK;
      g.fillRect(hx - 4, 118, 8, 8);
      g.fillRect(hx - 3, 117, 6, 10);
      g.fillRect(hx - 5, 119, 10, 6);
      g.fillStyle = '#2f1d10';
      g.fillRect(hx - 2, 119, 4, 6);
    });

    // 纸板顶沿翻边与瓦楞横截面（三层纸板的切口小孔，强化真实纸箱质感）
    g.fillStyle = '#b98e5f';
    g.fillRect(40, 46, 560, 5);
    g.fillStyle = '#e4c294';
    g.fillRect(40, 46, 560, 1);
    for (let x = 44; x < 596; x += 4) {
      g.fillStyle = '#7d5432';
      g.fillRect(x, 48, 2, 2);
    }

    // 后墙顶部左右两段封箱胶带（避开中央位置牌，不穿帮）
    box(g, 118, 50, 54, 10, '#ecd3a3', '#b98e56');
    box(g, 468, 50, 54, 10, '#ecd3a3', '#b98e56');
    for (let x = 121; x < 520; x += 5) {
      if (x > 168 && x < 472) continue;
      g.fillStyle = '#d6b984';
      g.fillRect(x, 51, 1, 8);
    }
    // 斜贴牛皮纸胶带（左上折角处，透明暖黄质感）
    poly(g, [[100, 52], [110, 50], [124, 78], [114, 80]], '#dfc088', '#b98e56');
    for (let i = 0; i < 6; i++) {
      g.fillStyle = '#eed6ab';
      g.fillRect(104 + Math.round(i * 2.5), 54 + i * 4, 6, 2);
    }

    // 侧壁内折压痕（折边厚度与立体折角）与侧壁瓦楞切边
    poly(g, [[50, 44], [62, 47], [64, 176], [50, 286]], '#8a5e38', null);
    g.fillStyle = '#b88b5b';
    g.fillRect(62, 50, 2, 126);
    g.fillStyle = '#6b4529';
    g.fillRect(58, 50, 2, 128);
    for (let yy = 54; yy < 172; yy += 4) {
      g.fillStyle = '#5e3c22';
      g.fillRect(41, yy, 2, 2);
    }
    g.fillStyle = '#9c6b45';
    g.fillRect(578, 48, 2, 124);
    g.fillStyle = '#5a3920';
    g.fillRect(582, 48, 2, 128);
    for (let yy = 54; yy < 172; yy += 4) {
      g.fillStyle = '#4d2f1a';
      g.fillRect(597, yy, 2, 2);
    }

    // 隐蔽角落：右侧挂布小暗帘（柔软碎花布遮住的小角落）
    poly(g, [[474, 108], [540, 108], [542, 166], [472, 166]], INK);
    poly(g, [[476, 110], [538, 110], [539, 164], [474, 164]], '#8fa682');
    for (let yy = 114; yy < 162; yy += 10) {
      for (let xx = 480 + ((yy / 10) % 2) * 4; xx < 536; xx += 10) {
        g.fillStyle = '#f6ebd8';
        g.fillRect(xx, yy, 3, 3);
      }
    }
    // 布帘卷起一角露出暖暗小窝
    poly(g, [[474, 166], [512, 166], [502, 142], [474, 138]], '#53694b');
    box(g, 474, 106, 66, 5, '#d8a04b', INK);

    // 左上角叠纸小山（缓冲隐蔽角落）
    poly(g, [[96, 168], [114, 134], [138, 144], [146, 168]], '#e8d4b0');
    poly(g, [[102, 168], [120, 142], [146, 168]], '#f6ebd8');
    g.fillStyle = '#c9b38a';
    g.fillRect(112, 156, 22, 2);
    g.fillRect(118, 148, 16, 1);

    // 串灯线 + 暖色像素小灯泡（7 颗）
    g.strokeStyle = '#3b2416';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(180, 60);
    g.quadraticCurveTo(320, 88, 468, 60);
    g.stroke();
    for (let i = 0; i < 7; i++) {
      const t = (i + 0.5) / 7;
      const lx = Math.round(180 + (468 - 180) * t);
      const ly = Math.round(60 + 2 * (1 - t) * t * 44);
      g.fillStyle = INK;
      g.fillRect(lx - 3, ly, 6, 8);
      g.fillStyle = (i % 2 === 0) ? '#ffd978' : '#ffb86b';
      g.fillRect(lx - 2, ly + 1, 4, 5);
      g.fillStyle = '#fff6d6';
      g.fillRect(lx - 1, ly + 1, 2, 2);
    }

    // 柔软垫料地面（纸棉/木屑混合层，梯形）
    poly(g, [[88, 174], [552, 174], [604, 304], [36, 304]], '#f3e3c2');
    // 大块柔和色带（层次留白，不撒噪点）
    poly(g, [[84, 192], [560, 192], [564, 208], [80, 208]], '#ecd7b1');
    poly(g, [[66, 238], [576, 238], [580, 256], [62, 256]], '#efe1c0');
    poly(g, [[48, 276], [592, 276], [598, 292], [42, 292]], '#e8d2a5');
    // 墙脚与侧壁贴边柔和暗带（干净阶梯色带，营造纸板小房纵深）
    for (let yy = 175; yy < 191; yy += 2) {
      const t = (yy - 175) / 16;
      const a = Math.round((0.24 * Math.pow(1 - t, 1.4)) / 0.06) * 0.06;
      if (a < 0.02) continue;
      g.fillStyle = 'rgba(112,74,38,' + a.toFixed(3) + ')';
      g.fillRect(88, yy, 464, 2);
    }
    for (let yy = 178; yy < 302; yy += 2) {
      const off = Math.round((yy - 174) * 0.36);
      const steps = Math.max(0, 3 - Math.floor((yy - 178) / 42));
      for (let s = 0; s < steps; s++) {
        const a = 0.09;
        g.fillStyle = 'rgba(110,72,36,' + a.toFixed(3) + ')';
        const xL = Math.round(88 - off) + s * 5;
        const xR = Math.round(552 + off) - s * 5 - 5;
        g.fillRect(xL, yy, 5, 2);
        g.fillRect(xR, yy, 5, 2);
      }
    }
    // 左后/右后角落暗部（干净的嵌套暖暗三角，隐蔽角落更沉稳）
    for (let s = 0; s < 4; s++) {
      const wTri = 44 - s * 10, hTri = 34 - s * 7;
      poly(g, [[88, 175], [88 + wTri, 175], [88, 175 + hTri]], 'rgba(102,64,30,0.10)', null);
      poly(g, [[552, 175], [552 - wTri, 175], [552, 175 + hTri]], 'rgba(102,64,30,0.10)', null);
    }
    // 成簇纸棉小块：只在边角、侧壁根与家具周围成簇出现，中央留白干净（不再均匀撒白点）
    const puffClusters = [
      [[98, 186], [110, 183], [120, 189], [104, 193]],
      [[524, 186], [538, 182], [544, 192], [532, 194]],
      [[64, 224], [72, 236], [62, 246]],
      [[576, 226], [584, 238], [572, 250]],
      [[122, 232], [114, 238]],
      [[500, 238], [510, 234], [494, 244]],
      [[98, 290], [112, 294]],
      [[540, 286], [552, 292]]
    ];
    const puffs = [];
    puffClusters.forEach(function (cl) { cl.forEach(function (p) { puffs.push(p); }); });
    puffs.forEach(function (p, idx) {
      const w1 = 7 + (idx % 3) * 2;
      g.fillStyle = '#d9bd8c';
      g.fillRect(p[0] - 4, p[1] + 1, w1 + 2, 2);
      g.fillStyle = '#f7ecd4';
      g.fillRect(p[0] - 4, p[1] - 1, w1, 3);
      if (idx % 2 === 0) g.fillRect(p[0] - 1, p[1] - 3, 5, 2);
    });

    // 外侧地面与盒底外沿（前壁只画最底部一条，绝不挡鼠）
    g.fillStyle = '#5a3a24';
    g.fillRect(0, 304, VW, 56);
    g.fillStyle = '#8d6231';
    g.fillRect(28, 304, 584, 5);
    g.fillStyle = '#c89b6a';
    g.fillRect(30, 304, 580, 2);

    // 暖光柔斑（灯串与右下暖光，硬边像素棋盘过渡）
    for (let y = 150; y < 282; y += 2) {
      for (let x = 120; x < 520; x += 2) {
        const dx = (x - 320) / 210;
        const dy = (y - 206) / 76;
        const d = dx * dx + dy * dy;
        if (d > 1.25) continue;
        if (d < 0.65 || ((x + y) % 4 === 0 && d < 1.0)) {
          g.fillStyle = 'rgba(255,244,200,0.16)';
          g.fillRect(x, y, 2, 2);
        }
      }
    }

    return cv;
  }

  // 挂饰（墙上，y~112）
  function drawCharm(ctx, x, y, variant) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y - 24); ctx.lineTo(x, y - 8);
    ctx.stroke();
    if (variant === 0) {
      // 小星挂饰（五角像素星）
      const star = [
        '....#....', '...###...', '#########', '.#######.', '..#####..', '.###.###.', '##.....##'
      ];
      for (let r = 0; r < star.length; r++) {
        for (let c = 0; c < star[r].length; c++) {
          if (star[r][c] === '#') {
            ctx.fillStyle = INK;
            ctx.fillRect(x - 5 + c, y - 9 + r, 1, 1);
          }
        }
      }
      ctx.fillStyle = '#f2c14e';
      ctx.fillRect(x - 3, y - 6, 6, 4);
      ctx.fillRect(x - 1, y - 9, 2, 7);
      ctx.fillRect(x - 4, y - 5, 8, 2);
      ctx.fillStyle = '#fff1b8';
      ctx.fillRect(x - 1, y - 7, 2, 2);
    } else if (variant === 1) {
      // 干花束
      ctx.fillStyle = '#6d8763';
      ctx.fillRect(x - 3, y - 8, 2, 14);
      ctx.fillRect(x + 1, y - 6, 2, 12);
      ctx.fillRect(x - 1, y - 10, 2, 16);
      poly(ctx, [[x - 6, y + 2], [x + 6, y + 2], [x, y + 11]], '#e8d4b0', INK);
      box(ctx, x - 7, y - 12, 5, 5, '#d98363', INK);
      box(ctx, x + 2, y - 10, 5, 5, '#eba184', INK);
      box(ctx, x - 2, y - 15, 5, 5, '#f2c14e', INK);
    } else {
      // 木风铃
      box(ctx, x - 10, y - 10, 20, 4, '#c89b6a', INK);
      for (let i = -1; i <= 1; i++) {
        const lx = x + i * 7;
        ctx.fillStyle = INK;
        ctx.fillRect(lx, y - 6, 1, 8 + (i === 0 ? 3 : 0));
        box(ctx, lx - 2, y + 1 + (i === 0 ? 3 : 0), 4, 8, '#8fa682', INK);
      }
      ctx.fillStyle = INK;
      ctx.fillRect(x, y - 6, 1, 22);
      box(ctx, x - 3, y + 15, 6, 5, '#d98363', INK);
    }
  }

  function drawCushion(ctx, x, y, variant, sink) {
    const pal = [
      { top: '#f6ebd8', hi: '#fffdf7', side: '#d6c09b' },
      { top: '#8fa682', hi: '#b4c8a8', side: '#6d8763' },
      { top: '#d98363', hi: '#eba184', side: '#a8573c' }
    ][variant % 3];
    const s = sink || 0;
    const dy = s;
    const spread = Math.round(s * 1.5);
    // 地面软垫投影
    ctx.fillStyle = 'rgba(74,45,21,0.28)';
    ctx.fillRect(x - 38 - Math.floor(spread / 2), y + 1, 76 + spread, 7);
    poly(ctx, [[x - 40 - spread, y - 6], [x - 30 - Math.round(spread * 0.5), y - 16 + dy], [x + 30 + Math.round(spread * 0.5), y - 16 + dy], [x + 40 + spread, y - 6], [x + 36 + spread, y + 4], [x - 36 - spread, y + 4]], pal.side, INK);
    poly(ctx, [[x - 36 - spread, y - 8 + dy], [x - 26, y - 15 + dy], [x + 26, y - 15 + dy], [x + 36 + spread, y - 8 + dy], [x + 30 + spread, y - 2 + dy], [x - 30 - spread, y - 2 + dy]], pal.top, INK);
    ctx.fillStyle = pal.hi;
    ctx.fillRect(x - 22 - spread, y - 12 + dy, 16, 2);
    ctx.fillRect(x + 8 + spread, y - 12 + dy, 14, 2);
    // 压出的中央凹窝（s>0 时更深更宽）
    const dentW = s > 0 ? 24 + s * 4 : 20;
    ctx.fillStyle = pal.side;
    ctx.fillRect(Math.round(x - dentW / 2), y - 8 + dy, dentW, s > 0 ? 4 : 2);
    if (s > 0) {
      ctx.fillStyle = 'rgba(58,34,16,0.18)';
      ctx.fillRect(Math.round(x - dentW / 2 + 3), y - 7 + dy, dentW - 6, 2);
    }
  }

  function drawBlanket(ctx, x, y, variant) {
    const cols = [
      ['#d98363', '#f0c273'], ['#e88b9b', '#fffdf7'], ['#8fa682', '#f6ebd8']
    ][variant % 3];
    ctx.fillStyle = INK;
    ctx.fillRect(x - 46, y - 14, 92, 24);
    ctx.fillStyle = cols[0];
    ctx.fillRect(x - 45, y - 13, 90, 22);
    if (variant === 0) {
      ctx.fillStyle = cols[1];
      for (let sx = x - 36; sx < x + 42; sx += 16) ctx.fillRect(sx, y - 13, 7, 20);
    } else if (variant === 1) {
      ctx.fillStyle = cols[1];
      for (let yy = y - 9; yy < y + 7; yy += 7) {
        for (let xx = x - 36; xx < x + 40; xx += 12) ctx.fillRect(xx + (yy % 2) * 3, yy, 3, 3);
      }
    } else {
      ctx.fillStyle = cols[1];
      for (let sx = x - 34; sx < x + 44; sx += 18) ctx.fillRect(sx, y - 13, 4, 22);
      for (let sy = y - 8; sy < y + 8; sy += 8) ctx.fillRect(x - 45, sy, 90, 3);
    }
    ctx.fillStyle = cols[1];
    for (let fx = x - 44; fx < x + 44; fx += 6) {
      ctx.fillRect(fx, y + 9, 2, 3);
      ctx.fillRect(fx, y - 15, 2, 2);
    }
  }

  function drawSleepingMouse(ctx, v, bx, by, blanketVariant, now) {
    const savedX = v.x, savedY = v.y, savedT = v.animT, savedFacing = v.facing;
    v.x = bx; v.y = by - 3; v.animT = 0.25; v.facing = 1;
    HZ.Mouse.draw(ctx, v, now, { x: bx, y: by - 3, anim: 'pet', noShadow: true });
    v.x = savedX; v.y = savedY; v.animT = savedT; v.facing = savedFacing;

    const bv = (blanketVariant || 0) % 3;
    const pal = [
      ['#e59a67', '#f7cf7d', '#c8794d'],
      ['#e88b9b', '#fff4e4', '#c86c7f'],
      ['#8fa682', '#f6ebd8', '#6f8763']
    ][bv];
    const breathe = Math.round(Math.sin(now / 520) * 0.6);
    const topY = by - 23 + breathe;
    // 盖毯：斜俯视圆角梯形，盖住下半身
    poly(ctx, [
      [bx - 17, topY], [bx + 17, topY],
      [bx + 23, topY + 7], [bx + 25, by + 1],
      [bx - 25, by + 1], [bx - 23, topY + 7]
    ], pal[0], INK);
    ctx.fillStyle = pal[2];
    ctx.fillRect(bx - 23, by - 1, 46, 2);
    // 毯面花纹（与当前小毯款式一致）
    ctx.fillStyle = pal[1];
    if (bv === 0) {
      for (let sx = -14; sx <= 12; sx += 10) {
        ctx.fillRect(bx + sx, topY + 2, 4, by - topY - 5);
      }
    } else if (bv === 1) {
      for (let yy = topY + 4; yy < by - 3; yy += 6) {
        for (let xx = bx - 15; xx <= bx + 14; xx += 8) {
          ctx.fillRect(xx + ((yy - topY) % 2 ? 3 : 0), yy, 3, 3);
        }
      }
    } else {
      for (let sx = -14; sx <= 14; sx += 10) ctx.fillRect(bx + sx, topY + 1, 3, by - topY - 3);
      for (let yy = topY + 5; yy < by - 3; yy += 7) ctx.fillRect(bx - 21, yy, 42, 2);
    }
    // 两只小粉爪搭在被子边缘上
    [-11, 7].forEach(function (dx) {
      ctx.fillStyle = INK;
      ctx.fillRect(bx + dx - 1, topY - 3, 6, 5);
      ctx.fillStyle = '#f2b0ae';
      ctx.fillRect(bx + dx, topY - 2, 4, 3);
      ctx.fillStyle = INK;
      ctx.fillRect(bx + dx + 1, topY - 2, 1, 2);
      ctx.fillRect(bx + dx + 2, topY - 2, 1, 2);
    });

    // 呼吸 Z：位于名牌下方与右耳外侧的净空区，避免被耳朵或名牌遮挡
    const bob = Math.floor(((now / 700) % 1) * 4);
    drawPixelZ(ctx, bx + 34, by - 47 - bob, false);
    drawPixelZ(ctx, bx + 43, by - 37 - bob, true);
  }

  function drawPixelZ(ctx, zx, zy, small) {
    zx = Math.round(zx); zy = Math.round(zy);
    if (small) {
      ctx.fillStyle = '#fff6de';
      ctx.fillRect(zx - 1, zy - 1, 7, 7);
      ctx.fillStyle = INK;
      ctx.fillRect(zx, zy, 5, 1);
      ctx.fillRect(zx + 3, zy + 1, 1, 1);
      ctx.fillRect(zx + 2, zy + 2, 1, 1);
      ctx.fillRect(zx + 1, zy + 3, 1, 1);
      ctx.fillRect(zx, zy + 4, 5, 1);
    } else {
      ctx.fillStyle = '#fff6de';
      ctx.fillRect(zx - 1, zy - 1, 9, 9);
      ctx.fillStyle = INK;
      ctx.fillRect(zx, zy, 7, 1);
      ctx.fillRect(zx + 5, zy + 1, 1, 1);
      ctx.fillRect(zx + 4, zy + 2, 1, 1);
      ctx.fillRect(zx + 3, zy + 3, 1, 1);
      ctx.fillRect(zx + 2, zy + 4, 1, 1);
      ctx.fillRect(zx + 1, zy + 5, 1, 1);
      ctx.fillRect(zx, zy + 6, 7, 1);
    }
  }

  function drawDish(ctx, x, y, variant) {
    const pal = [
      ['#c89b6a', '#8d6231'], ['#d98363', '#a8573c'], ['#f6ebd8', '#7fbfe0']
    ][variant % 3];
    ctx.fillStyle = 'rgba(74,45,21,0.22)';
    ctx.fillRect(x - 24, y + 4, 48, 5);
    poly(ctx, [[x - 23, y - 6], [x + 23, y - 6], [x + 19, y + 8], [x - 19, y + 8]], pal[0], INK);
    ctx.fillStyle = pal[1];
    ctx.fillRect(x - 21, y - 2, 42, 3);
    ctx.fillStyle = pal[0];
    ctx.fillRect(x - 21, y - 10, 42, 6);
    ctx.fillStyle = INK;
    ctx.fillRect(x - 21, y - 11, 42, 1);
    ctx.fillRect(x - 22, y - 10, 1, 6);
    ctx.fillRect(x + 21, y - 10, 1, 6);
    // 粮粒
    ctx.fillStyle = '#a8713c';
    ctx.fillRect(x - 15, y - 9, 30, 5);
    ctx.fillStyle = '#d9a45b';
    [[-12, -8], [-6, -7], [0, -8], [7, -7], [12, -8], [-3, -6], [4, -6]].forEach(function (p) {
      ctx.fillRect(x + p[0], y + p[1], 3, 2);
    });
  }

  function drawToy(ctx, x, y, variant) {
    ctx.fillStyle = 'rgba(74,45,21,0.22)';
    ctx.fillRect(x - 14, y + 6, 28, 4);
    if (variant === 0) {
      // 纸团球（揉皱纸块）
      poly(ctx, [[x - 11, y - 4], [x - 5, y - 12], [x + 6, y - 11], [x + 12, y - 2], [x + 8, y + 7], [x - 7, y + 7]], '#f6ebd8', INK);
      ctx.fillStyle = '#d6c09b';
      ctx.fillRect(x - 5, y - 4, 8, 2);
      ctx.fillRect(x - 2, y - 9, 2, 7);
      ctx.fillRect(x + 2, y + 1, 5, 2);
    } else if (variant === 1) {
      // 草编球
      poly(ctx, [[x - 5, y - 12], [x + 5, y - 12], [x + 10, y - 8], [x + 11, y + 2], [x + 6, y + 7], [x - 6, y + 7], [x - 11, y + 2], [x - 10, y - 8]], '#d8a04b', INK);
      ctx.fillStyle = '#f0c273';
      ctx.fillRect(x - 4, y - 10, 3, 14);
      ctx.fillRect(x + 2, y - 10, 2, 14);
      ctx.fillRect(x - 8, y - 5, 16, 2);
      ctx.fillRect(x - 8, y + 1, 16, 2);
      ctx.fillStyle = '#a9762c';
      ctx.fillRect(x - 1, y - 10, 2, 16);
      ctx.fillRect(x - 9, y - 2, 18, 1);
    } else {
      // 小布鼠玩偶（陶土色）
      box(ctx, x - 6, y - 14, 7, 7, '#eba184', INK);
      box(ctx, x + 2, y - 12, 7, 7, '#eba184', INK);
      poly(ctx, [[x - 11, y + 6], [x - 9, y - 6], [x + 9, y - 6], [x + 12, y + 6]], '#d98363', INK);
      box(ctx, x - 5, y - 4, 10, 8, '#f6ebd8', null);
      ctx.fillStyle = INK;
      ctx.fillRect(x - 5, y - 3, 2, 2);
      ctx.fillRect(x + 4, y - 3, 2, 2);
    }
  }

  function drawSlot(ctx, slotId, x, y, variant, sink) {
    if (slotId === 'cushion') drawCushion(ctx, x, y, variant, sink);
    else if (slotId === 'blanket') drawBlanket(ctx, x, y, variant);
    else if (slotId === 'dish') drawDish(ctx, x, y, variant);
    else if (slotId === 'toy') drawToy(ctx, x, y, variant);
  }

  function font(ctx, size, bold, role) {
    if (HZ.HUD && HZ.HUD.font) HZ.HUD.font(ctx, size, bold, role);
    else ctx.font = (bold ? '700 ' : '400 ') + size + 'px sans-serif';
  }

  function pbox(ctx, x, y, w, h, opts) {
    if (HZ.HUD && HZ.HUD.font) {
      // 使用与 HUD 一致的 pixelBox 画法（hud.js 未导出 pixelBox，这里按同参数自绘）
      opts = opts || {};
      const fill = opts.fill || '#5a3a24';
      const border = opts.border || '#2a1c12';
      const inner = opts.inner || '#c89b6a';
      const shadow = opts.shadow || '#1b1108';
      ctx.fillStyle = shadow; ctx.fillRect(x + 2, y + 2, w, h);
      ctx.fillStyle = fill; ctx.fillRect(x, y, w, h);
      ctx.fillStyle = border;
      ctx.fillRect(x, y, w, 2); ctx.fillRect(x, y + h - 2, w, 2);
      ctx.fillRect(x, y, 2, h); ctx.fillRect(x + w - 2, y, 2, h);
      ctx.fillStyle = inner;
      ctx.fillRect(x + 2, y + 2, w - 4, 1);
      ctx.fillRect(x + 2, y + 2, 1, h - 4);
      return;
    }
    box(ctx, x, y, w, h, (opts && opts.fill) || '#5a3a24', INK);
  }

  // 内部绘制：背景 → 挂饰 → 槽位与在箱鼠按 footY 排序 → 内部名牌/操作提示 → 内部按钮
  // occupants: [{ view, mouse, sleeping, petUntil, sinkUntil }]（由 main 组装传入）
  function draw(ctx, state, now, occupants, activeId, hoverSlot) {
    if (!built) { bgLayer = buildBg(); built = true; }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bgLayer, 0, 0);

    const sv = readSlots(state);
    const defs = slotsCfg();
    const charm = defs.find(function (d) { return d.id === 'charm'; });
    if (charm) drawCharm(ctx, charm.x, charm.y, sv.charm);

    const items = [];
    let seq = 0;
    function add(footY, fn) { items.push({ footY: footY, seq: seq++, fn: fn }); }

    defs.forEach(function (d) {
      if (d.id === 'charm') return;
      // 软垫/小毯是贴地薄垫：排序锚点取垫面后沿，保证躺在垫面中央的鼠身体压在垫子上方
      const slotFootY = d.id === 'cushion' ? d.y - 14 : (d.id === 'blanket' ? d.y - 12 : d.y);
      add(slotFootY, function () {
        const nowWall = Date.now();
        let sink = 0;
        if (d.id === 'cushion') {
          occupants.forEach(function (o) {
            if (!o || !o.view) return;
            const ox = typeof o.view.boxX === 'number' ? o.view.boxX : o.view.x;
            const oy = typeof o.view.boxY === 'number' ? o.view.boxY : o.view.y;
            const onCushion = !o.view.boxMoving && o.sleeping && Math.abs(ox - d.x) < 34 && Math.abs(oy - (d.y - 4)) < 18;
            const arrivingSink = o.sinkUntil && nowWall < o.sinkUntil && Math.abs((o.sinkX !== undefined ? o.sinkX : ox) - d.x) < 56;
            if (onCushion) sink = Math.max(sink, 2);
            else if (arrivingSink) sink = Math.max(sink, 1);
          });
        }
        drawSlot(ctx, d.id, d.x, d.y, sv[d.id], sink);
      });
    });

    const tagQueue = [];
    (occupants || []).forEach(function (occ) {
      const v = occ.view;
      if (!v) return;
      const bx = typeof v.boxX === 'number' ? v.boxX : v.x;
      const by = typeof v.boxY === 'number' ? v.boxY : v.y;
      add(by, function () {
        const isActive = v.id === activeId || (occ.mouse && occ.mouse.id === activeId);
        const animOverride = occ.sleeping ? 'pet' : undefined;
        const savedT = v.animT;
        const savedX = v.x, savedY = v.y;
        if (occ.sleeping) v.animT = 0.25; // tick=3 (hold=2) -> pet_1 闭眼弯笑
        if (isActive && !occ.sleeping) {
          ctx.strokeStyle = '#3b2416';
          ctx.lineWidth = 3;
          ctx.beginPath(); ctx.ellipse(bx, by - 1, 16, 5, 0, 0, Math.PI * 2); ctx.stroke();
          ctx.strokeStyle = '#ffd666';
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.ellipse(bx, by - 1, 16, 5, 0, 0, Math.PI * 2); ctx.stroke();
        }
        if (occ.sleeping) {
          drawSleepingMouse(ctx, v, bx, by, sv.blanket, now);
        } else {
          v.x = bx; v.y = by;
          HZ.Mouse.draw(ctx, v, now, animOverride ? { anim: animOverride, noShadow: false } : null);
          v.x = savedX; v.y = savedY;
          v.animT = savedT;
        }
      });
      tagQueue.push(occ);
    });

    items.sort(function (a, b) { return (a.footY - b.footY) || (a.seq - b.seq); });
    items.forEach(function (it) { it.fn(); });

    if (hoverSlot) {
      const hb = slotHitBoxes().find(function (b) { return b.slotId === hoverSlot; });
      if (hb && hoverSlot !== 'charm') {
        ctx.strokeStyle = '#fff1b8';
        ctx.lineWidth = 1;
        ctx.strokeRect(hb.x + 0.5, hb.y + 0.5, hb.w - 1, hb.h - 1);
      }
    }

    tagQueue.forEach(function (occ) {
      if (!occ.mouse) return;
      const m = occ.mouse;
      const label = m.name + (occ.sleeping ? ' · 小憩' : '');
      font(ctx, 8, true);
      const tw = ctx.measureText(label).width;
      const w = Math.round(tw + 16);
      const bx = typeof occ.view.boxX === 'number' ? occ.view.boxX : occ.view.x;
      const by = typeof occ.view.boxY === 'number' ? occ.view.boxY : occ.view.y;
      let x = Math.round(bx - w / 2);
      x = Math.max(6, Math.min(VW - 6 - w, x));
      const y = Math.max(88, Math.min(272, Math.round(by - (occ.sleeping ? 73 : 66))));
      pbox(ctx, x, y, w, 13, { fill: m.id === activeId ? '#6b4529' : '#4c301f', inner: m.id === activeId ? '#f2c14e' : '#8d6231' });
      ctx.fillStyle = m.id === activeId ? '#f7e9cf' : '#e8d4b0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + w / 2, y + 7);
    });

    // 顶部压缩位置牌与「返回鼠屋」按钮（窄条放在速度按钮下方，避开左右 HUD 与串灯）
    const pl = placeLabel();
    pbox(ctx, pl.x, pl.y, pl.w, pl.h, { fill: '#6b4529', inner: '#f2c14e' });
    font(ctx, 12, true);
    ctx.fillStyle = '#f7e9cf';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('纸箱小窝', pl.x + pl.w / 2, pl.y + pl.h / 2 + 1);

    const bb = backButton();
    pbox(ctx, bb.x, bb.y, bb.w, bb.h, { fill: '#d98363', inner: '#fff1b8' });
    // 像素左箭头（小尺寸适配 20 高窄条）
    ctx.fillStyle = '#2a1c12';
    const ax = bb.x + 13, ay = bb.y + Math.floor(bb.h / 2);
    ctx.fillRect(ax, ay - 4, 2, 9);
    ctx.fillRect(ax - 2, ay - 3, 2, 7);
    ctx.fillRect(ax - 4, ay - 2, 2, 5);
    ctx.fillRect(ax - 6, ay - 1, 2, 3);
    font(ctx, 12, true);
    ctx.fillStyle = '#2a1c12';
    ctx.fillText('返回鼠屋', bb.x + bb.w / 2 + 5, bb.y + bb.h / 2 + 1);

    const btns = actionButtons(state);
    btns.forEach(function (b) {
      const isOut = b.action === 'out';
      const isDecor = b.action === 'decor';
      pbox(ctx, b.x, b.y, b.w, b.h, {
        fill: isOut ? '#d98363' : (b.action === 'rest' ? '#8fa682' : (isDecor && decorOpen ? '#8d6231' : '#5a3a24')),
        inner: isOut ? '#fff1b8' : (b.action === 'rest' ? '#e6f0de' : (isDecor && decorOpen ? '#f2c14e' : '#c89b6a'))
      });
      font(ctx, 12, true);
      ctx.fillStyle = (isOut || b.action === 'rest') ? '#2a1c12' : (isDecor && decorOpen ? '#fff1b8' : '#f7e9cf');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2 + 1);
    });

    if (decorOpen) drawDecorPanel(ctx, sv);
  }

  function drawDecorPanel(ctx, sv) {
    const p = decorPanelRect();
    pbox(ctx, p.x, p.y, p.w, p.h, { fill: '#f6ebd8', border: '#2a1c12', inner: '#fffdf7', shadow: '#1b1108' });
    // 面板标题栏（暖木色）
    ctx.fillStyle = '#5a3a24';
    ctx.fillRect(p.x + 2, p.y + 2, p.w - 4, 20);
    ctx.fillStyle = '#c89b6a';
    ctx.fillRect(p.x + 2, p.y + 2, p.w - 4, 1);
    font(ctx, 12, true);
    ctx.fillStyle = '#f7e9cf';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('小窝布置', p.x + 10, p.y + 13);

    // 关闭小按钮（清晰 7×7 像素 × 叉号）
    const cr = decorCloseRect();
    pbox(ctx, cr.x, cr.y, cr.w, cr.h, { fill: '#d98363', inner: '#fff1b8', shadow: '#3a2416' });
    ctx.fillStyle = '#2a1c12';
    for (let i = 0; i < 7; i++) {
      if (i === 3) {
        ctx.fillRect(cr.x + 9, cr.y + 4 + i, 3, 1);
      } else {
        ctx.fillRect(cr.x + 7 + i, cr.y + 4 + i, 2, 1);
        ctx.fillRect(cr.x + 13 - i, cr.y + 4 + i, 2, 1);
      }
    }

    DECOR_ORDER.forEach(function (slotId, row) {
      const yMid = 82 + row * 25 + 10;
      font(ctx, 12, true);
      ctx.fillStyle = '#4c301f';
      ctx.textAlign = 'left';
      ctx.fillText(DECOR_LABELS[slotId] || slotId, p.x + 12, yMid);
    });

    const cur = sv || { cushion: 0, blanket: 0, dish: 0, toy: 0, charm: 0 };
    decorOptionRects().forEach(function (opt) {
      const selected = cur[opt.slotId] === opt.index;
      pbox(ctx, opt.x, opt.y, opt.w, opt.h, {
        fill: selected ? '#8fa682' : '#efe0be',
        border: selected ? '#2a1c12' : '#8d6231',
        inner: selected ? '#e6f0de' : '#fff7e4',
        shadow: selected ? '#4c301f' : '#c9ad7e'
      });
      font(ctx, 12, selected);
      ctx.fillStyle = '#2a1c12';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(opt.label, opt.x + opt.w / 2, opt.y + opt.h / 2 + 1);
      if (selected) {
        // 选中款右上角小勾点（硬边像素点，不遮字）
        ctx.fillStyle = '#2f4a28';
        ctx.fillRect(opt.x + opt.w - 6, opt.y + 3, 3, 2);
        ctx.fillRect(opt.x + opt.w - 8, opt.y + 5, 2, 2);
      }
    });

    font(ctx, 8, false);
    ctx.fillStyle = '#7a5436';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('点款式立即换 · 点面板外或 Esc 收起', p.x + p.w / 2, p.y + p.h - 7);
  }

  function inBox(x, y, r) {
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  }

  function hitInteriorUI(x, y) {
    const bb = backButton();
    if (inBox(x, y, bb)) {
      return { kind: 'interiorBack' };
    }
    const btns = actionButtons();
    if (decorOpen) {
      if (inBox(x, y, decorCloseRect())) return { kind: 'interiorDecorClose' };
      const opts = decorOptionRects();
      for (let i = 0; i < opts.length; i++) {
        const o = opts[i];
        if (inBox(x, y, o)) return { kind: 'interiorDecorSet', slotId: o.slotId, index: o.index };
      }
      for (let i = 0; i < btns.length; i++) {
        if (inBox(x, y, btns[i])) {
          if (btns[i].action === 'decor') return { kind: 'interiorDecorClose' };
          return btns[i];
        }
      }
      if (inBox(x, y, decorPanelRect())) return { kind: 'interiorNoop' };
      return { kind: 'interiorDecorClose' };
    }
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i];
      if (inBox(x, y, b)) return b;
    }
    return null;
  }

  function hitSlot(x, y) {
    const list = slotHitBoxes();
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return b.slotId;
    }
    return null;
  }

  function resetCache() {
    built = false;
    bgLayer = null;
    decorOpen = false;
  }

  return {
    WALK: WALK,
    slotsCfg: slotsCfg,
    slotDef: slotDef,
    readSlots: readSlots,
    cycleSlot: cycleSlot,
    setSlot: setSlot,
    isDecorOpen: isDecorOpen,
    setDecorOpen: setDecorOpen,
    decorPanelRect: decorPanelRect,
    decorOptionRects: decorOptionRects,
    backButton: backButton,
    actionButtons: actionButtons,
    slotHitBoxes: slotHitBoxes,
    canWalk: canWalk,
    clampWalk: clampWalk,
    homeSpotFor: homeSpotFor,
    placeLabel: placeLabel,
    draw: draw,
    hitInteriorUI: hitInteriorUI,
    hitSlot: hitSlot,
    resetCache: resetCache
  };
})();
