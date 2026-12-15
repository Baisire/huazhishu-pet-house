// 热区工具（A4）：归一化 spec → 绝对热区，纯查询，不读写任何状态
// 支持 rect / ellipse 两种单形状，可选 minW/minH 以热区中心向两边扩到最小点击尺寸。
window.HZ = window.HZ || {};

HZ.Hit = (function () {
  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  // 归一化 spec：形状缺省 rect；x/y/w/h 缺省或非法时按轴回落整框（0..1 全轴）。
  // 宽高规则：w<=0 -> x=0,w=1；否则 x>=1 -> x=0,w=1；否则 x+w>1 -> w=1-x；y/h 对称。
  function normalize(spec) {
    const s = (spec && typeof spec === 'object') ? spec : {};
    const shape = s.shape === 'ellipse' ? 'ellipse' : 'rect';
    let x = isNum(s.x) ? clamp01(s.x) : 0;
    let y = isNum(s.y) ? clamp01(s.y) : 0;
    let w = isNum(s.w) ? s.w : 1;
    let h = isNum(s.h) ? s.h : 1;
    if (w <= 0) {
      x = 0; w = 1;
    } else if (x >= 1) {
      x = 0; w = 1;
    } else if (x + w > 1) {
      w = 1 - x;
    }
    if (h <= 0) {
      y = 0; h = 1;
    } else if (y >= 1) {
      y = 0; h = 1;
    } else if (y + h > 1) {
      h = 1 - y;
    }
    return { shape: shape, x: x, y: y, w: w, h: h };
  }

  // visualBox: {x,y,w,h}；spec: {shape?, x?, y?, w?, h?, minW?, minH?}
  function build(visualBox, spec) {
    const vb = (visualBox && typeof visualBox === 'object') ? visualBox : {};
    const bx = isNum(vb.x) ? vb.x : 0;
    const by = isNum(vb.y) ? vb.y : 0;
    const bw = isNum(vb.w) ? vb.w : 0;
    const bh = isNum(vb.h) ? vb.h : 0;
    const n = normalize(spec);

    let hx = bx + n.x * bw;
    let hy = by + n.y * bh;
    let hw = n.w * bw;
    let hh = n.h * bh;

    const minW = isNum(spec && spec.minW) ? spec.minW : 0;
    const minH = isNum(spec && spec.minH) ? spec.minH : 0;
    if (minW > 0 && hw < minW) {
      hx += hw / 2 - minW / 2;
      hw = minW;
    }
    if (minH > 0 && hh < minH) {
      hy += hh / 2 - minH / 2;
      hh = minH;
    }

    return { shape: n.shape, x: hx, y: hy, w: hw, h: hh };
  }

  // rect 闭区间；ellipse 椭圆方程 (dx/rx)^2 + (dy/ry)^2 <= 1
  function contains(hit, x, y) {
    if (!hit || typeof hit !== 'object' || !isNum(x) || !isNum(y)) return false;
    if (!isNum(hit.x) || !isNum(hit.y) || !isNum(hit.w) || !isNum(hit.h)) return false;
    if (!(hit.w > 0) || !(hit.h > 0)) return false;
    if (hit.shape === 'ellipse') {
      const rx = hit.w / 2;
      const ry = hit.h / 2;
      if (!(rx > 0) || !(ry > 0)) return false;
      const dx = (x - (hit.x + rx)) / rx;
      const dy = (y - (hit.y + ry)) / ry;
      return dx * dx + dy * dy <= 1;
    }
    return x >= hit.x && x <= hit.x + hit.w && y >= hit.y && y <= hit.y + hit.h;
  }

  // 预留：接受单个 hit 或 hit 数组，任一命中即 true
  function containsAny(hits, x, y) {
    if (Array.isArray(hits)) {
      for (let i = 0; i < hits.length; i++) {
        if (contains(hits[i], x, y)) return true;
      }
      return false;
    }
    return contains(hits, x, y);
  }

  return {
    build: build,
    contains: contains,
    containsAny: containsAny
  };
})();
