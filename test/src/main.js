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
  let swing = null;         // 秋千骑乘运行时状态（A2，不落档）
  let reopenTimer = null;   // 落定后延迟重开商店的定时器（让 +5 特效播完）
  let hiddenAt = 0;         // 切后台的墙钟时间，回前台按离线规则折算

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

  // ---------------- 多鼠视图（test-v007） ----------------
  // 每只鼠一个 Mouse 视图；mouse 变量始终指向 active。视图位置不落档，读档后按序错开。
  function syncViews(s, opts) {
    opts = opts || {};
    const door = opts.doorIds || {};
    const seen = {};
    s.mice.forEach(function (m, i) {
      seen[m.id] = true;
      let v = views[m.id];
      if (!v) {
        v = HZ.Mouse.create(HZ.Scene.BANDS.groundLine, m.fur);
        if (door[m.id]) {
          // 领养后从门口走进来
          v.x = 40;
          v.y = 270;
          HZ.Mouse.walkTo(v, 360, 268);
        } else {
          // 新档/读档：两只错开站位，避免叠在一起
          v.x = 300 + i * 100;
          v.y = HZ.Scene.BANDS.groundLine;
          v.targetX = v.x;
          v.targetY = v.y;
        }
        views[m.id] = v;
      }
      v.fur = (m.fur === 'cream') ? 'cream' : 'default';
      v.away = HZ.State.mouseAway(s, m.id);
    });
    Object.keys(views).forEach(function (id) {
      if (!seen[id]) delete views[id];
    });
    const firstId = s.mice.length ? s.mice[0].id : null;
    mouse = views[s.activeMouseId] || (firstId ? views[firstId] : null) || null;
  }

  // 本体优先：先用可见轮廓矩形选（含边界），叠在一起取 y 更大（更靠前）的；
  // 若没有可见本体包含点，再用外扩命中框兜底，按 y 更大、再按 |x-v.x| 更近。away 的鼠不参与。
  function hitMouseAt(x, y) {
    let body = null;
    let padded = null;
    state.mice.forEach(function (m) {
      const v = views[m.id];
      if (!v || v.away) return;
      const r = HZ.Mouse.visualRect(v);
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
        // 同 y 时保留先遍历到的（默认 m_1），避免边界点被后遍历的鼠抢走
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

  // 名牌：色点 + 名字，Canvas 基本图形；active 用亮色描边。蔫鼠名字后追加「· 蔫」。
  function drawNameTag(ctx, m, v, active) {
    const cfg = HZ.CONFIG.mice || {};
    const color = (cfg.furColors && cfg.furColors[m.fur]) || '#cbc9d2';
    const label = HZ.State.isGlum(state, m) ? (m.name + ' · 蔫') : m.name;
    const img = HZ.Assets.get('mouse');
    const ih = img ? (img.naturalHeight || img.height || 1) : 1;
    const iw = img ? (img.naturalWidth || img.width || 1) : 1;
    const depth = Math.max(0, Math.min(1, (v.y - 188) / (320 - 188)));
    const h = 54 * (0.92 + depth * 0.14);
    const tagY = Math.max(4, Math.round(v.y - h - 11));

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

  // active 脚下高亮圈（A5 标记层）：在 drawWorld 之后、Effects/Fence/Light 之前绘制；
  // 属于地面标记，允许被前景栅栏压住。
  function drawActiveMarker(ctx) {
    const av = views[state.activeMouseId];
    if (!av || av.away) return;
    ctx.save();
    // 深色垫底 + 亮黄细线，木屑上也能看清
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

  // 所有在家鼠名牌（A5 标记层）：在 Fence/Light 之后、拖拽幽灵件/HUD 之前绘制，
  // 确保名牌不被前景栅栏/光照遮挡。位置/颜色/蔫标记沿用 drawNameTag。
  function drawMouseNames(ctx) {
    state.mice.forEach(function (m) {
      const v = views[m.id];
      if (!v || v.away) return;
      drawNameTag(ctx, m, v, m.id === state.activeMouseId);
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

  function doCare(id) {
    // 骑秋千时点照料按钮/抚摸：先结束秋千，避免摆荡状态与动作计时互相覆盖
    if (swing) endSwing(true);
    if (mouse.away) {
      HZ.Effects.toast(anyMouseHome() ? '它出门了，点另一只鼠切换' : '鼠鼠都出门了');
      return false;
    }
    const res = HZ.State.doAction(state, id, clock());
    if (!res.ok) {
      HZ.Effects.toast(res.reason === 'cd'
        ? '还要等 ' + formatSec(res.remainSec)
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

  // ---------------- 场景物件交互 ----------------
  const OBJECT_CARE = {
    wheel: 'play',
    bowl: 'feed',
    bottle: 'drink',
    balls: 'play',
    hideout: 'pet'
  };

  function touchObject(o) {
    if (swing) endSwing(true);
    if (mouse.away) {
      HZ.Effects.toast(anyMouseHome() ? '它出门了，点另一只鼠切换' : '鼠鼠都出门了');
      return;
    }
    if (mouse.state === 'walk') return;

    // 记下发起时的 active：走过去的途中若玩家切换了鼠，回调不再作用到新 active
    const ownerId = state.activeMouseId;
    const actor = mouse;
    const stillOwner = function () {
      return state.activeMouseId === ownerId && mouse === actor;
    };

    const careId = OBJECT_CARE[o.id];
    if (o.id === 'hideout') {
      HZ.Mouse.walkTo(actor, o.standX, o.standY, function () {
        if (!stillOwner()) return;
        HZ.Effects.toast('鼠鼠钻进纸箱窝里了');
        HZ.Mouse.act(actor, 'pet', 900);
        state.stats.happy = Math.min(100, state.stats.happy + 5);
        HZ.State.relieveLonely(state, HZ.CONFIG.companionship.hideoutRelief);
        save();
      });
      return;
    }

    HZ.Mouse.walkTo(actor, o.standX, o.standY, function () {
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
    // 只隐藏被派出的那只，不自动切 active
    const v = views[res.mouseId];
    if (v) v.away = true;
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
      // 归宅最小表演：从左侧门口走入房间，走行动画复用 Mouse.walkTo
      // 出门前若正在吃/玩，actT 会在 away 期冻结；先用公开 API 清掉动作与 running 标记，
      // 否则 mouse.js 的 actT 分支会压过 walk，鼠鼠会停在门口（不改 mouse.js 内部）
      HZ.Mouse.act(v, 'idle', 0);
      v.away = false;
      v.x = 40;
      v.y = 270;
      v.facing = 1;
      HZ.Mouse.walkTo(v, 330, 268);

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
    for (let i = 0; i < L.dev.length; i++) {
      if (pointInRect(p, L.dev[i])) return true;
    }
    return HZ.HUD.getPanel() === 'reset';
  }

  // DEV 按钮的真实意图：命中时优先于面板分发（否则会被弹窗当成"点外面关面板"）
  function devIntentAt(p) {
    if (!HZ.DEV) return null;
    const L = HZ.HUD.layout(VW, VH);
    if (pointInRect(p, L.speed)) return { kind: 'speedToggle' };
    for (let i = 0; i < L.dev.length; i++) {
      const d = L.dev[i];
      if (pointInRect(p, d)) {
        return d.kind === 'panel' ? { kind: 'panel', name: d.name } : { kind: d.kind };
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
      if (HZ.HUD.getPanel() === null) {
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
    if (!HZ.Mouse.canWalk(seat.x, seat.y) || !HZ.Mouse.canWalk(spot.x, spot.y)) {
      HZ.Effects.toast('这边够不到秋千');
      return;
    }
    const ownerId = state.activeMouseId;
    const actor = mouse;
    // 清掉正在播的动作与旧 onArrive：actT 会压住走路，残留回调会让秋千卡在 approach
    HZ.Mouse.act(actor, 'idle', 0);
    swing = {
      uid: placed.uid, itemId: placed.itemId, actor: actor, ownerId: ownerId,
      phase: 'approach', t: 0, rideT: 0, angle: 0,
      fromX: 0, fromY: 0, toX: 0, toY: 0, fromAngle: 0, pendingWalk: null
    };
    HZ.Mouse.walkTo(actor, spot.x, spot.y, function () {
      if (!swing || swing.phase !== 'approach') return;
      if (state.activeMouseId !== ownerId || mouse !== actor) return;
      beginMount();
    });
  }

  function requestDismount(walkTarget) {
    if (!swing || swing.phase !== 'ride') return;
    const placed = placedByUid(swing.uid);
    const spot = placed ? HZ.Furniture.swingApproach(placed) : null;
    const actor = swing.actor;
    if (!spot || !HZ.Mouse.canWalk(spot.x, spot.y)) {
      swing = null;
      HZ.Mouse.act(actor, 'idle', 0);
      if (walkTarget) HZ.Mouse.walkTo(actor, walkTarget.x, walkTarget.y);
      return;
    }
    swing.phase = 'dismount';
    swing.t = 0;
    swing.fromX = actor.x;
    swing.fromY = actor.y;
    swing.fromAngle = swing.angle;
    swing.toX = spot.x;
    swing.toY = spot.y;
    swing.pendingWalk = (walkTarget && HZ.Mouse.canWalk(walkTarget.x, walkTarget.y))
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
    HZ.Mouse.act(actor, 'idle', 0);
    if (!immediate || s.phase === 'approach') return;
    const placed = placedByUid(s.uid);
    let spot = placed ? HZ.Furniture.swingApproach(placed) : null;
    // 防御：家具在骑乘期间被外部清掉时没有座前点，至少落回当前 x 下方的可行走地面
    if ((!spot || !HZ.Mouse.canWalk(spot.x, spot.y))) {
      const fallbackY = Math.min(320, actor.y + 18);
      if (HZ.Mouse.canWalk(actor.x, fallbackY)) spot = { x: actor.x, y: fallbackY };
    }
    if (spot && HZ.Mouse.canWalk(spot.x, spot.y)) {
      actor.x = spot.x;
      actor.y = spot.y;
      actor.targetX = spot.x;
      actor.targetY = spot.y;
    }
  }

  function updateSwing(dt) {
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
        if (target) HZ.Mouse.walkTo(actor, target.x, target.y);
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

  // ---------------- 意图分发 ----------------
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
        // 打开任意面板前结束秋千，避免面板动作与摆荡状态互相覆盖
        if (swing) endSwing(true);
        HZ.HUD.setPanel(intent.name);
        break;
      case 'closePanel':
        // 中途关面板：本轮作废，不扣工时、不发奖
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
        if (swing) endSwing(true);
        state = HZ.State.loadOrCreate();
        // 旧档夹到地面的秋千可能与固定物件重叠：读档后先就地重排（后续 save() 落盘）
        relocateLegacySwings(state);
        // 读档/重置后把 lastTickAt 对齐到游戏时钟，避免 DEV 加速积累的偏移被下一帧当成离线间隔
        state.lastTickAt = clock();
        // 按存档里的 mice 重建/复用视图，删掉上一局多余的第二只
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
        if (swing) endSwing(true);
        HZ.Save.clear();
        HZ.State.clearWorkRound();
        state = HZ.State.create();
        state.lastTickAt = clock();
        // 整局重来：丢掉所有旧视图，避免第二只的鬼影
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

  function onPointerDown(e) {
    // 只认主键：右键/中键/笔侧键不触发购买、拖拽或场景交互（触屏主键恒为 0）
    if (e.button !== 0) return;
    // 同一指针再次按下说明上一个 pointerup 丢了（触屏切后台常见），先清陈旧拖拽/候选
    if (drag && e.pointerId === drag.pointerId) cancelDrag();
    // 候选也有同样问题：卡片按下后 up 丢失，残留下次 up 会误买
    if (dragCandidate && e.pointerId === dragCandidate.pointerId) cancelDrag();
    // 若换成新指针按下而旧拖拽仍未收尾，旧 up 同样已经丢失：清掉让新触摸接管
    const stale = drag || dragCandidate;
    if (stale && stale.pointerId !== undefined && e.pointerId !== undefined &&
        stale.pointerId !== e.pointerId) {
      cancelDrag();
    }
    // 用户开始了新的点击，取消待重开商店，避免面板突然弹出
    if (reopenTimer) clearShopReopen();
    if (drag || dragCandidate) return;
    const p = toVirtual(e.clientX, e.clientY);

    // 新手引导：最先检查遮罩层。只有「跳过」「继续」和当前高亮目标放行，
    // 其余坐标直接吞掉；DEV 调试按钮例外（需求：引导不能挡调试）。
    // 重置确认弹窗是模态：打开时引导遮罩不拦截（否则继续按钮容差会抢走「确定重置」中心）。
    const now = clock();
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
      // DEV 优先于"第 1 步点鼠鼠"与普通拦截：重置确认弹窗可能与鼠标挖空区重叠
      const devPass = !!devIntent || devEscapesGuide(p);
      if (!devPass) {
        if (guideHit.kind === 'tutorialBlock') {
          // 引导期间仍允许关闭探险面板 / 切页签，避免第 5 步提前开面板被困死
          if (HZ.HUD.getPanel() === 'expedition') {
            const r = HZ.HUD.hit(p.x, p.y, state, now, VW, VH);
            if (r && r.kind === 'closePanel') { HZ.HUD.setPanel(null); return; }
            if (r && r.kind === 'expTab') { HZ.HUD.setExpTab(r.tab); return; }
          }
          return;
        }
        // 第 1 步目标是鼠鼠本体：直接走抚摸，避免它恰好站在其它物件上面时命中被抢
        if (guideHit.kind === 'tutorialPass' && TUT.step === 1) {
          doCare('pet');
          return;
        }
      }
    }

    if (devIntent) {
      // DEV 按钮条带（y78..92）与探险/今日面板的页签（y85..105）重叠：页签优先，避免 DEV 构建下切页签被抢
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
        if (r.kind === 'closePanel') { HZ.HUD.setPanel(null); return; }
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

    // 0a) 秋千局部优先：只有「f_206 专用热区 + active 鼠身命中框」重叠时才接管。
    //     骑乘中点鼠身 = 下座；下座后站在座前点再点座板 = 重新上座。
    //     其余重叠情况不拦截，保持点鼠=抚摸、家具按下=拖动。
    if (mouse && !mouse.away) {
      const swingHit = HZ.Furniture.hitPlaced(state, p.x, p.y);
      if (swingHit && HZ.Furniture.isSwing(swingHit.itemId) && HZ.Mouse.hitTest(mouse, p.x, p.y)) {
        if (swing && swing.phase === 'ride') {
          requestDismount(null);
          return;
        }
        if (!swing) {
          const spot = HZ.Furniture.swingApproach(swingHit);
          // 刚下座时鼠正踩在座前点，座板被自己的命中框盖住；±1px 容许落点取整误差
          if (Math.abs(mouse.x - spot.x) <= 1 && Math.abs(mouse.y - spot.y) <= 1) {
            startSwing(swingHit);
            return;
          }
        }
      }
    }

    // 0) 先判鼠鼠（多鼠：叠在一起取更靠前的那只）。点非 active 鼠=切换并抚摸，
    //    点 active 鼠=抚摸；鼠的命中优先于固定物件/空地。
    const mouseHit = hitMouseAt(p.x, p.y);
    if (mouseHit) {
      if (mouseHit.mouse.id !== state.activeMouseId) {
        // 切 active 前结束秋千，避免旧骑乘引用继续驱动新 active
        if (swing) endSwing(true);
        HZ.State.selectMouse(state, mouseHit.mouse.id);
        mouse = views[mouseHit.mouse.id];
        save();
      }
      doCare('pet');
      return;
    }

    // 1) 已摆放家具：按下即准备拖动（点一下不动就什么也不做）
    const placed = HZ.Furniture.hitPlaced(state, p.x, p.y);
    if (placed) {
      beginMoveCandidate(placed, p, e.pointerId);
      return;
    }

    // 2) 可交互物件
    const obj = HZ.Scene.hitObject(p.x, p.y);
    if (obj && !mouse.away) {
      touchObject(obj);
      return;
    }

    // 3) 点空地：骑秋千时先下座，落定后再走过去；其余情况直接走
    if (!mouse.away && swing) {
      if (HZ.Mouse.canWalk(p.x, p.y)) requestDismount({ x: p.x, y: p.y });
      return;
    }
    if (!mouse.away && mouse.state !== 'walk' && HZ.Mouse.canWalk(p.x, p.y)) {
      HZ.Mouse.walkTo(mouse, p.x, p.y);
    }
  }

  function onPointerMove(e) {
    const c = dragCandidate || drag;
    if (!c) return;
    if (e.pointerId !== undefined && c.pointerId !== undefined && e.pointerId !== c.pointerId) return;
    const p = toVirtual(e.clientX, e.clientY);

    if (dragCandidate && !dragCandidate.active) {
      const dx = p.x - dragCandidate.sx;
      const dy = p.y - dragCandidate.sy;
      if (Math.sqrt(dx * dx + dy * dy) > 6) activateDrag(p);
      return;
    }
    if (drag) updateDrag(p);
  }

  function onPointerUp(e) {
    // 只认主键抬起（触屏主键恒为 0；笔侧键、右键都不得触发购买/落定）
    if (e.button !== 0) return;
    const c = dragCandidate || drag;
    if (!c) return;
    if (e.pointerId !== undefined && c.pointerId !== undefined && e.pointerId !== c.pointerId) return;
    const p = toVirtual(e.clientX, e.clientY);

    if (dragCandidate && !dragCandidate.active) {
      const cand = dragCandidate;
      dragCandidate = null;
      if (cand.source === 'shop') {
        tapShopItem(cand.itemId);
      } else if (cand.source === 'placed' && HZ.Furniture.isSwing(cand.itemId)) {
        // 按下后没移动 = 点击秋千：进入上秋千/下秋千
        const placed = placedByUid(cand.uid);
        if (placed) startSwing(placed);
      }
      return;
    }
    if (drag) finishDrag(p);
  }

  function cancelDrag() {
    drag = null;
    dragCandidate = null;
    clearShopReopen();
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

    // 秋千状态机：座面位置/摆角在本帧先算好，再由 Mouse.update 跳过非 walk/idle 状态
    updateSwing(dt);

    // 每只鼠各跑各的状态机（away 的鼠在 Mouse.update 内直接返回）
    Object.keys(views).forEach(function (id) {
      HZ.Mouse.update(views[id], dt, now);
    });
    HZ.Effects.update(dt);

    bctx.clearRect(0, 0, VW, VH);
    HZ.Scene.drawBg(bctx);
    const swingFx = swing ? { uid: swing.uid, angle: swing.angle } : null;
    // A5：按 state.mice 顺序传入所有鼠视图（含 active）；drawWorld 过滤 away/去重并按 footY 统一排序
    const mouseViews = state.mice.map(function (m) { return views[m.id] || null; });
    HZ.Scene.drawWorld(bctx, state, now, mouse,
      drag && drag.source === 'placed' ? drag.uid : null, swingFx, mouseViews);
    // 绘制顺序：背景 → drawWorld(固定物件+地面家具+全部在家鼠) → active 高亮圈 →
    // Effects → Fence → Light → 所有在家名牌 → 拖拽幽灵件 → HUD/收回区/Toast
    drawActiveMarker(bctx);
    HZ.Effects.draw(bctx);
    HZ.Scene.drawFence(bctx);
    HZ.Scene.drawLight(bctx);
    drawMouseNames(bctx);

    // 拖拽幽灵件画在世界之上、HUD 之下
    if (drag) HZ.Furniture.drawGhost(bctx, drag.itemId, drag.x, drag.y, drag.valid);

    HZ.HUD.draw(bctx, state, HZ.HUD.layout(VW, VH), now, speedMul, TUT.active ? TUT : null, mouse);

    // 拖已摆件时底部浮现「收回」投放区（盖在按钮栏之上）
    if (drag && drag.source === 'placed') drawRetrieveZone(bctx);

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
    if (relocateLegacySwings(state)) save();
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
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) return; // 回前台由主循环首帧一次性折算（见 frame 里的 hiddenAt）
      // 记下墙钟时间；主循环在后台冻结，回前台首帧只折算这一段
      hiddenAt = Date.now();
      cancelDrag(); // 切后台收不到 pointerup，清掉拖拽与待重开定时器
      HZ.State.clearWorkRound(); // 半途切后台不算完成：不扣工时、不发奖
      save();
    });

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
