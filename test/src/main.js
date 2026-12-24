// 启动、主循环、输入分发
// 虚拟分辨率固定 640×360（16:9），按屏幕等比放大并居中，保证像素不变形。
window.HZ = window.HZ || {};

(function () {
  const VW = 640;
  const VH = 360;

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const buffer = document.createElement('canvas');
  buffer.width = VW;
  buffer.height = VH;
  const bctx = buffer.getContext('2d');
  bctx.imageSmoothingEnabled = false;

  let view = { scale: 1, ox: 0, oy: 0, dpr: 1 };
  let state = null;
  let mouse = null;         // 当前（active）鼠的视图引用，保留旧变量减少改动
  let views = {};           // mouseId -> Mouse 视图；mouse 始终指向 active 那一只
  let speedMul = 1;
  let timeOffset = 0;
  let lastFrame = 0;
  let lastSave = 0;
  let drag = null;          // 已激活的拖拽（幽灵件跟随）
  let dragCandidate = null; // 按下但还没移动够：商店条目用来区分「点买」与「拖出」
  let moveBarMode = false;  // 选中家具点「移动」后进入的拖拽移动模式（点击目标点即落定）
  let movePreview = null;   // 移动模式下指针悬停的目标预览点（不占用 drag/dragCandidate）
  let swing = null;         // 秋千骑乘运行时状态（A2，不落档）
  let reopenTimer = null;   // 落定后延迟重开商店的定时器（让 +5 特效播完）
  let hiddenAt = 0;         // 切后台的墙钟时间，回前台按离线规则折算

  // ---------------- A8 立体鼠屋 / 跑轮与纸箱内部运行时状态 ----------------
  let viewMode = 'room';      // 'room' 公共鼠屋 | 'box' 纸箱窝内部小空间（非多房间经营）
  let transition = null;
  let wheelRide = null;
  let wheelSpeed = 0;
  let wheelAngle = 0;
  let boxTransit = null;
  let boxPopup = false;
  let lastBoxTapAt = -9999;
  let lastDoorHoleTapAt = -9999;
  let selectedUid = null;
  let hoverPos = null;
  let trails = [];
  let trailEmitT = 0;
  let idleSniff = { t: 0, next: 11 };
  let boxOccRt = {};
  let pendingBoxExitAfterTransition = null;
  let pendingOpenTodayAfterTransition = false;
  let pendingPanelAfterTransition = null;
  let lastDtForInterior = 0.016;
  let lastWallDt = 0.016;

  function hasNav() {
    return !!(HZ.RoomNav && HZ.RoomNav.walkTo);
  }

  function canWalkFull(x, y) {
    return hasNav() ? HZ.RoomNav.canWalkArea(x, y) : HZ.Mouse.canWalk(x, y);
  }

  function walkSmart(v, x, y, cb, opts) {
    if (!v) return [];
    if (hasNav()) return HZ.RoomNav.walkTo(state, v, x, y, cb, opts);
    return HZ.Mouse.walkTo(v, x, y, cb);
  }

  function cancelNav(v) {
    if (!v) return;
    if (HZ.RoomNav && HZ.RoomNav.cancel) HZ.RoomNav.cancel(v);
    else { v.onArrive = null; v.navQueue = null; v.navDone = null; }
  }

  function ensureRoomBox(s) {
    if (!s || !s.room) return;
    if (!s.room.boxInterior || typeof s.room.boxInterior !== 'object' || !s.room.boxInterior.slots) {
      s.room.boxInterior = { slots: {} };
    }
    const srcSlots = s.room.boxInterior.slots;
    if (HZ.Save && HZ.Save.normalizeBoxInterior) {
      s.room.boxInterior = HZ.Save.normalizeBoxInterior(s.room.boxInterior);
    } else {
      const defaults = { cushion: 0, blanket: 0, dish: 0, toy: 0, charm: 0 };
      const out = {};
      Object.keys(defaults).forEach(function (k) {
        const n = Number(srcSlots[k]);
        out[k] = isFinite(n) ? (((Math.floor(n) % 3) + 3) % 3) : 0;
      });
      s.room.boxInterior.slots = out;
    }
    if (!Array.isArray(s.room.miceInBox)) s.room.miceInBox = [];
    const valid = {};
    (s.mice || []).forEach(function (m) { valid[m.id] = true; });
    const seen = {};
    s.room.miceInBox = s.room.miceInBox.filter(function (id) {
      if (typeof id !== 'string' || !valid[id] || seen[id]) return false;
      seen[id] = true;
      return true;
    });
  }

  function inBoxList(s) {
    return (s && s.room && Array.isArray(s.room.miceInBox)) ? s.room.miceInBox : [];
  }

  function addToBoxList(mouseId) {
    ensureRoomBox(state);
    if (state.room.miceInBox.indexOf(mouseId) < 0) state.room.miceInBox.push(mouseId);
  }

  function removeFromBoxList(mouseId) {
    ensureRoomBox(state);
    const i = state.room.miceInBox.indexOf(mouseId);
    if (i >= 0) state.room.miceInBox.splice(i, 1);
  }

  function mouseRecord(id) {
    if (HZ.State.mouseById) return HZ.State.mouseById(state, id);
    for (let i = 0; i < (state.mice || []).length; i++) {
      if (state.mice[i].id === id) return state.mice[i];
    }
    return null;
  }

  function fixedObj(id) {
    if (HZ.Scene.byId) return HZ.Scene.byId(id);
    const arr = HZ.Scene.objects ? HZ.Scene.objects() : [];
    for (let i = 0; i < arr.length; i++) if (arr[i] && arr[i].id === id) return arr[i];
    return null;
  }

  // 新手引导运行时状态（进度不落档：tutorialDone 才落档，中途刷新会从第 1 步重来）
  const TUT = { active: false, step: 1, suspended: false, gifted: false };
  // 第 6 步「新手置办」固定补到 200（设计文档最便宜家具价），不随配置漂移
  const TUTORIAL_GIFT = 200;
  // 激励视频互斥：模拟广告有 1.2s 计时，连点不能并发起多个计时器
  let adBusy = false;

  function clock() {
    return Date.now() + timeOffset;
  }

  function setFont(ctx, size, bold) {
    if (HZ.HUD && typeof HZ.HUD.font === 'function') {
      HZ.HUD.font(ctx, size, bold);
      return;
    }
    ctx.font = (bold ? '700 ' : '400 ') + size + 'px "Alibaba PuHuiTi", "Microsoft YaHei", sans-serif';
  }

  function resize() {
    const cssW = window.innerWidth;
    const cssH = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';

    const scale = Math.min(cssW / VW, cssH / VH);
    view = {
      scale: scale,
      ox: (cssW - VW * scale) / 2,
      oy: (cssH - VH * scale) / 2,
      dpr: dpr
    };
  }

  function toVirtual(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - view.ox) / view.scale,
      y: (clientY - rect.top - view.oy) / view.scale
    };
  }

  // ---------------- 存档 ----------------
  function save() {
    HZ.Save.write(state);
    lastSave = Date.now();
  }

  function formatSec(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + ' 分 ' + (s < 10 ? '0' + s : s) + ' 秒';
  }

  // 打开任意面板前的统一收口：结束跑轮/钻箱过渡、下秋千、停寻路，保证不留半路状态
  function settleSpatialForModal() {
    if (swing) endSwing(true);
    if (wheelRide) finishWheelImmediate();
    if (boxTransit) {
      // 已在钻箱入箱阶段则直接落定入箱（保留已走到门口的事实）；出箱阶段落定出箱
      finishBoxTransitImmediate(boxTransit.dir === 'in');
    }
    cancelDrag();
    Object.keys(views).forEach(function (id) {
      const v = views[id];
      if (!v || v.away || v.inBox) return;
      cancelNav(v);
      if (v.state === 'walk') {
        v.state = 'idle';
        v.actT = 0;
        v.targetX = v.x;
        v.targetY = v.y;
      }
    });
    boxPopup = false;
    selectedUid = null;
    if (reopenTimer) clearShopReopen();
  }

  // ---------------- 多鼠视图（test-v007） ----------------
  // 每只鼠一个 Mouse 视图；mouse 变量始终指向 active。视图位置不落档，读档后按序错开。
  function syncViews(s, opts) {
    opts = opts || {};
    ensureRoomBox(s);
    const door = opts.doorIds || {};
    const seen = {};
    s.mice.forEach(function (m, i) {
      seen[m.id] = true;
      let v = views[m.id];
      const inBoxPersist = !opts.fromDoor && inBoxList(s).indexOf(m.id) >= 0;
      if (!v) {
        v = HZ.Mouse.create(HZ.Scene.BANDS.groundLine, m.fur);
        v.id = m.id;
        if (door[m.id]) {
          v.x = 40;
          v.y = 270;
          v.inBox = false;
          walkSmart(v, 360, 268);
        } else if (inBoxPersist) {
          const hb = fixedObj('hideout');
          v.x = hb && hb.standX !== undefined ? hb.standX : 500;
          v.y = hb && hb.standY !== undefined ? hb.standY : 272;
          v.targetX = v.x;
          v.targetY = v.y;
          v.inBox = true;
        } else {
          v.x = 300 + i * 100;
          v.y = HZ.Scene.BANDS.groundLine;
          v.targetX = v.x;
          v.targetY = v.y;
          v.inBox = false;
        }
        views[m.id] = v;
      } else if (!opts.keepBoxFlag) {
        v.inBox = inBoxPersist && !door[m.id];
      }
      v.id = m.id;
      v.fur = (m.fur === 'cream') ? 'cream' : 'default';
      v.away = HZ.State.mouseAway(s, m.id);
      if (v.away) {
        if (v.inBox) { v.inBox = false; removeFromBoxList(m.id); }
        v.wheelInside = false;
        v.boxHiding = false;
      }
      v.wheelInside = false;
      v.drawScale = null;
      v.drawX = undefined;
      v.drawY = undefined;
      v.animOverride = null;
      if (v.boxX === undefined || v.boxY === undefined) {
        const bSpot = (HZ.Interior && HZ.Interior.homeSpotFor) ? HZ.Interior.homeSpotFor(m.id, i) : { x: 252, y: 200 };
        v.boxX = bSpot.x;
        v.boxY = bSpot.y;
      }
      v.boxMoving = false;
    });
    Object.keys(views).forEach(function (id) {
      if (!seen[id]) delete views[id];
    });
    const firstId = s.mice.length ? s.mice[0].id : null;
    mouse = views[s.activeMouseId] || (firstId ? views[firstId] : null) || null;
  }

  function hitMouseAt(x, y) {
    let body = null;
    let padded = null;
    state.mice.forEach(function (m) {
      const v = views[m.id];
      if (!v || v.away || v.inBox || v.wheelInside || v.boxHiding) return;
      const r = HZ.Mouse.visualRect(v);
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
        if (!body || v.y > body.view.y) body = { mouse: m, view: v };
      }
      if (!HZ.Mouse.hitTest(v, x, y)) return;
      const dx = Math.abs(x - v.x);
      if (!padded || v.y > padded.view.y || (v.y === padded.view.y && dx < padded.dx)) {
        padded = { mouse: m, view: v, dx: dx };
      }
    });
    if (body) return body;
    return padded ? { mouse: padded.mouse, view: padded.view } : null;
  }

  function anyMouseHome() {
    return state.mice.some(function (m) {
      const v = views[m.id];
      return !!v && !v.away;
    });
  }

  function drawNameTag(ctx, m, v, active) {
    const cfg = HZ.CONFIG.mice || {};
    const color = (cfg.furColors && cfg.furColors[m.fur]) || '#cbc9d2';
    const label = HZ.State.isGlum(state, m) ? (m.name + ' · 蔫') : m.name;
    const depth = Math.max(0, Math.min(1, (v.y - 188) / (320 - 188)));
    const h = 54 * (0.92 + depth * 0.14);
    const tagY = Math.max(80, Math.round(v.y - h - 11));

    ctx.save();
    setFont(ctx, 8, true);
    const tw = ctx.measureText(label).width;
    const w = Math.round(tw + 18);
    const hh = 13;
    let x = Math.round(v.x - w / 2);
    x = Math.max(4, Math.min(636 - w, x));

    ctx.fillStyle = 'rgba(42,28,18,0.80)';
    ctx.fillRect(x, tagY, w, hh);
    ctx.fillStyle = active ? 'rgba(242,193,78,0.85)' : 'rgba(255,236,200,0.22)';
    ctx.fillRect(x, tagY, w, 1);
    ctx.fillRect(x, tagY + hh - 1, w, 1);
    ctx.fillRect(x, tagY, 1, hh);
    ctx.fillRect(x + w - 1, tagY, 1, hh);

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x + 7, tagY + hh / 2, 2.6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = active ? '#f7e9cf' : 'rgba(247,233,207,0.72)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 12, tagY + hh / 2 + 0.5);
    ctx.restore();
  }

  // active 脚下高亮圈（A5 标记层）
  function drawActiveMarker(ctx) {
    const av = views[state.activeMouseId];
    if (!av || av.away || av.inBox || av.boxHiding || av.wheelInside) return;
    if (swing && swing.actor === av) return; // 骑秋千时鼠在座板上，脚下不画地面黄圈
    ctx.save();
    ctx.strokeStyle = 'rgba(59,36,22,0.62)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(av.x, av.y - 1, 16, 5, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,214,102,0.95)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(av.x, av.y - 1, 16, 5, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function drawMouseNames(ctx) {
    state.mice.forEach(function (m) {
      const v = views[m.id];
      if (!v || v.away || v.inBox || v.boxHiding) return;
      if (v.wheelInside && v.drawY !== undefined) {
        // 轮内鼠名牌放在轮圈上内沿与鼠耳顶之间的净空带（贴鼠不飘墙、不压轮圈、不挡耳朵）
        const wo = fixedObj('wheel');
        const wcx = (wo && (wo.wheelCX !== undefined ? wo.wheelCX : wo.cx)) || v.drawX;
        const partTop = wo && wo.partY !== undefined ? wo.partY : (wo && wo.y !== undefined ? wo.y - 17 : 117);
        const topY = Math.round(partTop + 15);
        const label = HZ.State.isGlum(state, m) ? (m.name + ' · 蔫') : m.name;
        ctx.save();
        setFont(ctx, 8, true);
        const tw = ctx.measureText(label).width;
        const w = Math.round(tw + 10);
        const x = Math.max(Math.round(wcx - 23), Math.min(Math.round(wcx + 23 - w), Math.round(wcx - w / 2)));
        ctx.fillStyle = 'rgba(42,28,18,0.88)';
        ctx.fillRect(x, topY, w, 11);
        ctx.fillStyle = m.id === state.activeMouseId ? '#f2c14e' : '#c89b6a';
        ctx.fillRect(x, topY, w, 1);
        ctx.fillRect(x, topY + 10, w, 1);
        ctx.fillStyle = '#f7e9cf';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, wcx, topY + 6);
        ctx.restore();
      } else {
        drawNameTag(ctx, m, v, m.id === state.activeMouseId);
      }
    });
  }
  // 启动/读档后：只提示第一只蔫鼠一次，不逐只刷屏。返回是否实际提示。
  function notifyGlumOnce() {
    const m = state.mice.find(function (mm) {
      return HZ.State.isGlum(state, mm);
    });
    if (!m) return false;
    HZ.Effects.toast(m.name + ' 独自在家有点蔫，陪陪它');
    return true;
  }

  // 领养第二只：条件校验在 state，成功后新视图从门口走入，不自动切 active
  function adoptSecond() {
    const res = HZ.State.adoptMouse(state, clock());
    if (!res.ok) {
      HZ.Effects.toast(res.reason);
      return;
    }
    const door = {};
    door[res.mouse.id] = true;
    syncViews(state, { doorIds: door });
    HZ.HUD.setPanel(null);
    save();
    HZ.Effects.toast('新伙伴在门口，点它切换');
  }

  // ---------------- 新手引导（遮罩式，6 步） ----------------
  function refreshGuideUnlock() {
    HZ.HUD.setGuideUnlock(TUT.active && TUT.step === 3 ? 'short' : null);
  }

  // 新档或重置后启动。若已有在途探险（旧档升级/中途刷新），跳过前 3 步直接到「等待」，
  // 避免第一步「摸鼠鼠」因为鼠鼠不在家而永远无法完成。
  function startTutorial() {
    if (HZ.State.tutorialDone(state)) {
      TUT.active = false;
      TUT.suspended = false;
      HZ.HUD.setGuideUnlock(null);
      return;
    }
    TUT.active = true;
    TUT.suspended = false;
    TUT.gifted = false;
    TUT.step = HZ.State.hasExpedition(state) ? 4 : 1;
    cancelDrag();
    if (viewMode !== 'room') switchView('room');
    HZ.HUD.setPanel(null);
    // 页签是模块状态：重置/读档后强制回到引导需要的页签，避免残留图鉴页导致第 3 步挖空落空
    HZ.HUD.setExpTab('dispatch');
    HZ.HUD.setTodayTab('checkin');
    refreshGuideUnlock();
  }

  // 第 6 步需要真的买一件家具；新档没瓜子，这里按固定额度补到 200（仅引导内一次）
  function ensureGuideGift() {
    if (TUT.gifted) return;
    TUT.gifted = true;
    if (state.seeds >= TUTORIAL_GIFT) return;
    const add = TUTORIAL_GIFT - state.seeds;
    state.seeds = TUTORIAL_GIFT;
    HZ.Effects.toast('新手置办：+' + add + ' 瓜子，去挑一件家具');
    save();
  }

  function setTutorialStep(step) {
    if (!TUT.active) return;
    if (step > HZ.HUD.tutorialStepCount) {
      finishTutorial('done');
      return;
    }
    TUT.step = step;
    TUT.suspended = false;
    refreshGuideUnlock();
    if (step === 6) ensureGuideGift();
  }

  function finishTutorial(reason) {
    if (!TUT.active) return;
    TUT.active = false;
    TUT.suspended = false;
    HZ.HUD.setGuideUnlock(null);
    HZ.State.setTutorialDone(state);
    save();
    HZ.Effects.toast(reason === 'skip' ? '已跳过引导' : '引导完成，开始照顾鼠鼠吧');
    // 每日首次进入的「今日」面板：引导结束后接上（首日不签到会漏掉留存入口）。
    // 第 6 步刚买完家具时商店还开着，先不抢占它，关店后玩家可点顶部「今日」。
    if (HZ.HUD.getPanel() !== 'shop' &&
        HZ.State.ensureProgress(state).lastCheckinDate !== HZ.State.dayKey(clock())) {
      HZ.HUD.setPanel('today');
    }
  }

  function maybeAdvanceTutorial(actionId) {
    if (!TUT.active) return;
    if (TUT.step === 1 && actionId === 'pet') setTutorialStep(2);
    else if (TUT.step === 2 && actionId === 'feed') setTutorialStep(3);
  }

  // ---------------- 照料动作 ----------------
  const MOUSE_ACT = {
    feed: { state: 'eat', ms: 1400 },
    drink: { state: 'drink', ms: 1400 },
    play: { state: 'run', ms: 2200 },
    bath: { state: 'pet', ms: 1000 },
    tidy: { state: 'pet', ms: 1000 },
    pet: { state: 'pet', ms: 900 }
  };

  function feedback(actionId) {
    const cx = mouse.x;
    const cy = mouse.y - 40;
    if (actionId === 'bath') HZ.Effects.spawnBubbles(cx, cy, 10);
    else if (actionId === 'tidy') HZ.Effects.spawnDust(cx + 17, mouse.y - 6, 8);
    else if (actionId === 'pet') HZ.Effects.spawnHearts(cx, cy, 6);
    else HZ.Effects.spawnStars(cx, cy, '#ffd54f', 7);
  }

  function doCareNow(id) {
    if (swing) endSwing(true);
    if (mouse.away) {
      HZ.Effects.toast(anyMouseHome() ? '它出门了，点另一只鼠切换' : '鼠鼠都出门了');
      return false;
    }
    const res = HZ.State.doAction(state, id, clock());
    if (!res.ok) {
      HZ.Effects.toast(res.reason === 'cd'
        ? '还要等 ' + formatSec(res.remainSec || 0)
        : res.reason);
      return false;
    }

    const act = MOUSE_ACT[id] || MOUSE_ACT.pet;
    HZ.Mouse.act(mouse, act.state, act.ms);
    feedback(id);
    HZ.Effects.floatText(mouse.x, mouse.y - 45, res.def.name + ' +' + res.def.value, '#f7e9cf');

    if (res.leveled > 0) {
      HZ.Effects.toast('升级！Lv.' + state.level + ' ' + HZ.State.title(state));
      HZ.Effects.spawnStars(mouse.x, mouse.y - 51, '#ffd54f', 12);
    }
    maybeAdvanceTutorial(id);
    save();
    return true;
  }

  function doCare(id) {
    if (!mouse) return false;
    // 统一打断当前进行中动作（跑轮/钻箱过渡/骑秋千/寻路），避免旧回调覆盖照料
    const targetId = state.activeMouseId;
    if (wheelRide && wheelRide.actor === mouse) {
      requestExitWheel(null, { afterExit: function () {
        if (state.activeMouseId !== targetId) return;
        doCare(id);
      } });
      return true;
    }
    if (boxTransit && boxTransit.actor === mouse) {
      finishBoxTransitImmediate(boxTransit.dir === 'in');
    }
    if (swing && swing.actor === mouse) endSwing(true);
    cancelNav(mouse);
    if (mouse.inBox) {
      HZ.Effects.toast('它还在纸箱里，先叫它出来');
      startBoxExit(mouseRecord(targetId), function () {
        if (state.activeMouseId === targetId) doCareNow(id);
      });
      return true;
    }
    return doCareNow(id);
  }

  // ---------------- 场景物件交互 ----------------
  const OBJECT_CARE = {
    wheel: 'play',
    bowl: 'feed',
    bottle: 'drink',
    balls: 'play',
    hideout: 'pet'
  };

  function touchObject(o) {
    boxPopup = false;
    if (swing) endSwing(true);
    if (!mouse || mouse.away) {
      HZ.Effects.toast(anyMouseHome() ? '它出门了，点另一只鼠切换' : '鼠鼠都出门了');
      return;
    }
    if (o.id === 'wheel') {
      if (wheelRide) {
        if (wheelRide.actor !== mouse) {
          const rm = mouseRecord(wheelRide.ownerId);
          HZ.Effects.toast((rm && rm.name ? rm.name : '小伙伴') + '正在跑轮');
        } else if (wheelRide.phase === 'run') {
          requestExitWheel(null);
        } else if (wheelRide.phase === 'exit' || wheelRide.phase === 'approach') {
          HZ.Effects.toast('鼠鼠正在上下跑轮');
        }
        return;
      }
      if (!hasNav() && o.cx === undefined && !fixedObj('wheel')) {
        walkSmart(mouse, o.standX, o.standY, function () { doCare('play'); });
        return;
      }
      startWheel(o);
      return;
    }
    if (o.id === 'hideout') {
      if (boxTransit) {
        HZ.Effects.toast('纸箱门口正忙着，等一下再试');
        return;
      }
      const tapNow = Date.now();
      boxPopup = true;
      if (tapNow - lastBoxTapAt < 340) {
        lastBoxTapAt = -9999;
        boxPopup = false;
        startBoxEnter('box');
      } else {
        lastBoxTapAt = tapNow;
      }
      return;
    }
    if (wheelRide && wheelRide.actor === mouse) {
      requestExitWheel(null, { afterExit: function () { touchObject(o); } });
      return;
    }
    if (mouse.boxHiding) finishBoxTransitImmediate(mouse.inBox);
    if (mouse.inBox) {
      startBoxExit(mouseRecord(state.activeMouseId), function () { touchObject(o); });
      return;
    }
    cancelNav(mouse);
    HZ.Mouse.act(mouse, 'idle', 0);

    const ownerId = state.activeMouseId;
    const actor = mouse;
    const stillOwner = function () {
      return state.activeMouseId === ownerId && mouse === actor && !actor.away && !actor.inBox;
    };
    const careId = OBJECT_CARE[o.id];
    walkSmart(actor, o.standX, o.standY, function () {
      if (!stillOwner()) return;
      doCare(careId);
    });
  }
  // ---------------- 探险（双槽） ----------------
  function dispatch(slot, id) {
    // 引导第 3 步：新档 Lv1 也要能派 10 分钟档（仅引导期间放行等级限制）
    const guide = TUT.active && TUT.step === 3;
    const res = HZ.State.startExpedition(state, slot, id, clock(), guide ? { ignoreLevel: true } : null);
    if (!res.ok) {
      HZ.Effects.toast(res.reason);
      return;
    }
    HZ.HUD.setPanel(null);
    // 被派出的鼠若还挂着秋千状态，先结束（面板路径通常已结束，这里兜底）
    if (swing && swing.ownerId === res.mouseId) endSwing(true);
    if (wheelRide && wheelRide.ownerId === res.mouseId) finishWheelImmediate();
    // 只隐藏被派出的那只，不自动切 active
    const v = views[res.mouseId];
    if (v) {
      if (boxTransit && boxTransit.actor === v) finishBoxTransitImmediate(false);
      cancelNav(v);
      v.inBox = false;
      v.boxHiding = false;
      v.wheelInside = false;
      v.away = true;
    }
    removeFromBoxList(res.mouseId);
    HZ.Effects.toast((res.mouseName || '鼠鼠') + '出发啦：' + res.def.name);
    if (guide) setTutorialStep(4);
    save();
  }

  // 领取某个槽位的结算：两槽都可能已完成，由玩家分别领取
  function claimExpedition(slotKind) {
    // 拖拽收尾逻辑不能覆盖结算面板：先清掉拖拽与待重开定时器
    cancelDrag();
    const index = HZ.State.slotIndex(slotKind);
    if (index < 0) return;
    const result = HZ.State.settleExpedition(state, index, clock());
    if (!result) {
      HZ.Effects.toast('还没回来，再等等');
      return;
    }

    // 引导第 5 步：结算面板优先弹出，先挂起遮罩；收下结算后由 closePanel 续到第 6 步
    if (TUT.active && TUT.step === 5) TUT.suspended = true;

    // 只让结算结果对应的鼠归宅；另一只不受影响
    const ownerId = result.mouseId;
    const v = views[ownerId] || mouse;
    const stillAway = HZ.State.mouseAway(state, ownerId);
    if (!stillAway) {
      if (boxTransit && boxTransit.mouseId === ownerId) finishBoxTransitImmediate(false);
      v.inBox = false;
      v.boxHiding = false;
      removeFromBoxList(ownerId);
      cancelNav(v);
      // 归宅最小表演：从左侧门口走入房间，走行动画复用 Mouse.walkTo
      // 出门前若正在吃/玩，actT 会在 away 期冻结；先用公开 API 清掉动作与 running 标记，
      // 否则 mouse.js 的 actT 分支会压过 walk，鼠鼠会停在门口（不改 mouse.js 内部）
      HZ.Mouse.act(v, 'idle', 0);
      v.away = false;
      v.x = 40;
      v.y = 270;
      v.facing = 1;
      walkSmart(v, 330, 268);

      if (result.empty) {
        HZ.Effects.toast('鼠鼠空手而归，还弄脏了');
        HZ.Effects.spawnDust(v.x + 34, 258, 10);
      } else if (result.dup) {
        HZ.Effects.toast('收到重复照片，折算 +' + (result.dupSeeds || 20) + ' 瓜子');
        HZ.Effects.spawnStars(v.x + 34, 206, '#ffd54f', 12);
      } else {
        HZ.Effects.toast(result.photoId ? '带回了新照片：' + result.photoName : '鼠鼠回来啦');
        HZ.Effects.spawnStars(v.x + 34, 206, '#ffd54f', 12);
      }
    } else {
      // 这只鼠还有另一个在途槽（v5 双槽遗留）：保持出门，先只结算收益
      v.away = true;
      if (result.dup) {
        HZ.Effects.toast('收到重复照片，折算 +' + (result.dupSeeds || 20) + ' 瓜子');
      }
    }

    HZ.HUD.setPanel('result');
    save();
  }

  // ---------------- 家具拖拽 ----------------
  function pointInRect(p, r) {
    return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  }

  function retrieveRect() {
    return { x: Math.round(VW / 2) - 78, y: VH - 50, w: 156, h: 38 };
  }

  // DEV 调试入口在引导期间保持可用（加速/存/读/重置，以及重置确认弹窗）
  function devEscapesGuide(p) {
    if (!HZ.DEV) return false;
    const L = HZ.HUD.layout(VW, VH);
    if (pointInRect(p, L.speed)) return true;
    const barOn = HZ.HUD.isDevBarVisible ? HZ.HUD.isDevBarVisible() : true;
    if (barOn) {
      for (let i = 0; i < L.dev.length; i++) {
        if (pointInRect(p, L.dev[i])) return true;
      }
    }
    return HZ.HUD.getPanel() === 'reset';
  }

  // DEV 按钮的真实意图：命中时优先于面板分发（否则会被弹窗当成"点外面关面板"）
  function devIntentAt(p) {
    if (!HZ.DEV) return null;
    const L = HZ.HUD.layout(VW, VH);
    if (pointInRect(p, L.speed)) return { kind: 'speedToggle' };
    const barOn = HZ.HUD.isDevBarVisible ? HZ.HUD.isDevBarVisible() : true;
    if (barOn) {
      for (let i = 0; i < L.dev.length; i++) {
        const d = L.dev[i];
        if (pointInRect(p, d)) {
          return d.kind === 'panel' ? { kind: 'panel', name: d.name } : { kind: d.kind };
        }
      }
    }
    return null;
  }

  // 激励视频互斥入口：广告播放期间忽略新的请求，避免连点起多个计时器
  function runRewarded(slot) {
    if (adBusy) return Promise.resolve('skipped');
    adBusy = true;
    return HZ.Platform.showRewarded(slot).then(function (r) {
      adBusy = false;
      return r;
    }, function (err) {
      adBusy = false;
      throw err;
    });
  }

  // 商店条目按下：有库存就拖库存，没有库存但买得起就走「拖出即买」
  function beginShopCandidate(itemId, p, pointerId) {
    const def = HZ.Furniture.def(itemId);
    if (!def) return;
    const count = HZ.State.inventoryCount(state, itemId);
    if (count <= 0 && state.seeds < def.price) {
      HZ.Effects.toast('瓜子不够，先去探险攒攒');
      return;
    }
    dragCandidate = {
      source: 'shop', itemId: itemId, pointerId: pointerId,
      sx: p.x, sy: p.y, offX: 0, offY: 0,
      pendingBuy: count <= 0, active: false
    };
  }

  // 已摆放家具按下：拖动时保留抓取偏移，避免幽灵件跳到指针中心
  function beginMoveCandidate(item, p, pointerId) {
    dragCandidate = {
      source: 'placed', uid: item.uid, itemId: item.itemId, pointerId: pointerId,
      sx: p.x, sy: p.y, offX: item.x - p.x, offY: item.y - p.y, active: false
    };
  }

  function updateDrag(p) {
    // 与落定时的取整保持一致，避免幽灵件合法、落定后偏 1px 压线
    const x = Math.round(p.x + drag.offX);
    const y = Math.round(p.y + drag.offY);
    drag.x = x;
    drag.y = y;
    drag.px = p.x;
    drag.py = p.y;
    const v = HZ.Furniture.validate(state, drag.itemId, x, y, {
      ignoreUid: drag.source === 'placed' ? drag.uid : null,
      checkCapacity: drag.source === 'shop'
    });
    drag.valid = v.ok;
    drag.reason = v.reason;
  }

  function activateDrag(p) {
    drag = dragCandidate;
    dragCandidate = null;
    drag.active = true;
    if (mouse && !mouse.inBox) {
      if (wheelRide && wheelRide.actor === mouse) finishWheelImmediate();
      if (boxTransit && boxTransit.actor === mouse) finishBoxTransitImmediate(false);
      cancelNav(mouse);
    }
    // 把正在骑的秋千拖走：先结束骑乘，否则鼠会悬在旧座面位置
    if (swing && drag.source === 'placed' && drag.uid === swing.uid) endSwing(true);
    // 锁定指针：触屏切后台/滑出画布时也能收到 up/cancel，避免 stale drag
    try {
      if (canvas.setPointerCapture && drag.pointerId !== undefined) {
        canvas.setPointerCapture(drag.pointerId);
      }
    } catch (err) { /* 部分浏览器/已释放指针会抛，忽略 */ }
    // 商店面板挡住房间下半屏，拖拽时先收起，落定后延迟再打开
    if (drag.source === 'shop') HZ.HUD.setPanel(null);
    updateDrag(p);
  }

  function tapShopItem(itemId) {
    const res = HZ.State.buy(state, itemId);
    if (!res.ok) {
      HZ.Effects.toast(res.reason === '瓜子不够' ? '瓜子不够，先去探险攒攒' : res.reason);
      return;
    }
    save();
    HZ.Effects.toast('已买下 ' + res.def.name + ' · 按住拖到房间');
    if (TUT.active && TUT.step === 6) finishTutorial('done');
  }

  function afterPlace(item, first, delta) {
    save();
    if (first) {
      const d = delta || 0;
      HZ.Effects.floatText(item.x, item.y - 28, d > 0 ? '开心 +' + d : '心情已满', '#f28fae');
      HZ.Effects.spawnStars(item.x, item.y - 16, '#ffd54f', 10);
    } else {
      HZ.Effects.spawnDust(item.x, item.y - 4, 4);
    }
  }

  function clearShopReopen() {
    if (reopenTimer) {
      clearTimeout(reopenTimer);
      reopenTimer = null;
    }
  }

  // 落定后延迟重开：先让飘字/星星播完；只有面板仍为空时才打开，不抢别的面板
  function scheduleShopReopen() {
    clearShopReopen();
    reopenTimer = setTimeout(function () {
      reopenTimer = null;
      if (HZ.HUD.getPanel() === null && viewMode === 'room') {
        // 自动弹商店面板同样要遵守「面板前结束秋千」不变量
        if (swing) endSwing(true);
        HZ.HUD.setPanel('shop');
      }
    }, 1200);
  }

  function finishDrag(p) {
    const fromShop = drag.source === 'shop';

    // 拖已摆件到底部「收回」区
    if (drag.source === 'placed' && pointInRect(p, retrieveRect())) {
      const res = HZ.State.retrievePlaced(state, drag.uid);
      if (res.ok) {
        HZ.Effects.toast('已收回 ' + (res.def ? res.def.name : '家具'));
        HZ.Effects.spawnDust(drag.x, drag.y - 6, 5);
        save();
      }
      drag = null;
      return;
    }

    if (!drag.valid) {
      HZ.Effects.toast(drag.reason || '这里放不下');
    } else if (drag.source === 'shop') {
      if (drag.pendingBuy) {
        const b = HZ.State.buy(state, drag.itemId);
        if (!b.ok) {
          HZ.Effects.toast(b.reason);
          drag = null;
          if (HZ.HUD.getPanel() === null) scheduleShopReopen();
          return;
        }
      }
      const placed = HZ.State.placeFromInventory(state, drag.itemId, drag.x, drag.y, clock());
      if (placed.ok) {
        afterPlace(placed.item, placed.first, placed.delta);
        if (TUT.active && TUT.step === 6) finishTutorial('done');
      } else {
        // 极端情况下（例如容量被并发改满）购买已入库存，落定失败也要落盘
        HZ.Effects.toast(placed.reason);
        save();
      }
    } else {
      const moved = HZ.State.movePlaced(state, drag.uid, drag.x, drag.y);
      if (moved.ok) {
        HZ.Effects.spawnDust(drag.x, drag.y - 4, 4);
        save();
      }
    }

    drag = null;
    // 从商店拖出的：延迟回到商店，先让摆放特效播完；库存还有余量可接着拖
    if (fromShop && HZ.HUD.getPanel() === null) scheduleShopReopen();
  }

  function drawRetrieveZone(ctx) {
    const r = retrieveRect();
    const hot = drag && drag.px !== undefined && pointInRect({ x: drag.px, y: drag.py }, r);
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(r.x + 2, r.y + 2, r.w, r.h);
    ctx.fillStyle = hot ? 'rgba(178,62,52,0.94)' : 'rgba(48,30,17,0.90)';
    ctx.fillRect(r.x, r.y, r.w, r.h);
    const border = hot ? 'rgba(255,190,170,0.95)' : 'rgba(232,196,138,0.60)';
    ctx.fillStyle = border;
    ctx.fillRect(r.x, r.y, r.w, 2);
    ctx.fillRect(r.x, r.y + r.h - 2, r.w, 2);
    ctx.fillRect(r.x, r.y, 2, r.h);
    ctx.fillRect(r.x + r.w - 2, r.y, 2, r.h);
    ctx.fillStyle = '#f7e9cf';
    setFont(ctx, 12, true);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('收回', r.x + r.w / 2, r.y + 14);
    setFont(ctx, 8, false);
    ctx.fillStyle = 'rgba(247,233,207,0.62)';
    ctx.fillText('松手放回库存', r.x + r.w / 2, r.y + 27);
    ctx.restore();
  }

  // ---------------- 秋千互动（A2） ----------------
  // 状态只在运行时：approach（走到座前）→ mount（280ms）→ ride（自动摆荡）
  // → dismount（240ms）→ idle。骑乘中点秋千或可行走空地触发下座；面板/照料/切鼠/离家/读档/重置立即结束。
  const SWING_MOUNT_MS = 280;
  const SWING_DISMOUNT_MS = 240;

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function placedByUid(uid) {
    const room = state && state.room;
    const list = (room && Array.isArray(room.placed)) ? room.placed : [];
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].uid === uid) return list[i];
    }
    return null;
  }

  // 旧档秋千被 save 夹到地面后可能与跑轮/水瓶重叠：只重排非法 f_206，合法件不动。
  // 幂等：重排后再次调用不会再改。返回是否发生移动。
  function relocateLegacySwings(s) {
    const room = s && s.room;
    const list = (room && Array.isArray(room.placed)) ? room.placed : [];
    let moved = false;
    list.forEach(function (p) {
      if (!p || !HZ.Furniture.isSwing(p.itemId)) return;
      const spot = HZ.Furniture.findSwingSpot(s, p);
      if (spot && (spot.x !== p.x || spot.y !== p.y)) {
        p.x = spot.x;
        p.y = spot.y;
        moved = true;
      }
    });
    return moved;
  }

  // 非秋千件在新固定底座下若与固定设施底座重叠，读档/启动时挪到最近合法位（幂等）
  function relocateOtherInvalidPlaced(s) {
    const room = s && s.room;
    const list = (room && Array.isArray(room.placed)) ? room.placed : [];
    let moved = false;
    list.forEach(function (p) {
      if (!p || !HZ.Furniture.def(p.itemId) || HZ.Furniture.isSwing(p.itemId)) return;
      const spot = HZ.Furniture.findValidSpot(s, p);
      if (spot && (spot.x !== p.x || spot.y !== p.y)) {
        p.x = spot.x;
        p.y = spot.y;
        moved = true;
      }
    });
    return moved;
  }

  function relocateInvalidPlaced(s) {
    const a = relocateLegacySwings(s);
    const b = relocateOtherInvalidPlaced(s);
    return a || b;
  }

  // 座面驱动：鼠脚底 = 当前摆角下的座板上沿
  function snapToSeat() {
    if (!swing) return false;
    const placed = placedByUid(swing.uid);
    if (!placed) { endSwing(true); return false; }
    const seat = HZ.Furniture.swingSeat(placed, swing.angle);
    const actor = swing.actor;
    actor.x = seat.x;
    actor.y = seat.y;
    actor.targetX = seat.x;
    actor.targetY = seat.y;
    return true;
  }

  function beginMount() {
    if (!swing || swing.phase !== 'approach') return;
    const placed = placedByUid(swing.uid);
    if (!placed) { endSwing(true); return; }
    const seat = HZ.Furniture.swingSeat(placed, 0);
    const actor = swing.actor;
    swing.phase = 'mount';
    swing.t = 0;
    swing.angle = 0;
    swing.fromX = actor.x;
    swing.fromY = actor.y;
    swing.toX = seat.x;
    swing.toY = seat.y;
    actor.onArrive = null;
    actor.state = 'swing';
    actor.actT = 0;
    actor.targetX = actor.x;
    actor.targetY = actor.y;
  }

  function startSwing(placed) {
    if (!placed || !HZ.Furniture.isSwing(placed.itemId)) return;
    if (swing) {
      // 再点同一架秋千：骑乘中下座；上/下座途中忽略，避免打断动画
      if (swing.uid === placed.uid && swing.phase === 'ride') requestDismount(null);
      return;
    }
    if (!mouse || mouse.away) {
      HZ.Effects.toast(anyMouseHome() ? '它出门了，点另一只鼠切换' : '鼠鼠都出门了');
      return;
    }
    const seat = HZ.Furniture.swingSeat(placed, 0);
    const spot = HZ.Furniture.swingApproach(placed);
    if (!canWalkFull(seat.x, seat.y) || !canWalkFull(spot.x, spot.y)) {
      HZ.Effects.toast('这边够不到秋千');
      return;
    }
    if (wheelRide && wheelRide.actor === mouse) finishWheelImmediate();
    if (mouse.inBox) {
      startBoxExit(mouseRecord(state.activeMouseId), function () { startSwing(placed); });
      return;
    }
    if (boxTransit && boxTransit.actor === mouse) finishBoxTransitImmediate(false);
    const ownerId = state.activeMouseId;
    const actor = mouse;
    cancelNav(actor);
    HZ.Mouse.act(actor, 'idle', 0);
    swing = {
      uid: placed.uid, itemId: placed.itemId, actor: actor, ownerId: ownerId,
      phase: 'approach', t: 0, rideT: 0, angle: 0,
      fromX: 0, fromY: 0, toX: 0, toY: 0, fromAngle: 0, pendingWalk: null
    };
    walkSmart(actor, spot.x, spot.y, function () {
      if (!swing || swing.phase !== 'approach') return;
      if (state.activeMouseId !== ownerId || mouse !== actor) return;
      beginMount();
    });
  }

  function requestDismount(walkTarget) {
    if (!swing) return;
    const placed = placedByUid(swing.uid);
    const spot = placed ? HZ.Furniture.swingApproach(placed) : null;
    const actor = swing.actor;
    // 1) 还没上座（approach 或 mount 插值中）就点空地/做别的事：立即取消上座，绝不继续爬上去
    if (swing.phase === 'approach' || swing.phase === 'mount') {
      const tx = (swing.phase === 'mount') ? swing.fromX : actor.x;
      const ty = (swing.phase === 'mount') ? swing.fromY : actor.y;
      swing = null;
      cancelNav(actor);
      actor.state = 'idle';
      actor.actT = 0;
      actor.x = tx; actor.y = ty;
      actor.targetX = tx; actor.targetY = ty;
      if (walkTarget && canWalkFull(walkTarget.x, walkTarget.y)) walkSmart(actor, walkTarget.x, walkTarget.y);
      return;
    }
    if (swing.phase === 'dismount') {
      if (walkTarget && canWalkFull(walkTarget.x, walkTarget.y)) {
        swing.pendingWalk = { x: walkTarget.x, y: walkTarget.y };
      }
      return;
    }
    // 2) 骑乘中（ride）：按当前摆角平滑下座到座前点，再接力寻路到目标点
    if (!spot || !canWalkFull(spot.x, spot.y)) {
      swing = null;
      HZ.Mouse.act(actor, 'idle', 0);
      if (walkTarget && canWalkFull(walkTarget.x, walkTarget.y)) walkSmart(actor, walkTarget.x, walkTarget.y);
      return;
    }
    const safeSpot = hasNav() ? HZ.RoomNav.nearestWalkable(state, spot.x, spot.y) : spot;
    swing.phase = 'dismount';
    swing.t = 0;
    swing.fromX = actor.x;
    swing.fromY = actor.y;
    swing.fromAngle = swing.angle;
    swing.toX = safeSpot.x;
    swing.toY = safeSpot.y;
    swing.pendingWalk = (walkTarget && canWalkFull(walkTarget.x, walkTarget.y))
      ? { x: walkTarget.x, y: walkTarget.y }
      : null;
  }

  // 强制结束：面板/照料/切鼠/离家/读档/重置/把秋千拖走时调用。
  // approach 阶段只取消走路；已上座则立即落回座前点（面板会遮住场景）。
  function endSwing(immediate) {
    if (!swing) return;
    const s = swing;
    swing = null;
    const actor = s.actor;
    if (!actor) return;
    cancelNav(actor);
    HZ.Mouse.act(actor, 'idle', 0);
    if (!immediate || s.phase === 'approach') return;
    const placed = placedByUid(s.uid);
    let spot = placed ? HZ.Furniture.swingApproach(placed) : null;
    // 落点必须同时满足「可行走梯形」与「不在任何家具行走障碍底座内」（canStand）
    const isFreeSpot = (px, py) => canWalkFull(px, py) && (!hasNav() || HZ.RoomNav.canStand(state, px, py));
    if (!spot || !isFreeSpot(spot.x, spot.y)) {
      spot = hasNav() ? HZ.RoomNav.nearestWalkable(state, spot ? spot.x : actor.x, spot ? spot.y : Math.min(312, actor.y + 18)) :
        { x: actor.x, y: Math.min(312, actor.y + 18) };
    }
    if (spot && isFreeSpot(spot.x, spot.y)) {
      actor.x = spot.x;
      actor.y = spot.y;
      actor.targetX = spot.x;
      actor.targetY = spot.y;
    }
  }

  function updateSwing(dt) {
    if (swing && swing.phase !== 'approach' && !placedByUid(swing.uid)) {
      endSwing(true);
      return;
    }
    if (!swing) return;
    const actor = swing.actor;

    if (swing.phase === 'approach') return;

    if (swing.phase === 'mount' || swing.phase === 'dismount') {
      const ms = swing.phase === 'mount' ? SWING_MOUNT_MS : SWING_DISMOUNT_MS;
      swing.t += dt * 1000;
      const k = Math.min(1, swing.t / ms);
      const e = easeOutCubic(k);
      actor.x = swing.fromX + (swing.toX - swing.fromX) * e;
      actor.y = swing.fromY + (swing.toY - swing.fromY) * e;
      actor.targetX = actor.x;
      actor.targetY = actor.y;

      if (swing.phase === 'mount') {
        swing.angle = 0;
        if (k >= 1) {
          swing.phase = 'ride';
          swing.rideT = 0;
          swing.angle = HZ.Furniture.swingAngle(0);
          snapToSeat();
        }
        return;
      }

      // dismount：鼠落到座前点，秋千同时回正
      swing.angle = swing.fromAngle * (1 - e);
      if (k >= 1) {
        const target = swing.pendingWalk;
        swing = null;
        actor.state = 'idle';
        actor.actT = 0;
        actor.targetX = actor.x;
        actor.targetY = actor.y;
        if (target) walkSmart(actor, target.x, target.y);
      }
      return;
    }

    // ride：位置完全由摆角驱动，不走 walkTo
    swing.rideT += dt;
    swing.angle = HZ.Furniture.swingAngle(swing.rideT);
    // 家具在骑乘中被外部清掉时 snapToSeat 会结束秋千，不能再用旧 actor 标 swing
    if (!snapToSeat()) return;
    actor.state = 'swing';
  }

  // ---------------- A8 跑轮互动状态机 ----------------
  // approach（走到入口）→ enter（0.30s 跨入轮内）→ run（轮内奔跑 + 轮圈同步旋转）→ exit（0.38s 减速走出）
  // 冷却、经验、心情与孤单收益完全沿用 State.doAction(state, 'play', ...)，只在 run 开始结算一次。
  function wheelStandTarget(o, extraOffset) {
    const baseX = o.entryX !== undefined ? o.entryX : o.standX;
    const baseY = o.entryY !== undefined ? o.entryY : o.standY;
    return hasNav()
      ? HZ.RoomNav.nearestWalkable(state, baseX + (extraOffset || 0), baseY)
      : { x: baseX, y: baseY };
  }

  function startWheel(targetObj) {
    const o = targetObj || fixedObj('wheel');
    if (!o) return;
    if (wheelRide) {
      if (wheelRide.phase === 'run') requestExitWheel(null);
      else requestExitWheel(null);
      return;
    }
    if (!mouse || mouse.away) {
      HZ.Effects.toast(anyMouseHome() ? '它出门了，点另一只鼠切换' : '鼠鼠都出门了');
      return;
    }
    const ownerId = state.activeMouseId;
    const ownerM = mouseRecord(ownerId);
    const cd = HZ.State.actionReadyIn ? HZ.State.actionReadyIn(state, 'play', clock(), ownerM || undefined) : 0;
    if (cd > 0) {
      HZ.Effects.toast('刚跑完一轮，还要等 ' + formatSec(Math.ceil(cd / 1000)));
      return;
    }
    if (swing) endSwing(true);
    boxPopup = false;
    selectedUid = null;
    // 预检：play 有每日上限，满额时提前告知，不白跑一圈（进入后 doAction 仍作最终裁决）
    const playDef = (HZ.CONFIG.actions || []).find(function (a) { return a.id === 'play'; });
    if (playDef && ownerM && state.daily && (state.daily.counts.play || 0) >= playDef.dailyLimit) {
      HZ.Effects.toast('今天已经玩够啦，明天再跑轮吧');
      return;
    }
    const beginApproach = function () {
      const actor = views[ownerId];
      if (!actor || actor.away || actor.inBox) return;
      cancelNav(actor);
      HZ.Mouse.act(actor, 'idle', 0);
      const entry = wheelStandTarget(o, 0);
      wheelRide = {
        actor: actor, ownerId: ownerId, ownerM: ownerM, obj: o,
        phase: 'approach', t: 0, runT: 0, speed: 0, pendingWalk: null, afterExit: null,
        fromX: entry.x, fromY: entry.y, rewarded: false
      };
      actor.wheelInside = false;
      walkSmart(actor, entry.x, entry.y, function () {
        if (!wheelRide || wheelRide.phase !== 'approach' || wheelRide.actor !== actor) return;
        if (actor.away || actor.inBox) { finishWheelImmediate(); return; }
        wheelRide.phase = 'enter';
        wheelRide.t = 0;
        wheelRide.fromX = actor.x;
        wheelRide.fromY = actor.y;
        cancelNav(actor);
        actor.state = 'boxtransit';
        actor.actT = 0;
      });
    };
    if (mouse.inBox) {
      startBoxExit(ownerM, beginApproach);
    } else {
      beginApproach();
    }
  }

  function requestExitWheel(walkTarget, opts) {
    opts = opts || {};
    if (!wheelRide) {
      if (walkTarget && mouse && !mouse.inBox && canWalkFull(walkTarget.x, walkTarget.y)) walkSmart(mouse, walkTarget.x, walkTarget.y);
      return;
    }
    const wr = wheelRide;
    const chainAfter = function () {
      if (opts.afterExit) {
        const prev = wr.afterExit;
        wr.afterExit = prev ? function () { prev(); opts.afterExit(); } : opts.afterExit;
      }
    };

    // approach 阶段尚未入轮：取消寻路与入轮回调，直接落地当前位置并执行后续目标
    if (wr.phase === 'approach') {
      cancelNav(wr.actor);
      if (walkTarget && canWalkFull(walkTarget.x, walkTarget.y)) wr.pendingWalk = { x: walkTarget.x, y: walkTarget.y };
      chainAfter();
      const afterExit = wr.afterExit;
      const pendingWalk = wr.pendingWalk;
      finishWheelAt(wr.actor, wr.actor.x, wr.actor.y);
      if (afterExit) afterExit();
      else if (pendingWalk) walkSmart(wr.actor, pendingWalk.x, pendingWalk.y);
      return;
    }

    if (wr.phase === 'exit') {
      if (walkTarget) {
        const dest = hasNav() ? HZ.RoomNav.nearestWalkable(state, walkTarget.x, walkTarget.y) : { x: walkTarget.x, y: walkTarget.y };
        wr.pendingWalk = { x: dest.x, y: dest.y };
      }
      chainAfter();
      return;
    }

    const o = fixedObj('wheel') || wr.obj;
    const stand = o ? wheelStandTarget(o, 0) : { x: wr.actor.x + 24, y: wr.actor.y + 18 };
    const wcx = o ? (o.wheelCX !== undefined ? o.wheelCX : o.cx) : stand.x - 10;
    wr.phase = 'exit';
    wr.t = 0;
    wr.exitFromX = (wr.actor.drawX !== undefined ? wr.actor.drawX : wr.actor.x);
    wr.exitFromY = (wr.actor.drawY !== undefined ? wr.actor.drawY : wr.actor.y);
    // 退出：在轮腔内先回到轮口中轴，再跨过轮前框下沿落地到轮前过渡点，进入普通层后由寻路绕到入口外侧。
    wr.exitViaX = wcx;
    wr.exitViaY = o ? (o.wheelFootY || (o.wheelCY + 25)) : stand.y;
    wr.exitLipX = wcx;
    wr.exitLipY = o ? (o.baseY + 3) : (stand.y - 8);
    wr.exitToX = stand.x;
    wr.exitToY = stand.y;
    wr.pendingWalk = (walkTarget && canWalkFull(walkTarget.x, walkTarget.y))
      ? { x: walkTarget.x, y: walkTarget.y } : null;
    chainAfter();
  }

  function clearWheelFlags(actor) {
    if (!actor) return;
    actor.wheelInside = false;
    actor.drawScale = null;
    actor.drawX = undefined;
    actor.drawY = undefined;
    actor.animOverride = null;
  }

  // 强打断（读档/重置/切视图/领养/商店拖动）：立即安全落到跑轮外侧可达点，绝不留下 wheelInside 鬼影
  function finishWheelImmediate() {
    if (!wheelRide) return;
    const wr = wheelRide;
    const o = fixedObj('wheel') || wr.obj;
    const p = o ? wheelStandTarget(o, 0) : { x: wr.actor.x + 20, y: wr.actor.y + 20 };
    finishWheelAt(wr.actor, p.x, p.y);
  }

  function finishWheelAt(actor, px, py) {
    if (!actor) { wheelRide = null; return; }
    const safe = hasNav() ? HZ.RoomNav.nearestWalkable(state, px, py) : { x: px, y: py };
    wheelRide = null;
    cancelNav(actor);
    clearWheelFlags(actor);
    actor.x = safe.x;
    actor.y = safe.y;
    actor.targetX = safe.x;
    actor.targetY = safe.y;
    actor.state = 'idle';
    actor.actT = 0;
    actor.animT = 0;
  }

  function updateWheel(dt) {
    const o = fixedObj('wheel') || (wheelRide && wheelRide.obj);
    if (!o) { finishWheelImmediate(); return; }

    // 停轮惯性余转（未在轮内时按阻尼衰减到 0，支架与底座不动）
    if (!wheelRide) {
      if (wheelSpeed > 0.001) {
        wheelSpeed *= Math.exp(-dt * 4.0);
        if (wheelSpeed < 0.05) wheelSpeed = 0;
        wheelAngle += wheelSpeed * dt;
      } else {
        wheelSpeed = 0;
      }
      return;
    }

    const wr = wheelRide;
    const actor = wr.actor;
    if (actor.away || (actor.inBox && wr.phase !== 'exit')) {
      finishWheelImmediate();
      return;
    }
    if (wr.phase === 'approach') {
      wheelSpeed *= Math.exp(-dt * 5);
      return;
    }

    if (wr.phase === 'enter') {
      wr.t += dt;
      const k = Math.min(1, wr.t / 0.48);
      const scTarget = o.wheelScale || 0.66;
      const cx = o.wheelCX !== undefined ? o.wheelCX : o.cx;
      const ty = o.wheelFootY !== undefined ? o.wheelFootY : (o.wheelCY + 25);
      const lipX = cx;
      const lipY = o.baseY + 12;
      let nx, ny, sc;
      if (k < 0.42) {
        // 段 1：沿底座外侧地面走到轮口正前方（普通层绘制）
        const u = easeOutCubic(k / 0.42);
        nx = wr.fromX + (lipX - wr.fromX) * u;
        ny = wr.fromY + (lipY - wr.fromY) * u;
        sc = 1;
        actor.wheelInside = false;
      } else {
        // 段 2：沿轮口中轴 x=cx 竖直向轮心走入（跨过 y=baseY 后进入前后壳夹层，缩放平滑过渡）
        const u = easeOutCubic((k - 0.42) / 0.58);
        nx = lipX + (cx - lipX) * u;
        ny = lipY + (ty - lipY) * u;
        sc = 1 + (scTarget - 1) * Math.min(1, u * 1.4);
        actor.wheelInside = ny <= o.baseY;
      }
      actor.state = 'walk';
      actor.x = nx;
      actor.y = ny;
      actor.targetX = nx;
      actor.targetY = ny;
      actor.facing = nx >= wr.fromX - 0.5 ? 1 : -1;
      actor.animT = (actor.animT || 0) + dt * 1.5;
      actor.animOverride = 'walk';
      actor.drawScale = sc;
      actor.drawX = nx;
      actor.drawY = ny;
      if (k >= 1) {
        wr.phase = 'run';
        wr.runT = 0;
        wr.speed = 0;
        actor.state = 'boxtransit';
        actor.actT = 0;
        actor.animT = wheelAngle * 0.42;
        actor.facing = 1;
        actor.animOverride = 'walk';
        // 结算原有玩耍规则（心情/EXP/冷却/日上限/孤单缓解）
        const res = HZ.State.doAction(state, 'play', clock(), wr.ownerM || undefined);
        if (res && res.ok) {
          wr.rewarded = true;
          const wcx = o.wheelCX !== undefined ? o.wheelCX : o.cx;
          HZ.Effects.floatText(wcx + 34, o.wheelCY - 28, res.def.name + ' +' + res.def.value, '#f7e9cf');
          HZ.Effects.spawnStars(wcx, o.wheelCY - 22, '#ffd54f', 7);
          if (res.leveled > 0) {
            HZ.Effects.toast('升级！Lv.' + state.level + ' ' + HZ.State.title(state));
            HZ.Effects.spawnStars(wcx, o.wheelCY - 32, '#ffd54f', 12);
          }
          maybeAdvanceTutorial('play');
          save();
        } else if (res && res.reason === 'cd') {
          HZ.Effects.toast('还要等 ' + formatSec(res.remainSec || 0));
        }
      }
      return;
    }

    if (wr.phase === 'run') {
      wr.runT += dt;
      wr.speed += (9.0 - wr.speed) * Math.min(1, dt * 5.0);
      wheelSpeed = wr.speed;
      wheelAngle += wheelSpeed * dt;
      // 步频严格绑定轮角（不打滑、不滑空），朝向固定不来回掉头
      actor.animT = wheelAngle * 0.42;
      actor.state = 'boxtransit';
      actor.actT = 0;
      actor.wheelInside = true;
      actor.drawScale = o.wheelScale || 0.66;
      const footY = o.wheelFootY !== undefined ? o.wheelFootY : (o.wheelCY + 25);
      const wcx = o.wheelCX !== undefined ? o.wheelCX : o.cx;
      const px = wcx + Math.sin(wr.runT * 12) * 0.8;
      const py = footY;
      actor.drawX = px;
      actor.drawY = py;
      actor.x = px;
      actor.y = py;
      actor.targetX = px;
      actor.targetY = py;
      actor.animOverride = 'walk';
      actor.facing = 1;
      if (wr.runT >= 3.2) requestExitWheel(null);
      return;
    }

    if (wr.phase === 'exit') {
      wr.t += dt;
      const k = Math.min(1, wr.t / 0.72);
      wheelSpeed = Math.max(0, wheelSpeed * Math.exp(-dt * 7));
      wheelAngle += wheelSpeed * dt;
      const scTarget = o.wheelScale || 0.66;
      const cx = o.wheelCX !== undefined ? o.wheelCX : o.cx;
      const lipY = o.baseY + 12;
      let nx, ny, sc;
      if (k < 0.2) {
        // 段 1：轮腔内挪回轮口中轴（夹层）
        const u = easeOutCubic(k / 0.2);
        nx = wr.exitFromX + (cx - wr.exitFromX) * u;
        ny = wr.exitFromY + ((o.wheelFootY || wr.exitFromY) - wr.exitFromY) * u;
        sc = scTarget;
        actor.wheelInside = true;
      } else if (k < 0.56) {
        // 段 2：沿中轴竖直跨过轮框前沿走到轮前地面（y<=baseY 夹层，超过后普通层，缩放连续到 1）
        const u = easeOutCubic((k - 0.2) / 0.36);
        nx = cx;
        ny = (o.wheelFootY || (o.wheelCY + 25)) + (lipY - (o.wheelFootY || (o.wheelCY + 25))) * u;
        sc = scTarget + (1 - scTarget) * u;
        actor.wheelInside = ny <= o.baseY;
      } else {
        // 段 3：在普通层沿地面走到入口外侧站位
        const u = easeOutCubic(Math.min(1, (k - 0.56) / 0.44));
        nx = cx + (wr.exitToX - cx) * u;
        ny = lipY + (wr.exitToY - lipY) * u;
        sc = 1;
        actor.wheelInside = false;
      }
      actor.state = actor.wheelInside ? 'boxtransit' : 'walk';
      actor.actT = 0;
      actor.drawScale = sc;
      actor.drawX = nx;
      actor.drawY = ny;
      actor.animOverride = 'walk';
      actor.facing = k >= 0.56 ? (wr.exitToX >= cx ? 1 : -1) : 1;
      actor.animT = (actor.animT || 0) + dt * 1.5;
      actor.x = nx;
      actor.y = ny;
      actor.targetX = nx;
      actor.targetY = ny;
      if (k >= 1) {
        const pendingWalk = wr.pendingWalk;
        const afterExit = wr.afterExit;
        finishWheelAt(actor, wr.exitToX, wr.exitToY);
        if (afterExit) {
          afterExit();
        } else if (pendingWalk) {
          walkSmart(actor, pendingWalk.x, pendingWalk.y);
        }
      }
    }
  }

  function setupBoxTransit(actor, mouseId, dir, afterView, onDone) {
    const o = fixedObj('hideout');
    if (!o || !actor) return false;
    if (boxTransit) {
      HZ.Effects.toast('纸箱门口正忙着，等一下再试');
      return false;
    }
    if (swing) endSwing(true);
    if (wheelRide && wheelRide.actor === actor) finishWheelImmediate();
    cancelNav(actor);
    HZ.Mouse.act(actor, 'idle', 0);
    boxPopup = false;
    selectedUid = null;

    const doorX = o.doorX !== undefined ? o.doorX : (o.x + o.w / 2);
    const standY = o.standY !== undefined ? o.standY : (o.baseY + 16);
    const doorBottom = o.doorBottom !== undefined ? o.doorBottom : (o.baseY - 3);
    // 门外站立点取 standY 与门洞底前 2px 的较大可达位置，保证入箱段起点和主层渲染连续
    const standSpot = hasNav()
      ? HZ.RoomNav.nearestWalkable(state, doorX, Math.max(standY, doorBottom + 14))
      : { x: doorX, y: Math.max(standY, doorBottom + 14) };
    const outsideY = standSpot.y;

    boxTransit = {
      actor: actor, mouseId: mouseId, dir: dir,
      phase: dir === 'in' ? 'walk' : 'move',
      t: 0, k: 0, afterView: afterView || null, onDone: onDone || null,
      fromX: dir === 'in' ? actor.x : doorX,
      fromY: dir === 'in' ? actor.y : outsideY,
      doorX: doorX, standX: standSpot.x, standY: outsideY,
      drawX: dir === 'in' ? actor.x : doorX,
      drawY: dir === 'in' ? actor.y : (doorBottom - 16),
      inPlane: false, alpha: 1, scale: 0.96, anim: 'walk'
    };

    if (dir === 'in') {
      // 首次入箱时把脚位移到纸箱前可达地面，避免从 far 处直接向斜后方插值；
      // 具体接近门口由 walkSmart 寻路完成，phase='walk' 期间仍由普通鼠层绘制。
      walkSmart(actor, standSpot.x, outsideY, function () {
        if (!boxTransit || boxTransit.actor !== actor || boxTransit.dir !== 'in') return;
        boxTransit.phase = 'move';
        boxTransit.t = 0;
        boxTransit.fromX = actor.x;
        boxTransit.fromY = actor.y;
        boxTransit.standX = actor.x;
        boxTransit.standY = actor.y;
        actor.boxHiding = true;
        actor.state = 'boxtransit';
        actor.actT = 0;
        actor.facing = 1;
        applyBoxCurve(boxTransit, 0, doorX, actor.y, doorBottom);
      });
    } else {
      actor.boxHiding = true;
      actor.inBox = false;  // 过渡鼠在 drawWorld 中以 boxTransit 层绘制，须从 inBox 态取出
      actor.state = 'boxtransit';
      actor.actT = 0;
      actor.facing = 1;
      // 出箱第一帧从门洞深处开始，反向播到门外，避免先在门外闪一帧再瞬移回箱内
      applyBoxCurve(boxTransit, 1, doorX, outsideY, doorBottom);
      boxTransit.inPlane = true;
    }
    return true;
  }

  // 入箱/出箱连续插值曲线：脚底越过箱体前沿面（baseY - 1）时切入后壳与前壳夹层
  function applyBoxCurve(bt, k, doorX, outsideY, doorBottom) {
    const e = k * k * (3 - 2 * k);   // smoothstep 缓入缓出，速度与朝向不跳变
    const frontFootY = doorBottom + 4;   // 箱体前板脚位平面（baseY - 1）
    const deepY = doorBottom - 16;       // 门洞深处软垫落点
    const fy = outsideY + (deepY - outsideY) * e;
    const inPlane = fy <= frontFootY - 0.5;
    const depthIn = inPlane ? Math.max(0, Math.min(1, (frontFootY - fy) / Math.max(1, frontFootY - deepY))) : 0;
    bt.drawX = doorX;
    bt.drawY = fy;
    bt.scale = 0.96 + (0.46 - 0.96) * e;
    bt.inPlane = inPlane;
    bt.alpha = inPlane ? Math.max(0.06, 1 - depthIn * 1.06) : 1;
    // 接近门口先迈步走，跨过一半后低头钻入（复用现有 pet 帧作钻洞低头姿态）
    bt.anim = k >= 0.28 ? 'pet' : 'walk';
  }

  function finishBoxTransitState(bt) {
    const actor = bt.actor;
    const m = mouseRecord(bt.mouseId);
    actor.boxHiding = false;
    actor.state = 'idle';
    actor.actT = 0;
    actor.animT = 0;
    if (bt.dir === 'in') {
      actor.inBox = true;
      addToBoxList(bt.mouseId);
      const cfgComp = HZ.CONFIG.companionship || {};
      const happyGain = cfgComp.hideoutHappy !== undefined ? cfgComp.hideoutHappy : 5;
      if (m && m.stats && happyGain > 0) {
        m.stats.happy = Math.min(100, (m.stats.happy || 0) + happyGain);
      }
      if (m && HZ.State.relieveLonely) HZ.State.relieveLonely(state, cfgComp.hideoutRelief || 8, m);
      HZ.Effects.toast((m && m.name ? m.name : '鼠鼠') + '钻进纸箱窝休息了');
    } else {
      actor.inBox = false;
      removeFromBoxList(bt.mouseId);
      actor.x = bt.standX;
      actor.y = bt.standY;
      actor.targetX = bt.standX;
      actor.targetY = bt.standY;
      if (m && HZ.State.relieveLonely) HZ.State.relieveLonely(state, 3, m);
      HZ.Effects.floatText(bt.standX + 16, bt.standY - 48, '伸个懒腰', '#f7e9cf');
    }
    const hasNext = !!bt.onDone;
    if (bt.onDone) {
      const cb = bt.onDone;
      bt.onDone = null;
      cb();
    }
    // 出箱后若没有其他接力动作，往左前方空地踱开伸懒腰，避免大个体鼠站在门口挡住门洞中心
    if (!hasNext && bt.dir === 'out' && !actor.away && !actor.inBox) {
      const hbOut = fixedObj('hideout');
      const baseDoorX = hbOut && hbOut.doorX !== undefined ? hbOut.doorX : bt.standX;
      walkSmart(actor, baseDoorX - 52, bt.standY + 6);
    }
    save();
  }

  function finishBoxTransitImmediate(toInside) {
    if (!boxTransit) return;
    const bt = boxTransit;
    boxTransit = null;
    const actor = bt.actor;
    cancelNav(actor);
    actor.boxHiding = false;
    if (bt.dir === 'in' && toInside !== false) {
      actor.inBox = true;
      addToBoxList(bt.mouseId);
    } else {
      actor.inBox = false;
      removeFromBoxList(bt.mouseId);
      actor.x = bt.standX;
      actor.y = bt.standY;
      actor.targetX = bt.standX;
      actor.targetY = bt.standY;
    }
    actor.state = 'idle';
    actor.actT = 0;
    save();
  }

  function updateBoxTransit(dt) {
    if (!boxTransit) return;
    const bt = boxTransit;
    if (bt.phase === 'walk') return;
    const actor = bt.actor;
    if (actor.away) { finishBoxTransitImmediate(false); return; }

    bt.t += dt;
    const dur = 0.52;
    const k = Math.min(1, bt.t / dur);
    bt.k = k;
    const doorX = bt.doorX;
    const outsideY = bt.standY;
    const hbObj = fixedObj('hideout');
    const doorBottom = (hbObj && hbObj.doorBottom !== undefined) ? hbObj.doorBottom : (outsideY - 14);
    if (bt.dir === 'in') {
      applyBoxCurve(bt, k, doorX, outsideY, doorBottom);
    } else {
      applyBoxCurve(bt, 1 - k, doorX, outsideY, doorBottom);
    }

    if (k >= 1) {
      boxTransit = null;
      finishBoxTransitState(bt);
      if (bt.dir === 'in' && bt.afterView === 'box') {
        switchView('box');
      }
    }
  }

  function startBoxEnter(afterView) {
    if (!mouse || mouse.away) {
      HZ.Effects.toast(anyMouseHome() ? '它出门了，点另一只鼠切换' : '鼠鼠都出门了');
      return;
    }
    if (mouse.inBox) {
      if (afterView === 'box') switchView('box');
      else {
        const m = mouseRecord(state.activeMouseId);
        HZ.Effects.toast((m ? m.name : '它') + '已经在纸箱小窝里了');
      }
      return;
    }
    if (boxTransit) {
      HZ.Effects.toast('纸箱门口正忙着，等一下再试');
      return;
    }
    setupBoxTransit(mouse, state.activeMouseId, 'in', afterView || null, null);
  }

  function startBoxExit(m, cb) {
    if (!m) { if (cb) cb(); return; }
    const v = views[m.id];
    if (!v || v.away) { if (cb) cb(); return; }
    if (!v.inBox && !(boxTransit && boxTransit.actor === v && boxTransit.dir === 'in')) {
      if (cb) cb();
      return;
    }
    if (boxTransit) {
      if (boxTransit.actor === v && boxTransit.dir === 'in') {
        finishBoxTransitImmediate(true);
        setupBoxTransit(v, m.id, 'out', null, cb);
      } else {
        HZ.Effects.toast('纸箱门口正忙着，等一下再试');
      }
      return;
    }
    setupBoxTransit(v, m.id, 'out', null, cb);
  }

  function switchView(mode) {
    if (mode !== 'box' && mode !== 'room') return;
    if (transition) {
      if (transition.toMode === mode) return;
      // 转场途中反向：先落定到当前视觉所在侧，再从该侧干净开启新转场，绝不卡在半路状态
      const baseMode = transition.switched ? viewMode : transition.toMode;
      transition = null;
      if (viewMode !== baseMode) applyViewSwitch(baseMode);
    }
    if (viewMode === mode) return;
    transition = { t: 0, dur: 0.16, switched: false, toMode: mode };
  }

  function applyViewSwitch(toMode) {
    // 进出纸箱内部视图只切镜头：v.x/v.y 始终是主房间坐标，箱内位置只放 v.boxX/v.boxY。
    // 在箱鼠本就不在主房间普通层绘制，不中断主房间其他鼠的跑轮/行走；视图切换也不重置其在箱内已走到的位置。
    if (wheelRide && wheelRide.actor && wheelRide.actor.inBox) finishWheelImmediate();
    endSwing(true);
    cancelDrag();
    HZ.HUD.setPanel(null);
    if (HZ.Interior && HZ.Interior.setDecorOpen) HZ.Interior.setDecorOpen(false);
    boxPopup = false;
    selectedUid = null;
    ensureRoomBox(state);
    Object.keys(views).forEach(function (id) {
      const v = views[id];
      v.boxMoving = false;
      if (typeof v.boxX !== 'number' || typeof v.boxY !== 'number') {
        const spot = (HZ.Interior && HZ.Interior.homeSpotFor) ? HZ.Interior.homeSpotFor(id, 0) : { x: 252, y: 200 };
        v.boxX = spot.x;
        v.boxY = spot.y;
      }
      if (v.inBox) {
        v.state = 'idle';
        v.actT = 0;
      }
    });
    viewMode = toMode;
    mouse = views[state.activeMouseId] || mouse;
  }

  function updateTransition(dt) {
    if (!transition) return;
    transition.t += dt;
    if (!transition.switched && transition.t >= transition.dur) {
      transition.switched = true;
      applyViewSwitch(transition.toMode);
    }
    if (transition.t >= transition.dur * 2) {
      transition = null;
      if (pendingBoxExitAfterTransition) {
        const mid = pendingBoxExitAfterTransition;
        pendingBoxExitAfterTransition = null;
        if (viewMode === 'room') startBoxExit(mouseRecord(mid));
      }
      if (pendingOpenTodayAfterTransition) {
        pendingOpenTodayAfterTransition = false;
        if (viewMode === 'room') HZ.HUD.setPanel('today');
      }
      if (pendingPanelAfterTransition) {
        const pn = pendingPanelAfterTransition;
        pendingPanelAfterTransition = null;
        if (viewMode === 'room') handleIntent({ kind: 'panel', name: pn });
      }
    }
  }

  function drawTransition(ctx) {
    if (!transition) return;
    const d = transition.dur;
    const a = transition.t < d ? (transition.t / d) : Math.max(0, 1 - (transition.t - d) / d);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, a));
    ctx.fillStyle = '#2a1c12';
    ctx.fillRect(0, 0, VW, VH);
    ctx.restore();
  }

  function boxOccupantsForDraw(now) {
    ensureRoomBox(state);
    const ids = inBoxList(state);
    const out = [];
    const nowWall = Date.now();
    ids.forEach(function (id, i) {
      const v = views[id];
      const m = mouseRecord(id);
      if (!v || !m || v.away || !v.inBox) return;
      let rt = boxOccRt[id];
      if (!rt) {
        const spot = (typeof v.boxX === 'number' && typeof v.boxY === 'number')
          ? { x: v.boxX, y: v.boxY } : (HZ.Interior ? HZ.Interior.homeSpotFor(id, i) : { x: 252, y: 200 });
        v.boxX = spot.x;
        v.boxY = spot.y;
        rt = boxOccRt[id] = { sleepUntil: nowWall + 3200 + i * 500, sinkUntil: nowWall + 1400, sinkX: spot.x, calmUntil: nowWall + 1200 };
      }
      const sleeping = !v.boxMoving && ((rt.forceSleepUntil && nowWall < rt.forceSleepUntil) ||
        (nowWall >= (rt.sleepUntil || 0) && (!rt.calmUntil || nowWall >= rt.calmUntil)));
      out.push({ view: v, mouse: m, sleeping: sleeping, sinkUntil: rt.sinkUntil || 0, sinkX: rt.sinkX });
    });
    return out;
  }

  // 用真实帧间隔推进箱内鼠的位移与动画时钟（不受游戏内 speedMul=60 加速扭曲）
  function advanceInteriorOccupants(realDt) {
    if (viewMode !== 'box') return;
    ensureRoomBox(state);
    const ids = inBoxList(state);
    const nowWall = Date.now();
    ids.forEach(function (id, i) {
      const v = views[id];
      if (!v || !v.inBox || v.away) return;
      const rt = boxOccRt[id] || (boxOccRt[id] = { sleepUntil: nowWall + 3000 + i * 500, sinkUntil: 0, calmUntil: nowWall + 1000 });
      if (typeof v.boxX !== 'number' || typeof v.boxY !== 'number') {
        const spot = HZ.Interior ? HZ.Interior.homeSpotFor(id, i) : { x: 252, y: 200 };
        v.boxX = spot.x; v.boxY = spot.y;
      }
      if (v.boxMoving && typeof rt.tx === 'number') {
        const dx = rt.tx - v.boxX, dy = rt.ty - v.boxY;
        const dist = Math.hypot(dx, dy);
        const step = Math.min(dist, 62 * realDt);
        if (dist < 1.5 || step >= dist) {
          v.boxX = rt.tx; v.boxY = rt.ty; v.boxMoving = false;
          // 走到软垫/小毯上后自动进入小憩并压出软垫凹陷
          if (rt.sleepOnArrive) {
            rt.forceSleepUntil = nowWall + 4800;
            rt.sleepUntil = nowWall + 4800;
            rt.calmUntil = 0;
            if (rt.sleepOnArrive.slot === 'cushion') {
              rt.sinkUntil = nowWall + 4800;
              rt.sinkX = rt.sleepOnArrive.x;
            }
            rt.sleepOnArrive = null;
          }
        } else {
          v.boxX += dx / dist * step;
          v.boxY += dy / dist * step;
          v.facing = dx >= 0 ? 1 : -1;
        }
        v.animT = (v.animT || 0) + realDt;
      } else {
        v.animT = (v.animT || 0) + realDt * 0.4;
      }
      v.targetX = v.boxX; v.targetY = v.boxY;
      if (v.state !== 'boxtransit') v.state = v.boxMoving ? 'walk' : 'idle';
    });
  }

  function boxOccupantAt(x, y) {
    const ids = inBoxList(state);
    for (let i = ids.length - 1; i >= 0; i--) {
      const v = views[ids[i]];
      if (!v || !v.inBox || v.away) continue;
      const savedX = v.x, savedY = v.y;
      v.x = typeof v.boxX === 'number' ? v.boxX : savedX;
      v.y = typeof v.boxY === 'number' ? v.boxY : savedY;
      const r = HZ.Mouse.visualRect(v);
      v.x = savedX; v.y = savedY;
      const pad = 8;
      if (x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad) {
        return { id: ids[i], view: v, m: mouseRecord(ids[i]) };
      }
    }
    return null;
  }

  function ensureActiveInBoxOrFirst() {
    const cur = views[state.activeMouseId];
    if (cur && cur.inBox && !cur.away) return state.activeMouseId;
    const ids = inBoxList(state);
    for (let i = 0; i < ids.length; i++) {
      if (views[ids[i]] && views[ids[i]].inBox && !views[ids[i]].away) {
        HZ.State.selectMouse(state, ids[i]);
        mouse = views[ids[i]];
        return ids[i];
      }
    }
    return null;
  }

  function petInsideBox(id) {
    if (!id) { HZ.Effects.toast('先让一只鼠鼠钻进来吧'); return; }
    const m = mouseRecord(id);
    const v = views[id];
    if (!m || !v || !v.inBox) return;
    HZ.State.selectMouse(state, id);
    mouse = v;
    const nowWall = Date.now();
    boxOccRt[id] = boxOccRt[id] || {};
    boxOccRt[id].sleepUntil = nowWall + 8000;
    boxOccRt[id].forceSleepUntil = 0;
    boxOccRt[id].calmUntil = nowWall + 4500;
    boxOccRt[id].sinkUntil = nowWall + 1100;
    boxOccRt[id].sinkX = typeof v.boxX === 'number' ? v.boxX : v.x;

    const res = HZ.State.doAction(state, 'pet', clock(), m);
    if (res.ok) {
      const px = typeof v.boxX === 'number' ? v.boxX : v.x, py = typeof v.boxY === 'number' ? v.boxY : v.y;
      HZ.Effects.spawnHearts(px, py - 36, 6);
      HZ.Effects.floatText(px + 30, py - 30, res.def.name + ' +' + res.def.value, '#f7e9cf');
      boxOccRt[id].petUntil = nowWall + 1100;
      maybeAdvanceTutorial('pet');
    } else {
      if (HZ.State.relieveLonely) HZ.State.relieveLonely(state, 4, m);
      HZ.Effects.spawnHearts((typeof v.boxX === 'number' ? v.boxX : v.x), (typeof v.boxY === 'number' ? v.boxY : v.y) - 36, 4);
      HZ.Effects.toast(res.reason === 'cd' ? '轻轻摸了摸它的脑袋' : res.reason);
    }
    save();
  }

  function restInsideBox() {
    const id = ensureActiveInBoxOrFirst();
    if (!id) { HZ.Effects.toast('纸箱里还没有鼠鼠，先回鼠屋叫它进来吧'); return; }
    const m = mouseRecord(id);
    const v = views[id];
    const before = m.stats.happy || 0;
    m.stats.happy = Math.min(100, before + 3);
    const delta = m.stats.happy - before;
    if (HZ.State.relieveLonely) HZ.State.relieveLonely(state, 6, m);
    boxOccRt[id] = boxOccRt[id] || {};
    const nowWall = Date.now();
    boxOccRt[id].forceSleepUntil = nowWall + 3800;
    boxOccRt[id].calmUntil = 0;
    boxOccRt[id].sleepUntil = nowWall + 3800;
    boxOccRt[id].sinkUntil = nowWall + 2000;
    boxOccRt[id].sinkX = typeof v.boxX === 'number' ? v.boxX : v.x;
    const px = typeof v.boxX === 'number' ? v.boxX : v.x, py = typeof v.boxY === 'number' ? v.boxY : v.y;
    HZ.Effects.floatText(px + 10, py - 50, delta > 0 ? ('好梦 +' + delta) : '睡得好香', '#f2c14e');
    HZ.Effects.spawnDust(px, py - 2, 4);
    save();
  }

  function handleInteriorAction(action) {
    if (action === 'decor') {
      if (HZ.Interior && HZ.Interior.setDecorOpen) HZ.Interior.setDecorOpen(!HZ.Interior.isDecorOpen());
      return;
    }
    if (action === 'cushion' || action === 'blanket' || action === 'dish' || action === 'toy' || action === 'charm') {
      if (HZ.Interior && HZ.Interior.setDecorOpen) HZ.Interior.setDecorOpen(false);
      if (!HZ.Interior || !HZ.Interior.cycleSlot) return;
      const idx = HZ.Interior.cycleSlot(state, action);
      const def = HZ.Interior.slotDef(action);
      const label = def && def.options[idx] ? def.options[idx] : '';
      save();
      if (label) HZ.Effects.toast('小窝布置：' + label);
      HZ.Effects.spawnDust(320, 230, 4);
      return;
    }
    if (action === 'pet') { petInsideBox(ensureActiveInBoxOrFirst()); return; }
    if (action === 'rest') { restInsideBox(); return; }
    if (action === 'out') {
      const id = ensureActiveInBoxOrFirst();
      if (!id) { switchView('room'); return; }
      pendingBoxExitAfterTransition = id;
      switchView('room');
    }
  }

  function boxPopupButtons() {
    if (!boxPopup) return [];
    const activeIn = !!(mouse && mouse.inBox);
    const list = inBoxList(state).filter(function (id) { return views[id] && !views[id].away; });
    const b1 = activeIn ? { kind: 'boxCallOut', label: '叫它出来' } :
      (list.length > 0 ? { kind: 'boxCallOutFirst', label: '叫它出来' } : { kind: 'boxEnterRest', label: '钻入休息' });
    const o = fixedObj('hideout');
    // 浮标放在纸箱左侧上方空地（不挡纸箱顶盖、不压右侧名牌与底部栏）
    const bx = o ? Math.max(128, o.cx - 256) : 264;
    const by = o ? Math.max(92, o.baseY - 92) : 158;
    return [
      Object.assign({}, b1, { x: bx, y: by, w: 72, h: 24 }),
      { kind: 'boxViewInterior', label: '进入小窝', x: bx + 76, y: by, w: 76, h: 24 },
      { kind: 'boxClosePopup', label: '收起', x: bx + 156, y: by, w: 44, h: 24 }
    ];
  }

  function hitBoxPopup(x, y) {
    const btns = boxPopupButtons();
    for (let i = 0; i < btns.length; i++) {
      if (pointInRect({ x: x, y: y }, btns[i])) return btns[i].kind;
    }
    return null;
  }

  function handleBoxPopupKind(kind) {
    if (kind === 'boxClosePopup') { boxPopup = false; return; }
    boxPopup = false;
    if (kind === 'boxViewInterior') { switchView('box'); return; }
    if (kind === 'boxEnterRest') { startBoxEnter(null); return; }
    if (kind === 'boxCallOut') { startBoxExit(mouseRecord(state.activeMouseId)); return; }
    if (kind === 'boxCallOutFirst') {
      const list = inBoxList(state).filter(function (id) { return views[id] && !views[id].away; });
      if (list.length) startBoxExit(mouseRecord(list[0]));
      else startBoxEnter(null);
    }
  }

  function selectedPlaced() {
    if (!selectedUid || !state.room || !Array.isArray(state.room.placed)) return null;
    for (let i = 0; i < state.room.placed.length; i++) {
      if (state.room.placed[i] && state.room.placed[i].uid === selectedUid) return state.room.placed[i];
    }
    return null;
  }

  function selectedBarButtons(placed) {
    if (!placed) return [];
    const d = HZ.Furniture.def(placed.itemId);
    if (!d) return [];
    const isSwingItem = HZ.Furniture.isSwing(placed.itemId);
    const labels = isSwingItem ? ['荡一荡', '移动', '收回'] : (d.wall ? ['取下', '移动'] : ['互动', '移动', '收回']);
    const acts = isSwingItem ? ['swing', 'move', 'retrieve'] : (d.wall ? ['retrieve', 'move'] : ['interact', 'move', 'retrieve']);
    const w = 50, gap = 4;
    const totalW = labels.length * w + (labels.length - 1) * gap;
    let x = Math.round(placed.x - totalW / 2);
    x = Math.max(8, Math.min(VW - 8 - totalW, x));
    // 浮标优先放在家具底座下方贴地处，避免盖住家具本体与上方经过的鼠；空间不够时才放上方
    let y = Math.round(placed.y + 6);
    if (y + 24 > 306) y = Math.max(56, Math.round(placed.y - d.h - 28));
    return labels.map(function (lb, i) {
      return { kind: 'placedBar', action: acts[i], label: lb, x: x + i * (w + gap), y: y, w: w, h: 24 };
    });
  }

  function hitSelectedBar(x, y) {
    const p = selectedPlaced();
    if (!p) return null;
    const btns = selectedBarButtons(p);
    for (let i = 0; i < btns.length; i++) {
      if (pointInRect({ x: x, y: y }, btns[i])) return btns[i];
    }
    return null;
  }

  function drawPixelButtonLocal(ctx, b, primary) {
    const fill = primary ? '#d98363' : '#5a3a24';
    ctx.save();
    ctx.fillStyle = '#1b1108';
    ctx.fillRect(b.x + 2, b.y + 2, b.w, b.h);
    ctx.fillStyle = fill;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = '#2a1c12';
    ctx.fillRect(b.x, b.y, b.w, 2);
    ctx.fillRect(b.x, b.y + b.h - 2, b.w, 2);
    ctx.fillRect(b.x, b.y, 2, b.h);
    ctx.fillRect(b.x + b.w - 2, b.y, 2, b.h);
    ctx.fillStyle = primary ? '#fff1b8' : '#c89b6a';
    ctx.fillRect(b.x + 2, b.y + 2, b.w - 4, 1);
    setFont(ctx, 12, true);
    ctx.fillStyle = primary ? '#2a1c12' : '#f7e9cf';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2 + 1);
    ctx.restore();
  }

  function drawFootprintHighlight(ctx, fp, color) {
    if (!fp) return;
    const x = Math.round(fp.x), y = Math.round(fp.y), w = Math.round(fp.w), h = Math.round(fp.h);
    ctx.save();
    ctx.fillStyle = color || 'rgba(255,214,102,0.12)';
    ctx.fillRect(x, y, w, h);
    // 柔和的四角像素括号 + 1px 细描边，只强调底座不画厚重实心黄框
    ctx.fillStyle = 'rgba(255,214,102,0.85)';
    const arm = Math.min(6, Math.floor(w / 3));
    ctx.fillRect(x, y, arm, 1); ctx.fillRect(x, y, 1, Math.min(3, h));
    ctx.fillRect(x + w - arm, y, arm, 1); ctx.fillRect(x + w - 1, y, 1, Math.min(3, h));
    ctx.fillRect(x, y + h - 1, arm, 1); ctx.fillRect(x, y + h - Math.min(3, h), 1, Math.min(3, h));
    ctx.fillRect(x + w - arm, y + h - 1, arm, 1); ctx.fillRect(x + w - 1, y + h - Math.min(3, h), 1, Math.min(3, h));
    ctx.restore();
  }

  function drawRoomOverlays(ctx) {
    if (!drag && !TUT.active) {
      const sel = selectedPlaced();
      if (hoverPos && HZ.Furniture && HZ.Furniture.footprint) {
        const hp = HZ.Furniture.hitPlaced(state, hoverPos.x, hoverPos.y);
        if (hp && (!sel || hp.uid !== sel.uid)) {
          const hd = HZ.Furniture.def(hp.itemId);
          if (hd && !hd.wall) drawFootprintHighlight(ctx, HZ.Furniture.footprint(hp.itemId, hp.x, hp.y), 'rgba(255,241,184,0.10)');
        }
      }
      if (sel) {
        const sd = HZ.Furniture.def(sel.itemId);
        if (sd && !sd.wall) drawFootprintHighlight(ctx, HZ.Furniture.footprint(sel.itemId, sel.x, sel.y));
        else if (sd && sd.wall) {
          // 墙挂选中：四角柔和金色括号（不闪整件）
          const wb = { x: Math.round(sel.x - sd.w / 2), y: Math.round(sel.y - sd.h), w: sd.w, h: sd.h };
          ctx.save();
          ctx.fillStyle = '#ffd666';
          ctx.fillRect(wb.x - 2, wb.y - 2, 7, 2); ctx.fillRect(wb.x - 2, wb.y - 2, 2, 7);
          ctx.fillRect(wb.x + wb.w - 5, wb.y - 2, 7, 2); ctx.fillRect(wb.x + wb.w, wb.y - 2, 2, 7);
          ctx.fillRect(wb.x - 2, wb.y + wb.h, 7, 2); ctx.fillRect(wb.x - 2, wb.y + wb.h - 5, 2, 7);
          ctx.fillRect(wb.x + wb.w - 5, wb.y + wb.h, 7, 2); ctx.fillRect(wb.x + wb.w, wb.y + wb.h - 5, 2, 7);
          ctx.restore();
        }
        selectedBarButtons(sel).forEach(function (b, i) { drawPixelButtonLocal(ctx, b, i === 0); });
      }
    }
    boxPopupButtons().forEach(function (b, i) { drawPixelButtonLocal(ctx, b, i === 1); });
  }

  function handleSelectedBarAction(action, placed) {
    movePreview = null;
    if (action === 'move') {
      selectedUid = null;
      boxPopup = false;
      beginMoveCandidate(placed, { x: placed.x, y: placed.y }, undefined);
      moveBarMode = true;
      if (dragCandidate) {
        dragCandidate.sx = placed.x - 30;
        dragCandidate.sy = placed.y - 30;
      }
      HZ.Effects.toast('移动模式：点击空地放下，或按住拖动（Esc 取消）');
      return;
    }
    if (action === 'retrieve') {
      cancelDrag();
      if (swing && swing.uid === placed.uid) endSwing(true);
      const res = HZ.State.retrievePlaced(state, placed.uid);
      if (res.ok) {
        selectedUid = null;
        HZ.Effects.toast('已收回 ' + (res.def ? res.def.name : '家具'));
        HZ.Effects.spawnDust(placed.x, placed.y - 6, 5);
        save();
      }
      return;
    }
    if (action === 'swing') {
      selectedUid = null;
      startSwing(placed);
      return;
    }
    if (action === 'interact') {
      if (!mouse || mouse.away) { HZ.Effects.toast('鼠鼠不在家'); return; }
      selectedUid = null;
      if (mouse.inBox) {
        startBoxExit(mouseRecord(state.activeMouseId), function () { interactWithPlaced(placed); });
        return;
      }
      interactWithPlaced(placed);
    }
  }

  function interactWithPlaced(placed) {
    const d = HZ.Furniture.def(placed.itemId);
    if (!d || mouse.away || mouse.inBox || d.wall) return;
    if (HZ.Furniture.isSwing(placed.itemId)) { startSwing(placed); return; }
    if (wheelRide && wheelRide.actor === mouse) { requestExitWheel(null, { afterExit: function () { interactWithPlaced(placed); } }); return; }
    if (swing) endSwing(true);
    const actor = mouse;
    const ownerId = state.activeMouseId;
    const spot = hasNav() ? HZ.RoomNav.nearestWalkable(state, placed.x + d.w * 0.5 + 12, placed.y + 6) :
      { x: placed.x + d.w * 0.5 + 14, y: placed.y + 8 };
    const tx = spot.x, ty = spot.y;
    const actState = placed.itemId === 'f_202' ? 'drink' : 'pet';
    walkSmart(actor, tx, ty, function () {
      if (state.activeMouseId !== ownerId || actor.inBox || actor.away) return;
      HZ.Mouse.act(actor, actState, 1100);
      const m = mouseRecord(ownerId);
      if (m && HZ.State.relieveLonely) HZ.State.relieveLonely(state, 2, m);
      HZ.Effects.floatText(actor.x + 10, actor.y - 46, '嗅闻看看', '#f7e9cf');
      save();
    });
  }
  // ---------------- 意图分发 ----------------
  function resetSpatialRuntime() {
    if (swing) endSwing(true);
    finishWheelImmediate();
    if (boxTransit) finishBoxTransitImmediate(false);
    boxTransit = null;
    Object.keys(views).forEach(function (id) {
      const v = views[id];
      cancelNav(v);
      v.wheelInside = false;
      v.boxHiding = false;
      v.inBox = false;
      v.drawX = undefined;
      v.drawY = undefined;
      v.drawScale = null;
      v.animOverride = null;
      v.state = 'idle';
      v.actT = 0;
    });
    viewMode = 'room';
    transition = null;
    boxPopup = false;
    selectedUid = null;
    pendingBoxExitAfterTransition = null;
    pendingOpenTodayAfterTransition = false;
    pendingPanelAfterTransition = null;
    boxOccRt = {};
    trails = [];
    if (reopenTimer) clearShopReopen();
  }

  function handleIntent(intent) {
    if (!intent) return;
    const now = clock();

    switch (intent.kind) {
      case 'care':
        doCare(intent.id);
        break;
      case 'panel':
        // 防御：结算态的残留轮次不应在重新打开打工面板时复用；
        // 切去其它面板（如 DEV 重置弹窗）时丢弃未完成的轮次，不扣工时也不发奖
        settleSpatialForModal();
        if (intent.name === 'work') {
          if (HZ.State.workRoundInfo(now).phase === 'settled') HZ.State.clearWorkRound();
        } else {
          HZ.State.clearWorkRound();
        }
        if (intent.name === 'expedition') {
          const unlock = (HZ.CONFIG.expeditionSlots[0] || { unlockLevel: 2 }).unlockLevel;
          // 低等级但有在途/待领取订单时仍允许进面板，避免旧档奖励卡死；
          // 引导第 3 步临时放行，让新档 Lv1 能完成「派遣 10 分钟」。
          // 入口可见性按任意鼠最高等级判断，切到 Lv2 新鼠不会锁死。
          const guideOpen = TUT.active && TUT.step === 3;
          if (HZ.State.maxLevel(state) < unlock && !guideOpen && !HZ.State.hasExpedition(state)) {
            HZ.Effects.toast('Lv' + unlock + ' 解锁探险');
            return;
          }
          // 引导第 3 步必须看到 10 分钟档：残留图鉴页会挖空落空
          if (guideOpen) HZ.HUD.setExpTab('dispatch');
        }
        if (viewMode === 'box') {
          if (intent.name === 'reset') HZ.HUD.setPanel('reset');
          else {
            switchView('room');
            pendingPanelAfterTransition = intent.name;
          }
        } else {
          HZ.HUD.setPanel(intent.name);
        }
        break;
      case 'closePanel':
        // 中途关面板：本轮作废，不扣工时、不发奖
        settleSpatialForModal();
        HZ.State.clearWorkRound();
        HZ.HUD.setPanel(null);
        // 引导第 5 步：结算面板收下后继续到第 6 步（商店）
        if (TUT.active && TUT.suspended) setTutorialStep(TUT.step + 1);
        break;
      case 'expTab':
        HZ.HUD.setExpTab(intent.tab);
        break;
      case 'todayTab':
        HZ.HUD.setTodayTab(intent.tab);
        break;
      case 'checkinClaim': {
        const r = HZ.State.claimCheckin(state, now);
        if (!r.ok) {
          HZ.Effects.toast(r.reason);
          break;
        }
        HZ.Effects.toast('签到第 ' + r.day + ' 天 · +' + r.seeds + ' 瓜子');
        HZ.Effects.spawnStars(VW / 2, VH / 2 - 30, '#ffd54f', 10);
        save();
        break;
      }
      case 'makeup': {
        if (!HZ.State.checkinState(state, now).canMakeup) {
          HZ.Effects.toast('今天不能补签');
          break;
        }
        if (!HZ.State.canWatchAd(state, now)) {
          HZ.Effects.toast('今天的广告次数用完了');
          break;
        }
        runRewarded('checkin_makeup').then(function (r) {
          if (r !== 'completed') return;
          HZ.State.markAdWatched(state, clock());
          const m = HZ.State.makeupCheckin(state, clock());
          if (m.ok) {
            HZ.Effects.toast('补签成功 · 连续签到接上了');
            save();
          }
        });
        break;
      }
      case 'claimTask': {
        const r = HZ.State.claimTask(state, intent.id, now);
        if (!r.ok) {
          HZ.Effects.toast(r.reason);
          break;
        }
        HZ.Effects.toast('任务完成 · +' + r.seeds + ' 瓜子');
        save();
        break;
      }
      case 'claimBonus': {
        const r = HZ.State.claimTaskBonus(state, now);
        if (!r.ok) {
          HZ.Effects.toast(r.reason);
          break;
        }
        HZ.Effects.toast(r.leveled > 0
          ? ('全勤奖 +' + r.seeds + ' 瓜子 +' + r.exp + ' EXP · 升级 Lv.' + state.level)
          : ('全勤奖 · +' + r.seeds + ' 瓜子 +' + r.exp + ' EXP'));
        if (r.leveled > 0) {
          HZ.Effects.spawnStars(VW / 2, VH / 2 - 30, '#ffd54f', 12);
        }
        save();
        break;
      }
      case 'dispatch':
        dispatch(intent.slot, intent.id);
        break;
      case 'claim':
        claimExpedition(intent.slot);
        break;
      case 'workStart': {
        const r = HZ.State.startWorkRound(state, now);
        if (!r.ok) {
          HZ.Effects.toast(r.reason);
          break;
        }
        HZ.Effects.toast('开工 · 指针到亮区时点「装袋」');
        break;
      }
      case 'workBag': {
        const r = HZ.State.judgeWorkBag(state, now);
        if (r.result) {
          // 第 3 袋判定完或超时：立即落盘，面板切到结算态
          save();
          HZ.Effects.toast('打工结算 · +' + r.result.total + ' 瓜子');
        } else if (!r.ok && r.reason) {
          HZ.Effects.toast(r.reason);
        }
        break;
      }
      case 'workClose':
        HZ.State.clearWorkRound();
        HZ.HUD.setPanel(null);
        break;
      case 'lockedSlot': {
        const sd = HZ.State.slotDef(intent.slot);
        HZ.Effects.toast(sd ? ('Lv' + sd.unlockLevel + ' 解锁' + sd.name) : '还没解锁');
        break;
      }
      case 'adDouble':
        if (!state.lastResult || state.lastResult.empty ||
            state.lastResult.doubled || state.lastResult.seeds <= 0) {
          return; // 禁用态不消耗广告次数
        }
        if (!HZ.State.canWatchAd(state, now)) {
          HZ.Effects.toast('今天的广告次数用完了');
          return;
        }
        runRewarded('expedition_result').then(function (r) {
          if (r !== 'completed') return;
          HZ.State.markAdWatched(state, clock());
          HZ.State.doubleResult(state);
          save();
        });
        break;
      case 'speedToggle':
        speedMul = speedMul === 1 ? 60 : 1;
        HZ.Effects.toast(speedMul === 1 ? '恢复正常速度' : '测试加速 ×60');
        break;
      case 'save':
        save();
        HZ.Effects.toast('已存档');
        break;
      case 'load':
        settleSpatialForModal();
        resetSpatialRuntime();
        views = {};
        state = HZ.State.loadOrCreate();
        ensureRoomBox(state);
        if (relocateInvalidPlaced(state)) save();
        state.lastTickAt = clock();
        syncViews(state);
        HZ.HUD.setPanel(null);
        TUT.active = false;
        TUT.suspended = false;
        HZ.HUD.setGuideUnlock(null);
        if (!HZ.State.tutorialDone(state)) startTutorial();
        save();
        // 蔫提示优先：有蔫鼠时不再弹「已读档」，避免把陪伴提示盖掉
        if (!notifyGlumOnce()) HZ.Effects.toast('已读档');
        break;
      case 'doReset':
        settleSpatialForModal();
        resetSpatialRuntime();
        HZ.Save.clear();
        HZ.State.clearWorkRound();
        state = HZ.State.create();
        state.lastTickAt = clock();
        views = {};
        syncViews(state);
        HZ.HUD.setPanel(null);
        HZ.Effects.clear();
        HZ.Effects.toast('已重置');
        // 重置后引导重新触发（新档 tutorialDone=false）
        startTutorial();
        save();
        break;
    }
  }

  function interiorTopHudHit(x, y) {
    const L = HZ.HUD.layout(VW, VH);
    if (pointInRect({ x: x, y: y }, L.today)) {
      pendingOpenTodayAfterTransition = true;
      switchView('room');
      return true;
    }
    return false;
  }

  function onPointerDownInterior(p, e, now) {
    // 模态弹窗（如重置确认）打开时交回 HUD 处理
    if (HZ.HUD.getPanel()) {
      const r = HZ.HUD.hit(p.x, p.y, state, now, VW, VH);
      if (r) handleIntent(r);
      return;
    }
    const devIntent = devIntentAt(p);
    if (devIntent) { handleIntent(devIntent); return; }
    if (pointInRect(p, HZ.HUD.layout(VW, VH).today)) { interiorTopHudHit(p.x, p.y); return; }

    if (HZ.Interior) {
      const ui = HZ.Interior.hitInteriorUI(p.x, p.y);
      if (ui) {
        if (ui.kind === 'interiorBack') { HZ.Interior.setDecorOpen(false); switchView('room'); }
        else if (ui.kind === 'interiorDecorClose') HZ.Interior.setDecorOpen(false);
        else if (ui.kind === 'interiorDecorSet') {
          if (HZ.Interior.setSlot(state, ui.slotId, ui.index)) {
            const def = HZ.Interior.slotDef(ui.slotId);
            const label = def && def.options[ui.index] ? def.options[ui.index] : '';
            save();
            if (label) HZ.Effects.toast('小窝布置：' + label);
          }
        } else if (ui.kind === 'interiorNoop') {
          // 点布置面板空白处只吞掉点击，不移动鼠
        }
        else if (ui.kind === 'interiorAct') handleInteriorAction(ui.action);
        return;
      }
    }
    // 布置面板打开时点外部场景：只收起面板，不穿透触发抚摸/换款/移动
    if (HZ.Interior && HZ.Interior.isDecorOpen && HZ.Interior.isDecorOpen()) {
      HZ.Interior.setDecorOpen(false);
      return;
    }

    // 点在箱鼠：切 active 并抚摸/陪玩
    const occ = boxOccupantAt(p.x, p.y);
    if (occ) {
      petInsideBox(occ.id);
      return;
    }

    // 点软垫/小毯本体：让选中的箱内鼠走过去躺下小憩（换款式统一走底部按钮，避免点软垫睡觉却误换款）
    if (HZ.Interior) {
      const slotId = HZ.Interior.hitSlot(p.x, p.y);
      if (slotId === 'cushion' || slotId === 'blanket') {
        const id = ensureActiveInBoxOrFirst();
        if (id) {
          const cfg = HZ.Interior.slotsCfg().find(function (s) { return s.id === slotId; });
          const v = views[id];
          const tx = cfg.x, ty = (slotId === 'cushion' ? cfg.y - 4 : cfg.y - 2);
          boxOccRt[id] = boxOccRt[id] || {};
          boxOccRt[id].tx = tx; boxOccRt[id].ty = ty;
          boxOccRt[id].sleepUntil = Date.now() + 12000;
          boxOccRt[id].forceSleepUntil = 0;
          boxOccRt[id].calmUntil = 0;
          boxOccRt[id].sleepOnArrive = { slot: slotId, x: tx };
          if (v) {
            v.boxMoving = true;
            v.facing = tx >= v.boxX ? 1 : -1;
          }
        }
        return;
      }
      // 食碟 / 玩具 / 挂饰小物本体点击可直接换款
      if (slotId) { handleInteriorAction(slotId); return; }
    }

    // 点内部空地：让选中的箱内鼠挪过去看看
    const id = ensureActiveInBoxOrFirst();
    if (id && HZ.Interior && HZ.Interior.canWalk(p.x, p.y)) {
      const v = views[id];
      if (v) {
        const c = HZ.Interior.clampWalk(p.x, p.y);
        boxOccRt[id] = boxOccRt[id] || {};
        boxOccRt[id].tx = c.x;
        boxOccRt[id].ty = c.y;
        boxOccRt[id].sleepUntil = Date.now() + 8000;
        boxOccRt[id].forceSleepUntil = 0;
        boxOccRt[id].sleepOnArrive = null;
        v.boxMoving = true;
        v.facing = c.x >= v.boxX ? 1 : -1;
      }
    }
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    // 移动模式优先于旧 dragCandidate 拦截：点「移动」时已种下占位候选，下一次点击就是落点
    if (moveBarMode) {
      const mp = toVirtual(e.clientX, e.clientY);
      if (!dragCandidate || dragCandidate.source !== 'placed') { cancelDrag(); return; }
      const cand = dragCandidate;
      movePreview = null;
      if (viewMode !== 'room' || HZ.HUD.getPanel()) { cancelDrag(); return; }
      const item = placedByUid(cand.uid);
      if (!item) { cancelDrag(); return; }
      const nx = Math.round(mp.x + cand.offX);
      const ny = Math.round(mp.y + cand.offY);
      const v = HZ.Furniture.validate(state, cand.itemId, nx, ny, { ignoreUid: cand.uid });
      if (!v.ok) {
        HZ.Effects.toast(v.reason || '这里放不下');
        return;
      }
      if (swing && swing.uid === cand.uid) endSwing(true);
      const moved = HZ.State.movePlaced(state, cand.uid, nx, ny);
      if (moved.ok) {
        HZ.Effects.spawnDust(nx, ny - 4, 4);
        save();
      }
      moveBarMode = false;
      dragCandidate = null;
      return;
    }
    if (drag && e.pointerId === drag.pointerId) cancelDrag();
    if (dragCandidate && e.pointerId === dragCandidate.pointerId) cancelDrag();
    const stale = drag || dragCandidate;
    if (stale && stale.pointerId !== undefined && e.pointerId !== undefined &&
        stale.pointerId !== e.pointerId) {
      cancelDrag();
    }
    if (reopenTimer) clearShopReopen();
    if (drag || dragCandidate) return;
    if (transition) return;
    const p = toVirtual(e.clientX, e.clientY);
    const now = clock();

    if (viewMode === 'box') {
      onPointerDownInterior(p, e, now);
      return;
    }

    const devIntent = HZ.HUD.getPanel() === 'reset' ? null : devIntentAt(p);
    const guideHit = HZ.HUD.getPanel() === 'reset' ? null : HZ.HUD.tutorialHit(p.x, p.y, TUT, state, HZ.HUD.layout(VW, VH), mouse, VW, VH, now);
    if (guideHit) {
      if (guideHit.kind === 'tutorialSkip') {
        finishTutorial('skip');
        return;
      }
      if (guideHit.kind === 'tutorialContinue') {
        setTutorialStep(TUT.step + 1);
        return;
      }
      const devPass = !!devIntent || devEscapesGuide(p);
      if (!devPass) {
        if (guideHit.kind === 'tutorialBlock') {
          if (HZ.HUD.getPanel() === 'expedition') {
            const r = HZ.HUD.hit(p.x, p.y, state, now, VW, VH);
            if (r && r.kind === 'closePanel') { HZ.HUD.setPanel(null); return; }
            if (r && r.kind === 'expTab') { HZ.HUD.setExpTab(r.tab); return; }
          }
          return;
        }
        if (guideHit.kind === 'tutorialPass' && TUT.step === 1) {
          if (mouse && mouse.inBox) { startBoxExit(mouseRecord(state.activeMouseId), function () { doCare('pet'); }); }
          else doCare('pet');
          return;
        }
      }
    }

    if (devIntent) {
      const curPanel = HZ.HUD.getPanel();
      if (curPanel === 'expedition' || curPanel === 'today') {
        const tabHit = HZ.HUD.hit(p.x, p.y, state, now, VW, VH);
        if (tabHit && (tabHit.kind === 'expTab' || tabHit.kind === 'todayTab')) {
          handleIntent(tabHit);
          return;
        }
      }
      handleIntent(devIntent);
      return;
    }

    if (HZ.HUD.getPanel()) {
      const r = HZ.HUD.hit(p.x, p.y, state, now, VW, VH);
      if (HZ.HUD.getPanel() === 'shop') {
        if (!r) return;
        if (r.kind === 'closePanel') { settleSpatialForModal(); HZ.HUD.setPanel(null); return; }
        if (r.kind === 'adopt') { adoptSecond(); return; }
        if (r.kind === 'shopItem') beginShopCandidate(r.id, p, e.pointerId);
        return;
      }
      if (r) handleIntent(r);
      return;
    }

    const hudIntent = HZ.HUD.hit(p.x, p.y, state, now, VW, VH);
    if (hudIntent) {
      handleIntent(hudIntent);
      return;
    }

    if (boxPopup) {
      const pk = hitBoxPopup(p.x, p.y);
      if (pk) { handleBoxPopupKind(pk); return; }
      const obj0 = HZ.Scene.hitObject(p.x, p.y);
      if (!obj0 || obj0.id !== 'hideout') boxPopup = false;
    }
    if (selectedUid) {
      const sb = hitSelectedBar(p.x, p.y);
      if (sb) {
        const sp = selectedPlaced();
        if (sp) handleSelectedBarAction(sb.action, sp);
        return;
      }
      const prevSel = selectedPlaced();
      selectedUid = null;
      // 已选中家具时点击它底座下方的地面（即便落在其上方突出热区下缘）直接取消选中并走过去
      if (prevSel && !HZ.Furniture.isSwing(prevSel.itemId) && !selectedUid &&
          p.y >= prevSel.y - 2 && canWalkFull(p.x, p.y) && mouse && !mouse.away && !mouse.inBox) {
        if (wheelRide && wheelRide.actor === mouse) { requestExitWheel({ x: p.x, y: p.y }); return; }
        if (swing && swing.actor === mouse) { requestDismount({ x: p.x, y: p.y }); return; }
        walkSmart(mouse, p.x, p.y);
        return;
      }
    }

    if (mouse && !mouse.away && !mouse.inBox && !mouse.wheelInside) {
      const swingHit = HZ.Furniture.hitPlaced(state, p.x, p.y);
      if (swingHit && HZ.Furniture.isSwing(swingHit.itemId) && HZ.Mouse.hitTest(mouse, p.x, p.y)) {
        if (swing && swing.phase === 'ride') {
          requestDismount(null);
          return;
        }
        if (!swing) {
          const spot = HZ.Furniture.swingApproach(swingHit);
          if (Math.abs(mouse.x - spot.x) <= 1 && Math.abs(mouse.y - spot.y) <= 1) {
            startSwing(swingHit);
            return;
          }
        }
      }
    }

    // 门洞核心区域内的快速双击优先视为钻箱指令：即使出箱的鼠或另一只鼠正好站在门口，也不把第二击误判成抚摸
    const hbHole = fixedObj('hideout');
    if (hbHole && !boxTransit && mouse && !mouse.away && !mouse.inBox && !mouse.wheelInside) {
      const dhx = hbHole.doorX !== undefined ? hbHole.doorX : hbHole.cx;
      const dhy0 = (hbHole.doorTop !== undefined ? hbHole.doorTop : hbHole.y + 26) + 4;
      const dhy1 = (hbHole.doorBottom !== undefined ? hbHole.doorBottom : hbHole.y + 78) - 4;
      if (Math.abs(p.x - dhx) <= 15 && p.y >= dhy0 && p.y <= dhy1) {
        const holeTapNow = Date.now();
        if (holeTapNow - lastDoorHoleTapAt < 340) {
          lastDoorHoleTapAt = -9999;
          startBoxEnter('box');
          return;
        }
        lastDoorHoleTapAt = holeTapNow;
      }
    }

    const mouseHit = hitMouseAt(p.x, p.y);
    if (mouseHit) {
      if (mouseHit.mouse.id !== state.activeMouseId) {
        // 切换 active 不打断轮内伙伴继续奔跑；只结束原 active 的秋千/寻路并安全落定过渡
        if (swing && swing.actor === mouse) endSwing(true);
        if (boxTransit && boxTransit.actor === mouse) finishBoxTransitImmediate(true);
        if (mouse && !mouse.wheelInside) cancelNav(mouse);
        HZ.State.selectMouse(state, mouseHit.mouse.id);
        mouse = views[mouseHit.mouse.id];
        save();
      }
      doCare('pet');
      return;
    }

    const placed = HZ.Furniture.hitPlaced(state, p.x, p.y);
    if (placed) {
      beginMoveCandidate(placed, p, e.pointerId);
      return;
    }

    const obj = HZ.Scene.hitObject(p.x, p.y);
    if (obj) {
      if (obj.id === 'wheel' && wheelRide) {
        if (wheelRide.actor === mouse && wheelRide.phase === 'run') requestExitWheel(null);
        else touchObject(obj);
        return;
      }
      if (!mouse || mouse.away) return;
      touchObject(obj);
      return;
    }

    if (!mouse || mouse.away) return;
    if (mouse.inBox || mouse.boxHiding) return;
    if (wheelRide && wheelRide.actor === mouse) {
      if (canWalkFull(p.x, p.y) && wheelRide.phase === 'run') requestExitWheel({ x: p.x, y: p.y });
      else if (wheelRide.phase === 'exit' && canWalkFull(p.x, p.y)) wheelRide.pendingWalk = { x: p.x, y: p.y };
      return;
    }
    if (swing) {
      if (canWalkFull(p.x, p.y)) requestDismount({ x: p.x, y: p.y });
      return;
    }
    if (canWalkFull(p.x, p.y)) {
      selectedUid = null;
      walkSmart(mouse, p.x, p.y);
    }
  }

  function onPointerMove(e) {
    const hp = toVirtual(e.clientX, e.clientY);
    hoverPos = hp;
    if (moveBarMode) {
      if (dragCandidate && dragCandidate.source === 'placed' && viewMode === 'room' && !HZ.HUD.getPanel()) {
        const nx = Math.round(hp.x + dragCandidate.offX);
        const ny = Math.round(hp.y + dragCandidate.offY);
        const v = HZ.Furniture.validate(state, dragCandidate.itemId, nx, ny, { ignoreUid: dragCandidate.uid });
        movePreview = { itemId: dragCandidate.itemId, x: nx, y: ny, valid: v.ok };
      } else {
        movePreview = null;
      }
      return;
    }
    const c = dragCandidate || drag;
    if (!c) return;
    if (e.pointerId !== undefined && c.pointerId !== undefined && e.pointerId !== c.pointerId) return;
    const p = hp;

    if (dragCandidate && !dragCandidate.active) {
      const dx = p.x - dragCandidate.sx;
      const dy = p.y - dragCandidate.sy;
      if (Math.sqrt(dx * dx + dy * dy) > 6) {
        if (viewMode === 'room') {
          if (wheelRide) finishWheelImmediate();
          boxPopup = false;
          selectedUid = null;
        }
        activateDrag(p);
      }
      return;
    }
    if (drag) updateDrag(p);
  }

  function onPointerUp(e) {
    if (e.button !== 0) return;
    if (moveBarMode) return;
    const c = dragCandidate || drag;
    if (!c) return;
    if (e.pointerId !== undefined && c.pointerId !== undefined && e.pointerId !== c.pointerId) return;
    const p = toVirtual(e.clientX, e.clientY);

    if (dragCandidate && !dragCandidate.active) {
      const cand = dragCandidate;
      dragCandidate = null;
      if (cand.source === 'shop') {
        tapShopItem(cand.itemId);
      } else if (cand.source === 'placed') {
        const placed = placedByUid(cand.uid);
        if (!placed) return;
        if (HZ.Furniture.isSwing(cand.itemId)) {
          if (swing && swing.uid === cand.uid && swing.phase === 'ride') requestDismount(null);
          else startSwing(placed);
        } else {
          selectedUid = selectedUid === cand.uid ? null : cand.uid;
          boxPopup = false;
        }
      }
      return;
    }
    if (drag) finishDrag(p);
  }
  function cancelDrag() {
    drag = null;
    dragCandidate = null;
    moveBarMode = false;
    movePreview = null;
    clearShopReopen();
  }

  // 生活感：木屑拨动轨迹与偶发嗅闻
  function updateRoomLife(dt, now) {
    for (let i = trails.length - 1; i >= 0; i--) {
      trails[i].age += dt;
      if (trails[i].age >= trails[i].life) trails.splice(i, 1);
    }
    if (viewMode !== 'room' || transition) return;
    trailEmitT += dt;
    if (trailEmitT >= 0.16) {
      trailEmitT = 0;
      state.mice.forEach(function (m) {
        const v = views[m.id];
        if (!v || v.away || v.inBox || v.wheelInside || v.state !== 'walk') return;
        if (!canWalkFull(v.x, v.y)) return;
        trails.push({ x: Math.round(v.x - v.facing * 10), y: Math.round(v.y - 1), age: 0, life: 1.2, d1: (trails.length % 3) - 1 });
      });
      if (trails.length > 28) trails.splice(0, trails.length - 28);
    }

    idleSniff.t += dt;
    if (idleSniff.t >= idleSniff.next) {
      idleSniff.t = 0;
      idleSniff.next = 14 + Math.random() * 10;
      const candidates = state.mice.map(function (m) { return views[m.id]; }).filter(function (v) {
        return v && !v.away && !v.inBox && !v.wheelInside && !v.boxHiding && v.state === 'idle' && !v.navQueue &&
          v.actT <= 0 && v !== (swing && swing.actor) && !(wheelRide && wheelRide.actor === v);
      });
      if (candidates.length) {
        const pick = candidates[Math.floor(Math.random() * candidates.length)];
        HZ.Mouse.act(pick, Math.random() < 0.5 ? 'drink' : 'pet', 1100);
      }
    }
  }

  function renderBoxInteriorFrame(c2d, now) {
    c2d.clearRect(0, 0, VW, VH);
    const occ = HZ.Interior ? boxOccupantsForDraw(now) : [];
    const decorOpen = !!(HZ.Interior && HZ.Interior.isDecorOpen && HZ.Interior.isDecorOpen());
    const hoverSlot = (hoverPos && HZ.Interior && !decorOpen && !HZ.HUD.getPanel()) ? HZ.Interior.hitSlot(hoverPos.x, hoverPos.y) : null;
    if (HZ.Interior) {
      // 让刚被抚摸的鼠播一会儿开心帧
      occ.forEach(function (o) {
        const rt = boxOccRt[o.mouse.id];
        if (rt && rt.petUntil && Date.now() < rt.petUntil) {
          o.view.animT = ((rt.petUntil - Date.now()) * 0.02) % 2;
          o.view.state = 'pet';
        } else if (o.view.state === 'pet') {
          o.view.state = 'idle';
        }
      });
      HZ.Interior.draw(c2d, state, now, occ, state.activeMouseId, hoverSlot);
    } else {
      c2d.fillStyle = '#a87c50';
      c2d.fillRect(0, 0, VW, VH);
    }
    HZ.Effects.draw(c2d);
    if (HZ.HUD && HZ.HUD.draw) {
      const bottomHint = decorOpen
        ? '布置小窝：点选右侧款式立即生效 ｜ Esc 或点面板外收起'
        : '返回鼠屋（Esc）：鼠留箱内 ｜ 钻出纸箱：鼠离开小窝';
      HZ.HUD.draw(c2d, state, HZ.HUD.layout(VW, VH), now, speedMul, null, mouse, {
        hideBottom: true, hideExpTag: true, hideToday: false, bottomHint: bottomHint
      });
    }
    drawTransition(c2d);
  }

  // ---------------- 主循环 ----------------
  function frame(ts) {
    const dt = Math.min(0.05, (ts - lastFrame) / 1000 || 0);
    lastFrame = ts;

    // 切后台不跑逻辑：时间偏移与衰减都冻结，回前台由主循环首帧按离线口径补
    if (document.hidden) {
      requestAnimationFrame(frame);
      return;
    }

    timeOffset += dt * 1000 * (speedMul - 1);
    const now = clock();

    // 切后台折算：用一次性标记在主循环首帧补，避免 rAF 与 visibilitychange 的先后顺序导致重复计时。
    // 只把「隐藏这段」按离线规则折（lastTickAt 拨到隐藏开始那一刻）。
    let offlineTick = false;
    if (hiddenAt) {
      const hiddenMs = Math.max(0, Date.now() - hiddenAt);
      hiddenAt = 0;
      if (hiddenMs > 0) {
        state.lastTickAt = Math.min(state.lastTickAt || now, now - hiddenMs);
        offlineTick = true;
      }
    }
    // 兜底：漏掉 hidden 事件（例如后台标签页直接加载）时，用异常大的帧间隔判断
    if (!offlineTick && now - (state.lastTickAt || now) > 60000) offlineTick = true;

    HZ.State.tick(state, now, offlineTick);

    // 打工超时（20 秒）自动结算：只触发一次，与点「装袋」共用同一结算出口
    const workDone = HZ.State.updateWorkRound(state, now);
    if (workDone) {
      save();
      HZ.Effects.toast('打工结算 · +' + workDone.total + ' 瓜子');
    }

    lastDtForInterior = dt;
    lastWallDt = dt;
    updateTransition(dt);
    // 秋千状态机：座面位置/摆角在本帧先算好，再由 Mouse.update 跳过非 walk/idle 状态
    updateSwing(dt);
    // 跑轮与主房间纸箱过渡在主房间视图运行（内部视图镜头切走，但主房间设施不因此瞬移）
    updateWheel(dt);
    updateBoxTransit(dt);
    advanceInteriorOccupants(dt);

    // 每只鼠各跑各的状态机（away 的鼠在 Mouse.update 内直接返回；轮内/钻箱过渡由各自状态机接管）
    Object.keys(views).forEach(function (id) {
      const v = views[id];
      if (v.inBox && viewMode === 'room') { v.animT = (v.animT || 0) + dt; return; }
      if (viewMode === 'box' && v.inBox) return; // 箱内鼠由 advanceInteriorOccupants 驱动
      HZ.Mouse.update(v, dt, now);
      if (hasNav() && HZ.RoomNav.update && !(wheelRide && wheelRide.actor === v) && v.state === 'walk') {
        HZ.RoomNav.update(state, v, dt);
      }
    });
    updateRoomLife(dt, now);
    HZ.Effects.update(dt);

    if (viewMode === 'box') {
      renderBoxInteriorFrame(bctx, now);
    } else {
      bctx.clearRect(0, 0, VW, VH);
      HZ.Scene.drawBg(bctx);
      const swingFx = swing ? { uid: swing.uid, angle: swing.angle } : null;
      // A5：按 state.mice 顺序传入所有鼠视图（含 active）；drawWorld 过滤 away/去重并按 footY 统一排序
      const mouseViews = state.mice.map(function (m) { return views[m.id] || null; });
      const wheelRiders = [];
      if (wheelRide && wheelRide.actor && wheelRide.actor.wheelInside && !wheelRide.actor.away) {
        wheelRiders.push(wheelRide.actor);
      }
      const worldFx = {
        wheelAngle: wheelAngle,
        wheelRiders: wheelRiders,
        boxTransit: boxTransit,
        trails: trails
      };
      HZ.Scene.drawWorld(bctx, state, now, mouse,
        drag && drag.source === 'placed' ? drag.uid : null, swingFx, mouseViews, worldFx);
      drawActiveMarker(bctx);
      HZ.Effects.draw(bctx);
      HZ.Scene.drawFence(bctx);
      HZ.Scene.drawLight(bctx);
      drawMouseNames(bctx);
      drawRoomOverlays(bctx);
      if (drag) HZ.Furniture.drawGhost(bctx, drag.itemId, drag.x, drag.y, drag.valid);
      else if (movePreview && moveBarMode) {
        HZ.Furniture.drawGhost(bctx, movePreview.itemId, movePreview.x, movePreview.y, movePreview.valid);
      }

      HZ.HUD.draw(bctx, state, HZ.HUD.layout(VW, VH), now, speedMul, TUT.active ? TUT : null, mouse);

      if (drag && drag.source === 'placed') drawRetrieveZone(bctx);
      drawTransition(bctx);
    }

    HZ.Effects.drawToast(bctx, VW);

    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#1b1108';
    ctx.fillRect(0, 0, canvas.width / view.dpr, canvas.height / view.dpr);
    ctx.drawImage(
      buffer, 0, 0, VW, VH,
      view.ox, view.oy, VW * view.scale, VH * view.scale
    );

    if (Date.now() - lastSave > 15000) save();

    requestAnimationFrame(frame);
  }

  // ---------------- 启动 ----------------
  function start() {
    resize();
    HZ.Scene.init();
    state = HZ.State.loadOrCreate();
    // 旧档夹地面的秋千可能压到固定物件：启动时就地重排，幂等且只动非法 f_206
    if (relocateInvalidPlaced(state)) save();
    ensureRoomBox(state);
    views = {};
    syncViews(state);
    // 新档首进：先引导；老玩家每日首次进入：自动弹「今日」面板
    if (!HZ.State.tutorialDone(state)) startTutorial();
    else if (state.progress.lastCheckinDate !== HZ.State.dayKey(clock())) HZ.HUD.setPanel('today');
    notifyGlumOnce();
    // 后台标签页直接加载时不会再收到一次 hidden 事件，这里补记起点，回前台首帧按离线折算
    if (document.hidden) hiddenAt = Date.now();

    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', function () {
      setTimeout(resize, 200);
    });
    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', cancelDrag);
    window.addEventListener('blur', cancelDrag);
    // 用捕获阶段监听 Esc：部分桌面助手/宿主容器会在冒泡阶段吃掉 Escape，捕获阶段能稳定收到且不阻止后续冒泡
    window.addEventListener('keydown', function (e) {
      if (!e) return;
      // F2：调试工具条显隐开关（默认隐藏，仅调试用；不阻止其他页面快捷键）
      if (e.key === 'F2') {
        if (HZ.HUD.toggleDevBar) HZ.HUD.toggleDevBar();
        if (e.preventDefault) e.preventDefault();
        return;
      }
      if (e.key !== 'Escape') return;
      if (viewMode === 'box' || (transition && transition.toMode === 'box')) {
        if (HZ.HUD.getPanel()) { HZ.HUD.setPanel(null); return; }
        if (HZ.Interior && HZ.Interior.isDecorOpen && HZ.Interior.isDecorOpen()) {
          HZ.Interior.setDecorOpen(false);
          return;
        }
        switchView('room');
        return;
      }
      if (HZ.HUD.getPanel()) { handleIntent({ kind: 'closePanel' }); return; }
      if (moveBarMode || drag || dragCandidate) { cancelDrag(); return; }
      if (boxPopup || selectedUid) { boxPopup = false; selectedUid = null; }
    }, true);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) return; // 回前台由主循环首帧一次性折算（见 frame 里的 hiddenAt）
      // 记下墙钟时间；主循环在后台冻结，回前台首帧只折算这一段
      hiddenAt = Date.now();
      cancelDrag(); // 切后台收不到 pointerup，清掉拖拽与待重开定时器
      HZ.State.clearWorkRound(); // 半途切后台不算完成：不扣工时、不发奖
      save();
    });

    if (HZ.DEV) {
      HZ.__roomDebug = function () {
        return {
          viewMode: viewMode,
          transition: transition ? { t: transition.t, switched: transition.switched, toMode: transition.toMode } : null,
          panel: HZ.HUD.getPanel ? HZ.HUD.getPanel() : null,
          devBarVisible: HZ.HUD.isDevBarVisible ? HZ.HUD.isDevBarVisible() : false,
          decorOpen: !!(HZ.Interior && HZ.Interior.isDecorOpen && HZ.Interior.isDecorOpen()),
          activeId: state.activeMouseId,
          speedMul: speedMul,
          boxPopup: boxPopup,
          selectedUid: selectedUid,
          moveBarMode: moveBarMode,
          movePreview: movePreview ? { x: movePreview.x, y: movePreview.y, valid: movePreview.valid } : null,
          miceInBox: inBoxList(state).slice(),
          boxInterior: state.room && state.room.boxInterior ? JSON.parse(JSON.stringify(state.room.boxInterior)) : null,
          wheel: wheelRide ? {
            phase: wheelRide.phase, speed: wheelSpeed, angle: wheelAngle,
            ownerId: wheelRide.ownerId, runT: wheelRide.runT || 0, rewarded: !!wheelRide.rewarded
          } : { phase: null, speed: wheelSpeed, angle: wheelAngle },
          boxTransit: boxTransit ? {
            dir: boxTransit.dir, phase: boxTransit.phase, k: boxTransit.k,
            alpha: boxTransit.alpha, scale: boxTransit.scale, inPlane: !!boxTransit.inPlane, anim: boxTransit.anim, mouseId: boxTransit.mouseId, drawX: boxTransit.drawX, drawY: boxTransit.drawY
          } : null,
          placed: (state.room && state.room.placed || []).map(function (p) { return { uid: p.uid, itemId: p.itemId, x: p.x, y: p.y }; }),
          fixed: (HZ.Scene.objects ? HZ.Scene.objects() : []).map(function (o) {
            return { id: o.id, x: o.x, y: o.y, w: o.w, h: o.h, cx: o.cx, baseY: o.baseY,
              standX: o.standX, standY: o.standY, doorX: o.doorX, doorTop: o.doorTop, doorBottom: o.doorBottom,
              wheelCX: o.wheelCX, wheelCY: o.wheelCY, wheelFootY: o.wheelFootY, partX: o.partX, partY: o.partY };
          }),
          views: Object.keys(views).map(function (id) {
            const v = views[id];
            return {
              id: id, x: v.x, y: v.y, drawX: v.drawX, drawY: v.drawY, drawScale: v.drawScale,
              boxX: v.boxX, boxY: v.boxY, boxMoving: !!v.boxMoving, facing: v.facing, state: v.state,
              inBox: !!v.inBox, away: !!v.away, wheelInside: !!v.wheelInside, boxHiding: !!v.boxHiding,
              navQueueLen: v.navQueue ? v.navQueue.length : 0, animT: v.animT || 0, fur: v.fur
            };
          })
        };
      };
    }
    lastFrame = performance.now();
    requestAnimationFrame(frame);
  }

  function loadFonts(cb) {
    if (!document.fonts || !document.fonts.load) { cb(); return; }
    Promise.all([
      document.fonts.load('16px "ZCOOL KuaiLe"'),
      document.fonts.load('400 12px "Alibaba PuHuiTi"'),
      document.fonts.load('700 12px "Alibaba PuHuiTi"')
    ]).then(function () { cb(); }, function () { cb(); });
  }

  function boot() {
    loadFonts(function () { HZ.Assets.load(start); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
