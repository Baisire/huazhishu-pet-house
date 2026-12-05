// 纯逻辑：数值衰减、照料动作、升级、探险结算
// 不碰 DOM、不碰画布，方便后面整体迁移到正式工程。
window.HZ = window.HZ || {};

HZ.State = (function () {
  const C = HZ.CONFIG;

  function dayKey(now) {
    const d = new Date(now);
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function clamp(v, max) {
    return Math.max(0, Math.min(max, v));
  }

  // ---------------- 陪伴与留守（test-v008） ----------------

  function companionshipCfg() {
    return C.companionship || {
      lonelyPerHourOffline: 10, glumThreshold: 60, glumScorePenalty: 10, maxLonely: 100
    };
  }

  function maxLonely() {
    const v = companionshipCfg().maxLonely;
    return (typeof v === 'number' && isFinite(v) && v > 0) ? v : 100;
  }

  // 脏值/缺失一律按 0 读，避免 NaN 扩散到存档与状态分
  function lonelyOf(m) {
    if (!m) return 0;
    const v = Number(m.lonely);
    return isFinite(v) ? clamp(v, maxLonely()) : 0;
  }

  // ---------------- 多鼠（v6）：mice[] 是唯一真源 ----------------

  // 轻量兜底：数组存在且非空就直接用，避免每帧读取都重建对象
  function ensureMice(state) {
    if (!Array.isArray(state.mice) || !state.mice.length) {
      state.mice = HZ.Save.normalizeMice(state.mice);
    }
    return state.mice;
  }

  function mouseById(state, id) {
    const mice = (state && Array.isArray(state.mice)) ? state.mice : [];
    return mice.find(function (m) { return m && m.id === id; }) || null;
  }

  function activeMouse(state) {
    const mice = ensureMice(state);
    return mouseById(state, state.activeMouseId) || mice[0] || null;
  }

  function maxLevel(state) {
    const mice = ensureMice(state);
    let max = 0;
    mice.forEach(function (m) {
      const lv = Number(m && m.level);
      if (isFinite(lv) && lv > max) max = lv;
    });
    return max;
  }

  // 顶层 stats/level/exp/cooldowns 只做 active 鼠的非枚举别名：
  // 不参与 JSON.stringify（不形成第二份真源），HUD/scene 旧读写无需改写。
  function defineActiveAliases(state) {
    ['stats', 'level', 'exp', 'cooldowns'].forEach(function (key) {
      Object.defineProperty(state, key, {
        enumerable: false,
        configurable: true,
        get: function () {
          const m = activeMouse(state);
          return m ? m[key] : undefined;
        },
        set: function (v) {
          const m = activeMouse(state);
          if (m) m[key] = v;
        }
      });
    });
  }

  function selectMouse(state, id) {
    const m = mouseById(state, id);
    if (!m) return null;
    state.activeMouseId = m.id;
    return m;
  }

  function mouseAway(state, id) {
    const exp = state && state.expedition;
    const slots = (exp && Array.isArray(exp.slots)) ? exp.slots : [];
    return slots.some(function (s) { return !!s && s.mouseId === id; });
  }

  // 蔫：孤单值达到阈值；默认看当前鼠
  function isGlum(state, mouse) {
    const m = mouse || activeMouse(state);
    if (!m) return false;
    return lonelyOf(m) >= companionshipCfg().glumThreshold;
  }

  // 缓解孤单：返回实际降低的数值（已夹紧，不会低于 0）
  function relieveLonely(state, amount, mouse) {
    const m = mouse || activeMouse(state);
    const n = Number(amount);
    if (!m || !isFinite(n) || n <= 0) return 0;
    const before = lonelyOf(m);
    const after = clamp(before - n, maxLonely());
    m.lonely = after;
    return before - after;
  }

  // 派遣对象：active 在家就用 active；否则第一只在家的鼠；都出门返回 null
  function dispatchMouse(state) {
    const active = activeMouse(state);
    if (active && !mouseAway(state, active.id)) return active;
    const mice = ensureMice(state);
    for (let i = 0; i < mice.length; i++) {
      if (!mouseAway(state, mice[i].id)) return mice[i];
    }
    return null;
  }

  function nextMouseId(mice) {
    const used = {};
    mice.forEach(function (m) { used[m.id] = true; });
    let n = mice.length + 1;
    while (used['m_' + n]) n += 1;
    return 'm_' + n;
  }

  function adoptCfg() {
    return (C.economy && C.economy.adoptMouse) ||
      { price: 300, unlockLevel: 3, startLevel: 2, maxMice: (C.mice && C.mice.max) || 2 };
  }

  // 领养第二只：所有校验先做完，失败不产生任何副作用（不扣瓜子、不日切）
  function adoptMouse(state, now) {
    const cfg = adoptCfg();
    const mice = ensureMice(state);
    if (!tutorialDone(state)) return { ok: false, reason: '教程完成后才能领养' };
    if (mice.length >= (cfg.maxMice || 2)) {
      return { ok: false, reason: '已经有 ' + mice.length + ' 只鼠鼠了' };
    }
    if (maxLevel(state) < cfg.unlockLevel) {
      return { ok: false, reason: '需要 Lv' + cfg.unlockLevel };
    }
    if (state.seeds < cfg.price) return { ok: false, reason: '瓜子不够' };

    const idx = mice.length;
    const names = (C.mice && C.mice.names) || [];
    const furs = (C.mice && C.mice.furs) || [];
    const m = HZ.Save.emptyMouse(
      nextMouseId(mice),
      names[idx] || ('鼠鼠' + (idx + 1)),
      furs[idx] || 'default'
    );
    m.level = Math.max(1, Math.min(C.level.maxLevel, cfg.startLevel || 2));

    state.seeds -= cfg.price;
    mice.push(m);
    return { ok: true, mouse: m, price: cfg.price };
  }

  function create() {
    const now = Date.now();
    const progress = HZ.Save.emptyProgress();
    progress.tasks.day = dayKey(now);
    const first = HZ.Save.emptyMouse('m_1');
    const state = {
      v: HZ.Save.VERSION,
      createdAt: now,
      lastTickAt: now,
      mice: [first],
      activeMouseId: first.id,
      seeds: 0,
      materials: 0,
      photos: { owned: [], dupSeeds: 0 },
      daily: { key: dayKey(now), counts: {} },
      expedition: { slots: [null, null] },
      lastResult: null,
      ad: { key: dayKey(now), count: 0 },
      room: HZ.Save.emptyRoom(),
      progress: progress,
      work: HZ.Save.emptyWork(now)
    };
    defineActiveAliases(state);
    return state;
  }

  // 房间数据归一：脏档/手改档的非法元素在这一层剔除，保证后续绘制安全
  function ensureRoom(state) {
    state.room = HZ.Save.normalizeRoom(state.room);
    return state.room;
  }

  function furnitureDef(itemId) {
    return C.economy.furniture.find(function (f) { return f.id === itemId; }) || null;
  }

  function roomCap() {
    return C.economy.roomCap || 12;
  }

  function inventoryCount(state, itemId) {
    const room = ensureRoom(state);
    return room.inventory.filter(function (id) { return id === itemId; }).length;
  }

  function placedCount(state) {
    return ensureRoom(state).placed.length;
  }

  // 购买：扣瓜子入库存；瓜子不足返回失败，不做任何修改
  function buy(state, itemId) {
    const def = furnitureDef(itemId);
    if (!def) return { ok: false, reason: '未知家具' };
    if (state.seeds < def.price) return { ok: false, reason: '瓜子不够' };

    state.seeds -= def.price;
    ensureRoom(state).inventory.push(itemId);
    return { ok: true, def: def, cost: def.price };
  }

  function nextUid(room) {
    let max = 0;
    room.placed.forEach(function (p) {
      const m = /^p_(\d+)$/.exec(p.uid || '');
      if (m) max = Math.max(max, parseInt(m[1], 10));
    });
    return 'p_' + (max + 1);
  }

  // 从库存落定一件。首次摆放该款家具（placedEver 判定）开心 +5，
  // 收回重摆不再给。摆放上限不含 5 个固定物件。
  // now 用于日常任务跨天判定（不传则不做日切，避免与 DEV 加速时钟打架）。
  function placeFromInventory(state, itemId, x, y, now) {
    const def = furnitureDef(itemId);
    if (!def) return { ok: false, reason: '未知家具' };
    if (now != null) rollDay(state, now);
    const room = ensureRoom(state);
    const idx = room.inventory.indexOf(itemId);
    if (idx < 0) return { ok: false, reason: '库存里没有这件家具' };
    if (room.placed.length >= roomCap()) return { ok: false, reason: '房间放不下了' };

    room.inventory.splice(idx, 1);
    const first = room.placedEver.indexOf(itemId) < 0;
    const item = {
      uid: nextUid(room),
      itemId: itemId,
      x: Math.round(x),
      y: Math.round(y)
    };
    room.placed.push(item);

    let delta = 0;
    if (first) {
      room.placedEver.push(itemId);
      const happyDef = C.stats.find(function (s) { return s.id === 'happy'; });
      const before = state.stats.happy;
      state.stats.happy = clamp(before + (C.economy.placeHappy || 5), happyDef.max);
      delta = state.stats.happy - before;
    }
    // v005 日常任务：摆放/更换家具（含「拖出即买」）计 1 次
    bumpTask(state, 'place', 1);
    return { ok: true, item: item, first: first, delta: delta };
  }

  function movePlaced(state, uid, x, y) {
    const room = ensureRoom(state);
    const item = room.placed.find(function (p) { return p.uid === uid; });
    if (!item) return { ok: false, reason: '这件家具不在了' };
    item.x = Math.round(x);
    item.y = Math.round(y);
    return { ok: true, item: item };
  }

  // 收回：从房间移除并回到库存，placedEver 保留
  function retrievePlaced(state, uid) {
    const room = ensureRoom(state);
    const idx = room.placed.findIndex(function (p) { return p.uid === uid; });
    if (idx < 0) return { ok: false, reason: '这件家具不在了' };
    const item = room.placed.splice(idx, 1)[0];
    room.inventory.push(item.itemId);
    return { ok: true, item: item, def: furnitureDef(item.itemId) };
  }

  // 自然日切换：动作次数 / 广告次数 / 日常任务一起重置（v005）
  function rollDay(state, now) {
    const k = dayKey(now);
    if (state.daily.key !== k) {
      state.daily.key = k;
      state.daily.counts = {};
    }
    if (state.ad.key !== k) {
      state.ad.key = k;
      state.ad.count = 0;
    }
    const p = ensureProgress(state);
    if (p.tasks.day !== k) {
      p.tasks.day = k;
      p.tasks.counts = {};
      p.tasks.claimed = [];
      p.tasks.bonusClaimed = false;
    }
  }

  // ---------------- 留存三件套（v005）：引导 / 日常任务 / 签到 ----------------

  // 轻量兜底：不整对象重建，避免每帧绘制时产生垃圾
  function ensureProgress(state) {
    let p = state.progress;
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      p = HZ.Save.emptyProgress();
      state.progress = p;
    }
    if (typeof p.tutorialDone !== 'boolean') p.tutorialDone = false;

    const day = Number(p.checkinDay);
    p.checkinDay = (isFinite(day) && day >= 1 && day <= 7) ? Math.floor(day) : 1;
    if (typeof p.lastCheckinDate !== 'string') p.lastCheckinDate = '';
    if (typeof p.makeupDate !== 'string') p.makeupDate = '';

    if (!p.tasks || typeof p.tasks !== 'object' || Array.isArray(p.tasks)) {
      p.tasks = { day: '', counts: {}, claimed: [], bonusClaimed: false };
    }
    const t = p.tasks;
    if (typeof t.day !== 'string') t.day = '';
    if (!t.counts || typeof t.counts !== 'object' || Array.isArray(t.counts)) t.counts = {};
    if (!Array.isArray(t.claimed)) t.claimed = [];
    if (typeof t.bonusClaimed !== 'boolean') t.bonusClaimed = false;
    return p;
  }

  function tutorialDone(state) {
    return ensureProgress(state).tutorialDone === true;
  }

  function setTutorialDone(state) {
    ensureProgress(state).tutorialDone = true;
  }

  function bumpTask(state, metric, n) {
    const p = ensureProgress(state);
    const cur = Number(p.tasks.counts[metric]) || 0;
    p.tasks.counts[metric] = Math.max(0, cur + (n == null ? 1 : n));
  }

  function taskDef(id) {
    const list = (C.dailyTasks && C.dailyTasks.list) || [];
    return list.find(function (t) { return t.id === id; }) || null;
  }

  function taskCount(state, id) {
    const def = taskDef(id);
    if (!def) return 0;
    return Math.max(0, Number(ensureProgress(state).tasks.counts[def.metric]) || 0);
  }

  function taskClaimed(state, id) {
    return ensureProgress(state).tasks.claimed.indexOf(id) >= 0;
  }

  function taskComplete(state, id) {
    const def = taskDef(id);
    if (!def) return false;
    return taskCount(state, id) >= def.goal;
  }

  // 逐条领取：完成且未领过才发奖，领取即改状态（存档由 main 统一写）
  function claimTask(state, id, now) {
    rollDay(state, now || Date.now());
    const def = taskDef(id);
    if (!def) return { ok: false, reason: '未知任务' };
    if (taskClaimed(state, id)) return { ok: false, reason: '这条已经领过了' };
    if (!taskComplete(state, id)) return { ok: false, reason: '还没完成' };

    ensureProgress(state).tasks.claimed.push(id);
    state.seeds += def.seeds;
    return { ok: true, def: def, seeds: def.seeds };
  }

  function allTasksClaimed(state) {
    const list = (C.dailyTasks && C.dailyTasks.list) || [];
    return list.length > 0 && list.every(function (t) { return taskClaimed(state, t.id); });
  }

  function taskBonusClaimed(state) {
    return ensureProgress(state).tasks.bonusClaimed === true;
  }

  // 全勤奖：5 条都领完后才能领，额外 100 瓜子 + 20 EXP
  function claimTaskBonus(state, now) {
    rollDay(state, now || Date.now());
    const bonus = (C.dailyTasks && C.dailyTasks.bonus) || { seeds: 100, exp: 20 };
    if (taskBonusClaimed(state)) return { ok: false, reason: '全勤奖已经领过了' };
    if (!allTasksClaimed(state)) return { ok: false, reason: '先把 5 条任务领完' };

    ensureProgress(state).tasks.bonusClaimed = true;
    state.seeds += bonus.seeds || 0;
    const leveled = addExp(state, bonus.exp || 0);
    return { ok: true, seeds: bonus.seeds || 0, exp: bonus.exp || 0, leveled: leveled };
  }

  // ---- 签到 ----
  // checkinDay 语义：存档里是"下一次要领取的天数"（1–7）。
  // checkinState 额外按 claimCheckin 的断签规则换算出"今天点签到实际会领到的天数"，
  // 避免界面显示第 5 天、实领却是断签后的第 1 天。
  function checkinState(state, now) {
    const p = ensureProgress(state);
    const tk = dayKey(now);
    const signedToday = p.lastCheckinDate === tk;
    const yesterday = dayKey(now - 86400000);
    // 补签只修「昨天漏签」：最后一次签到必须正好是前天
    const beforeYesterday = dayKey(now - 2 * 86400000);
    const canMakeup = !signedToday && !!p.lastCheckinDate &&
      p.lastCheckinDate === beforeYesterday && p.makeupDate !== tk;
    const broken = !signedToday && !!p.lastCheckinDate && p.lastCheckinDate !== yesterday;
    const claimDay = signedToday ? p.checkinDay : (broken ? 1 : p.checkinDay);
    return {
      signedToday: signedToday,
      nextDay: claimDay,
      reward: ((C.checkin && C.checkin.days) || [])[claimDay - 1] || 0,
      canMakeup: canMakeup,
      broken: broken
    };
  }

  // 断签（昨天没签且前天也不是最后一次签到）回第 1 天；连签则顺延，第 7 天后循环回 1
  function claimCheckin(state, now) {
    rollDay(state, now);
    const p = ensureProgress(state);
    const tk = dayKey(now);
    if (p.lastCheckinDate === tk) return { ok: false, reason: '今天已经签过了' };

    const yesterday = dayKey(now - 86400000);
    if (p.lastCheckinDate && p.lastCheckinDate !== yesterday) p.checkinDay = 1;

    const day = p.checkinDay;
    const seeds = ((C.checkin && C.checkin.days) || [])[day - 1] || 0;
    state.seeds += seeds;
    p.lastCheckinDate = tk;
    p.checkinDay = day % 7 + 1;
    return { ok: true, day: day, seeds: seeds };
  }

  // 广告补签：仅修昨天那一天的断签，把连续签到接上（不补发漏签那天的奖励）
  function makeupCheckin(state, now) {
    rollDay(state, now);
    const p = ensureProgress(state);
    if (!checkinState(state, now).canMakeup) return { ok: false, reason: '今天不能补签' };

    p.makeupDate = dayKey(now);
    p.lastCheckinDate = dayKey(now - 86400000);
    p.checkinDay = p.checkinDay % 7 + 1;
    return { ok: true, day: p.checkinDay };
  }


  // 按时间差结算衰减。offline=true 时按 0.8 系数、最多 10 小时。
  // 多鼠：每只鼠各自吃一份衰减（离线折算对每只都生效）
  function tick(state, now, offline) {
    // 跨自然日自动日切：动作次数 / 广告次数 / 日常任务一起重置
    rollDay(state, now);
    // 玩家工时按真实时间恢复，不套用鼠鼠数值的离线系数
    workRegen(state, now);
    const elapsed = Math.max(0, now - (state.lastTickAt || now));
    let hours = elapsed / 3600000;
    if (offline) {
      hours = Math.min(hours, C.offline.capHours) * C.offline.factor;
    }
    state.lastTickAt = now;
    if (!isFinite(hours) || hours <= 0) return;

    // v7 陪伴：只统计「离线 + 恰好一只在家」的情况。
    // 两只都在家（有同伴）或全部出门都不累积；在线 tick 也不累积。
    if (offline) {
      const home = ensureMice(state).filter(function (m) {
        return !mouseAway(state, m.id);
      });
      if (home.length === 1) {
        const rate = Number(companionshipCfg().lonelyPerHourOffline);
        const gain = hours * (isFinite(rate) ? rate : 0);
        const m = home[0];
        m.lonely = Math.min(maxLonely(), lonelyOf(m) + gain);
      }
    }

    ensureMice(state).forEach(function (m) {
      // 其余三项中低于 30 的数量，决定这只鼠心情的额外衰减
      const deficit = C.stats.filter(function (s) {
        return s.id !== 'happy' && m.stats[s.id] < 30;
      }).length;

      C.stats.forEach(function (def) {
        let decay = def.decayPerHour * hours;
        if (def.id === 'happy') decay += Math.min(4.5, deficit * 1.5) * hours;
        m.stats[def.id] = clamp(m.stats[def.id] - decay, def.max);
      });
    });
  }

  // 状态分：四项加权平均，0–100；默认当前鼠。蔫鼠再扣固定分（下限 0）
  function statusScore(state, mouse) {
    const m = mouse || activeMouse(state);
    if (!m) return 0;
    let sum = 0;
    C.stats.forEach(function (def) {
      sum += (m.stats[def.id] / def.max) * def.weight * 100;
    });
    if (isGlum(state, m)) {
      const penalty = Number(companionshipCfg().glumScorePenalty);
      sum -= isFinite(penalty) ? penalty : 0;
    }
    return Math.max(0, sum);
  }

  // 任一数值低于 10 进入"蔫"状态；默认当前鼠
  function isTired(state, mouse) {
    const m = mouse || activeMouse(state);
    if (!m) return false;
    return C.stats.some(function (def) { return m.stats[def.id] < 10; });
  }

  function expNeeded(level) {
    return C.level.expBase + C.level.expStep * (level - 1);
  }

  function addExp(state, n, mouse) {
    const m = mouse || activeMouse(state);
    if (!m) return 0;
    m.exp += n;
    let leveled = 0;
    while (m.level < C.level.maxLevel && m.exp >= expNeeded(m.level)) {
      m.exp -= expNeeded(m.level);
      m.level += 1;
      leveled += 1;
    }
    return leveled;
  }

  function title(state, mouse) {
    const m = mouse || activeMouse(state);
    const level = m ? m.level : 1;
    const idx = Math.min(level - 1, C.level.titles.length - 1);
    return C.level.titles[idx];
  }

  function actionReadyIn(state, actionId, now, mouse) {
    const m = mouse || activeMouse(state);
    const readyAt = (m && m.cooldowns[actionId]) || 0;
    return Math.max(0, readyAt - now);
  }

  function doAction(state, actionId, now, mouse) {
    const m = mouse || activeMouse(state);
    if (!m) return { ok: false, reason: '没有鼠鼠' };
    rollDay(state, now);
    const def = C.actions.find(function (a) { return a.id === actionId; });
    if (!def) return { ok: false, reason: '未知动作' };

    const wait = actionReadyIn(state, def.id, now, m);
    if (wait > 0) return { ok: false, reason: 'cd', remainSec: Math.ceil(wait / 1000) };

    // 每日次数是全局共享（沿用 v005 daily.counts），避免多鼠刷满日常
    const used = state.daily.counts[def.id] || 0;
    if (used >= def.dailyLimit) return { ok: false, reason: '今天的次数用完了' };

    const statDef = C.stats.find(function (s) { return s.id === def.stat; });
    m.stats[def.stat] = clamp(m.stats[def.stat] + def.value, statDef.max);
    m.cooldowns[def.id] = now + def.cooldownSec * 1000;
    state.daily.counts[def.id] = used + 1;

    // v005 日常任务：喂食 / 洗澡在动作成功时计数
    if (def.id === 'feed' || def.id === 'bath') bumpTask(state, def.id, 1);

    // v7 陪伴：成功照料缓解当前鼠孤单（失败在函数开头已返回）
    if (def.lonelyRelief) relieveLonely(state, def.lonelyRelief, m);

    const leveled = addExp(state, def.exp, m);
    return { ok: true, def: def, leveled: leveled };
  }

  // ---------------- 探险（v004 双槽） ----------------

  function tierDef(id) {
    return C.expedition.find(function (e) { return e.id === id; }) || null;
  }

  function slotDef(kind) {
    return (C.expeditionSlots || []).find(function (s) { return s.id === kind; }) || null;
  }

  // 槽位下标由 config 顺序决定（short=0 / long=1）
  function slotIndex(kind) {
    return (C.expeditionSlots || []).findIndex(function (s) { return s.id === kind; });
  }

  // 双槽结构兜底：旧档/脏档在 save 层已归一，这里再保证数组长度与类型
  function ensureExpedition(state) {
    const exp = state.expedition;
    if (!exp || typeof exp !== 'object' || !Array.isArray(exp.slots)) {
      state.expedition = HZ.Save.normalizeExpedition(exp, state.mice);
    }
    while (state.expedition.slots.length < (C.expeditionSlots || []).length) {
      state.expedition.slots.push(null);
    }
    return state.expedition;
  }

  function ensurePhotos(state) {
    const p = state.photos;
    if (!p || typeof p !== 'object' || Array.isArray(p) || !Array.isArray(p.owned)) {
      state.photos = HZ.Save.normalizePhotos(p);
    }
    return state.photos;
  }

  function photoDef(id) {
    const pool = (C.photos && C.photos.pool) || [];
    return pool.find(function (p) { return p.id === id; }) || null;
  }

  function photoCount(state) {
    return ensurePhotos(state).owned.length;
  }

  // mouseId 为空：任意在途即 true（旧调用/入口可见性）；传入时只看这只鼠
  function hasExpedition(state, mouseId) {
    const exp = ensureExpedition(state);
    if (mouseId != null) {
      return exp.slots.some(function (s) { return !!s && s.mouseId === mouseId; });
    }
    return exp.slots.some(function (s) { return !!s; });
  }

  function slotStatus(state, index, now) {
    const exp = ensureExpedition(state);
    const e = exp.slots[index];
    if (!e) return null;
    return {
      index: index,
      slot: e,
      remaining: Math.max(0, e.endsAt - now),
      done: now >= e.endsAt
    };
  }

  // 派遣：状态分不再拦截，快照分数留到结算判空手。
  // owner 默认为「active 在家则 active，否则第一只在家的鼠」；同一只鼠只能占一个槽。
  function startExpedition(state, slotKind, tierId, now, opts) {
    const ignoreLevel = !!(opts && opts.ignoreLevel);
    const sd = slotDef(slotKind);
    if (!sd) return { ok: false, reason: '未知槽位' };
    const def = tierDef(tierId);
    if (!def) return { ok: false, reason: '未知档位' };
    if (!Array.isArray(def.slots) || def.slots.indexOf(sd.id) < 0) {
      return { ok: false, reason: '这个档位不在' + sd.name };
    }

    const owner = (opts && opts.mouseId) ? mouseById(state, opts.mouseId) : dispatchMouse(state);
    if (!owner) return { ok: false, reason: '没有在家的鼠鼠' };

    // 等级校验用被派遣的这只鼠；新手引导第 3 步由 main 传 ignoreLevel
    if (!ignoreLevel && owner.level < sd.unlockLevel) {
      return { ok: false, reason: 'Lv' + sd.unlockLevel + ' 解锁' + sd.name };
    }
    if (!ignoreLevel && owner.level < def.unlockLevel) {
      return { ok: false, reason: 'Lv' + def.unlockLevel + ' 解锁' };
    }

    const exp = ensureExpedition(state);
    const index = slotIndex(sd.id);
    if (exp.slots[index]) return { ok: false, reason: '这个槽位还在探险' };
    if (exp.slots.some(function (s) { return !!s && s.mouseId === owner.id; })) {
      return { ok: false, reason: '这只鼠还在探险' };
    }

    const score = statusScore(state, owner);
    exp.slots[index] = {
      id: def.id,
      name: def.name,
      slot: sd.id,
      startAt: now,
      endsAt: now + def.durationSec * 1000,
      score: score,
      mouseId: owner.id,
      mouseName: owner.name,
      claimed: false
    };
    return {
      ok: true, def: def, slot: sd.id, index: index,
      mouseId: owner.id, mouseName: owner.name
    };
  }

  function tierMul(score) {
    const t = C.expeditionRules.scoreTiers.find(function (x) { return score >= x.min; });
    return t ? t.mul : 0.6;
  }

  // 结算：空手判定看派遣时快照（状态分 <20 且时长 >=2h）；
  // 20–39 由 tierMul 落到 0.8；照片按档位概率掉落，重复折瓜子。
  function settleExpedition(state, index, now) {
    const exp = ensureExpedition(state);
    const e = exp.slots[index];
    if (!e) return null;
    if (now != null && now < e.endsAt) return null;
    if (now != null) rollDay(state, now);

    const def = tierDef(e.id);
    if (!def) {
      exp.slots[index] = null;
      return null;
    }

    const rules = C.expeditionRules;
    const isLong = def.durationSec >= rules.longDurationSec;
    const empty = isLong && e.score < rules.minScoreForLong;

    // 结算只作用于槽位对应的鼠（旧 v5 槽位已在迁移/归一补上 m_1）
    const owner = mouseById(state, e.mouseId) || activeMouse(state);
    const ownerId = owner ? owner.id : '';
    const ownerName = owner ? owner.name : (e.mouseName || '');

    let seeds = 0;
    let material = false;
    let photoId = null;
    let dup = false;
    let dupSeeds = 0;

    if (empty) {
      if (owner) owner.stats.clean = clamp(owner.stats.clean - rules.emptyPenaltyClean, 100);
    } else {
      seeds = Math.round(def.seedBase * tierMul(e.score));
      material = Math.random() < def.materialRate;
      if (material) state.materials += 1;

      const rate = typeof def.photoRate === 'number' ? def.photoRate : 0;
      if (rate > 0 && Math.random() < rate) {
        const pool = (C.photos && C.photos.pool) || [];
        if (pool.length) {
          const pick = pool[Math.floor(Math.random() * pool.length)];
          photoId = pick.id;
          const photos = ensurePhotos(state);
          if (photos.owned.indexOf(pick.id) >= 0) {
            dup = true;
            dupSeeds = (C.photos && C.photos.dupSeeds) || 20;
            state.seeds += dupSeeds;
            photos.dupSeeds += 1;
          } else {
            photos.owned.push(pick.id);
          }
        }
      }
    }

    state.seeds += seeds;
    exp.slots[index] = null;

    // v005 日常任务：探险领取（含空手而归）计 1 次「完成探险」
    bumpTask(state, 'exp', 1);

    const photo = photoId ? photoDef(photoId) : null;
    state.lastResult = {
      name: def.name,
      slot: e.slot,
      seeds: seeds,
      material: material,
      empty: empty,
      doubled: false,
      photoId: photoId,
      photoName: photo ? photo.name : '',
      dup: dup,
      dupSeeds: dupSeeds,
      mouseId: ownerId,
      mouseName: ownerName
    };
    return state.lastResult;
  }

  function firstDoneIndex(state, now) {
    const exp = ensureExpedition(state);
    for (let i = 0; i < exp.slots.length; i++) {
      const s = exp.slots[i];
      if (s && now >= s.endsAt) return i;
    }
    return -1;
  }

  // 结算页看广告翻倍（模拟）：只翻瓜子基础收益，照片折算不加倍
  function doubleResult(state) {
    const r = state.lastResult;
    if (!r || r.doubled || r.empty || r.seeds <= 0) return null;
    state.seeds += r.seeds;
    r.seeds *= 2;
    r.doubled = true;
    return r;
  }

  function canWatchAd(state, now) {
    rollDay(state, now);
    return state.ad.count < C.ads.dailyCap;
  }

  function markAdWatched(state, now) {
    rollDay(state, now);
    state.ad.count += 1;
    // v005 日常任务：任意激励视频（翻倍/补签）都算「看 1 次广告」
    bumpTask(state, 'ad', 1);
  }

  // ---------------- 玩家打工（v006）：工时恢复 + 单轮装袋 ----------------
  // 工时是玩家自己的资源，存在 state.work；一轮小玩法只活在内存里（workRound），
  // 关面板/刷新即丢弃，不扣工时也不发奖。

  const WORK_GRADE_LABEL = { perfect: '完美', good: '合格', miss: '差一点' };
  const WORK_START_GRACE_MS = 200; // 开工后的判定保护窗口，防双击

  // 当前这一轮（模块级，不落盘）：null 表示没有进行中的轮次
  let workRound = null;

  function workCfg() {
    // config 缺失兜底，保证测试/旧页也能跑
    return C.work || {
      maxShifts: 3, regenMinutes: 60, bagsPerRound: 3, roundTimeLimitSec: 20,
      basePay: 8, perfectBonus: 4, goodBonus: 2,
      perfectHalf: 0.12, goodHalf: 0.26, pointerPeriodSec: 2.4, feedbackSec: 0.7
    };
  }

  // 轻量兜底：每帧绘制都会读，不整对象重建
  function ensureWork(state) {
    const cfg = workCfg();
    let w = state.work;
    if (!w || typeof w !== 'object' || Array.isArray(w)) {
      w = HZ.Save.emptyWork();
      state.work = w;
    }
    const n = Number(w.shifts);
    w.shifts = isFinite(n) ? Math.max(0, Math.min(cfg.maxShifts, Math.floor(n))) : cfg.maxShifts;
    const t = Number(w.updatedAt);
    if (!isFinite(t)) w.updatedAt = Math.floor(Date.now() / 1000);
    return w;
  }

  // 恢复算法：按整点累加；满工时 updatedAt 跟随当前时间，不囤恢复余量。
  // now 用游戏时钟（含 DEV 加速），与 tick 口径一致。
  function workRegen(state, now) {
    const cfg = workCfg();
    const w = ensureWork(state);
    const nowSec = Math.floor(now / 1000);

    if (w.shifts >= cfg.maxShifts) {
      w.shifts = cfg.maxShifts;
      w.updatedAt = nowSec;
      return w;
    }
    if (w.updatedAt > nowSec) w.updatedAt = nowSec; // 时钟回拨防御

    const step = Math.max(1, Math.floor(cfg.regenMinutes * 60));
    const gained = Math.floor((nowSec - w.updatedAt) / step);
    if (gained > 0) {
      w.shifts = Math.min(cfg.maxShifts, w.shifts + gained);
      w.updatedAt += gained * step;
    }
    if (w.shifts >= cfg.maxShifts) {
      w.shifts = cfg.maxShifts;
      w.updatedAt = nowSec;
    }
    return w;
  }

  // 面板/按钮用：当前工时与下一点工时的剩余秒数
  function getWorkState(state, now) {
    const cfg = workCfg();
    const w = workRegen(state, now);
    const nowSec = Math.floor(now / 1000);
    const nextInSec = w.shifts >= cfg.maxShifts
      ? 0
      : Math.max(0, Math.floor(cfg.regenMinutes * 60) - (nowSec - w.updatedAt));
    return {
      shifts: w.shifts,
      max: cfg.maxShifts,
      nextInSec: nextInSec,
      canWork: w.shifts > 0
    };
  }

  // 指针归一化位置 0..1（三角波）；中心 0.5
  function workPointerAt(now) {
    const cfg = workCfg();
    const period = Math.max(0.2, cfg.pointerPeriodSec || 2.4) * 1000;
    if (!workRound) return 0.5;
    const t = ((now - workRound.startAt) % period + period) % period;
    const phase = t / period;
    return phase < 0.5 ? phase * 2 : 2 - phase * 2;
  }

  function workGradeAt(pos) {
    const cfg = workCfg();
    const d = Math.abs(pos - 0.5);
    if (d <= cfg.perfectHalf) return 'perfect';
    if (d <= cfg.goodHalf) return 'good';
    return 'miss';
  }

  function workBonus(grade) {
    const cfg = workCfg();
    if (grade === 'perfect') return cfg.perfectBonus;
    if (grade === 'good') return cfg.goodBonus;
    return 0;
  }

  // 开工：只校验工时并初始化内存轮次，不扣工时（扣减在结算时）
  function startWorkRound(state, now) {
    if (workRound && workRound.phase === 'playing') return { ok: false, reason: '这一轮还没结束' };
    const info = getWorkState(state, now);
    if (!info.canWork) return { ok: false, reason: '工时用完了' };

    const cfg = workCfg();
    workRound = {
      startAt: now,
      deadlineAt: now + cfg.roundTimeLimitSec * 1000,
      bag: 0,
      grades: [],
      phase: 'playing',
      // 开工 200ms 内不接受判定：同一位置「开工→装袋」双击不会直接判掉第 1 袋
      feedbackUntil: now + WORK_START_GRACE_MS,
      last: null,
      result: null
    };
    return { ok: true };
  }

  // 判定当前袋子；第 3 袋判定完立即结算（返回 result，main 负责落盘）
  function judgeWorkBag(state, now) {
    if (!workRound || workRound.phase !== 'playing') return { ok: false, reason: '现在不能装袋' };

    // 点得比超时晚：按超时结算，这一下不再判定
    if (now >= workRound.deadlineAt) {
      return { ok: false, reason: '这一轮超时了', result: settleWorkRound(state, now, true) };
    }
    if (now < workRound.feedbackUntil) return { ok: false, reason: '等上一袋结算' };

    const cfg = workCfg();
    const grade = workGradeAt(workPointerAt(now));
    const bonus = workBonus(grade);
    workRound.grades.push(grade);
    workRound.bag += 1;
    workRound.last = { grade: grade, label: WORK_GRADE_LABEL[grade], bonus: bonus };
    workRound.feedbackUntil = now + (cfg.feedbackSec || 0.7) * 1000;

    let result = null;
    if (workRound.grades.length >= cfg.bagsPerRound) {
      result = settleWorkRound(state, now, false);
    }
    return { ok: true, grade: grade, label: WORK_GRADE_LABEL[grade], bonus: bonus, result: result };
  }

  // 结算：每轮只结算一次。未判定的袋子补「偏出」，底薪照给。
  function settleWorkRound(state, now, timeout) {
    if (!workRound || workRound.phase !== 'playing' || workRound.result) return null;

    const cfg = workCfg();
    const info = getWorkState(state, now);
    if (!info.canWork) {
      // 理论不可达（开工前已校验）；异常时结束本轮但不发奖，避免负工时
      workRound.phase = 'settled';
      workRound.timeout = !!timeout;
      return null;
    }

    while (workRound.grades.length < cfg.bagsPerRound) {
      workRound.grades.push('miss');
    }

    let bonus = 0;
    const rows = workRound.grades.map(function (g) {
      const b = workBonus(g);
      bonus += b;
      return { grade: g, label: WORK_GRADE_LABEL[g], bonus: b };
    });
    const total = cfg.basePay + bonus;

    state.seeds += total;
    const w = ensureWork(state);
    w.shifts = Math.max(0, w.shifts - 1);

    const result = {
      base: cfg.basePay,
      bonus: bonus,
      total: total,
      rows: rows,
      timeout: !!timeout,
      shiftsLeft: w.shifts
    };
    workRound.phase = 'settled';
    workRound.timeout = !!timeout;
    workRound.result = result;
    return result;
  }

  // 主循环每帧调用：超时未判定完的轮次自动结算（只触发一次）
  function updateWorkRound(state, now) {
    if (!workRound || workRound.phase !== 'playing') return null;
    if (now < workRound.deadlineAt) return null;
    return settleWorkRound(state, now, true);
  }

  // 面板渲染快照：轮次状态 + 指针位置 + 剩余时间 + 最近一次判定
  function workRoundInfo(now) {
    const cfg = workCfg();
    if (!workRound) {
      return {
        active: false, phase: 'idle', bag: 0, bags: cfg.bagsPerRound,
        pointer: 0.5, timeLeftSec: 0, feedback: null, result: null, canJudge: false
      };
    }
    const phase = workRound.phase;
    const timeLeftMs = Math.max(0, workRound.deadlineAt - now);
    return {
      active: true,
      phase: phase,
      bag: Math.min(workRound.bag, cfg.bagsPerRound),
      bags: cfg.bagsPerRound,
      pointer: workPointerAt(now),
      timeLeftSec: Math.ceil(timeLeftMs / 1000),
      feedback: (phase === 'playing' && workRound.last && now < workRound.feedbackUntil)
        ? workRound.last : null,
      result: workRound.result,
      canJudge: phase === 'playing' && now >= workRound.feedbackUntil &&
        now < workRound.deadlineAt && workRound.bag < cfg.bagsPerRound
    };
  }

  // 关面板/切后台/读档：丢弃本轮，不扣工时、不发奖
  function clearWorkRound() {
    workRound = null;
  }

  function loadOrCreate() {
    // 读档/坏档早退都不能继承上一局的内存轮次
    workRound = null;
    const data = HZ.Save.read();
    if (!data) return create();

    const base = create();
    const state = Object.assign(base, data);

    // v6：mice[] 是唯一真源，先归一数组与 active，再挂 active 别名
    state.mice = HZ.Save.normalizeMice(data.mice);
    state.activeMouseId = HZ.Save.normalizeActiveMouseId(data.activeMouseId, state.mice);
    defineActiveAliases(state);

    state.daily = data.daily || base.daily;
    state.ad = data.ad || base.ad;
    state.room = data.room || base.room;
    ensureRoom(state);

    // v3 结构兜底（save.read 已迁移，这里防手改档）
    state.expedition = HZ.Save.normalizeExpedition(state.expedition, state.mice);
    state.photos = HZ.Save.normalizePhotos(state.photos);
    // v4 结构兜底：progress 缺失/脏字段收窄
    state.progress = HZ.Save.normalizeProgress(data.progress);
    ensureProgress(state);
    // v5 结构兜底：工时收窄到 0–3，updatedAt 非法补当前时间
    state.work = HZ.Save.normalizeWork(data.work);
    workRound = null;

    // 离线结算：0.8 系数、最多 10 小时（工时按真实时间恢复，不受系数影响）
    tick(state, Date.now(), true);
    rollDay(state, Date.now());
    // 立即落一次盘：lastTickAt 已被 tick 推进，防止连续读档/切后台用同一旧锚点重复累积
    HZ.Save.write(state);
    return state;
  }

  return {
    create: create,
    loadOrCreate: loadOrCreate,
    activeMouse: activeMouse,
    mouseById: mouseById,
    selectMouse: selectMouse,
    adoptMouse: adoptMouse,
    mouseAway: mouseAway,
    dispatchMouse: dispatchMouse,
    maxLevel: maxLevel,
    isGlum: isGlum,
    relieveLonely: relieveLonely,
    tick: tick,
    statusScore: statusScore,
    isTired: isTired,
    expNeeded: expNeeded,
    addExp: addExp,
    title: title,
    actionReadyIn: actionReadyIn,
    doAction: doAction,
    startExpedition: startExpedition,
    slotStatus: slotStatus,
    firstDoneIndex: firstDoneIndex,
    hasExpedition: hasExpedition,
    settleExpedition: settleExpedition,
    doubleResult: doubleResult,
    tierMul: tierMul,
    slotDef: slotDef,
    slotIndex: slotIndex,
    tierDef: tierDef,
    photoDef: photoDef,
    photoCount: photoCount,
    canWatchAd: canWatchAd,
    markAdWatched: markAdWatched,
    ensureRoom: ensureRoom,
    furnitureDef: furnitureDef,
    roomCap: roomCap,
    inventoryCount: inventoryCount,
    placedCount: placedCount,
    buy: buy,
    placeFromInventory: placeFromInventory,
    movePlaced: movePlaced,
    retrievePlaced: retrievePlaced,
    dayKey: dayKey,
    rollDay: rollDay,
    ensureProgress: ensureProgress,
    tutorialDone: tutorialDone,
    setTutorialDone: setTutorialDone,
    bumpTask: bumpTask,
    taskCount: taskCount,
    taskClaimed: taskClaimed,
    taskComplete: taskComplete,
    claimTask: claimTask,
    allTasksClaimed: allTasksClaimed,
    taskBonusClaimed: taskBonusClaimed,
    claimTaskBonus: claimTaskBonus,
    checkinState: checkinState,
    claimCheckin: claimCheckin,
    makeupCheckin: makeupCheckin,
    getWorkState: getWorkState,
    startWorkRound: startWorkRound,
    judgeWorkBag: judgeWorkBag,
    settleWorkRound: settleWorkRound,
    updateWorkRound: updateWorkRound,
    workRoundInfo: workRoundInfo,
    clearWorkRound: clearWorkRound
  };
})();
