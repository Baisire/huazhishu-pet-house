// 测试版全局配置
// 数值来源：docs/design/花枝鼠养成小屋-立项设计文档.md 第 1.2、1.3、2.1、2.2 节
// 本文件只放数据，不放逻辑。改数值改这里。
window.HZ = window.HZ || {};

// 测试版开关：为 true 时显示调试按钮（加速、重置）。正式版必须为 false。
HZ.DEV = true;

HZ.CONFIG = {
  version: 'test-v008',

  // 虚拟分辨率：高度固定 360，宽度按屏幕比例算，保证铺满不变形
  virtual: { height: 360, minWidth: 460, maxWidth: 900 },

  palette: {
    wallDark: '#4c301f',
    wall: '#6b4529',
    wallLight: '#8a5c38',
    wallLine: '#3b2416',
    shaving: '#efd39b',
    shavingDark: '#dfbc7b',
    shavingLight: '#f8e6bc',
    fence: '#d8a04b',
    fenceDark: '#a9762c',
    fenceLight: '#f0c273',
    grass: '#6fae4e',
    grassDark: '#4c8437',
    grassLight: '#8cc45f',
    mouse: '#a9a8b2',
    mouseLight: '#cbc9d2',
    mouseBelly: '#f4f0e6',
    pink: '#f0a3a8',
    pinkDark: '#d0737c',
    ink: '#2a1c12',
    wood: '#bd8a4c',
    woodDark: '#8d6231',
    blue: '#7fbfe0',
    water: '#a8dcf0',
    red: '#d9534f',
    yellow: '#f2c14e',
    panel: 'rgba(42,28,18,0.74)',
    panelLine: 'rgba(255,236,200,0.20)',
    text: '#f7e9cf',
    textDim: 'rgba(247,233,207,0.55)'
  },

  // 四项数值（2.1）
  stats: [
    { id: 'satiety', name: '饱食', max: 100, initial: 80, decayPerHour: 5, weight: 0.30, color: '#f0a63c' },
    { id: 'thirst', name: '水分', max: 100, initial: 80, decayPerHour: 7, weight: 0.25, color: '#7fbfe0' },
    { id: 'clean', name: '清洁', max: 100, initial: 90, decayPerHour: 3.5, weight: 0.20, color: '#9ad6a0' },
    { id: 'happy', name: '心情', max: 100, initial: 70, decayPerHour: 3, weight: 0.25, color: '#f28fae' }
  ],

  // 多鼠（test-v007）：names/furs 按领养顺序取；furColors 只用于名牌色点
  mice: {
    names: ['团子', '麻薯'],
    furs: ['default', 'cream'],
    furColors: { default: '#a9a8b2', cream: '#ead2a8' },
    max: 2
  },

  // 离线段折算（2.1）
  offline: { factor: 0.8, capHours: 10 },

  // 陪伴与留守（test-v008）：孤单值只在离线 tick 累积，互动缓解。
  // 数值来源：docs/design/01-核心循环/陪伴与留守-测试版细化设计.md 第 2 节
  companionship: {
    lonelyPerHourOffline: 10,  // 每有效离线小时
    glumThreshold: 60,         // 蔫阈值（lonely >= 60）
    glumScorePenalty: 10,      // 蔫鼠探险状态分扣减
    maxLonely: 100,            // 孤单值上限
    hideoutRelief: 8           // 纸箱窝躲藏额外缓解（不算照料动作）
  },

  // 照料动作（1.2）。值为 0 表示该动作只影响清洁，不涨单项上限。
  // lonelyRelief：动作成功一次降低当前鼠的孤单值（失败/冷却不降）。
  actions: [
    { id: 'feed', name: '喂食', stat: 'satiety', value: 25, cooldownSec: 600, dailyLimit: 12, exp: 5, mouseAct: 'eat', lonelyRelief: 6 },
    { id: 'drink', name: '喝水', stat: 'thirst', value: 30, cooldownSec: 480, dailyLimit: 12, exp: 3, mouseAct: 'drink', lonelyRelief: 6 },
    { id: 'bath', name: '洗澡', stat: 'clean', value: 40, cooldownSec: 1800, dailyLimit: 8, exp: 8, mouseAct: 'bath', lonelyRelief: 8 },
    { id: 'play', name: '玩耍', stat: 'happy', value: 20, cooldownSec: 300, dailyLimit: 12, exp: 6, mouseAct: 'jump', lonelyRelief: 15 },
    { id: 'tidy', name: '收拾', stat: 'clean', value: 12, cooldownSec: 180, dailyLimit: 10, exp: 2, mouseAct: 'happy', lonelyRelief: 8 },
    // 抚摸不在按钮栏里，点鼠鼠本体触发
    { id: 'pet', name: '抚摸', stat: 'happy', value: 12, cooldownSec: 60, dailyLimit: 30, exp: 2, mouseAct: 'happy', hidden: true, lonelyRelief: 12 }
  ],

  // 探险档位（1.3 / v004 双槽）。slots 表示该档位在哪个槽位可选：
  // 10m/30m 只走短途；2h 短途长途都能派；8h 只走长途。
  // photoRate 对应文档 15%/25%/40%/60% 四档掉落率。
  expedition: [
    { id: 'exp_10m', name: '10 分钟', durationSec: 600, seedBase: 20, materialRate: 0.10, photoRate: 0.15, unlockLevel: 2, slots: ['short'] },
    { id: 'exp_30m', name: '30 分钟', durationSec: 1800, seedBase: 45, materialRate: 0.15, photoRate: 0.25, unlockLevel: 2, slots: ['short'] },
    { id: 'exp_2h', name: '2 小时', durationSec: 7200, seedBase: 90, materialRate: 0.20, photoRate: 0.40, unlockLevel: 3, slots: ['short', 'long'] },
    { id: 'exp_8h', name: '8 小时', durationSec: 28800, seedBase: 200, materialRate: 0.35, photoRate: 0.60, unlockLevel: 4, slots: ['long'] }
  ],

  // 双槽（1.3，用户拍板）：短槽 Lv2 开放，长槽 Lv4 解锁。数组顺序即存档 slots 下标。
  expeditionSlots: [
    { id: 'short', name: '短途', unlockLevel: 2 },
    { id: 'long', name: '长途', unlockLevel: 4 }
  ],

  expeditionRules: {
    longDurationSec: 7200,   // 2 小时及以上参与空手而归判定
    minScoreForLong: 20,
    // 状态系数（1.3）；20–39 落在 0.8 档
    scoreTiers: [
      { min: 70, mul: 1.1 },
      { min: 40, mul: 1.0 },
      { min: 20, mul: 0.8 },
      { min: 0,  mul: 0.6 }
    ],
    emptyPenaltyClean: 30   // 快照状态分 <20 且时长 >=2h：空手而归，清洁 -30
  },

  // 玩家打工（test-v006 第一片）：工时 + 一轮 3 袋装袋小玩法
  // 数值来源：docs/design/01-核心循环/打工工时-测试版细化设计.md 第 2 节
  // perfectHalf / goodHalf 都是「指针距中心的比例」：完美 ±12%，合格再向外各 14%。
  work: {
    maxShifts: 3,             // 工时上限；新档与旧档迁移后都是 3
    regenMinutes: 60,         // 1 点 / 60 分钟，离线同样恢复，满 3 点不囤余量
    bagsPerRound: 3,
    roundTimeLimitSec: 20,
    basePay: 8,               // 底薪，任何判定都有
    perfectBonus: 4,
    goodBonus: 2,             // 偏出 0
    perfectHalf: 0.12,
    goodHalf: 0.26,           // 12% 完美 + 两侧各 14% 合格
    pointerPeriodSec: 2.4,    // 指针左右往复一个来回
    feedbackSec: 0.7          // 判定结果停留，之后才能装下一袋
  },

  // 照片图鉴（v004）：12 张代码绘制的占位卡；重复卡折算瓜子
  photos: {
    dupSeeds: 20,
    pool: [
      { id: 'p_01', name: '窗台日光', color: '#f5c46a', accent: '#e08a3c', variant: 'sun' },
      { id: 'p_02', name: '轮中疾跑', color: '#8fbfd8', accent: '#4a7d9c', variant: 'stripe' },
      { id: 'p_03', name: '纸箱打盹', color: '#d8a45f', accent: '#8d6231', variant: 'box' },
      { id: 'p_04', name: '水瓶饮水', color: '#a8dcf0', accent: '#5f9dbb', variant: 'dots' },
      { id: 'p_05', name: '食盆大餐', color: '#e6b56d', accent: '#b06a44', variant: 'sun' },
      { id: 'p_06', name: '篱笆远眺', color: '#8cc45f', accent: '#4c8437', variant: 'stripe' },
      { id: 'p_07', name: '木屑打滚', color: '#efd39b', accent: '#c9a36b', variant: 'dots' },
      { id: 'p_08', name: '玩具球之战', color: '#f28fae', accent: '#c2587a', variant: 'box' },
      { id: 'p_09', name: '深夜磨牙', color: '#6f7fa8', accent: '#3f4d70', variant: 'stripe' },
      { id: 'p_10', name: '晨光伸懒腰', color: '#f7d9a0', accent: '#e0a95a', variant: 'sun' },
      { id: 'p_11', name: '越狱未遂', color: '#c96b4a', accent: '#7a3a26', variant: 'stripe' },
      { id: 'p_12', name: '装死大师', color: '#b9b7c2', accent: '#6d6b78', variant: 'dots' }
    ]
  },

  // 经济：广告兑换 + 家具商店（test-v003）
  // 家具清单来源：docs/design/01-核心循环/家具与商店-测试版细化设计.md 第 2 节
  // w/h 为摆放判定与占位绘制尺寸；draw 只放配色参数，绘制逻辑在 view/furniture.js
  economy: {
    seedPerAd: 50,
    roomCap: 12,        // 同屏摆放上限（不含 5 个固定物件）
    placeHappy: 5,      // 每件家具首次摆放开心加成
    // 领养第二只（test-v007）：教程完成后、最高等级达标、瓜子够才能领养
    adoptMouse: { price: 300, unlockLevel: 3, startLevel: 2, maxMice: 2 },
    // 家具合法摆放区间（view/furniture.js 与存档夹紧共用，core 不 import view）
    furnitureBounds: {
      x: { min: 8, max: 632 },
      // A8 贴墙件：底边挂在压缩后的后墙（y=50..138）上，顶边不低于 HUD 底边
      wall: { yMin: 92, yMax: 130, topMin: 52 },
      // A8 地面件：从后墙脚到前缘整块地面可摆，顶边不压 HUD（topMin=56）
      ground: { yMin: 150, yMax: 308, topMin: 56 }
    },
    // A8 固定设施布局真源：Scene、RoomNav、Save 共用（保存/摆放底座坐标一致）
    fixedLayout: [
      { id: 'wheel',   asset: 'wheel',   h: 84, cx: 106, baseY: 218, standX: 154, standY: 226, label: '跑轮',
        hit: { shape: 'ellipse', x: 0.02, y: 0.02, w: 0.96, h: 0.94 } },
      { id: 'bowl',    asset: 'bowl',    h: 23, cx: 200, baseY: 268, standX: 158, standY: 280, label: '食盆',
        hit: { shape: 'ellipse', x: 0.05, y: 0.05, w: 0.90, h: 0.90, minW: 44, minH: 44 } },
      { id: 'bottle',  asset: 'bottle',  h: 59, cx: 296, baseY: 218, standX: 256, standY: 230, label: '水瓶',
        hit: { shape: 'rect', x: 0.18, y: 0.02, w: 0.64, h: 0.96, minW: 44, minH: 44 } },
      { id: 'hideout', asset: 'hideout', h: 83, cx: 520, baseY: 256, standX: 512, standY: 270, label: '纸箱窝',
        hit: { shape: 'rect', x: 0.05, y: 0.02, w: 0.90, h: 0.96 } },
      { id: 'balls',   asset: 'balls',   h: 30, cx: 568, baseY: 288, standX: 520, standY: 298, label: '玩具球',
        hit: { shape: 'rect', x: 0.04, y: 0.02, w: 0.92, h: 0.96, minW: 44, minH: 44 } }
    ],
    furniture: [
      {
        // A4：hit 为独立热区 spec（归一化相对图框），由视图层 HZ.Hit 解释
        id: 'f_201', name: '小坐垫', price: 200, tier: 'small', wall: false,
        w: 54, h: 22,
        hit: { shape: 'rect', x: 0.04, y: 0.08, w: 0.92, h: 0.84 },
        draw: { fill: '#c96b4a', light: '#e0876a', dark: '#5a3a24' }
      },
      {
        id: 'f_202', name: '小盆栽', price: 250, tier: 'small', wall: false,
        w: 34, h: 56,
        hit: { shape: 'ellipse', x: 0.10, y: 0.02, w: 0.80, h: 0.96 },
        draw: { leaf: '#7f9a54', leafLight: '#9cbb6a', pot: '#b06a44', dark: '#5a3a24' }
      },
      {
        id: 'f_203', name: '挂画', price: 300, tier: 'small', wall: true,
        w: 56, h: 42,
        hit: { shape: 'rect', x: 0.04, y: 0.04, w: 0.92, h: 0.92 },
        draw: { frame: '#8d6231', frameLight: '#bd8a4c', paper: '#f3e3c0', motif: '#7fbfe0', dark: '#5a3a24' }
      },
      {
        id: 'f_204', name: '条纹毛毯', price: 300, tier: 'small', wall: false,
        w: 72, h: 24,
        hit: { shape: 'rect', x: 0.03, y: 0.07, w: 0.94, h: 0.86 },
        draw: { a: '#c96b4a', b: '#f0c273', dark: '#5a3a24' }
      },
      {
        id: 'f_205', name: '小木梯', price: 350, tier: 'small', wall: false,
        w: 44, h: 64,
        hit: { shape: 'rect', x: 0.08, y: 0.03, w: 0.84, h: 0.94 },
        draw: { fill: '#bd8a4c', dark: '#5a3a24' }
      },
      {
        // A2：落地式秋千架（代码占位形态）。hit 为互动入口热区，由视图层解释；数值保持 A2 不变
        id: 'f_206', name: '吊秋千', price: 400, tier: 'small', wall: false,
        w: 64, h: 94,
        hit: { x: 0.03, y: 0, w: 0.94, h: 1 },
        draw: { beam: '#8d6231', rope: '#c9a36b', board: '#bd8a4c', dark: '#5a3a24' }
      },
      {
        id: 'f_207', name: '草编球窝', price: 450, tier: 'small', wall: false,
        w: 58, h: 34,
        hit: { shape: 'ellipse', x: 0.04, y: 0.03, w: 0.92, h: 0.94 },
        draw: { straw: '#d8a04b', strawDark: '#a9762c', ball: '#8cc45f', dark: '#5a3a24' }
      },
      {
        id: 'f_208', name: '小书架', price: 500, tier: 'small', wall: false,
        w: 50, h: 66,
        hit: { shape: 'rect', x: 0.04, y: 0.03, w: 0.92, h: 0.94 },
        draw: { fill: '#8d6231', grid: '#5a3a24', bookA: '#c96b4a', bookB: '#7fbfe0', bookC: '#f0c273', dark: '#5a3a24' }
      }
    ]
  },
    // A8 纸箱窝内部专属槽位（不属于商店 8 件，独立归一保存到 room.boxInterior.slots）
  boxInterior: {
    id: 'fixed_hideout',
    slots: [
      { id: 'cushion', name: '软垫', x: 186, y: 230, options: ['奶油软垫', '苔绿绒垫', '陶土圆垫'] },
      { id: 'blanket', name: '小毯', x: 330, y: 254, options: ['暖阳条纹', '莓果波点', '森林格纹'] },
      { id: 'dish',    name: '食碟', x: 472, y: 222, options: ['小木碟', '陶土碟', '蓝边碟'] },
      { id: 'toy',     name: '玩具', x: 132, y: 278, options: ['纸团球', '草编球', '布玩偶'] },
      { id: 'charm',   name: '挂饰', x: 430, y: 112, options: ['小星挂饰', '干花束', '木风铃'] }
    ]
  },


  // 留存三件套（test-v005）：日常任务 + 7 天签到
  // 任务数值来源：docs/design/06-留存与增长/留存与增长.md 6.2 原表
  dailyTasks: {
    list: [
      { id: 't_feed', metric: 'feed', name: '喂食 3 次', goal: 3, seeds: 30 },
      { id: 't_bath', metric: 'bath', name: '洗澡 1 次', goal: 1, seeds: 30 },
      { id: 't_exp', metric: 'exp', name: '完成 1 次探险', goal: 1, seeds: 40 },
      { id: 't_place', metric: 'place', name: '摆放或更换家具 1 次', goal: 1, seeds: 25 },
      { id: 't_ad', metric: 'ad', name: '观看 1 次激励视频', goal: 1, seeds: 25 }
    ],
    bonus: { name: '全部完成', seeds: 100, exp: 20 }
  },

  // 7 天签到（6.1 循环制）。第 7 天文档为皮肤碎片 ×3，皮肤系统未实现，
  // 测试版按设计文档状态表占位为 300 瓜子。
  checkin: {
    days: [30, 40, 50, 60, 80, 100, 300]
  },

  ads: { dailyCap: 8 },

  level: {
    expBase: 60,
    expStep: 20,
    maxLevel: 30,
    titles: [
      '小毛球', '好奇宝宝', '会自己吃饭', '木屑专家', '探险新手',
      '跑轮健将', '藏食大师', '小屋主人', '深夜跑酷王', '洗脸冠军',
      '阳台常客', '社交鼠鼠', '家具收藏家', '影子猎手', '阳光捕手',
      '老练探险家', '毛色鉴赏家', '小屋改造师', '花枝传奇', '小屋之魂'
    ]
  }
};
