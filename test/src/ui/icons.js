// 正式像素图标：12×12 像素矩阵，统一在逻辑分辨率下绘制
window.HZ = window.HZ || {};

HZ.Icons = (function () {
  const ICONS = {
    seed: {
      rows: [
        '............',
        '....####....',
        '...#bbaa#...',
        '..#bbaaa#...',
        '..#baaab#...',
        '..#baaab#...',
        '..#baaab#...',
        '...#baab#...',
        '...#baa#....',
        '....###.....',
        '............',
        '............'
      ],
      palette: { '#': '#5a3a24', a: '#f2c14e', b: '#fff1b8' }
    },
    photo: {
      rows: [
        '............',
        '.##########.',
        '.#wwwwwwww#.',
        '.#wcccccww#.',
        '.#wcccccww#.',
        '.#wbbbbbbw#.',
        '.#wbbbbbbw#.',
        '.#wbbbbbbw#.',
        '.#wwwwwwww#.',
        '.##########.',
        '............',
        '............'
      ],
      palette: { '#': '#5a3a24', w: '#f6ebd8', b: '#8cc45f', c: '#f0a63c' }
    },
    close: {
      rows: [
        '............',
        '.##......##.',
        '..##....##..',
        '...##..##...',
        '....####....',
        '.....aa.....',
        '.....aa.....',
        '....####....',
        '...##..##...',
        '..##....##..',
        '.##......##.',
        '............'
      ],
      palette: { '#': '#f7e9cf', a: '#f2c14e' }
    },
    shop: {
      rows: [
        '............',
        '..########..',
        '.#bbbbbbbb#.',
        '.#abababab#.',
        '.#abababab#.',
        '.##########.',
        '..#aaaaaa#..',
        '..#a####a#..',
        '..#aaaaaa#..',
        '..#a####a#..',
        '..#aaaaaa#..',
        '..########..'
      ],
      palette: { '#': '#f7e9cf', a: '#d98363', b: '#f0c273' }
    },
    satiety: {
      rows: [
        '............',
        '....####....',
        '...#baab#...',
        '..#baaaab#..',
        '.##########.',
        '.#bbbbbbbb#.',
        '.#bccccccb#.',
        '..#bbbbbb#..',
        '...######...',
        '............',
        '............',
        '............'
      ],
      palette: { '#': '#2a1c12', a: '#f0a63c', b: '#f6ebd8', c: '#8c5e3c' }
    },
    thirst: {
      rows: [
        '............',
        '.....####...',
        '....#aaab#..',
        '....#aaab#..',
        '...#baaabb#.',
        '...#baaabb#.',
        '..#baaaabbb#',
        '..#baaaabbb#',
        '...#baaabb#.',
        '....####....',
        '............',
        '............'
      ],
      palette: { '#': '#2a1c12', a: '#7fbfe0', b: '#e8f7ff' }
    },
    clean: {
      rows: [
        '............',
        '....####....',
        '...#bbbb#...',
        '..#bbwwbb#..',
        '..#bwwbbb#..',
        '..#bbbbbb#..',
        '..#bbbbbb#..',
        '...#bbbb#...',
        '....####....',
        '............',
        '............',
        '............'
      ],
      palette: { '#': '#2a1c12', b: '#9ad6a0', w: '#ffffff' }
    },
    happy: {
      rows: [
        '............',
        '..##....##..',
        '.#aa#..#aa#.',
        '#aaaa##aaaa#',
        '#aaaaaaaaaa#',
        '#aaaaaaaaaa#',
        '.#aaaaaaaa#.',
        '..#aaaaaa#..',
        '...#aaaa#...',
        '....####....',
        '............',
        '............'
      ],
      palette: { '#': '#2a1c12', a: '#f28fae' }
    }
  };

  function draw(ctx, name, x, y, opts) {
    const def = ICONS[name];
    if (!def) return;
    opts = opts || {};
    const palette = Object.assign({}, def.palette, opts.palette || {});
    const rows = def.rows;
    ctx.save();
    if (opts.alpha != null) ctx.globalAlpha = opts.alpha;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      for (let c = 0; c < row.length; c++) {
        const ch = row.charAt(c);
        if (ch === '.') continue;
        const color = palette[ch];
        if (!color) continue;
        ctx.fillStyle = color;
        ctx.fillRect(x + c, y + r, 1, 1);
      }
    }
    ctx.restore();
  }

  function names() {
    return Object.keys(ICONS);
  }

  return { draw: draw, names: names, size: 12 };
})();
