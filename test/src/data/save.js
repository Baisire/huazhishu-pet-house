// 存档：版本号 + 主槽 + 备份槽
// v2 新增 room（家具摆放/库存）；v3 把探险单槽升级为双槽并新增照片图鉴；
// v4 新增 progress（引导/签到/日常任务）；v5 新增 work（玩家打工工时）；
// v6 把单鼠数值升级为 mice[]，顶层 stats/level/exp/cooldowns 仅作运行时别名；
// v7 每只鼠新增隐藏孤单值 lonely（0–100）。
// A8（沿用 v7 幂等归一，不强制升版本号）：room 增量补 miceInBox（在纸箱内的鼠）与 boxInterior（纸箱内部 5 槽位布置）。
// 迁移链保持幂等：任何一版脏档经过 migrate 都能得到合法结构。
window.HZ = window.HZ || {};

HZ.Save = (function () {
  const KEY = 'huazhishu.save';
  const BAK = 'huazhishu.save.bak';
  const VERSION = 7;
  const DATE_RE = /^\d{4}-\d{1,2}-\d{1,2}$/;
  const TASK_METRICS = ['feed', 'bath', 'exp', 'place', 'ad'];

  // ---------------- 多鼠（v6） ----------------

  function miceCfg() {
    return (HZ.CONFIG && HZ.CONFIG.mice) || {};
  }

  function mouseNameAt(i) {
    const names = miceCfg().names || [];
    return names[i] || ('鼠鼠' + (i + 1));
  }

  function mouseFurAt(i) {
    const furs = miceCfg().furs || [];
    return furs[i] || 'default';
  }

  function levelCap() {
    return (HZ.CONFIG && HZ.CONFIG.level && HZ.CONFIG.level.maxLevel) || 30;
  }

  function maxLonely() {
    const v = HZ.CONFIG && HZ.CONFIG.companionship && HZ.CONFIG.companionship.maxLonely;
    return (typeof v === 'number' && isFinite(v) && v > 0) ? v : 100;
  }

  // 一只干净鼠：四项取 config.initial，冷却全 0，等级 1
  function emptyMouse(id, name, fur) {
    const stats = {};
    ((HZ.CONFIG && HZ.CONFIG.stats) || []).forEach(function (s) {
      stats[s.id] = s.initial;
    });
    const cooldowns = {};
    ((HZ.CONFIG && HZ.CONFIG.actions) || []).forEach(function (a) {
      cooldowns[a.id] = 0;
    });
    return {
      id: id || 'm_1',
      name: name || mouseNameAt(0),
      fur: fur || mouseFurAt(0),
      stats: stats,
      level: 1,
      exp: 0,
      cooldowns: cooldowns,
      lonely: 0
    };
  }

  function normalizeMouse(raw, index) {
    const fallback = emptyMouse('m_' + (index + 1), mouseNameAt(index), mouseFurAt(index));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;

    const m = emptyMouse(
      typeof raw.id === 'string' && raw.id ? raw.id : fallback.id,
      typeof raw.name === 'string' && raw.name ? raw.name : fallback.name,
      typeof raw.fur === 'string' && raw.fur ? raw.fur : fallback.fur
    );

    const srcStats = (raw.stats && typeof raw.stats === 'object' && !Array.isArray(raw.stats))
      ? raw.stats : {};
    ((HZ.CONFIG && HZ.CONFIG.stats) || []).forEach(function (def) {
      const raw = srcStats[def.id];
      // null / 空串 / 非法值都不能被 Number() 转成 0，统一回落 initial
      const blank = raw === null || raw === undefined ||
        (typeof raw === 'string' && raw.trim() === '');
      const v = blank ? NaN : Number(raw);
      m.stats[def.id] = isFinite(v) ? Math.max(0, Math.min(def.max, v)) : def.initial;
    });

    const level = Number(raw.level);
    m.level = isFinite(level)
      ? Math.max(1, Math.min(levelCap(), Math.floor(level)))
      : 1;
    const exp = Number(raw.exp);
    m.exp = (isFinite(exp) && exp > 0) ? Math.floor(exp) : 0;

    const srcCd = (raw.cooldowns && typeof raw.cooldowns === 'object' && !Array.isArray(raw.cooldowns))
      ? raw.cooldowns : {};
    ((HZ.CONFIG && HZ.CONFIG.actions) || []).forEach(function (a) {
      const v = Number(srcCd[a.id]);
      m.cooldowns[a.id] = (isFinite(v) && v > 0) ? Math.floor(v) : 0;
    });

    // v7 隐藏孤单值：非法/缺失/空串 → 0，其余夹紧 0–maxLonely
    const rawLonely = raw.lonely;
    const blankLonely = rawLonely === null || rawLonely === undefined ||
      (typeof rawLonely === 'string' && rawLonely.trim() === '');
    const lonely = blankLonely ? NaN : Number(rawLonely);
    m.lonely = isFinite(lonely) ? Math.max(0, Math.min(maxLonely(), lonely)) : 0;
    return m;
  }

  // 脏档兜底：至少一只；id/name 去重（id 是视图映射的 key，必须唯一）
  function normalizeMice(raw) {
    const list = Array.isArray(raw) ? raw : [];
    if (!list.length) return [emptyMouse()];

    const out = [];
    const usedId = {};
    const usedName = {};
    list.forEach(function (item, i) {
      const m = normalizeMouse(item, i);
      let id = m.id;
      if (usedId[id]) {
        let n = i + 1;
        do { id = 'm_' + n; n += 1; } while (usedId[id]);
        m.id = id;
      }
      usedId[m.id] = true;

      let name = m.name;
      if (usedName[name]) {
        let n = i + 1;
        do { name = m.name + '·' + n; n += 1; } while (usedName[name]);
        m.name = name;
      }
      usedName[m.name] = true;
      out.push(m);
    });
    // 配置上限（默认 2）：脏档多出来的鼠直接裁掉，再由 normalizeActive/expedition 回落
    const max = Number(miceCfg().max);
    const cap = (isFinite(max) && max > 0) ? Math.floor(max) : 2;
    return out.length > cap ? out.slice(0, cap) : out;
  }

  function normalizeActiveMouseId(id, mice) {
    const list = Array.isArray(mice) ? mice : [];
    if (typeof id === 'string' && list.some(function (m) { return m.id === id; })) return id;
    return list.length ? list[0].id : '';
  }

  function boxSlotDefs() {
    return (HZ.CONFIG && HZ.CONFIG.boxInterior && HZ.CONFIG.boxInterior.slots) || [
      { id: 'cushion', options: ['a', 'b', 'c'] },
      { id: 'blanket', options: ['a', 'b', 'c'] },
      { id: 'dish', options: ['a', 'b', 'c'] },
      { id: 'toy', options: ['a', 'b', 'c'] },
      { id: 'charm', options: ['a', 'b', 'c'] }
    ];
  }

  function normalizeBoxInterior(raw) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.slots &&
      typeof raw.slots === 'object' && !Array.isArray(raw.slots)) ? raw.slots : {};
    const slots = {};
    boxSlotDefs().forEach(function (def) {
      const n = Number(src[def.id]);
      const count = (def.options && def.options.length) || 3;
      slots[def.id] = isFinite(n) ? ((Math.floor(n) % count + count) % count) : 0;
    });
    return { slots: slots };
  }

  function normalizeMiceInBox(raw, validIds) {
    const list = Array.isArray(raw) ? raw : [];
    const seen = {};
    const out = [];
    list.forEach(function (id) {
      if (typeof id !== 'string' || seen[id]) return;
      if (Array.isArray(validIds) && validIds.length && validIds.indexOf(id) < 0) return;
      seen[id] = true;
      out.push(id);
    });
    return out;
  }

  function emptyRoom() {
    return {
      placed: [],
      inventory: [],
      placedEver: [],
      miceInBox: [],
      boxInterior: normalizeBoxInterior(null)
    };
  }

  function emptyProgress() {
    return {
      tutorialDone: false,
      checkinDay: 1,
      lastCheckinDate: '',
      makeupDate: '',
      tasks: {
        day: '',
        counts: { feed: 0, bath: 0, exp: 0, place: 0, ad: 0 },
        claimed: [],
        bonusClaimed: false
      }
    };
  }

  // 玩家打工（v5）：shifts 工时点数，updatedAt 上次结算恢复的秒级时间戳
  function emptyWork(now) {
    const max = (HZ.CONFIG && HZ.CONFIG.work && HZ.CONFIG.work.maxShifts) || 3;
    return { shifts: max, updatedAt: Math.floor((now == null ? Date.now() : now) / 1000) };
  }

  function furnitureList() {
    return (HZ.CONFIG && HZ.CONFIG.economy && HZ.CONFIG.economy.furniture) || [];
  }

  function furnitureDefById(id) {
    if (typeof id !== 'string') return null;
    return furnitureList().find(function (f) { return f && f.id === id; }) || null;
  }

  function knownItemId(id) {
    return !!furnitureDefById(id);
  }

  // 家具边界默认值与 config 保持一致（config 缺失时也不至于崩溃）
  function furnitureBounds() {
    const b = HZ.CONFIG && HZ.CONFIG.economy && HZ.CONFIG.economy.furnitureBounds;
    return b || {
      x: { min: 8, max: 632 },
      wall: { yMin: 92, yMax: 130, topMin: 52 },
      ground: { yMin: 150, yMax: 308, topMin: 56 }
    };
  }

  function clampAxis(v, lo, hi) {
    if (lo > hi) return Math.round((lo + hi) / 2);
    return Math.round(Math.min(hi, Math.max(lo, v)));
  }

  // 把越界坐标夹紧到合法摆放区间（不改碰撞判定；只消除「看不见但占容量」）
  function clampPlacement(def, x, y) {
    if (!def) return { x: x, y: y };
    const b = furnitureBounds();
    const half = def.w / 2;
    const cx = clampAxis(x, b.x.min + half, b.x.max - half);
    const zone = def.wall ? b.wall : b.ground;
    const yLo = Math.max(zone.yMin, def.h + zone.topMin);
    const cy = clampAxis(y, yLo, zone.yMax);
    if (def.wall) {
      return { x: clampAxis(cx, 42 + half, 598 - half), y: cy };
    }
    // 与 RoomNav.canPlaceArea 完全一致的地面侧界公式（避免存档合法但摆放校验拒绝）
    const t = Math.max(0, Math.min(1, (cy - 138) / (328 - 138)));
    const leftB = 60 + (40 - 60) * t;
    const rightB = 580 + (600 - 580) * t;
    return { x: clampAxis(cx, leftB - 6 + half * 0.72, rightB + 6 - half * 0.72), y: cy };
  }

  // 脏档兜底：任何 JSON 内容都不能让绘制/命中抛异常。
  // placed 只保留 {合法 itemId, 有限 x/y}，uid 缺失或重复时重新编号；
  // 越界坐标夹紧到合法区间；inventory 只保留已知 itemId；
  // placedEver 去重且只保留已知 id。
  function normalizeRoom(room) {
    if (!room || typeof room !== 'object' || Array.isArray(room)) room = {};

    const rawPlaced = Array.isArray(room.placed) ? room.placed : [];
    const valid = [];
    rawPlaced.forEach(function (p) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) return;
      const def = furnitureDefById(p.itemId);
      if (!def) return;
      if (typeof p.x !== 'number' || !isFinite(p.x)) return;
      if (typeof p.y !== 'number' || !isFinite(p.y)) return;
      const pos = clampPlacement(def, p.x, p.y);
      valid.push({
        uid: typeof p.uid === 'string' ? p.uid : '',
        itemId: p.itemId,
        x: pos.x,
        y: pos.y
      });
    });

    const used = {};
    let maxUid = 0;
    valid.forEach(function (p) {
      const m = /^p_(\d+)$/.exec(p.uid);
      if (m) maxUid = Math.max(maxUid, parseInt(m[1], 10));
    });
    const placed = valid.map(function (p) {
      let uid = p.uid;
      if (!uid || used[uid]) {
        do { maxUid += 1; uid = 'p_' + maxUid; } while (used[uid]);
      }
      used[uid] = true;
      return { uid: uid, itemId: p.itemId, x: p.x, y: p.y };
    });

    const inventory = (Array.isArray(room.inventory) ? room.inventory : [])
      .filter(function (id) { return knownItemId(id); });

    const everSeen = {};
    const placedEver = (Array.isArray(room.placedEver) ? room.placedEver : [])
      .filter(function (id) {
        if (!knownItemId(id) || everSeen[id]) return false;
        everSeen[id] = true;
        return true;
      });

    return {
      placed: placed,
      inventory: inventory,
      placedEver: placedEver,
      miceInBox: normalizeMiceInBox(room.miceInBox, null),
      boxInterior: normalizeBoxInterior(room.boxInterior)
    };
  }

  // ---------------- 探险双槽（v3） ----------------

  function tierById(id) {
    const list = (HZ.CONFIG && HZ.CONFIG.expedition) || [];
    return list.find(function (e) { return e && e.id === id; }) || null;
  }

  function normalizeSlot(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const def = tierById(raw.id);
    if (!def) return null;
    // v2 用 startedAt，v3 起用 startAt；两个都认
    const startAt = Number(raw.startAt != null ? raw.startAt : raw.startedAt);
    const endsAt = Number(raw.endsAt);
    if (!isFinite(startAt) || !isFinite(endsAt) || endsAt <= startAt) return null;

    const tierSlots = Array.isArray(def.slots) && def.slots.length ? def.slots : ['short'];
    let slot = (raw.slot === 'short' || raw.slot === 'long') ? raw.slot : tierSlots[0];
    if (tierSlots.indexOf(slot) < 0) slot = tierSlots[0];

    const score = Number(raw.score);
    return {
      id: def.id,
      name: def.name,
      slot: slot,
      startAt: startAt,
      endsAt: endsAt,
      score: isFinite(score) ? Math.max(0, Math.min(100, score)) : 0,
      mouseId: typeof raw.mouseId === 'string' ? raw.mouseId : '',
      mouseName: typeof raw.mouseName === 'string' ? raw.mouseName : '',
      claimed: false
    };
  }

  // 接受 v3 { slots:[a,b] }、v2 单槽对象、v2 null、脏数组，统一返回 { slots:[a,b] }
  // 位置按槽位种类归位（short→0 / long→1），冲突时保留先到的那条
  // 传入 mice 时把无效/缺失的 mouseId 回落到第一只鼠（v5 旧档在途槽归 m_1）
  function normalizeExpedition(exp, mice) {
    let raw = null;
    if (Array.isArray(exp)) {
      raw = exp;
    } else if (exp && typeof exp === 'object') {
      if (Array.isArray(exp.slots)) raw = exp.slots;
      else if (typeof exp.id === 'string') raw = [exp]; // v2 旧单槽
    }

    const kinds = ((HZ.CONFIG && HZ.CONFIG.expeditionSlots) || []).map(function (s) { return s.id; });
    const slots = [null, null];
    (raw || []).forEach(function (item, i) {
      const s = normalizeSlot(item);
      if (!s) return;
      let idx = kinds.indexOf(s.slot);
      if (idx < 0) idx = i === 1 ? 1 : 0;
      if (idx >= slots.length) idx = slots.length - 1;
      if (!slots[idx]) slots[idx] = s;
    });

    const list = Array.isArray(mice) ? mice : [];
    if (list.length) {
      const byId = {};
      list.forEach(function (m) { byId[m.id] = m; });
      slots.forEach(function (s) {
        if (!s) return;
        if (!byId[s.mouseId]) s.mouseId = list[0].id;
        s.mouseName = (byId[s.mouseId] || list[0]).name;
      });
    }
    return { slots: slots };
  }

  function photoIds() {
    const pool = (HZ.CONFIG && HZ.CONFIG.photos && HZ.CONFIG.photos.pool) || [];
    return pool.map(function (p) { return p && p.id; }).filter(function (id) { return typeof id === 'string'; });
  }

  function normalizePhotos(photos) {
    const ids = photoIds();
    const src = (photos && typeof photos === 'object' && !Array.isArray(photos) && Array.isArray(photos.owned))
      ? photos.owned : [];
    const seen = {};
    const owned = [];
    src.forEach(function (id) {
      if (typeof id !== 'string' || seen[id] || ids.indexOf(id) < 0) return;
      seen[id] = true;
      owned.push(id);
    });
    let dupSeeds = 0;
    if (photos && typeof photos === 'object' && !Array.isArray(photos)) {
      const n = Number(photos.dupSeeds);
      if (isFinite(n) && n > 0) dupSeeds = Math.floor(n);
    }
    return { owned: owned, dupSeeds: dupSeeds };
  }

  // ---------------- progress（v4：引导 / 签到 / 日常任务） ----------------

  function taskIds() {
    const list = (HZ.CONFIG && HZ.CONFIG.dailyTasks && HZ.CONFIG.dailyTasks.list) || [];
    return list.map(function (t) { return t && t.id; }).filter(function (id) {
      return typeof id === 'string';
    });
  }

  function taskMetrics() {
    const list = (HZ.CONFIG && HZ.CONFIG.dailyTasks && HZ.CONFIG.dailyTasks.list) || [];
    const out = list.map(function (t) { return t && t.metric; }).filter(function (m) {
      return typeof m === 'string';
    });
    return out.length ? out : TASK_METRICS.slice();
  }

  function cleanDate(v) {
    return (typeof v === 'string' && DATE_RE.test(v)) ? v : '';
  }

  // 脏档兜底：progress 任何字段都收窄到合法范围，保证 HUD/核心逻辑不抛异常
  function normalizeProgress(progress) {
    const p = emptyProgress();
    if (!progress || typeof progress !== 'object' || Array.isArray(progress)) return p;

    p.tutorialDone = progress.tutorialDone === true;

    const day = Number(progress.checkinDay);
    if (isFinite(day) && day >= 1 && day <= 7) p.checkinDay = Math.floor(day);
    p.lastCheckinDate = cleanDate(progress.lastCheckinDate);
    p.makeupDate = cleanDate(progress.makeupDate);

    const src = progress.tasks;
    if (src && typeof src === 'object' && !Array.isArray(src)) {
      p.tasks.day = cleanDate(src.day);
      const srcCounts = (src.counts && typeof src.counts === 'object' && !Array.isArray(src.counts))
        ? src.counts : {};
      taskMetrics().forEach(function (metric) {
        const n = Number(srcCounts[metric]);
        if (isFinite(n) && n > 0) p.tasks.counts[metric] = Math.floor(n);
      });

      const ids = taskIds();
      const seen = {};
      (Array.isArray(src.claimed) ? src.claimed : []).forEach(function (id) {
        if (typeof id !== 'string' || seen[id] || ids.indexOf(id) < 0) return;
        seen[id] = true;
        p.tasks.claimed.push(id);
      });
      p.tasks.bonusClaimed = src.bonusClaimed === true;
    }
    return p;
  }

  // ---------------- work（v5：玩家打工工时） ----------------

  // 脏档兜底：shifts 收窄到 0–max 的整数；updatedAt 非数字时补当前时间
  function normalizeWork(work) {
    const max = (HZ.CONFIG && HZ.CONFIG.work && HZ.CONFIG.work.maxShifts) || 3;
    const now = Math.floor(Date.now() / 1000);
    if (!work || typeof work !== 'object' || Array.isArray(work)) {
      return { shifts: max, updatedAt: now };
    }
    const n = Number(work.shifts);
    const shifts = isFinite(n)
      ? Math.max(0, Math.min(max, Math.floor(n)))
      : max;
    const t = Number(work.updatedAt);
    const updatedAt = isFinite(t) ? t : now;
    return { shifts: shifts, updatedAt: updatedAt };
  }

  // 备份槽只接收「可解析的对象档」：主槽是坏 JSON 时不能污染本来可用的备份
  function usableSave(raw) {
    if (typeof raw !== 'string' || !raw) return false;
    try {
      const d = JSON.parse(raw);
      return !!d && typeof d === 'object' && !Array.isArray(d);
    } catch (e) {
      return false;
    }
  }

  function write(state) {
    const prev = HZ.Platform.storage.get(KEY);
    if (usableSave(prev)) HZ.Platform.storage.set(BAK, prev);
    state.v = VERSION;
    state.lastSaveAt = Date.now();
    HZ.Platform.storage.set(KEY, JSON.stringify(state));
  }

  function read() {
    const raw = HZ.Platform.storage.get(KEY);
    if (!raw) return null;
    try {
      const data = JSON.parse(raw);
      return migrate(data);
    } catch (e) {
      const bak = HZ.Platform.storage.get(BAK);
      if (bak) {
        try {
          return migrate(JSON.parse(bak));
        } catch (e2) { /* 备份也坏了，走新档 */ }
      }
      return null;
    }
  }

  // 迁移链：v0/v1 → v2 补空 room；v2 → v3 旧单槽按种类归入短/长槽、补 photos；
  // v3 → v4 补空 progress（引导/签到/任务）；v4 → v5 补满 3 点工时的 work；
  // v5 → v6 顶层单鼠数值搬进 mice[0]（id m_1），在途槽/结算补 mouseId；
  // v6 → v7 所有既有鼠补 lonely=0。
  // 旧数值全部保留。末尾统一做幂等归一，即使版本号已经是最新也保证结构合法。
  function migrate(data) {
    if (!data || typeof data !== 'object') return null;
    if (typeof data.v !== 'number') data.v = 0;

    if (data.v < 2) {
      data.room = normalizeRoom(data.room);
      data.v = 2;
    }
    if (data.v < 3) {
      data.expedition = normalizeExpedition(data.expedition);
      data.photos = normalizePhotos(data.photos);
      data.v = 3;
    }
    if (data.v < 4) {
      data.progress = normalizeProgress(data.progress);
      // 引导只服务真正的新档（State.create 的 tutorialDone=false）。
      // v3 及更早的玩家已经玩过，迁移时直接标记完成，避免旧档回放引导后
      // 卡在冷却/次数用尽的步骤上。此决定由主代理拍板，状态表回写时记录。
      data.progress.tutorialDone = true;
      data.v = 4;
    }
    if (data.v < 5) {
      // 旧档升级不要求历史补偿：统一给满 3 点，从当前时间开始计时
      data.work = normalizeWork(data.work);
      data.v = 5;
    }
    if (data.v < 6) {
      // 顶层单鼠数值搬入 mice[0]；已有 mice（手改档）时保留，不覆盖
      if (!Array.isArray(data.mice) || !data.mice.length) {
        const m = emptyMouse('m_1', mouseNameAt(0), mouseFurAt(0));

        if (data.stats && typeof data.stats === 'object' && !Array.isArray(data.stats)) {
          ((HZ.CONFIG && HZ.CONFIG.stats) || []).forEach(function (def) {
            const v = Number(data.stats[def.id]);
            if (isFinite(v)) m.stats[def.id] = Math.max(0, Math.min(def.max, v));
          });
        }
        const level = Number(data.level);
        if (isFinite(level)) m.level = Math.max(1, Math.min(levelCap(), Math.floor(level)));
        const exp = Number(data.exp);
        if (isFinite(exp) && exp >= 0) m.exp = Math.floor(exp);
        if (data.cooldowns && typeof data.cooldowns === 'object' && !Array.isArray(data.cooldowns)) {
          ((HZ.CONFIG && HZ.CONFIG.actions) || []).forEach(function (a) {
            const v = Number(data.cooldowns[a.id]);
            if (isFinite(v) && v >= 0) m.cooldowns[a.id] = Math.floor(v);
          });
        }
        data.mice = [m];
      }
      data.activeMouseId = normalizeActiveMouseId(data.activeMouseId, normalizeMice(data.mice));
      delete data.stats;
      delete data.level;
      delete data.exp;
      delete data.cooldowns;
      data.v = 6;
    }
    if (data.v < 7) {
      // v7：既有鼠一律从 0 孤单开始（v6 档不可能有该字段；手改值交给下方归一夹紧）
      if (Array.isArray(data.mice)) {
        data.mice.forEach(function (m) {
          if (m && typeof m === 'object' && !Array.isArray(m)) m.lonely = 0;
        });
      }
      data.v = 7;
    }

    // 先归一 mice / active，再归一 expedition，槽位 mouseId 才能回落到真实存在的鼠
    data.mice = normalizeMice(data.mice);
    data.activeMouseId = normalizeActiveMouseId(data.activeMouseId, data.mice);
    data.room = normalizeRoom(data.room);
    data.room.miceInBox = normalizeMiceInBox(data.room.miceInBox, data.mice.map(function (m) { return m.id; }));
    data.expedition = normalizeExpedition(data.expedition, data.mice);
    data.photos = normalizePhotos(data.photos);
    data.progress = normalizeProgress(data.progress);
    data.work = normalizeWork(data.work);

    // v6 真源是 mice：脏档若同时残留顶层旧字段，一律丢弃。
    // 否则 loadOrCreate 的 Object.assign 会触发 active 别名 setter，把旧值写进 mice。
    delete data.stats;
    delete data.level;
    delete data.exp;
    delete data.cooldowns;

    // 旧 v5 的结算结果没有鼠名：补到第一只/槽位对应鼠，归宅动画不发散
    if (data.lastResult && typeof data.lastResult === 'object' && !Array.isArray(data.lastResult)) {
      const mid = typeof data.lastResult.mouseId === 'string' ? data.lastResult.mouseId : '';
      const owner = data.mice.find(function (m) { return m.id === mid; }) || data.mice[0];
      data.lastResult.mouseId = owner.id;
      data.lastResult.mouseName = owner.name;
    }
    return data;
  }

  function clear() {
    HZ.Platform.storage.remove(KEY);
    HZ.Platform.storage.remove(BAK);
  }

  return {
    write: write,
    read: read,
    clear: clear,
    VERSION: VERSION,
    emptyMouse: emptyMouse,
    emptyRoom: emptyRoom,
    emptyProgress: emptyProgress,
    emptyWork: emptyWork,
    normalizeMice: normalizeMice,
    normalizeActiveMouseId: normalizeActiveMouseId,
    normalizeRoom: normalizeRoom,
    normalizeBoxInterior: normalizeBoxInterior,
    normalizeExpedition: normalizeExpedition,
    normalizePhotos: normalizePhotos,
    normalizeProgress: normalizeProgress,
    normalizeWork: normalizeWork
  };
})();
