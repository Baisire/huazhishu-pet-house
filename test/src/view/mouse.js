// 鼠鼠：像素精灵 + 状态机
// A7 为正面/微 3/4 视角像素帧；向左移动时整体水平镜像（尾巴随镜像换侧）。
window.HZ = window.HZ || {};

HZ.Mouse = (function () {
  const H = 54;          // 显示高度（640×360 坐标）
  const HIT_PAD = 6;     // 命中区在完整轮廓矩形外扩的逻辑像素
  const SPEED = 78;      // 像素/秒
  // A7：帧动画表（12fps 基准 tick；hold = 每帧持帧 tick 数）
  const ANIM_FPS = 12;
  const ANIMS = {
    idle:  { frames: 2, hold: 12 }, // 呼吸 2 秒循环
    walk:  { frames: 4, hold: 1 },
    eat:   { frames: 2, hold: 2 },
    drink: { frames: 2, hold: 2 },
    pet:   { frames: 2, hold: 2 }
  };
  const ANIM_ALIASES = { run: 'walk', jump: 'pet', happy: 'pet', bath: 'pet', tidy: 'pet', boxtransit: 'walk' };
  const GROUND = {
    yMin: 188,
    yMax: 320,
    leftAtBack: 84,
    rightAtBack: 552,
    leftAtFront: 94,
    rightAtFront: 548
  };

  let running = false;

  function normFur(fur) {
    return fur === 'cream' ? 'cream' : 'default';
  }

  function resolveAnim(state) {
    const name = ANIM_ALIASES[state] || state;
    const key = ANIMS[name] ? name : 'idle';
    return { name: key, frames: ANIMS[key].frames, hold: ANIMS[key].hold };
  }

  function frameKey(m, stateOverride) {
    const coat = normFur(m && m.fur);
    const a = resolveAnim(stateOverride || (m && m.state));
    const tick = Math.floor(Math.max(0, (m && m.animT) || 0) * ANIM_FPS);
    const idx = Math.floor(tick / a.hold) % a.frames;
    return 'rat_' + coat + '_' + a.name + '_' + idx;
  }

  function create(y, fur) {
    return {
      x: 352,
      y: y,
      targetX: 352,
      targetY: y,
      facing: 1,
      state: 'idle',
      actT: 0,
      walkPhase: 0,
      blinkAt: 0,
      blink: 0,
      away: false,
      fur: normFur(fur),
      animT: 0,
      onArrive: null
    };
  }

  function boundsAt(y) {
    if (HZ.RoomNav && HZ.RoomNav.boundsAt) return HZ.RoomNav.boundsAt(y);
    const t = Math.max(0, Math.min(1, (y - GROUND.yMin) / (GROUND.yMax - GROUND.yMin)));
    return {
      left: GROUND.leftAtBack + (GROUND.leftAtFront - GROUND.leftAtBack) * t,
      right: GROUND.rightAtBack + (GROUND.rightAtFront - GROUND.rightAtBack) * t
    };
  }

  function clampToGround(x, y) {
    if (HZ.RoomNav && HZ.RoomNav.clampArea) return HZ.RoomNav.clampArea(x, y);
    const cy = Math.max(GROUND.yMin, Math.min(GROUND.yMax, y));
    const bounds = boundsAt(cy);
    return {
      x: Math.max(bounds.left, Math.min(bounds.right, x)),
      y: cy
    };
  }

  function canWalk(x, y) {
    if (HZ.RoomNav && HZ.RoomNav.canWalkArea) return HZ.RoomNav.canWalkArea(x, y);
    if (y < GROUND.yMin || y > GROUND.yMax) return false;
    const bounds = boundsAt(y);
    return x >= bounds.left && x <= bounds.right;
  }

  function walkTo(m, x, y, onArrive) {
    // 新行走指令优先于未播完的短动作（idle/eat/drink/pet）：清 actT 防止 Mouse.update 被 actT 拦截原地不动
    m.actT = 0;
    const target = clampToGround(x, y);
    m.targetX = target.x;
    m.targetY = target.y;
    m.onArrive = onArrive || null;
    if (Math.abs(m.targetX - m.x) < 2 && Math.abs(m.targetY - m.y) < 2) {
      m.x = m.targetX;
      m.y = m.targetY;
      if (m.onArrive) { const cb = m.onArrive; m.onArrive = null; cb(); }
      return;
    }
    if (m.state !== 'walk') m.animT = 0;
    m.state = 'walk';
  }

  function act(m, state, ms) {
    // 中断未完成的行走：停在当前位置并丢弃未执行的回调，
    // 否则走路途中点按钮会让 onArrive 永久丢失、鼠鼠卡在半路
    m.targetX = m.x;
    m.targetY = m.y;
    m.onArrive = null;
    m.state = state;
    m.actT = ms;
    m.animT = 0;
    running = (state === 'run');
  }

  function isRunning() {
    return running;
  }

  function update(m, dt, now) {
    if (m.away) return;
    if (m.blink > 0) m.blink -= dt;
    else if (now > m.blinkAt) {
      m.blink = 0.12;
      m.blinkAt = now + 2200 + Math.random() * 3400;
    }

    // A8：轮内奔跑与钻箱过渡期间，坐标与步态时钟由对应状态机按速度推进，避免 walk 到点判定打断
    if (m.wheelInside || m.state === 'boxtransit') {
      m.actT = 0;
      m.targetX = m.x;
      m.targetY = m.y;
      return;
    }

    m.animT = (m.animT || 0) + dt;

    if (m.actT > 0) {
      m.actT -= dt * 1000;
      if (m.actT <= 0) {
        m.actT = 0;
        m.state = 'idle';
        m.animT = 0;
        running = false;
      }
      return;
    }

    if (m.state === 'walk') {
      const dx = m.targetX - m.x;
      const dy = m.targetY - m.y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance < 2) {
        m.x = m.targetX;
        m.y = m.targetY;
        m.state = 'idle';
        m.animT = 0;
        m.walkPhase = 0;
        if (m.onArrive) {
          const cb = m.onArrive;
          m.onArrive = null;
          cb();
        }
      } else {
        if (Math.abs(dx) > 0.5) m.facing = dx > 0 ? 1 : -1;
        const step = Math.min(distance, SPEED * dt);
        m.x += (dx / distance) * step;
        m.y += (dy / distance) * step;
        m.walkPhase += dt * 9;
      }
    } else if (m.state === 'idle') {
      m.walkPhase = 0;
    }
  }

  // 绘制轮廓矩形：与 draw 共用同一套尺寸公式，确保视觉与命中同源
  function visualRect(m) {
    const img = HZ.Assets.get('mouse');
    const ih = img ? (img.naturalHeight || img.height || 1) : 1;
    const iw = img ? (img.naturalWidth || img.width || 1) : 1;
    const rawDepth = (m.y - GROUND.yMin) / (GROUND.yMax - GROUND.yMin);
    const depth = Math.max(0, Math.min(1, rawDepth));
    const h = H * (0.92 + depth * 0.14);
    const w = Math.round(h * iw / ih);
    return { x: m.x - w / 2, y: m.y - h, w: w, h: h };
  }

  // 命中矩形：完整轮廓四边各外扩 HIT_PAD；底部到 m.y+HIT_PAD，顶部覆盖 pet bob -4
  function hitRect(m) {
    const v = visualRect(m);
    return {
      x: v.x - HIT_PAD,
      y: v.y - HIT_PAD,
      w: v.w + HIT_PAD * 2,
      h: v.h + HIT_PAD * 2
    };
  }

  // opts（可选，A8 轮内/钻箱过渡用）：{ scale, alpha, anim, noShadow }
  // 不传 opts 时与 A3/A7 完全一致。
  function draw(ctx, m, now, opts) {
    if (m.away || (opts && opts.hidden)) return;

    const img = HZ.Assets.get(frameKey(m, opts && opts.anim)) || HZ.Assets.get('mouse');
    if (!img) return;

    const rawDepth = (m.y - GROUND.yMin) / (GROUND.yMax - GROUND.yMin);
    const depth = Math.max(0, Math.min(1, rawDepth));
    const rect = visualRect(m);
    const scale = (opts && typeof opts.scale === 'number' && isFinite(opts.scale) && opts.scale > 0) ? opts.scale : 1;
    const alpha = (opts && typeof opts.alpha === 'number' && isFinite(opts.alpha))
      ? Math.max(0, Math.min(1, opts.alpha)) : 1;
    const h = rect.h * scale;
    const w = rect.w * scale;
    const drawX = (opts && typeof opts.x === 'number' && isFinite(opts.x)) ? opts.x : m.x;
    const drawY = (opts && typeof opts.y === 'number' && isFinite(opts.y)) ? opts.y : m.y;

    // 地面投影
    if (!opts || !opts.noShadow) {
      ctx.save();
      ctx.globalAlpha = 0.28 * alpha;
      ctx.fillStyle = '#4a2d15';
      ctx.beginPath();
      ctx.ellipse(drawX, drawY - 2, w * 0.34, 3 + depth * 1, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(drawX, drawY);
    ctx.scale(m.facing * scale, scale);
    ctx.drawImage(img, -w / scale / 2, -h / scale, w / scale, h / scale);
    ctx.restore();
  }

  function hitTest(m, x, y) {
    const img = HZ.Assets.get('mouse');
    if (!img) return false;
    const r = hitRect(m);
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  }

  return {
    create: create,
    update: update,
    draw: draw,
    walkTo: walkTo,
    act: act,
    isRunning: isRunning,
    canWalk: canWalk,
    hitTest: hitTest,
    visualRect: visualRect,
    hitRect: hitRect,
    frameKey: frameKey,
    resolveAnim: resolveAnim,
    ANIM_FPS: ANIM_FPS,
    HIT_PAD: HIT_PAD
  };
})();
