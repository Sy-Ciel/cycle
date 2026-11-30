/**
 * 生理与孕育 · 结算引擎（纯 JS，不依赖酒馆，可单独测试）
 *
 * createBioEngine(cfg, rng) 接收一份配置：
 *   cfg.user            这个角色的生理参数（年龄、周期长度、体质……）
 *   cfg.features        功能开关（异种、敏感带、临床流产、自动分娩）
 *   cfg.twins           多胎概率
 *   cfg.partners        射精方个别设定
 *   cfg.species_profiles 异种档案
 *   cfg.output.uterus_capacity_ml / cfg.contents  宫腔容积、溢出速度、清洗比例
 * 所有概率、随机判定、周期推进都在这里完成。医学参考见 README。
 */

// ---- 参考数据（出处见 README）----

// 单次性交距排卵日 d 天时的相对受孕概率（Wilcox 1995 NEJM：-5..0 天为 0.10/0.16/0.14/0.27/0.31/0.33，平滑后除以峰值）
const TIMING_REL = [[0, 1.0], [1, 0.94], [2, 0.82], [3, 0.55], [4, 0.42], [5, 0.3], [6, 0.06], [7, 0]];
// 精液载量饱和曲线：L(S) = (1 - e^(-S/K)) / (1 - e^(-REF/K))，一次正常射精（REF=3ml，WHO 2021 中位数附近）时 L=1
const LOAD_K = 1.5;
const LOAD_REF = 3.0;
const LOAD_NORM = 1 - Math.exp(-LOAD_REF / LOAD_K);
// 由 TIMING_REL 反推“精子存活权重”，使单次 3ml 在第 d 天的受精率恰好符合 Wilcox 曲线
const TIMING_W = TIMING_REL.map(([d, rel]) => [d, rel <= 0 ? 0 : Math.min(1, (-LOAD_K * Math.log(1 - rel * LOAD_NORM)) / LOAD_REF)]);
// 排卵后卵子可受精时间（小时），期间权重线性下降至 0
const POST_OV_H = 18;

// 峰值受精率（最佳时机单次正常射精，卵子被受精的概率）随年龄变化；配合着床率使峰值日临床受孕约 33%（Wilcox 1995），
// 19–26 岁约为 35–39 岁的 2 倍（Dunson 2002）
const FERT_PEAK_BY_AGE = [[18, 0.55], [26, 0.55], [30, 0.5], [34, 0.46], [37, 0.38], [39, 0.32], [42, 0.22], [44, 0.12], [46, 0.04], [50, 0.01]];
// 受精卵成功抵达并着床（植入）的概率（着床前流失约 25–30%，随年龄的非整倍体率上升而下降）
const IMPLANT_BY_AGE = [[18, 0.75], [30, 0.75], [34, 0.72], [37, 0.65], [40, 0.55], [42, 0.42], [44, 0.3], [46, 0.15], [50, 0.05]];
// 着床日（排卵后第 N 天）分布与该日着床后的早期流失率（Wilcox 1999 NEJM：84% 在 8–10 天；≤9 天 13%，10 天 26%，11 天 52%，>11 天 82%）
const IMPLANT_DAY_DIST = [[6, 0.02], [7, 0.05], [8, 0.26], [9, 0.36], [10, 0.22], [11, 0.06], [12, 0.03]];
const EARLY_LOSS_BY_DAY = { 6: 0.13, 7: 0.13, 8: 0.13, 9: 0.13, 10: 0.26, 11: 0.52, 12: 0.82 };
const EXPECTED_IMPLANT_SURVIVAL = IMPLANT_DAY_DIST.reduce((s, [d, p]) => s + p * (1 - EARLY_LOSS_BY_DAY[d]), 0);
// 临床妊娠后的自然流产率（Nybo Andersen 2000 BMJ，近似）
const MISCARRIAGE_BY_AGE = [[20, 0.09], [25, 0.1], [30, 0.12], [35, 0.18], [37, 0.25], [40, 0.35], [42, 0.51], [45, 0.75]];
// 多卵排出年龄修正（异卵双胎率随年龄上升，38 岁左右最高）
const MULTI_OV_AGE_MULT = [[18, 0.8], [25, 1.0], [30, 1.2], [35, 1.6], [38, 1.8], [42, 1.4], [45, 1.0]];
// 男性年龄对生育力的影响（Dunson 2002：>35 岁显著下降）
const MALE_AGE_FACTOR = [[35, 1.0], [40, 0.9], [45, 0.8], [50, 0.7], [60, 0.55]];
const MALE_RATE = 0.512; // 出生性别比约 105:100

// 长期避孕：Trussell 2011 第一年失败率（%，annual=典型使用，perfect=完美使用），换算成每周期相对“无避孕(85%)”的倍率
const CONTRA = {
  none: { name: '无', annual: 85, perfect: 85 },
  pill: { name: '短效口服避孕药', annual: 9, perfect: 0.3 },
  patch: { name: '避孕贴', annual: 9, perfect: 0.3 },
  ring: { name: '阴道避孕环', annual: 9, perfect: 0.3 },
  injection: { name: '避孕针', annual: 6, perfect: 0.2 },
  iud_cu: { name: '含铜宫内节育器', annual: 0.8, perfect: 0.6 },
  iud_lng: { name: '左炔诺孕酮宫内系统', annual: 0.2, perfect: 0.2 },
  implant: { name: '皮下埋植', annual: 0.05, perfect: 0.05 },
  sterilization: { name: '输卵管结扎', annual: 0.5, perfect: 0.5 },
};
const perCycleRisk = annualPct => 1 - Math.pow(1 - annualPct / 100, 1 / 13);

// 单次行为：射精部位进入生殖道的比例、避孕套、事后处理、射精量档位
// inside（普通阴道内射精）= 1.0 即 Wilcox 研究中的“一次性交”；unknown=剧情没写清射在哪，取期望值
const SITE_FACTOR = { uterus: 1.2, deep: 1.05, inside: 1.0, unknown: 0.8, vulva: 0.08, outside: 0, none: 0, anal: 0, oral: 0 };
const SITE_LABEL = { uterus: '宫内射精', deep: '阴道深处射精', inside: '阴道内射精', unknown: '阴道性交(射精位置未明)', vulva: '外阴射精', outside: '体外射精', none: '未射精', anal: '肛内射精', oral: '口内射精' };
// 注入精液（人工授精，没有性交）时，ejac 表示精液送到哪里
const INSEM_LABEL = { uterus: '精液注入宫颈/子宫', deep: '精液注入阴道深处', inside: '精液注入阴道', unknown: '精液注入阴道', vulva: '精液涂在外阴/入口', outside: '精液没有进入阴道', none: '未注入精液' };
// 离体精液：室温下精子活力随时间下降（WHO 实验室手册要求射精后 1 小时内检测；居家授精一般建议 30–60 分钟内用完）。
// 这里按“前半小时不打折，之后活力约每 4 小时减半”估算；放了 3 天以上视为精子已全部失活
const SEMEN_FRESH_H = 0.5;
const SEMEN_HALF_LIFE_H = 4;
const SEMEN_MAX_AGE_H = 72;
const semenFreshness = h => (h === null || h === undefined || !(h > SEMEN_FRESH_H) ? 1 : h >= SEMEN_MAX_AGE_H ? 0 : Math.pow(0.5, (h - SEMEN_FRESH_H) / SEMEN_HALF_LIFE_H));
const CONDOM_FACTOR = { none: 1, intact: 0.002, broken: 1, removed: 1 }; // 完好避孕套：校准到完美使用约 2%/年（Trussell 2011）
const CONDOM_LABEL = { none: '', intact: '戴套', broken: '套破裂', removed: '中途摘套' };
const AFTER_FACTOR = { none: 1, washed: 0.85, retained: 1.05 };
const VOLUME_MULT = { small: 0.5, normal: 1, large: 1.6, huge: 4, unknown: 1 };
const DEFAULT_VOLUME_ML = 3.0;
const PRE_EJAC_ML = 0.01; // 前列腺液：约 41% 男性含少量活动精子（Killick 2011），折算为 0.01ml 当量（体外射精完美使用约 4%/年）

// 泌乳曲线（产后天数 → ml/天，Neville 1988 等）
const LACT_CURVE = [[0, 30], [1, 60], [2, 150], [3, 300], [4, 450], [5, 550], [7, 600], [14, 700], [30, 750], [180, 800], [365, 650], [730, 450]];
const LACT_NO_BF = [[0, 30], [2, 150], [4, 200], [7, 80], [14, 0]];

const ZONE_LEVELS = [0, 5, 16, 36, 71, 121];
const AWARE_ORDER = ['未察觉', '怀疑但未确认', '已确认怀孕', '已确认怀孕且知晓父亲'];

// 药物与道具（包括剧情里虚构的）的临时效果。记录里写“哪种效果 + 强弱”，这里换算成倍率；
// 设置里给某个药物/道具写死了数值时以设置为准。默认只在本周期内有效，下个周期恢复。
//   fertility 受精率（相当于临时改体质系数）｜implantation 着床率｜multiple 多排卵概率（多胎）｜ovulate 排卵药
const EFFECT_KIND_LABEL = { fertility: '受精率', implantation: '着床率', multiple: '多排卵概率' };
const EFFECT_TABLE = {
  fertility_up: ['fertility', { weak: 1.3, medium: 1.8, strong: 3, absolute: 100 }],
  fertility_down: ['fertility', { weak: 0.7, medium: 0.4, strong: 0.1, absolute: 0 }],
  implant_up: ['implantation', { weak: 1.2, medium: 1.5, strong: 2, absolute: 100 }],
  implant_down: ['implantation', { weak: 0.8, medium: 0.5, strong: 0.2, absolute: 0 }],
  multiple_up: ['multiple', { weak: 3, medium: 10, strong: 30, absolute: 1000 }],
  ovulate: ['ovulate', null],
};
// 排卵药：用药当天成为“排卵日前 N 天”
const OVULATE_DAYS_BEFORE = 3;

const DEV_TABLE = [
  [0, '受精卵刚完成着床，滋养层开始分泌 hCG，胚胎仅约 0.1–0.2mm'],
  [4, '孕囊形成，胚盘分化出三胚层，胚胎约 1–2mm'],
  [5, '神经管正在闭合，原始心管开始搏动，胚胎约 2–3mm'],
  [6, '阴道超声可见胎心搏动，肢芽出现，头臀长约 4–7mm'],
  [8, '主要器官快速形成，手指脚趾开始分开，头臀长约 1.6–2.3cm'],
  [10, '胚胎期结束、进入胎儿期，外生殖器开始分化，头臀长约 3–4cm'],
  [12, '可做 NT 检查，胎儿会吞咽、踢动（母体尚无感觉），身长约 6–7cm'],
  [14, '骨骼逐渐骨化，面部轮廓清晰，身长约 9–12cm'],
  [18, '胎动开始可被感知（初产约 18–20 周），听觉形成，体重约 200–300g'],
  [20, '可做系统排畸超声，皮肤覆盖胎脂，体重约 300–450g'],
  [24, '肺泡开始发育，具备一定体外存活能力，体重约 600–700g'],
  [28, '眼睑可睁开，皮下脂肪开始积累，体重约 1.0–1.2kg'],
  [32, '肺表面活性物质增加，多数胎位转为头位，体重约 1.7–2.0kg'],
  [37, '已足月，体重约 2.8–3.3kg，随时可能分娩'],
  [41, '已过预产期，胎盘功能可能下降，需评估引产'],
];
const SYMPTOM_TABLE = [
  [0, '尚无自觉症状，基础体温维持高温相'],
  [4, '月经推迟，可能有轻微乏力、乳房胀痛，验孕棒已可测出'],
  [6, '早孕反应出现：恶心/晨吐、嗜睡、尿频，乳晕颜色加深'],
  [9, '早孕反应达高峰：嗅觉敏感、食欲波动、情绪起伏'],
  [13, '早孕反应逐渐减轻，小腹开始微微隆起'],
  [18, '腹部隆起明显，可感到胎动，食欲回升'],
  [24, '宫底已过脐，胎动有力，偶有腰背酸痛'],
  [28, '腹部高隆，易疲倦、下肢水肿，偶有假性宫缩'],
  [34, '行动笨拙，胃部受压易烧心，呼吸稍促'],
  [36, '胎头入盆，尿频加重，假性宫缩增多，随时可能临产'],
];
const EGG_DEV_TABLE = [
  [0, '受精卵已附着，卵壳尚未形成'],
  [0.2, '卵壳开始形成，胚胎在卵内分裂'],
  [0.5, '卵壳逐渐钙化，腹部可摸到成串的卵'],
  [0.85, '卵已成熟，产卵在即'],
];

function createBioEngine(cfg, rngIn) {
  const U = cfg.user;
  const F = cfg.features || {};
  const rng = rngIn || defaultRng;
  const numOr = (v, d, lo, hi) => {
    const n = Number(v);
    return v !== null && v !== '' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  // 宫腔容积、超出部分每小时流出的比例、清洗清掉的比例（没填或填错时用默认值）
  const CAPACITY = (() => {
    const c = Number(cfg.output?.uterus_capacity_ml);
    return c > 0 && Number.isFinite(c) ? c : 25;
  })();
  const OVERFLOW_PER_H = numOr(cfg.contents?.overflow_per_hour, 0.2, 0, 1);
  const WASH_REMOVE = numOr(cfg.contents?.wash_remove, 0.95, 0, 1);

  // ---------------- 通用工具 ----------------
  const HOUR_MS = 3600000;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const round = (x, n = 2) => Math.round(x * 10 ** n) / 10 ** n;
  const pct = (x, n = 2) => `${round(x * 100, n).toFixed(n)}%`;
  const pad = n => String(n).padStart(2, '0');
  const clone = o => JSON.parse(JSON.stringify(o));
  const randInt = (a, b) => a + Math.floor(rng() * (b - a + 1));
  const d100 = () => round(rng() * 100, 2);
  function normal(mean, sd) {
    const u = Math.max(rng(), 1e-12);
    const v = rng();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function interp(table, x) {
    if (x <= table[0][0]) return table[0][1];
    for (let i = 1; i < table.length; i++) {
      const [x1, y1] = table[i];
      if (x <= x1) {
        const [x0, y0] = table[i - 1];
        return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
      }
    }
    return table[table.length - 1][1];
  }
  function pickWeighted(list) {
    const total = list.reduce((s, [w]) => s + w, 0);
    let r = rng() * total;
    for (const [w, v] of list) {
      if ((r -= w) < 0) return v;
    }
    return list[list.length - 1][1];
  }
  const oneLine = s => String(s ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  const cell = s => oneLine(s).replace(/[|｜]/g, '/');

  // ---------------- 时间 ----------------
  // 内部时间 = 自 1970-01-01 起的小时数（按 UTC 解释剧情时间，避免时区干扰）
  // 支持 2026-09-14 22:30、2026年9月14日（周一）晚上10点、1023-03-03 08:00（架空纪年换算后的数字）等
  function parseTime(s) {
    if (s === null || s === undefined || s === '') return null;
    if (typeof s === 'number') return isFinite(s) ? s : null;
    const m = String(s).match(/(\d{1,4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:([^\d]{0,12}?)(\d{1,2})\s*[:：时点](?:\s*(\d{1,2}))?)?/);
    if (!m) return null;
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    let hh = m[5] !== undefined ? +m[5] : 12;
    const mi = m[6] !== undefined ? +m[6] : 0;
    const filler = m[4] || '';
    if (m[5] !== undefined && hh < 12 && (/下午|晚上|傍晚|夜|pm/i.test(filler) || (/中午/.test(filler) && hh < 5))) hh += 12;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 24 || mi > 59) return null;
    const date = new Date(0);
    date.setUTCFullYear(y, mo - 1, d);
    date.setUTCHours(hh, mi, 0, 0);
    return date.getTime() / HOUR_MS;
  }
  function parts(h) {
    const d = new Date(Math.round(h * 60) * 60000);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
  }
  const dayStart = h => Math.floor(h / 24) * 24;
  // 剧情还没有给出具体日期时，按“剧情第 N 天”显示（fmtCtx = 当前正在处理的状态）
  let fmtCtx = null;
  const dateUnknown = () => !!fmtCtx && fmtCtx.timeKnown === false;
  const relDay = h => Math.floor((h - dayStart(fmtCtx.origin)) / 24) + 1;
  const fmtDate = h => {
    if (dateUnknown()) return `剧情第${relDay(h)}天`;
    const p = parts(h);
    return `${p.y}.${pad(p.mo)}.${pad(p.d)}`;
  };
  const fmtFull = h => {
    const p = parts(h);
    if (dateUnknown()) return `剧情第${relDay(h)}天 ${pad(p.h)}:${pad(p.mi)}`;
    return `${p.y}.${pad(p.mo)}.${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}`;
  };
  const fmtShort = h => {
    const p = parts(h);
    if (dateUnknown()) return `第${relDay(h)}天 ${pad(p.h)}:${pad(p.mi)}`;
    return `${pad(p.mo)}.${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}`;
  };
  const fmtIso = h => {
    const p = parts(h);
    if (dateUnknown()) return `剧情第${relDay(h)}天 ${pad(p.h)}:${pad(p.mi)}`;
    return `${p.y}-${pad(p.mo)}-${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}`;
  };
  const DEFAULT_ORIGIN = Date.UTC(2000, 0, 1, 8) / HOUR_MS; // 仅作内部计时基准，日期未知时不会显示
  // 日期确定后，把状态里所有时间整体平移（相对关系不变）
  function shiftState(st, d) {
    if (!d) return;
    const bump = (o, keys) => {
      if (!o) return;
      for (const k of keys) if (typeof o[k] === 'number') o[k] += d;
    };
    bump(st, ['origin', 'now', 'flowT']);
    bump(st.cycle, ['start', 'ov']);
    bump(st.fert, ['t', 'implantT']);
    if (st.fert) bump(st.fert.calc, ['ovT']);
    bump(st.preg, ['lmp', 'ov', 'implantT', 'edd', 'laborT', 'lossT']);
    if (st.preg) bump(st.preg.trace, ['ov']);
    bump(st.post, ['start', 'resume', 'weanT']);
    bump(st.lastBirth, ['t']);
    bump(st.prevCycle, ['end']);
    for (const arr of [st.deposits, st.acts, st.log]) for (const x of arr || []) bump(x, ['t']);
  }
  function anchorText(st) {
    fmtCtx = st;
    return st.timeKnown === false ? `未知日期（${fmtFull(st.now)}，故事尚未给出具体日期）` : fmtIso(st.now);
  }

  // ---------------- 个体参数 ----------------
  const ageAt = (st, t) => U.age + (t - st.origin) / (24 * 365.25);
  const isHuman = sp => !sp || /^\s*(人|人类|人族|普通人|human)\s*$/i.test(sp) || /人类/.test(sp);
  function profileOf(species) {
    if (!F.xeno || !species || isHuman(species)) return null;
    for (const p of cfg.species_profiles || []) {
      try {
        if (new RegExp(p.match, 'i').test(species)) return p;
      } catch (e) {
        /* 忽略非法正则 */
      }
    }
    return null;
  }
  const partnerCfg = p => (cfg.partners && cfg.partners[p]) || {};
  const speciesOf = (st, p) => partnerCfg(p).species || (st.partners[p] && st.partners[p].species) || '人类';
  function partnerFertility(st, p) {
    const o = partnerCfg(p);
    const prof = profileOf(speciesOf(st, p));
    let f = o.fertility ?? 1;
    if (prof && prof.fertility !== undefined) f *= prof.fertility;
    if (o.age) f *= interp(MALE_AGE_FACTOR, o.age);
    return Math.max(0, f);
  }
  function partnerVolume(st, p) {
    const o = partnerCfg(p);
    if (o.volume_ml) return o.volume_ml;
    const prof = profileOf(speciesOf(st, p));
    return (prof && prof.volume_ml) || DEFAULT_VOLUME_ML;
  }
  const contraInfo = m => CONTRA[m] || CONTRA.none;
  const contraFactor = m => {
    if (!m || m === 'none' || !CONTRA[m]) return 1;
    const rate = U.contraception_use === 'perfect' ? CONTRA[m].perfect : CONTRA[m].annual;
    return perCycleRisk(rate) / perCycleRisk(CONTRA.none.annual);
  };
  const expectedImplant = (age, m = 1) => clamp(interp(IMPLANT_BY_AGE, age) * (U.implantation_factor ?? 1) * m, 0, 0.98) * EXPECTED_IMPLANT_SURVIVAL;
  const implantProb = (age, day, m = 1) => clamp(interp(IMPLANT_BY_AGE, age) * (U.implantation_factor ?? 1) * m * (1 - (EARLY_LOSS_BY_DAY[day] ?? 0.5)), 0, 0.98);

  // ---------------- 药物与道具的临时效果 ----------------
  const ITEMS = Array.isArray(cfg.items) ? cfg.items.filter(x => x && x.match && x.kind) : [];
  const effectsOf = st => (Array.isArray(st.effects) ? st.effects : []);
  /** 当前周期里正在起作用的效果 */
  const activeEffects = st => (st.cycle ? effectsOf(st).filter(e => e.n <= st.cycle.n && st.cycle.n <= e.end) : []);
  /** 某一类效果的总倍率（没有则为 1） */
  const effMult = (st, kind) => activeEffects(st).filter(e => e.kind === kind).reduce((m, e) => m * e.mult, 1);
  const multText = m => (m >= 100 ? '拉到最高' : m === 0 ? '降为 0' : `×${round(m, 2)}`);
  const effectLabel = e => `${EFFECT_KIND_LABEL[e.kind] || e.kind} ${multText(e.mult)}`;
  function effectsText(st) {
    const c = st.cycle;
    return activeEffects(st)
      .map(e => `${e.name}（${effectLabel(e)}，${e.end > c.n ? `还会持续 ${e.end - c.n} 个周期` : '本周期内有效'}）`)
      .join('、');
  }

  // ---------------- 日志 ----------------
  function log(st, t, text, notes) {
    st.log.push({ t, text });
    if (st.log.length > 40) st.log.splice(0, st.log.length - 40);
    if (notes) notes.push(text);
  }

  // ---------------- 周期 ----------------
  function makeCycle(st, start, lenOverride) {
    let len = lenOverride || U.cycle_length || 28;
    let luteal = 14;
    if (U.cycle_variation && !lenOverride) {
      len = clamp(Math.round(normal(len, 1.5)), Math.max(21, len - 4), Math.min(40, len + 4));
      luteal = clamp(Math.round(normal(14, 1)), 12, 16);
    }
    luteal = Math.min(luteal, len - 7);
    const ovDay = len - luteal; // 排卵发生在周期第 ovDay 天
    st.cycleNo = (st.cycleNo || 0) + 1;
    return { n: st.cycleNo, start, len, luteal, ov: start + (ovDay - 1) * 24 + randInt(0, 23), resolved: false, ecDelay: 0 };
  }
  const cycleEnd = c => c.start + c.len * 24;
  const cycleDay = (c, t) => Math.floor((t - c.start) / 24) + 1;

  function initState(t0, seed) {
    const st = {
      v: 2,
      origin: t0,
      now: t0,
      cycleNo: 0,
      cycle: null,
      fert: null,
      preg: null,
      post: null,
      deposits: [],
      acts: [],
      partners: {},
      contra: U.contraception || 'none',
      aware: '无',
      fatherKnown: false,
      births: 0,
      zones: {},
      log: [],
    };
    seed = seed || {};
    if (Number.isFinite(seed.births)) st.births = seed.births;
    if (seed.pregnant && seed.gaDays > 0) {
      const fathers = (seed.fathers && seed.fathers.length ? seed.fathers : ['未知']).slice();
      const count = Math.max(1, seed.count || fathers.length || 1);
      const fetuses = [];
      for (let i = 0; i < count; i++) {
        const father = fathers[Math.min(i, fathers.length - 1)];
        fetuses.push({ father, race: speciesOf(st, father), sex: rng() < MALE_RATE ? '男' : '女' });
      }
      const lmp = t0 - seed.gaDays * 24;
      st.preg = buildPregnancy(st, { lmp, ov: lmp + 13 * 24, fetuses, trace: { legacy: true } });
      st.aware = AWARE_ORDER.includes(seed.aware) ? seed.aware : '未察觉';
      log(st, t0, `沿用旧面板：已孕 ${Math.floor(seed.gaDays / 7)}周+${seed.gaDays % 7}天`);
      return st;
    }
    const len = U.cycle_length || 28;
    let day = seed.cycleDay || U.start_cycle_day || randInt(1, len);
    day = clamp(day, 1, 45);
    st.cycle = makeCycle(st, dayStart(t0) - (day - 1) * 24);
    if (st.cycle.len < day) st.cycle.len = day + 1;
    if (st.cycle.ov + POST_OV_H <= t0) {
      st.cycle.resolved = true;
      st.fert = { t: st.cycle.ov, result: 'none', calc: null };
    }
    log(st, t0, `建档：周期第 ${day} 天`);
    return st;
  }

  // ---------------- 受精计算 ----------------
  function computeFertility(st, ovT) {
    const per = {};
    for (const d of st.deposits) {
      const h = d.t - ovT;
      let w;
      if (h > POST_OV_H) w = 0;
      else if (h >= 0) w = 1 - h / POST_OV_H;
      else w = interp(TIMING_W, -h / 24);
      if (w <= 0) continue;
      const e = d.eff * (d.keep ?? 1) * w * partnerFertility(st, d.p);
      if (e > 0) per[d.p] = (per[d.p] || 0) + e;
    }
    const S = Object.values(per).reduce((a, b) => a + b, 0);
    const age = ageAt(st, ovT);
    const peak = interp(FERT_PEAK_BY_AGE, age);
    const contra = contraFactor(st.contra);
    const L = S > 0 ? (1 - Math.exp(-S / LOAD_K)) / LOAD_NORM : 0;
    const constitution = (U.constitution ?? 1) * effMult(st, 'fertility'); // 药效临时改变体质系数
    const pFert = clamp(peak * constitution * contra * L, 0, 0.97);
    const pImpl = expectedImplant(age, effMult(st, 'implantation'));
    const list = Object.entries(per)
      .sort((a, b) => b[1] - a[1])
      .map(([p, e]) => ({ p, e: round(e, 3), share: e / S, pFert: (pFert * e) / S, pConc: ((pFert * e) / S) * pImpl }));
    return { ovT, S: round(S, 3), L: round(L, 3), peak, age: round(age, 1), constitution, contra, contraName: contraInfo(st.contra).name, pFert, pImpl, pConc: pFert * pImpl, parts: list };
  }

  function pickFather(calcParts) {
    const r = d100();
    let acc = 0;
    for (const p of calcParts) {
      const lo = acc;
      acc += p.share * 100;
      if (r < acc) return { p: p.p, r, lo: round(lo, 2), hi: round(acc, 2) };
    }
    const last = calcParts[calcParts.length - 1];
    return { p: last.p, r, lo: round(100 - last.share * 100, 2), hi: 100 };
  }

  function resolveFertilization(st, notes) {
    const c = st.cycle;
    const calc = computeFertility(st, c.ov);
    c.resolved = true;
    const f = { t: c.ov, calc, oocytes: 1, rolls: [], embryos: [], result: 'none' };
    st.fert = f;
    if (calc.S <= 0 || calc.pFert <= 0) {
      if (calc.S > 0) log(st, c.ov, `🎲 受精判定（${fmtShort(c.ov)} 排卵）：受精率 0%，未受精`, notes);
      return;
    }
    const age = calc.age;
    const p2 = clamp((cfg.twins?.multiple_ovulation_rate ?? 0.025) * interp(MULTI_OV_AGE_MULT, age) * effMult(st, 'multiple'), 0, 0.9);
    const p3 = p2 * 0.02;
    const r0 = rng();
    f.oocytes = r0 < p3 ? 3 : r0 < p3 + p2 ? 2 : 1;
    for (let i = 0; i < f.oocytes; i++) {
      const r = d100();
      const ok = r < calc.pFert * 100;
      const roll = { r, ok };
      if (ok) {
        const fa = pickFather(calc.parts);
        Object.assign(roll, { father: fa.p, fr: fa.r, lo: fa.lo, hi: fa.hi });
        f.embryos.push({ father: fa.p });
      }
      f.rolls.push(roll);
    }
    const tag = f.oocytes > 1 ? `（本周期排出 ${f.oocytes} 枚卵子）` : '';
    const rollTxt = f.rolls
      .map(r => `D100=${r.r.toFixed(2)}${r.ok ? `→受精，父系D100=${r.fr.toFixed(2)}→${r.father}` : '→未受精'}`)
      .join('；');
    if (!f.embryos.length) {
      f.result = 'failed';
      log(st, c.ov, `🎲 受精判定（${fmtShort(c.ov)} 排卵）${tag}：受精率 ${pct(calc.pFert)}，${rollTxt}`, notes);
      return;
    }
    // 异种胎数表：由首个受精者的种族档案决定
    const prof = profileOf(speciesOf(st, f.embryos[0].father));
    if (prof && prof.litter) {
      const pick = pickWeighted(prof.litter);
      const n = Array.isArray(pick) ? randInt(pick[0], pick[1]) : pick;
      const compat = calc.parts.filter(x => profileOf(speciesOf(st, x.p)) === prof);
      const total = compat.reduce((s, x) => s + x.share, 0) || 1;
      const norm = compat.map(x => ({ ...x, share: x.share / total }));
      f.embryos = [];
      for (let i = 0; i < n; i++) f.embryos.push({ father: pickFather(norm).p });
      f.litter = { profile: prof.name, n };
    }
    for (const e of f.embryos) {
      const eprof = profileOf(speciesOf(st, e.father));
      e.sex = rng() < (eprof?.male_rate ?? MALE_RATE) ? '男' : '女';
      e.race = childRace(st, e.father);
    }
    f.result = 'fertilized';
    f.implantDay = pickWeighted(IMPLANT_DAY_DIST.map(([d, p]) => [p, d]));
    f.implantT = c.ov + f.implantDay * 24 + randInt(0, 12);
    f.implantResolved = false;
    const litterTxt = f.litter ? `；${f.litter.profile}胎数表→${f.litter.n}` : '';
    log(st, c.ov, `🎲 受精判定（${fmtShort(c.ov)} 排卵）${tag}：受精率 ${pct(calc.pFert)}，${rollTxt}${litterTxt}`, notes);
  }

  function childRace(st, father) {
    const fs = speciesOf(st, father);
    const ms = U.species || '人类';
    if (!F.xeno) return fs || ms;
    if (fs === ms || (isHuman(fs) && isHuman(ms))) return ms;
    const r = d100();
    let table;
    if (isHuman(ms)) table = [45, 75];
    else if (isHuman(fs)) table = [55, 80];
    else table = [35, 65];
    if (r < table[0]) return ms;
    if (r < table[1]) return fs;
    return `混血（${ms}×${fs}）`;
  }

  function resolveImplantation(st, notes) {
    const f = st.fert;
    f.implantResolved = true;
    const age = ageAt(st, f.implantT);
    const p = implantProb(age, f.implantDay, effMult(st, 'implantation'));
    f.implP = p;
    const rolls = [];
    if (f.litter) {
      // 异种胎数表给出的是最终胎数：整窝只判定一次
      const r = d100();
      for (const e of f.embryos) {
        e.ir = r;
        e.ok = r < p * 100;
      }
      rolls.push(`整窝 D100=${r.toFixed(2)}→${r < p * 100 ? '成功' : '失败'}`);
    } else {
      for (const e of f.embryos) {
        e.ir = d100();
        e.ok = e.ir < p * 100;
        rolls.push(`D100=${e.ir.toFixed(2)}→${e.ok ? '成功' : '失败'}`);
      }
    }
    const survivors = f.embryos.filter(e => e.ok);
    const head = `🎲 着床判定（排卵后第 ${f.implantDay} 天）：着床率 ${pct(p)}，`;
    if (!survivors.length) {
      f.result = 'implant_failed';
      log(st, f.implantT, `${head}${rolls.join('；')}，胚胎未能着床，月经将如期来潮`, notes);
      return;
    }
    // 同卵分裂
    const fetuses = [];
    for (const e of survivors) {
      fetuses.push({ father: e.father, race: e.race, sex: e.sex });
      if (rng() < (cfg.twins?.monozygotic_rate ?? 0.004)) {
        fetuses.push({ father: e.father, race: e.race, sex: e.sex, mz: true });
        fetuses[fetuses.length - 2].mz = true;
      }
    }
    f.result = 'implanted';
    st.preg = buildPregnancy(st, { lmp: st.cycle.start, ov: f.t, implantT: f.implantT, fetuses, trace: f });
    st.cycle = null;
    st.fert = null;
    st.aware = '未察觉';
    st.fatherKnown = false;
    log(st, f.implantT, `${head}${rolls.join('；')}，着床成功：${fetusSummary(st.preg)}`, notes);
  }

  function buildPregnancy(st, { lmp, ov, implantT, fetuses, trace }) {
    const n = fetuses.length;
    const prof = profileOf(speciesOf(st, fetuses[0].father));
    let laborT;
    let edd;
    if (prof && prof.gestation_days) {
      edd = ov + prof.gestation_days * 24;
      laborT = ov + prof.gestation_days * clamp(normal(1, 0.03), 0.9, 1.1) * 24;
    } else {
      edd = lmp + 280 * 24;
      const [m, sd, lo, hi] = n <= 1 ? [280, 8, 259, 294] : n === 2 ? [250, 12, 220, 273] : n === 3 ? [225, 12, 196, 252] : [210, 12, 182, 238];
      laborT = lmp + clamp(Math.round(normal(m, sd)), lo, hi) * 24 + randInt(0, 23);
    }
    const preg = {
      lmp,
      ov,
      implantT: implantT ?? ov + 9 * 24,
      fetuses,
      edd,
      laborT,
      laborStarted: false,
      oviparous: !!(prof && prof.oviparous),
      profile: prof ? prof.name : null,
      candidates: trace && trace.calc ? trace.calc.parts.map(x => x.p) : [...new Set(fetuses.map(f => f.father))],
      trace: trace ? slimTrace(trace) : null,
    };
    if (F.miscarriage && !prof) {
      const pm = interp(MISCARRIAGE_BY_AGE, ageAt(st, ov));
      const r = d100();
      preg.missRoll = { p: pm, r };
      if (r < pm * 100) preg.lossT = lmp + randInt(6 * 7, 12 * 7) * 24 + randInt(0, 23);
    }
    return preg;
  }
  function slimTrace(f) {
    if (f.legacy) return { legacy: true };
    return {
      ov: f.t,
      pFert: f.calc ? f.calc.pFert : null,
      parts: f.calc ? f.calc.parts.map(x => ({ p: x.p, share: x.share })) : [],
      oocytes: f.oocytes,
      rolls: f.rolls,
      implantDay: f.implantDay,
      implP: f.implP,
      litter: f.litter || null,
      irs: (f.embryos || []).map(e => e.ir),
    };
  }

  function fetusParts(preg, noFather) {
    const n = preg.fetuses.length;
    const label = preg.oviparous ? `${n} 枚卵` : n === 1 ? '单胎' : n === 2 ? '双胎' : n === 3 ? '三胎' : `${n}胎`;
    const fathers = [...new Set(preg.fetuses.map(f => f.father))];
    let kids;
    if (n > 6) {
      const races = [...new Set(preg.fetuses.map(f => f.race))].join('/');
      kids = `全为${races}${noFather ? '' : `，父：${fathers.map(fa => `${fa}×${preg.fetuses.filter(x => x.father === fa).length}`).join('、')}`}`;
    } else {
      kids = preg.fetuses.map((f, i) => `子${i + 1}：${f.race} ${f.sex}${fathers.length > 1 && !noFather ? `（父：${f.father}）` : ''}${f.mz ? '〔同卵〕' : ''}`).join('，');
    }
    return { label, kids };
  }
  function fetusSummary(preg) {
    const { label, kids } = fetusParts(preg);
    return `${label}；${kids}`;
  }

  function deliver(st, t, notes, auto) {
    const p = st.preg;
    const gaDays = Math.floor((t - p.lmp) / 24);
    st.births += 1;
    const count = p.fetuses.length;
    st.lastBirth = { t, count, fathers: [...new Set(p.fetuses.map(f => f.father))], ga: gaDays, oviparous: p.oviparous };
    st.post = { kind: 'birth', start: t, count, breastfeeding: !p.oviparous, weanT: null, milkAtWean: 0, resume: t + (p.oviparous ? randInt(20, 40) : randInt(150, 270)) * 24, resumed: false };
    st.preg = null;
    st.cycle = null;
    st.fert = null;
    st.aware = '无';
    st.fatherKnown = false;
    const what = p.oviparous ? `产下 ${count} 枚卵` : `分娩（${count === 1 ? '单胎' : `${count}胎`}）`;
    log(st, t, `${auto ? '⏩ 剧情跳过，系统记为已' : '👶 '}${what}，孕 ${Math.floor(gaDays / 7)}周+${gaDays % 7}天，累计生产 ${st.births} 次`, notes);
  }
  function endPregnancy(st, t, kind, notes) {
    const gaDays = Math.floor((t - st.preg.lmp) / 24);
    st.preg = null;
    st.fert = null;
    st.cycle = null;
    st.post = { kind, start: t, count: 0, breastfeeding: false, resume: t + randInt(3, 14) * 24, resumed: false };
    st.aware = '无';
    st.fatherKnown = false;
    log(st, t, `💔 妊娠终止（${kind === 'abortion' ? '人工流产' : '自然流产'}），孕 ${Math.floor(gaDays / 7)}周+${gaDays % 7}天`, notes);
  }

  // ---------------- 时间推进 ----------------
  const AUTO_BIRTH_AFTER_H = 72;
  function nextScheduled(st) {
    const c = [];
    if (st.preg) {
      if (st.preg.lossT) c.push([st.preg.lossT, 'loss']);
      if (!st.preg.laborStarted) c.push([st.preg.laborT, 'labor']);
      else if (F.auto_birth !== false) c.push([st.preg.laborT + AUTO_BIRTH_AFTER_H, 'autobirth']);
    } else if (!st.cycle && st.post) {
      c.push([st.post.resume, 'resume']);
    } else if (st.cycle) {
      const cy = st.cycle;
      if (!cy.resolved) c.push([cy.ov + POST_OV_H, 'fert']);
      else if (st.fert && st.fert.result === 'fertilized' && !st.fert.implantResolved) c.push([st.fert.implantT, 'implant']);
      else c.push([cycleEnd(cy), 'newcycle']);
    }
    c.sort((a, b) => a[0] - b[0]);
    return c[0] || null;
  }
  function cycleResultText(f) {
    if (!f || f.result === 'none') return '无受孕机会';
    if (f.result === 'failed') return `受精率 ${pct(f.calc.pFert)}，未受精`;
    if (f.result === 'implant_failed') return `已受精，着床率 ${pct(f.implP)}，未着床`;
    if (f.result === 'stopped') return f.text || '中途终止';
    return '—';
  }
  function advanceTo(st, T, notes) {
    for (let guard = 0; guard < 3000; guard++) {
      const nx = nextScheduled(st);
      if (!nx || nx[0] > T) break;
      const [t, kind] = nx;
      flowTo(st, t);
      st.now = Math.max(st.now, t);
      if (kind === 'fert') resolveFertilization(st, notes);
      else if (kind === 'implant') resolveImplantation(st, notes);
      else if (kind === 'newcycle') {
        const prev = st.cycle;
        st.prevCycle = { n: prev.n, end: cycleEnd(prev), result: cycleResultText(st.fert) };
        st.cycle = makeCycle(st, cycleEnd(prev));
        st.fert = null;
      } else if (kind === 'resume') {
        st.post.resumed = true;
        st.cycle = makeCycle(st, st.post.resume);
        st.fert = null;
        log(st, t, '🌙 月经周期恢复', notes);
      } else if (kind === 'labor') {
        st.preg.laborStarted = true;
        log(st, t, `⚠ 已临产：规律宫缩开始（孕 ${Math.floor((t - st.preg.lmp) / 24 / 7)} 周）`, notes);
      } else if (kind === 'autobirth') deliver(st, st.preg.laborT + 12, notes, true);
      else if (kind === 'loss') endPregnancy(st, t, 'miscarriage', notes);
    }
    flowTo(st, T);
    st.now = Math.max(st.now, T);
  }

  // ---------------- 解析结果规范化 ----------------
  const pickEnum = (v, allowed, fallback, synonyms = {}) => {
    const s = String(v ?? '').trim().toLowerCase();
    if (allowed.includes(s)) return s;
    for (const [k, re] of Object.entries(synonyms)) if (re.test(s)) return k;
    return fallback;
  };
  function normalizeEvent(e) {
    const act = pickEnum(e.act, ['vaginal', 'anal', 'oral', 'manual', 'insemination', 'other'], 'vaginal', {
      insemination: /授精|注入|灌入|倒入|倒进|推进|注射|针筒|滴管|insemin|syringe/,
      anal: /肛|后庭/,
      oral: /口/,
      manual: /手|指/,
    });
    let ejac = pickEnum(e.ejaculation, ['uterus', 'deep', 'inside', 'vulva', 'outside', 'none', 'anal', 'oral', 'unknown'], 'unknown', {
      uterus: /宫内|子宫|宫交|宫颈口内|uter/,
      deep: /深处|宫颈|deep|cervix/,
      outside: /体外|外射|拔出|身上|脸上|outside|external|withdraw/,
      vulva: /外阴|阴唇|入口|vulva|labia/,
      inside: /内射|体内|里面|中出|inside|internal|creampie|vagina/,
      none: /未射|没射|no/,
    });
    if (act === 'insemination') {
      // 注入精液：ejac 表示送到哪里；没写清楚就按送进阴道
      if (ejac === 'unknown') ejac = 'inside';
      if (['anal', 'oral'].includes(ejac)) ejac = 'outside';
    } else if (act !== 'vaginal' && ['uterus', 'deep', 'inside', 'unknown'].includes(ejac)) ejac = act === 'anal' ? 'anal' : act === 'oral' ? 'oral' : 'outside';
    const condom = act === 'insemination' ? 'none' : pickEnum(e.condom, ['none', 'intact', 'broken', 'removed'], 'none', { intact: /戴套|安全套|避孕套/, broken: /破|滑脱/, removed: /摘/ });
    const after = pickEnum(e.after, ['none', 'washed', 'retained'], 'none', { washed: /洗|清理/, retained: /堵|保持/ });
    const volume = pickEnum(e.volume, ['small', 'normal', 'large', 'huge', 'unknown'], 'unknown', { small: /少|一点/, large: /多|大量/, huge: /满|溢|超/ });
    const vml = Number(e.volume_ml);
    const age = e.semen_age_hours === null || e.semen_age_hours === undefined || e.semen_age_hours === '' ? NaN : Number(e.semen_age_hours);
    return {
      t: parseTime(e.time),
      partner: oneLine(e.partner || '未知对象').slice(0, 30) || '未知对象',
      species: oneLine(e.species || '').slice(0, 30),
      act,
      ejac,
      condom,
      after,
      volume,
      volume_ml: Number.isFinite(vml) && vml > 0 ? Math.min(vml, 2000) : null,
      count: clamp(Math.round(Number(e.count) || 1), 1, 20),
      until: parseTime(e.repeat_daily_until),
      age: act === 'insemination' && Number.isFinite(age) && age >= 0 ? Math.min(age, 24 * 365) : null, // 精液离体多久才注入（小时）
      aware: !(e.aware === false || /^(false|no|否|不知|不知情|未察觉)/i.test(String(e.aware ?? '').trim())), // 她本人是否知道精液进入了体内
    };
  }

  function applySex(st, ev, notes) {
    const name = ev.partner;
    if (!st.partners[name]) st.partners[name] = { species: ev.species || '人类' };
    else if (ev.species && !isHuman(ev.species)) st.partners[name].species = ev.species;
    let raw = 0;
    if (!['none'].includes(ev.ejac)) {
      if (ev.volume_ml) raw = ev.volume_ml;
      else {
        const base = partnerVolume(st, name) * VOLUME_MULT[ev.volume];
        let sum = 0;
        for (let i = 0; i < ev.count; i++) sum += base * Math.pow(0.6, i);
        const recent = st.acts.filter(a => a.p === name && a.raw > 0 && a.t <= ev.t && a.t > ev.t - 24).length;
        raw = sum * Math.max(0.35, Math.pow(0.75, recent));
      }
    }
    const placed = raw * SITE_FACTOR[ev.ejac] * CONDOM_FACTOR[ev.condom] * AFTER_FACTOR[ev.after];
    const fresh = ev.act === 'insemination' ? semenFreshness(ev.age) : 1;
    let eff = placed * fresh;
    const preEjac = ev.act === 'vaginal' && ['none', 'removed'].includes(ev.condom) && !['uterus', 'deep', 'inside', 'unknown'].includes(ev.ejac);
    if (preEjac) eff += PRE_EJAC_ML;
    eff = round(eff, 3);
    const act = { t: ev.t, p: name, act: ev.act, ejac: ev.ejac, condom: ev.condom, raw: round(raw, 2), eff };
    if (ev.act === 'insemination' && ev.age !== null) act.age = round(ev.age, 1);
    if (ev.aware === false) act.unaware = true;
    st.acts.push(act);
    // pre：在体外放过的精液注入前的量（活性的底数；精液明细里据此显示活性偏低）
    const dep = { t: ev.t, p: name, eff, raw: round(raw, 2) };
    if (fresh < 1 && placed > 0) dep.pre = round(placed, 3);
    if (ev.aware === false) dep.unaware = true;
    if (eff > 0 || dep.pre) st.deposits.push(dep);
  }

  function applyEc(st, ev, notes) {
    const c = st.cycle;
    const type = /upa|ulipristal|醋酸乌利司他|艾拉|ella/i.test(ev.type || '') ? 'UPA' : 'LNG';
    const label = type === 'UPA' ? '醋酸乌利司他' : '左炔诺孕酮';
    if (!c || c.resolved || st.preg) {
      log(st, ev.t, `💊 服用紧急避孕药（${label}）：已过排卵/非排卵前期，对本周期几乎无效`, notes);
      return;
    }
    const lead = c.ov - ev.t;
    let p;
    if (type === 'UPA') p = lead >= 72 ? 0.95 : lead >= 24 ? 0.8 : lead >= 12 ? 0.5 : 0;
    else p = lead >= 72 ? 0.9 : lead >= 36 ? 0.5 : 0;
    const r = d100();
    if (r < p * 100) {
      const delay = randInt(5, 7);
      c.ov += delay * 24;
      c.len += delay;
      c.ecDelay += delay;
      log(st, ev.t, `💊 紧急避孕（${label}）：成功推迟排卵 ${delay} 天（有效率 ${pct(p, 0)}，D100=${r.toFixed(2)}），下次月经相应推迟`, notes);
    } else {
      log(st, ev.t, `💊 紧急避孕（${label}）：未能阻止排卵（距排卵约 ${Math.max(0, Math.round(lead))} 小时，有效率 ${pct(p, 0)}，D100=${r.toFixed(2)}）`, notes);
    }
  }

  // ---------------- 用药 / 用道具 ----------------
  function normalizeEffect(e) {
    const name = oneLine(e?.name || '').slice(0, 30) || '不明药物';
    const type = pickEnum(e?.effect ?? e?.type, Object.keys(EFFECT_TABLE), '', {
      ovulate: /排卵|催卵|促排|ovul/,
      multiple_up: /多胎|多子|双胎|multi|twin/,
      implant_down: /着床.*(难|降|低|阻)|阻.*着床/,
      implant_up: /着床|安胎|implant/,
      fertility_down: /避孕|不孕|绝育|难.*受[精孕]|降低|抑制/,
      fertility_up: /受孕|助孕|催孕|易孕|受精|fertil/,
    });
    const strength = pickEnum(e?.strength, ['weak', 'medium', 'strong', 'absolute'], 'medium', { absolute: /必定|一定|绝对|百分百|100/, strong: /强|烈|很|大/, weak: /弱|轻|微|小/ });
    return { name, type, strength, t: parseTime(e?.time) };
  }
  /** 设置里给这个药物/道具写死的效果（按名字包含关系匹配） */
  function findItem(name) {
    const n = String(name).toLowerCase();
    return ITEMS.find(it => {
      const m = String(it.match).toLowerCase();
      return m && (n.includes(m) || m.includes(n));
    });
  }
  function applyEffect(st, ev, notes) {
    const item = findItem(ev.name);
    let kind;
    let mult;
    let cycles = 1;
    let days = OVULATE_DAYS_BEFORE;
    if (item) {
      kind = item.kind;
      mult = Number(item.mult);
      cycles = clamp(Math.round(Number(item.cycles) || 1), 1, 99);
      if (kind === 'ovulate' && Number.isFinite(mult) && mult >= 0) days = Math.min(mult, 30);
    } else if (EFFECT_TABLE[ev.type]) {
      kind = EFFECT_TABLE[ev.type][0];
      mult = EFFECT_TABLE[ev.type][1]?.[ev.strength];
    } else {
      log(st, ev.t, `（${ev.name}：没有写明是哪种效果，未生效）`);
      return;
    }
    if (kind === 'ovulate') return induceOvulation(st, ev.t, ev.name, days, notes);
    if (!EFFECT_KIND_LABEL[kind] || !Number.isFinite(mult) || mult < 0) {
      log(st, ev.t, `（${ev.name}：效果设置不对，未生效）`);
      return;
    }
    if (st.preg) {
      log(st, ev.t, `（${ev.name}：已经怀孕，对这次妊娠没有影响）`);
      return;
    }
    // 作用在当前周期；还没恢复周期（产后等）时作用在下一个周期
    const n = st.cycle ? st.cycle.n : (st.cycleNo || 0) + 1;
    const eff = { name: ev.name, kind, mult: round(mult, 3), t: ev.t, n, end: n + cycles - 1 };
    // 同一种药重复记录时只算一次（刷新），不叠加
    st.effects = effectsOf(st).filter(x => !(x.name === eff.name && x.kind === kind));
    st.effects.push(eff);
    const late = kind !== 'implantation' && st.cycle && st.cycle.resolved ? '（本周期已经排过卵，这次的受精判定不受影响）' : '';
    log(st, ev.t, `💊 ${ev.name}：${effectLabel(eff)}，${cycles > 1 ? `持续 ${cycles} 个周期` : '本周期内有效，下个周期恢复'}${late}`, notes);
  }
  /** 排卵药：用药当天成为排卵日前 days 天（排卵定在 days 天后）；本周期已经排过卵的会再排一次 */
  function induceOvulation(st, t, name, days, notes) {
    if (st.preg) {
      log(st, t, `（${name}：已经怀孕，排卵药无效）`);
      return;
    }
    const f = st.fert;
    if (st.cycle && f && f.result === 'fertilized' && !f.implantResolved) {
      log(st, t, `（${name}：已有受精卵等待着床，排卵药无效）`);
      return;
    }
    if (!st.cycle) {
      // 产后、流产后还没恢复周期：从今天起恢复
      if (st.post) st.post.resumed = true;
      st.cycle = makeCycle(st, dayStart(t));
    }
    const c = st.cycle;
    const again = c.resolved;
    c.ov = t + days * 24;
    c.resolved = false;
    c.ecDelay = 0;
    c.induced = name;
    c.len = cycleDay(c, c.ov) + c.luteal; // 黄体期长度不变，周期长度跟着排卵日走
    st.fert = null;
    log(st, t, `💊 ${name}：${days > 0 ? `今天成为排卵日前 ${round(days, 1)} 天，` : ''}排卵定在 ${fmtShort(c.ov)}${again ? '（本周期再排一次卵）' : ''}`, notes);
  }

  const END_LABEL = { birth: '分娩', miscarriage: '流产', abortion: '人工流产', removal: '取出卵子/胚胎' };
  // 剧情里终止：清掉这次怀孕（或这个周期的卵子、受精卵），从此刻开始新的周期
  function stopToNewCycle(st, t, what, notes) {
    st.prevCycle = { n: st.cycle ? st.cycle.n : st.cycleNo, end: t, result: what };
    st.preg = null;
    st.post = null;
    st.fert = null;
    st.cycle = makeCycle(st, t);
    st.aware = '无';
    st.fatherKnown = false;
  }
  function applyPregEnd(st, ev, notes) {
    const label = END_LABEL[ev.type] || '流产';
    if (st.preg) {
      const gaDays = Math.floor((ev.t - st.preg.lmp) / 24);
      if (ev.type === 'birth' && (gaDays >= 140 || st.preg.oviparous)) {
        deliver(st, ev.t, notes, false);
        return;
      }
      const ga = `孕 ${Math.floor(gaDays / 7)}周+${gaDays % 7}天`;
      stopToNewCycle(st, ev.t, `妊娠终止（${ev.type === 'birth' ? '流产' : label}，${ga}）`, notes);
      log(st, ev.t, `💔 妊娠终止（${ev.type === 'birth' ? '流产' : label}），${ga}，进入新的周期`, notes);
      return;
    }
    const c = st.cycle;
    const f = st.fert;
    const pending = c && f && f.result === 'fertilized' && !f.implantResolved;
    if (ev.type === 'birth' || !c || (!pending && ev.type !== 'removal')) {
      log(st, ev.t, `（忽略：剧情描写了${label}，但档案中未怀孕${!c && ev.type === 'removal' ? '，目前也没有排卵周期' : ''}）`);
      return;
    }
    const what = pending ? `取出了尚未着床的受精卵（${f.embryos.length} 枚）` : ev.t >= c.ov ? '取出了本周期排出的卵子' : '从卵泡中取出了卵子';
    stopToNewCycle(st, ev.t, `中途终止：${what}`, notes);
    log(st, ev.t, `🩺 ${ev.type === 'removal' ? '' : `${label}：`}${what}，本周期终止，进入新的周期`, notes);
  }

  function applyBreastfeeding(st, bf, t, notes) {
    const p = st.post;
    if (!p || p.kind !== 'birth' || bf === null || bf === undefined) return;
    if (!bf && p.breastfeeding) {
      p.milkAtWean = milkAt(st, t).ml - (U.base_lactation_ml || 0);
      p.breastfeeding = false;
      p.weanT = t;
      if (!p.resumed) p.resume = Math.min(p.resume, t + randInt(14, 42) * 24);
      log(st, t, '🍼 停止哺乳，泌乳将在约两周内回退', notes);
    } else if (bf && !p.breastfeeding && !p.weanT) {
      p.breastfeeding = true;
    }
  }

  function updateAwareness(st, aw, notes) {
    if (!st.preg) {
      st.aware = '无';
      return;
    }
    const gaDays = (st.now - st.preg.lmp) / 24;
    let lvl = Math.max(0, AWARE_ORDER.indexOf(st.aware));
    if (aw.suspects) lvl = Math.max(lvl, 1);
    if (aw.confirmed) {
      if (gaDays >= 26) lvl = Math.max(lvl, 2);
      else log(st, st.now, '（剧情中尝试验孕，但 hCG 尚低于可检测水平）');
    }
    if (aw.father_known) st.fatherKnown = true;
    if (gaDays >= 20 * 7) lvl = Math.max(lvl, 2);
    if (lvl >= 2 && st.preg.candidates.length === 1) st.fatherKnown = true;
    if (lvl >= 2 && st.fatherKnown) lvl = 3;
    const next = AWARE_ORDER[lvl];
    if (next !== st.aware) log(st, st.now, `🧠 意识状态：${st.aware} → ${next}`, notes);
    st.aware = next;
  }

  // ---------------- 主入口：结算一段剧情 ----------------
  /**
   * @param prev 上一楼的状态（没有则为 null，会自动建档）
   * @param parsed 解析模型输出的 JSON
   * @param opts { seed, storyTime, anchor }  storyTime = 正文 AI 在回复末尾给出的剧情时间（最优先）；
   *             anchor = 其他角色的当前时间 {now, timeKnown, origin}，给中途登记的新角色建档用
   */
  function step(prev, parsed, opts = {}) {
    parsed = parsed || {};
    const notes = [];
    const rawEvents = (Array.isArray(parsed.events) ? parsed.events : []).map(normalizeEvent);
    const elapsed = Math.max(0, Number(parsed.elapsed_hours) || 0);
    const tagNow = parseTime(opts.storyTime);
    const parsedNow = parseTime(parsed.now);
    const givenNow = tagNow ?? parsedNow;
    let st = prev ? clone(prev) : null;
    if (!st) {
      const seedNow = opts.seed ? parseTime(opts.seed.now) : null;
      const anchor = opts.anchor && Number.isFinite(opts.anchor.now) ? opts.anchor : null;
      const anchorKnown = anchor && anchor.timeKnown !== false ? anchor.now : null;
      const known = givenNow ?? seedNow ?? anchorKnown ?? parseTime(U.start_datetime);
      let t0 = known ?? (anchor ? anchor.now : DEFAULT_ORIGIN);
      if (anchor && t0 < anchor.now) t0 = anchor.now;
      if (known !== null && !anchor) for (const e of rawEvents) if (e.t !== null && e.t < t0 && e.t > t0 - 14 * 24) t0 = e.t;
      st = initState(t0, opts.seed);
      st.timeKnown = known !== null;
      if (!st.timeKnown && anchor && Number.isFinite(anchor.origin)) st.origin = anchor.origin; // 与其他角色共用“剧情第N天”
      if (!st.timeKnown) log(st, t0, '剧情尚未给出具体日期，暂按“剧情第 N 天”计时');
    } else if (st.timeKnown === false && givenNow !== null) {
      shiftState(st, givenNow - (st.now + elapsed));
      st.timeKnown = true;
    } else if (st.timeKnown === undefined && tagNow !== null) {
      // 旧版（v2.0）存档：当时没有剧情时间，可能用了现实时钟；以第一次拿到的正文时间为准整体校准
      shiftState(st, tagNow - (st.now + elapsed));
      st.timeKnown = true;
    }
    fmtCtx = st;
    let now = null;
    for (const c of [tagNow, parsedNow]) {
      if (c !== null && c >= st.now - 0.5) {
        now = c;
        break;
      }
    }
    if (tagNow !== null && tagNow < st.now - 0.5) log(st, st.now, `（正文给出的剧情时间 ${fmtFull(tagNow)} 早于档案时间，已忽略）`);
    if (now === null) now = st.now + elapsed;
    now = clamp(now, st.now, st.now + 3 * 365 * 24);

    // 事件列表（按时间排序后逐个推进）
    const evs = [];
    for (const e of rawEvents) {
      const t = clamp(e.t ?? now, st.now, now);
      if (e.until !== null && e.until > t) {
        const end = clamp(e.until, t, now);
        for (let k = 0, tt = t; tt <= end && k < 120; k++, tt += 24) evs.push({ kind: 'sex', t: tt, ev: { ...e, t: tt } });
      } else evs.push({ kind: 'sex', t, ev: { ...e, t } });
    }
    const ec = parsed.emergency_contraception;
    if (ec && typeof ec === 'object') evs.push({ kind: 'ec', t: clamp(parseTime(ec.time) ?? now, st.now, now), ev: { type: ec.type } });
    const cc = parsed.contraception_change;
    if (cc && CONTRA[String(cc).toLowerCase()]) evs.push({ kind: 'contra', t: now, ev: String(cc).toLowerCase() });
    const pe = parsed.pregnancy_end;
    if (pe && typeof pe === 'object' && pe.type) {
      const type = pickEnum(pe.type, ['birth', 'miscarriage', 'abortion', 'removal'], 'birth', { removal: /取出|取卵|摘除|吸出|remov|retriev/, birth: /分娩|生产|产下|出生/, abortion: /人流|人工|堕胎|打胎/, miscarriage: /流产|小产/ });
      evs.push({ kind: 'end', t: clamp(parseTime(pe.time) ?? now, st.now, now), ev: { type } });
    }
    const wash = parsed.wash;
    if (wash) evs.push({ kind: 'wash', t: clamp((typeof wash === 'object' ? parseTime(wash.time) : null) ?? now, st.now, now) });
    for (const raw of Array.isArray(parsed.effects) ? parsed.effects : []) {
      if (!raw || typeof raw !== 'object') continue;
      const ev = normalizeEffect(raw);
      evs.push({ kind: 'effect', t: clamp(ev.t ?? now, st.now, now), ev });
    }
    const exam = parsed.exam;
    if (exam && F.exam !== false) evs.push({ kind: 'exam', t: clamp((typeof exam === 'object' ? parseTime(exam.time) : null) ?? now, st.now, now) });
    evs.sort((a, b) => a.t - b.t);

    for (const item of evs) {
      advanceTo(st, item.t, notes);
      if (item.kind === 'sex') {
        item.ev.t = item.t;
        applySex(st, item.ev, notes);
      } else if (item.kind === 'ec') applyEc(st, { ...item.ev, t: item.t }, notes);
      else if (item.kind === 'contra') {
        if (st.contra !== item.ev) log(st, item.t, `长期避孕：${contraInfo(st.contra).name} → ${contraInfo(item.ev).name}`, notes);
        st.contra = item.ev;
      } else if (item.kind === 'end') applyPregEnd(st, { ...item.ev, t: item.t }, notes);
      else if (item.kind === 'wash') applyWash(st, item.t, notes);
      else if (item.kind === 'exam') applyExam(st, item.t, notes);
      else if (item.kind === 'effect') applyEffect(st, { ...item.ev, t: item.t }, notes);
    }
    advanceTo(st, now, notes);

    applyBreastfeeding(st, parsed.breastfeeding, now, notes);
    updateAwareness(st, parsed.awareness || {}, notes);
    if (F.zones && Array.isArray(parsed.zones)) {
      for (const z of parsed.zones) {
        const part = oneLine(z && z.part).slice(0, 12);
        if (!part) continue;
        const add = clamp(Math.round(Number(z.level) || 1), 1, 3);
        const before = st.zones[part] || 0;
        st.zones[part] = before + add;
        const lv0 = zoneLevel(before);
        const lv1 = zoneLevel(before + add);
        if (lv1 > lv0) log(st, now, `💠 敏感带 ${part} 升至 ${lv1} 级（${before}→${before + add}）`, notes);
      }
    }
    // 清理过期数据
    if (st.effects) {
      // 药效到期：所在的周期结束（进入下一个周期，或怀孕）就恢复
      const curN = st.cycle ? st.cycle.n : (st.cycleNo || 0) + 1;
      st.effects = st.effects.filter(e => e.end >= curN);
      if (!st.effects.length) delete st.effects;
    }
    st.deposits = st.deposits.filter(d => d.t > st.now - 8 * 24);
    st.acts = st.acts.filter(a => a.t > st.now - 14 * 24).slice(-20);
    if (parsed.note) st.lastNote = oneLine(parsed.note).slice(0, 80);
    return { state: st, notes };
  }

  const zoneLevel = n => {
    let lv = 0;
    for (let i = 1; i < ZONE_LEVELS.length; i++) if (n >= ZONE_LEVELS[i]) lv = i;
    return lv;
  };

  // ---------------- 衍生量 ----------------
  function milkAt(st, t) {
    const base = U.base_lactation_ml || 0;
    if (st.preg) {
      const gaW = (t - st.preg.lmp) / 24 / 7;
      if (st.preg.oviparous) return { ml: base, kind: base ? '体质泌乳' : '' };
      if (gaW >= 28) return { ml: base + 3, kind: '孕晚期初乳渗出' };
      if (gaW >= 16) return { ml: base + 1, kind: '孕中期少量初乳' };
      return { ml: base, kind: base ? '体质泌乳' : '' };
    }
    const p = st.post;
    if (p && p.kind === 'birth') {
      const d = (t - p.start) / 24;
      const mult = p.count >= 2 ? 1.6 : 1;
      let ml;
      if (p.weanT) ml = p.milkAtWean * Math.max(0, 1 - (t - p.weanT) / (14 * 24));
      else if (p.breastfeeding) ml = interp(LACT_CURVE, d) * mult;
      else ml = interp(LACT_NO_BF, d) * mult;
      const kind = p.weanT ? '回奶中' : d < 5 ? '初乳' : d < 14 ? '过渡乳' : '成熟乳';
      return { ml: base + Math.round(ml), kind };
    }
    return { ml: base, kind: base ? '体质泌乳' : '' };
  }
  const MILK_FEATURE = { 初乳: '淡黄浓稠，富含免疫球蛋白', 过渡乳: '由黄转白，质地渐稀', 成熟乳: '乳白色，前奶稀后奶浓', 回奶中: '乳量减少，乳房渐软', 孕晚期初乳渗出: '淡黄色，偶有渗出', 孕中期少量初乳: '挤压时可见少量淡黄液体', 体质泌乳: '乳白色，略带乳香' };

  // 某一时刻体内仍有活力的精液（ml 当量）：每次射入量 × 还留在体内的比例（溢出、清洗后变小）× 存活权重
  // unaware：这个人留在她体内的精液里，有她本人不知情的那几次
  function reservoirAt(st, t) {
    const per = {};
    const unaware = {};
    for (const d of st.deposits) {
      const days = (t - d.t) / 24;
      if (days < 0) continue;
      const w = interp(TIMING_W, days);
      const e = d.eff * (d.keep ?? 1) * w;
      if (e > 0) {
        per[d.p] = (per[d.p] || 0) + e;
        if (d.unaware) unaware[d.p] = true;
      }
    }
    const S = Object.values(per).reduce((a, b) => a + b, 0);
    return { S, list: Object.entries(per).sort((a, b) => b[1] - a[1]).map(([p, e]) => ({ p, e, share: S > 0 ? e / S : 0, unaware: !!unaware[p] })) };
  }
  const reservoirNow = st => reservoirAt(st, st.now);

  // 缓慢溢出：体内精液超过宫腔容积时，超出的部分每小时流出 OVERFLOW_PER_H（按小时逐步推进，所有在体内的精液按比例减少）
  function flowTo(st, T) {
    const from = Number.isFinite(st.flowT) ? st.flowT : st.now;
    if (!(T > from)) {
      if (!Number.isFinite(st.flowT)) st.flowT = T;
      return;
    }
    st.flowT = T;
    if (!(OVERFLOW_PER_H > 0) || !st.deposits.length) return;
    let t = from;
    for (let i = 0; i < 24 * 30 && t < T - 1e-9; i++) {
      const S = reservoirAt(st, t).S;
      if (S <= CAPACITY + 1e-9) break;
      const dh = Math.min(1, T - t);
      const left = (S - CAPACITY) * Math.pow(1 - OVERFLOW_PER_H, dh);
      const f = (CAPACITY + left) / S;
      for (const d of st.deposits) if (d.t <= t) d.keep = round((d.keep ?? 1) * f, 6);
      t += dh;
    }
  }

  // 清洗子宫/阴道：此刻体内的精液清掉 WASH_REMOVE（默认 95%），受孕率随之下降
  function applyWash(st, t, notes) {
    const before = reservoirAt(st, t).S;
    for (const d of st.deposits) if (d.t <= t) d.keep = round((d.keep ?? 1) * (1 - WASH_REMOVE), 6);
    const pctTxt = `${Math.round(WASH_REMOVE * 100)}%`;
    log(st, t, before > 0.001 ? `🚿 清洗：体内精液约 ${round(before, 2)}ml → ${round(before * (1 - WASH_REMOVE), 2)}ml（清掉 ${pctTxt}）` : '🚿 清洗（体内本来没有有效精液）', notes);
  }

  function cyclePhase(st) {
    const c = st.cycle;
    const day = cycleDay(c, st.now);
    const ovDay = cycleDay(c, c.ov);
    const rel = day - ovDay;
    const f = st.fert;
    if (f && f.result === 'fertilized' && !f.implantResolved) return { key: 'pending', label: '黄体期·着床前', day, ovDay };
    if (day > c.len) return { key: 'late', label: '月经推迟', day, ovDay };
    if (day <= (U.period_days || 5) && rel < -5) return { key: 'menses', label: '月经期', day, ovDay };
    if (rel <= -6) return { key: 'follicular', label: '卵泡期', day, ovDay };
    if (rel < 0) return { key: 'fertile', label: `易孕期·排卵前${-rel}天`, day, ovDay };
    if (rel === 0) return { key: 'ovulation', label: '排卵日', day, ovDay };
    if (rel === 1) return { key: 'postov', label: '排卵后', day, ovDay };
    if (day > c.len - 3) return { key: 'premenstrual', label: '经前期', day, ovDay };
    return { key: 'luteal', label: '黄体期', day, ovDay };
  }
  const PHASE_PHYS = {
    menses: d => `子宫内膜功能层剥脱，经血排出（经期第 ${d} 天），雌、孕激素处于低位`,
    follicular: () => '卵泡募集生长，雌激素逐渐上升，宫颈黏液少而黏稠，精子难以久存',
    fertile: () => '优势卵泡接近成熟，雌激素高峰，宫颈黏液清亮拉丝，精子可在体内存活 3–5 天',
    ovulation: () => 'LH 峰触发排卵，卵子排出后仅约 12–24 小时可受精',
    postov: () => '卵子可受精期将尽，黄体开始形成',
    luteal: () => '黄体分泌孕酮，内膜转为分泌期，宫颈黏液变稠，精子难以通过',
    premenstrual: () => '黄体萎缩、孕酮回落，内膜即将剥脱',
    pending: () => '受精卵正沿输卵管向宫腔移动并分裂（桑椹胚→囊胚），尚未着床',
    late: () => '本周期排卵推迟或内膜尚未剥脱，月经已推迟',
  };
  const PHASE_BODY = {
    menses: d => (d <= 2 ? '下腹坠胀、腰酸，经量较多' : '经量减少，不适感缓解'),
    follicular: () => '精力回升，皮肤状态较好',
    fertile: () => '分泌物增多且清亮，性欲可能上升，少数人有轻微排卵痛',
    ovulation: () => '可能出现一侧下腹隐痛，分泌物拉丝',
    postov: () => '基础体温开始上升',
    luteal: () => '基础体温处于高温相，可能轻度乳房胀感',
    premenstrual: () => '可能乳房胀痛、情绪波动、易疲倦或水肿',
    pending: () => '基础体温维持高温相，尚无任何可察觉的变化',
    late: () => '月经未按时来潮，可能伴随轻度焦虑或胀痛',
  };

  function actLabel(a) {
    if (a.act === 'insemination') return INSEM_LABEL[a.ejac] + (a.age > SEMEN_FRESH_H ? `(离体约${a.age}小时)` : '');
    return a.act === 'vaginal' ? SITE_LABEL[a.ejac] : a.act === 'anal' ? '肛交' : a.act === 'oral' ? '口交' : a.act === 'manual' ? '手交' : '性接触';
  }

  function actsText(st) {
    const recent = st.acts.filter(a => a.t > st.now - 7 * 24).slice(-4);
    const items = recent.map(a => {
      const how = actLabel(a);
      const cd = CONDOM_LABEL[a.condom] ? `（${CONDOM_LABEL[a.condom]}）` : '';
      const vol = a.raw > 0 ? `≈${a.raw}ml` : '';
      return `${fmtShort(a.t)} ${a.p} ${how}${cd}${vol}${a.unaware ? '〔她不知情〕' : ''}`;
    });
    const res = reservoirNow(st);
    const resTxt = res.S > 0.001 ? `；体内有效精液 ${round(res.S, 2)}ml：${res.list.map(x => `${x.p} ${round(x.e, 2)}ml(${pct(x.share, 0)})${x.unaware ? '〔她不知情〕' : ''}`).join('·')}` : '';
    return items.length ? items.join('；') + resTxt : `近 7 日无性行为记录${resTxt}`;
  }

  // 给魔法手帐 UI 的结构化明细（近 7 日）：每人一段“名字｜体内有效ml｜占比%｜活性%｜最近行为（；分隔）｜知情”，人与人之间用 ‖ 分隔。
  // 活性 = 现在仍有活力的精液 ÷ 7 日内射入（或注入前）、仍留在体内的精液；没有精液进入时为 -
  // 知情：这个人射进她体内的精液她本人知不知道——Y 都知道、N 都不知道、P 有的知道有的不知道、- 没有精液进入
  function spermDetail(st) {
    const res = reservoirNow(st);
    const live = Object.fromEntries(res.list.map(x => [x.p, x]));
    const since = st.now - 7 * 24;
    const people = new Map();
    const of = p => {
      if (!people.has(p)) people.set(p, { put: 0, acts: [], known: 0, unknown: 0 });
      return people.get(p);
    };
    for (const d of st.deposits) {
      if (!(d.t > since && d.t <= st.now)) continue;
      const x = of(d.p);
      x.put += (d.pre ?? d.eff) * (d.keep ?? 1);
      if (d.unaware) x.unknown++;
      else x.known++;
    }
    for (const a of st.acts) if (a.t > since && a.t <= st.now) of(a.p).acts.push(a);
    for (const x of res.list) of(x.p);
    const clean = v => String(v).replace(/[|｜‖；;]/g, '/');
    return [...people.entries()]
      .map(([p, x]) => ({ p, x, e: live[p]?.e || 0, last: Math.max(-Infinity, ...x.acts.map(a => a.t)) }))
      .sort((a, b) => b.e - a.e || b.last - a.last)
      .map(({ p, x, e }) => {
        const vit = x.put > 0 ? Math.round(Math.min(1, e / x.put) * 100) : '-';
        const acts = x.acts
          .slice(-3)
          .map(a => clean(`${fmtShort(a.t)} ${actLabel(a)}${CONDOM_LABEL[a.condom] ? `（${CONDOM_LABEL[a.condom]}）` : ''}${a.raw > 0 ? ` ≈${a.raw}ml` : ''}${a.unaware ? '〔不知情〕' : ''}`))
          .join('；');
        const know = x.unknown && x.known ? 'P' : x.unknown ? 'N' : x.known ? 'Y' : '-';
        return [clean(p), round(e, 2), Math.round((live[p]?.share || 0) * 100), vit, acts || '-', know].join('｜');
      })
      .join(' ‖ ');
  }

  // 给魔法手帐 UI 的卵子状态（右上角子宫简笔画）：“图名｜标题｜说明｜数量｜体内有无精子｜周期阶段（决定内膜厚度）｜排卵侧 L/R”
  // 胚胎发育时间线：受精后约 1 天 2 细胞、2 天 4 细胞、3 天 8 细胞、4 天桑椹胚、5 天起囊胚，6–12 天着床（Wilcox 1999）
  function eggState(st) {
    const sperm = reservoirNow(st).S > 0.01 ? 1 : 0;
    const c = st.cycle;
    const phase = st.preg ? 'preg' : !c ? 'post' : cyclePhase(st).key;
    const side = c && c.n % 2 === 0 ? 'R' : 'L'; // 两侧卵巢大致轮流排卵
    const out = (key, title, detail, n = 1) => [key, title, detail, n, sperm, phase, side].map(v => String(v).replace(/[|｜]/g, '/')).join('｜');
    if (st.preg) {
      const p = st.preg;
      const ga = Math.floor((st.now - p.lmp) / 24);
      const n = p.fetuses.length;
      if (p.oviparous) return out('shell', '卵壳发育中', `体内 ${n} 枚卵，孕 ${Math.floor(ga / 7)} 周`, n);
      if (ga >= 63) return out('fetus', `孕 ${Math.floor(ga / 7)} 周`, `胎儿发育中${n > 1 ? `，${n} 胎` : ''}`, n);
      return out('implanted', '已着床', `孕 ${Math.floor(ga / 7)} 周 ${ga % 7} 天${n > 1 ? `，${n} 胎` : ''}`, n);
    }
    if (!c) return out('dormant', '暂不排卵', st.post?.breastfeeding ? '哺乳期闭经，卵巢暂停排卵' : '产后/流产后恢复中，尚未恢复排卵');
    const f = st.fert && st.fert.t === c.ov ? st.fert : null;
    if (c.resolved) {
      if (f && f.result === 'fertilized' && !f.implantResolved) {
        const h = st.now - c.ov;
        const n = f.embryos.length;
        const stage = h < 24 ? ['zygote', '受精卵'] : h < 48 ? ['cell2', '2 细胞期'] : h < 66 ? ['cell4', '4 细胞期'] : h < 84 ? ['cell8', '8 细胞期'] : h < 108 ? ['morula', '桑椹胚'] : ['blastocyst', '囊胚'];
        return out(stage[0], stage[1], `受精后第 ${Math.floor(h / 24) + 1} 天，${h < 96 ? '正沿输卵管移向子宫' : '已进入宫腔，等待着床'}`, n);
      }
      if (f && f.result === 'fertilized') return out('lost', '未能着床', '受精卵没能着床，将随月经排出', f.embryos.length);
      return out('degenerated', '卵子已退化', `${fmtShort(c.ov)} 排出的卵子未受精，已失去活性`, f?.oocytes || 1);
    }
    if (st.now >= c.ov) {
      const left = Math.max(0, Math.round(c.ov + POST_OV_H - st.now));
      return out('released', '等待受精', `卵子已排出，在输卵管内约还能存活 ${left} 小时${sperm ? '，体内有精子' : ''}`);
    }
    const days = (c.ov - st.now) / 24;
    if (days <= 5) {
      const mm = clamp(Math.round(20 - 2 * days), 12, 22);
      return out('dominant', `优势卵泡 ${mm}mm`, `预计 ${fmtShort(c.ov)} 排卵（约 ${Math.max(0, Math.round(days * 24))} 小时后）`);
    }
    return out('follicles', '卵泡发育中', cyclePhase(st).key === 'menses' ? '月经期，新一批卵泡开始募集' : '多个卵泡生长中，尚未出现优势卵泡');
  }

  // 本周期每一天的受孕率（%）：假设当天中午有一次正常量的无套射精，按与受精判定相同的模型计算
  // （Wilcox 逐日权重 × 年龄峰值 × 体质 × 长期避孕 × 期望着床率），不含实际已发生的行为
  function cycleOdds(st) {
    const c = st.cycle;
    const age = ageAt(st, c.ov);
    const peak = interp(FERT_PEAK_BY_AGE, age) * (U.constitution ?? 1) * effMult(st, 'fertility') * contraFactor(st.contra);
    const pImpl = expectedImplant(age, effMult(st, 'implantation'));
    const days = Math.max(c.len, cycleDay(c, st.now));
    const out = [];
    for (let d = 1; d <= days; d++) {
      const h = c.start + (d - 1) * 24 + 12 - c.ov;
      const w = h > POST_OV_H ? 0 : h >= 0 ? 1 - h / POST_OV_H : interp(TIMING_W, -h / 24);
      const S = DEFAULT_VOLUME_ML * w;
      const L = S > 0 ? (1 - Math.exp(-S / LOAD_K)) / LOAD_NORM : 0;
      out.push(round(clamp(peak * L, 0, 0.97) * pImpl * 100, 1));
    }
    return out;
  }
  // 给魔法手帐 UI 的周期日历：“天数｜今天第几天｜排卵日｜经期天数｜每天受孕率%（逗号分隔）”
  function cycleCalendar(st) {
    const c = st.cycle;
    if (!c || st.preg) return '';
    return [cycleOdds(st).length, cycleDay(c, st.now), cycleDay(c, c.ov), U.period_days || 5, cycleOdds(st).join(',')].join('｜');
  }
  // 旧版 UI 显示的文字
  function cycleDayText(st) {
    const c = st.cycle;
    const odds = cycleOdds(st);
    const today = cycleDay(c, st.now);
    const hi = odds.map((p, i) => [p, i + 1]).filter(([p]) => p >= 2).map(([, d]) => d);
    const win = hi.length ? `易孕日 Day${hi[0]}–${hi[hi.length - 1]}；` : '';
    return `第 ${today} 天 / 共 ${c.len} 天，排卵日 Day${cycleDay(c, c.ov)}；${win}今天受孕率约 ${odds[today - 1] ?? 0}%`;
  }

  function lastTrace(st) {
    if (st.preg) {
      const t = st.preg.trace;
      const fathers = [...new Set(st.preg.fetuses.map(f => f.father))].join('、');
      return t && !t.legacy ? `${fmtShort(t.ov)} 排卵期受孕（${fathers}）` : `受孕（${fathers}）`;
    }
    const a = st.acts[st.acts.length - 1];
    return a ? `${fmtShort(a.t)} ${a.p} ${a.act === 'vaginal' || a.act === 'insemination' ? actLabel(a) : '非阴道性行为'}` : '无';
  }

  function calcText(calc, projecting) {
    if (!calc || calc.S <= 0) return projecting ? '目前体内无可存活到排卵的精液，受孕率 0%（排卵前若再有无保护性行为会重新计算）' : '排卵时体内无有效精液，本周期受孕率 0%';
    const share = calc.parts.map(x => `${x.p} ${round(x.e, 2)}ml(${pct(x.share, 1)})`).join('·');
    const perFert = calc.parts.map(x => `${x.p} ${pct(x.pFert)}`).join('·');
    const perConc = calc.parts.map(x => `${x.p} ${pct(x.pConc)}`).join('·');
    const contra = calc.contra < 1 ? ` × 避孕(${calc.contraName})${round(calc.contra, 4)}` : '';
    return `排卵时有效精液 ${round(calc.S, 2)}ml：${share} ｜ 受精率 = 基础${pct(calc.peak, 1)}(年龄${Math.floor(calc.age)}) × 体质${Number(calc.constitution).toFixed(2)}${contra} × 精液载量系数${calc.L} = ${pct(calc.pFert)} ｜ 按精液占比分配受精率：${perFert} ｜ × 期望着床率 ${pct(calc.pImpl, 1)} ⇒ 受孕率 ${pct(calc.pConc)}（${perConc}）`;
  }

  function fertRollText(f) {
    if (!f || !f.rolls || !f.rolls.length) return '';
    const rolls = f.rolls.map(r => `D100=${r.r.toFixed(2)}${r.ok ? `→受精；父系 D100=${r.fr.toFixed(2)}（${r.father} 区间 ${r.lo}–${r.hi}）` : '→未受精'}`).join('；');
    return `🎲 受精判定：受精率 ${pct(f.calc.pFert)}${f.oocytes > 1 ? `，排出 ${f.oocytes} 枚卵子` : ''}，${rolls}${f.litter ? `；${f.litter.profile}胎数表→${f.litter.n}` : ''}`;
  }

  // ---------------- 面板（给魔法手帐正则） ----------------
  function renderPanel(st, userName) {
    fmtCtx = st;
    const name = String(userName || '{{user}}').replace(/["<>]/g, '');
    const L = [];
    const push = (k, v) => L.push(`${k}：${oneLine(v)}`);
    const triple = (k, a, b, c) => L.push(`${k}：${cell(a)} | ${cell(b)}${c !== undefined ? ` | ${cell(c)}` : ''}`);
    const milk = milkAt(st, st.now);
    const milkTxt = milk.ml > 0 ? `${milk.ml} ml/天 · ${milk.kind} · ${MILK_FEATURE[milk.kind] || ''}` : '无';
    const zonesTxt = F.zones && Object.keys(st.zones).length ? Object.entries(st.zones).map(([k, n]) => `${k} ${zoneLevel(n)}级（${n}次）`).join(' · ') : '无';
    const protect = contraInfo(st.contra).name;

    if (st.preg) {
      const p = st.preg;
      const ga = Math.max(0, Math.floor((st.now - p.lmp) / 24));
      const w = Math.floor(ga / 7);
      const gaW = ga / 7;
      const tri = w < 14 ? '孕早期' : w < 28 ? '孕中期' : '孕晚期';
      const fathers = [...new Set(p.fetuses.map(f => f.father))];
      const progress = clamp((st.now - p.lmp) / (p.edd - p.lmp), 0, 1);
      const devTxt = p.laborStarted ? '已临产' : p.oviparous ? EGG_DEV_TABLE.filter(([k]) => progress >= k).pop()[1] : DEV_TABLE.filter(([k]) => gaW >= k).pop()[1];
      const tr = p.trace;
      let calc;
      if (tr && !tr.legacy) {
        const fr = tr.rolls.map(r => `D100=${r.r.toFixed(2)}${r.ok ? `→受精(父系 ${r.fr.toFixed(2)}→${r.father})` : '→未受精'}`).join('；');
        calc = `受孕追溯：${fmtShort(tr.ov)} 排卵 ｜ 精液占比 ${tr.parts.map(x => `${x.p} ${pct(x.share, 1)}`).join('·')} ｜ 🎲 受精率 ${pct(tr.pFert)}，${fr}${tr.litter ? `；${tr.litter.profile}胎数表→${tr.litter.n}` : ''} ｜ 🎲 着床率 ${pct(tr.implP)}（排卵后第 ${tr.implantDay} 天），${[...new Set(tr.irs)].map(r => `D100=${r.toFixed(2)}`).join('/')} ｜ 标准预产期 ${fmtDate(p.edd)}`;
      } else calc = `沿用旧档案的妊娠记录 ｜ 标准预产期 ${fmtDate(p.edd)}`;
      push('状态标题', '🌟 孕期健康监测');
      push('进度描述', `${p.laborStarted ? '临产' : tri} | 孕${w}周+${ga % 7}天`);
      push('次要描述', `当前时间: ${fmtFull(st.now)} / 当前防护: ${protect} / 受孕追溯: ${lastTrace(st)}`);
      push('计算说明', calc);
      triple('数据项一', '预产期', fmtDate(p.edd));
      triple('数据项二', '孕程进度', pct(progress, 1));
      triple('数据项三', '体质系数', (U.constitution ?? 1).toFixed(2));
      triple('数据项四', '致孕方', fathers.length > 1 ? `[${fathers.join(', ')}]（异卵异父）` : fathers[0]);
      triple('数据项五', '意识状态', st.aware);
      const fp = fetusParts(p);
      triple('数据项六', p.oviparous ? '卵的状态' : '胎儿状态', `${fp.label} · ${devTxt}；${fp.kids}`);
      triple('数据项七', '泌乳状态', milkTxt);
      triple('数据项八', '生产次数', `${st.births} 次`);
      triple('数据项九', '敏感带', zonesTxt);
      triple('状态条一', '🌸', '生理状态', p.oviparous ? devTxt : `宫内${p.fetuses.length > 1 ? `${p.fetuses.length}个胎儿` : '胎儿'}：${devTxt}`);
      triple('状态条二', '📅', '周期日', `怀孕中（孕 ${Math.floor(gaW)} 周），月经停止，暂无排卵周期`);
      triple('状态条三', '💧', '近期性行为', actsText(st));
    } else if (!st.cycle && st.post) {
      const p = st.post;
      const d = Math.floor((st.now - p.start) / 24) + 1;
      const isBirth = p.kind === 'birth';
      const phase = isBirth ? (d <= 42 ? `产褥期 | 产后第${d}天` : `${p.breastfeeding ? '哺乳期闭经' : '产后恢复期'} | 产后第${Math.ceil(d / 7)}周`) : `${p.kind === 'abortion' ? '人工流产' : '自然流产'}后恢复期 | 第${d}天`;
      const lb = st.lastBirth;
      push('状态标题', '🌙 生理周期监测');
      push('进度描述', phase);
      push('次要描述', `当前时间: ${fmtFull(st.now)} / 当前防护: ${protect} / 受孕追溯: ${lastTrace(st)}`);
      push('计算说明', `排卵尚未恢复（${isBirth ? (p.breastfeeding ? '哺乳抑制排卵' : '产后下丘脑-垂体功能恢复中') : '内膜修复、激素回落中'}），此阶段无受孕可能${isBirth && lb ? ` ｜ 上次分娩 ${fmtDate(lb.t)}：${lb.oviparous ? `${lb.count}枚卵` : `${lb.count}胎`}，孕${Math.floor(lb.ga / 7)}周+${lb.ga % 7}天` : ''}`);
      triple('数据项一', isBirth ? '上次分娩' : '妊娠终止', fmtDate(p.start));
      triple('数据项二', '受孕风险', '0%');
      triple('数据项三', '体质系数', (U.constitution ?? 1).toFixed(2));
      triple('数据项四', '致孕方', '无');
      triple('数据项五', '意识状态', '无');
      triple('数据项六', '胎儿状态', '无');
      triple('数据项七', '泌乳状态', milkTxt);
      triple('数据项八', '生产次数', `${st.births} 次`);
      triple('数据项九', '敏感带', zonesTxt);
      triple('状态条一', '🌸', '生理状态', isBirth ? (d <= 10 ? '恶露排出中，子宫逐渐复旧' : d <= 42 ? '子宫复旧接近完成，恶露转为白色' : '生殖器官已复旧，卵巢功能尚未恢复排卵') : '子宫内膜修复中，hCG 逐渐下降');
      triple('状态条二', '📅', '周期日', `${isBirth ? (p.breastfeeding ? '哺乳期闭经' : '产后恢复中') : '流产后恢复中'}，月经周期尚未恢复`);
      triple('状态条三', '💧', '近期性行为', actsText(st));
    } else {
      const c = st.cycle;
      const ph = cyclePhase(st);
      const f = st.fert;
      let d1;
      let d2;
      let calc;
      let father = '无';
      let fetal = '无';
      const ovTxt = `排卵${c.resolved ? '' : '预计'} ${fmtShort(c.ov)}（Day${ph.ovDay}）${c.ecDelay ? `〔紧急避孕推迟 ${c.ecDelay} 天〕` : ''}${c.induced ? `〔${c.induced}促排卵〕` : ''}`;
      if (!c.resolved) {
        const cf = computeFertility(st, c.ov);
        d1 = ['受精概率', pct(cf.pFert)];
        d2 = ['预估受孕率', pct(cf.pConc)];
        calc = `${ovTxt} ｜ ${calcText(cf, true)}${cf.S > 0 ? ' ｜ 🎲 将于卵子失活后自动判定' : ''}`;
      } else if (!f || f.result === 'none') {
        d1 = ['本周期结果', '无受孕机会'];
        d2 = ['本周期受孕率', '0%'];
        calc = `${ovTxt} ｜ 排卵时体内无有效精液，本周期不会受孕 ｜ 下次月经预计 ${fmtDate(cycleEnd(c))}`;
      } else if (f.result === 'failed') {
        d1 = ['受精判定', '未受精'];
        d2 = ['本周期受孕率', '0%'];
        calc = `${ovTxt} ｜ ${calcText(f.calc)} ｜ ${fertRollText(f)} ｜ 下次月经预计 ${fmtDate(cycleEnd(c))}`;
      } else if (f.result === 'fertilized') {
        const p = implantProb(ageAt(st, f.implantT), f.implantDay, effMult(st, 'implantation'));
        d1 = ['受精判定', '已受精'];
        d2 = ['着床概率', pct(p)];
        const fs = [...new Set(f.embryos.map(e => e.father))];
        father = `${fs.join('、')}（待着床）`;
        fetal = `受精卵 ${f.embryos.length} 枚 · 输卵管内分裂中，预计 ${fmtShort(f.implantT)} 前后着床；${f.embryos.map((e, i) => `子${i + 1}：${e.race} ${e.sex}（父：${e.father}）`).join('，')}`;
        calc = `${ovTxt} ｜ ${calcText(f.calc)} ｜ ${fertRollText(f)} ｜ 着床率 = 年龄基准 ${pct(interp(IMPLANT_BY_AGE, ageAt(st, f.implantT)) * (U.implantation_factor ?? 1), 1)}${effMult(st, 'implantation') !== 1 ? ` × 药效 ${multText(effMult(st, 'implantation'))}` : ''} × 第${f.implantDay}天着床后维持率 ${pct(1 - EARLY_LOSS_BY_DAY[f.implantDay], 0)} = ${pct(p)}（Wilcox 1999）`;
      } else {
        d1 = ['着床判定', '未着床'];
        d2 = ['本周期受孕率', '0%'];
        calc = `${ovTxt} ｜ ${fertRollText(f)} ｜ 🎲 着床率 ${pct(f.implP)}，${[...new Set(f.embryos.map(e => e.ir))].map(r => `D100=${r.toFixed(2)}`).join('/')} → 未着床 ｜ 下次月经预计 ${fmtDate(cycleEnd(c))}`;
      }
      if (st.prevCycle && st.prevCycle.end === c.start && ph.day <= 10) calc += ` ｜ 上个周期：${st.prevCycle.result}`;
      push('状态标题', '🌙 生理周期监测');
      push('进度描述', `${ph.label} | 周期 Day${ph.day} / ${c.len}`);
      push('次要描述', `当前时间: ${fmtFull(st.now)} / 当前防护: ${protect} / 受孕追溯: ${lastTrace(st)}`);
      push('计算说明', calc);
      triple('数据项一', d1[0], d1[1]);
      triple('数据项二', d2[0], d2[1]);
      const fxFert = effMult(st, 'fertility');
      triple('数据项三', '体质系数', fxFert !== 1 ? `${(U.constitution ?? 1).toFixed(2)} × 药效 ${multText(fxFert)}` : (U.constitution ?? 1).toFixed(2));
      triple('数据项四', '致孕方', father);
      triple('数据项五', '意识状态', '无');
      triple('数据项六', '胎儿状态', fetal);
      triple('数据项七', '泌乳状态', milkTxt);
      triple('数据项八', '生产次数', `${st.births} 次`);
      triple('数据项九', '敏感带', zonesTxt);
      triple('状态条一', '🌸', '生理状态', PHASE_PHYS[ph.key](ph.day));
      triple('状态条二', '📅', '周期日', cycleDayText(st));
      triple('状态条三', '💧', '近期性行为', actsText(st));
      if (activeEffects(st).length) triple('状态条四', '💊', '药物与道具', `${effectsText(st)}；到期后自动恢复`);
    }
    const sd = spermDetail(st);
    if (sd) push('精液明细', sd); // 魔法手帐 UI 据此把“近期性行为”画成每人一个小框；旧版 UI 不认识这一行，会忽略
    push('卵子状态', eggState(st)); // 魔法手帐 UI 据此在“生理状态”右上角画卵子简笔画
    const cal = cycleCalendar(st);
    if (cal) push('周期日历', cal); // 魔法手帐 UI 据此把“周期日”画成一天一格、按受孕率着色
    // 宫内液体：体内精液量（与“近期性行为”小框里的体内量合计相同）｜宫腔容积；孕期宫颈有黏液栓封闭，不画
    if (!st.preg) {
      const cap = Number(cfg.output?.uterus_capacity_ml);
      // 第三项：超出容积的部分每小时流出的百分比（UI 据此画缓慢滴落的动画）
      push('宫内液体', `${round(reservoirNow(st).S, 2)}｜${cap > 0 && Number.isFinite(cap) ? cap : 25}｜${round(OVERFLOW_PER_H * 100, 1)}`); // 容积没填或填错时按 25ml
    }
    return `<status_profile name="${name}">\n${L.join('\n')}\n</status_profile>`;
  }

  // ---------------- 给正文 AI 的只读摘要 ----------------
  // 角色自己对周期的感觉：只凭经验估个大概（按她平时的周期长度算），不知道确切的排卵日
  const fuzzyDays = n => {
    n = Math.max(0, Math.round(n));
    return n === 0 ? '不到一天' : n === 1 ? '一天' : n === 2 ? '两天' : n <= 4 ? '三四天' : n <= 6 ? '五六天' : n <= 8 ? '一周左右' : n <= 11 ? '十来天' : n <= 16 ? '两周左右' : n <= 19 ? '两周多' : n <= 24 ? '三周左右' : '一个月左右';
  };
  function selfCycleText(st) {
    const ph = cyclePhase(st);
    const usual = U.cycle_length || 28;
    let s;
    if (ph.key === 'menses') s = `正在来例假（来了${fuzzyDays(ph.day)}左右）`;
    else if (ph.key === 'late') s = `例假好像推迟了${fuzzyDays(ph.day - Math.max(usual, st.cycle.len))}还没来`;
    else {
      const left = usual - ph.day + 1;
      s = `上次例假大约是${fuzzyDays(ph.day - 1)}前开始的，估计${left > 0 ? `再过${fuzzyDays(left)}` : '这几天'}会来下一次`;
      if (ph.key === 'fertile' || ph.key === 'ovulation') s += '；按日子算差不多在两次例假中间，也许是容易怀孕的那几天，但她说不准';
    }
    return `${s}。她不知道确切的排卵日，也不知道受孕概率、体内精液的量和存活情况`;
  }

  function renderAiStatus(st, userName) {
    fmtCtx = st;
    const u = userName || '{{user}}';
    const L = [];
    if (st.timeKnown === false) L.push(`◆ 档案时间：${fmtFull(st.now)}（故事尚未给出具体日期：请按角色卡/开场白的设定定下日期，写在本次回复末尾的记录里）`);
    else L.push(`◆ 档案时间：${fmtFull(st.now)}（下一段剧情从此时之后开始）`);
    const milk = milkAt(st, st.now);
    if (st.preg) {
      const p = st.preg;
      const ga = Math.max(0, Math.floor((st.now - p.lmp) / 24));
      const gaW = ga / 7;
      const fathers = [...new Set(p.fetuses.map(f => f.father))];
      const fp = fetusParts(p, true);
      const hidePreg = st.aware === '未察觉';
      L.push(`◆ ${hidePreg ? '【隐藏】' : ''}妊娠：已怀孕，孕${Math.floor(ga / 7)}周+${ga % 7}天，${fp.label}（${fp.kids}）；标准预产期 ${fmtDate(p.edd)}`);
      const perKid = fathers.length > 1 ? `（${p.fetuses.map((f, i) => `子${i + 1}←${f.father}`).join('，')}）` : '';
      L.push(`◆ ${st.fatherKnown ? '' : '【隐藏】'}孩子父亲：${fathers.join('、')}${perKid}`);
      if (p.laborStarted) L.push('◆ ⚠ 已进入临产：规律宫缩已开始，请在接下来的剧情中推进分娩。');
      else L.push(`◆ 当前可能的身体表现：${p.oviparous ? '腹部因卵而隆起' : SYMPTOM_TABLE.filter(([k]) => gaW >= k).pop()[1]}`);
      const cand = p.candidates.length > 1 ? `（${u}可能的对象：${p.candidates.join('、')}）` : '';
      const awareHint = {
        未察觉: `◆ ${u}的认知：尚未察觉自己怀孕。只能通过身体信号侧面描写，除非剧情中验孕或就医，任何角色都不应知道怀孕与父亲身份。`,
        怀疑但未确认: `◆ ${u}的认知：怀疑自己可能怀孕，但尚未确认。`,
        已确认怀孕: `◆ ${u}的认知：已确认怀孕，但尚不确定孩子父亲${cand}。`,
        已确认怀孕且知晓父亲: `◆ ${u}的认知：已确认怀孕，并知道孩子的父亲是谁。`,
      };
      L.push(awareHint[st.aware] || awareHint['未察觉']);
    } else if (!st.cycle && st.post) {
      const d = Math.floor((st.now - st.post.start) / 24) + 1;
      L.push(st.post.kind === 'birth' ? `◆ 产后第 ${d} 天（${d <= 42 ? '产褥期' : '产后'}${st.post.breastfeeding ? '，哺乳中' : ''}），尚未恢复排卵，此阶段不会怀孕。` : `◆ 妊娠终止后第 ${d} 天，身体恢复中，尚未恢复排卵。`);
      L.push('◆ 妊娠：未怀孕');
    } else if (st.cycle) {
      const c = st.cycle;
      const ph = cyclePhase(st);
      L.push(`◆ 生理阶段：${ph.label}（周期 Day${ph.day}/${c.len}）｜${PHASE_PHYS[ph.key](ph.day)}｜${PHASE_BODY[ph.key](ph.day)}`);
      const res = reservoirNow(st);
      L.push(`◆ ${u}对自己周期的感觉（她只知道大概）：${selfCycleText(st)}`);
      if (res.S > 0.001) L.push(`◆ 体内残留有效精液：${res.list.map(x => `${x.p} 约${round(x.e, 2)}ml（${pct(x.share, 0)}）${x.unaware ? '〔她本人不知情〕' : ''}`).join('、')}`);
      const f = st.fert;
      if (!c.resolved) {
        const cf = computeFertility(st, c.ov);
        L.push(cf.S > 0 ? `◆ 本周期受孕可能：约 ${pct(cf.pConc, 1)}（是否怀孕由系统在排卵后判定；判定前不要描写确定怀孕）` : '◆ 本周期受孕可能：目前为 0（体内没有能存活到排卵的精液）');
      } else if (f && f.result === 'fertilized' && !f.implantResolved) {
        L.push(`◆ 【隐藏】已受精、尚未着床（父：${[...new Set(f.embryos.map(e => e.father))].join('、')}）。${u}身体没有任何可察觉的变化，不要描写任何怀孕迹象。`);
      } else {
        L.push(`◆ 本周期已无受孕可能；下次月经预计 ${fmtDate(cycleEnd(c))}`);
      }
      if (activeEffects(st).length) L.push(`◆ 药物与道具（临时效果，到期自动恢复）：${effectsText(st)}`);
      L.push('◆ 妊娠：未怀孕');
    }
    L.push(`◆ 长期避孕：${contraInfo(st.contra).name}`);
    L.push(`◆ 泌乳：${milk.ml > 0 ? `${milk.ml} ml/天（${milk.kind}）` : '无'}｜累计生产：${st.births} 次`);
    if (F.zones && Object.keys(st.zones).length) L.push(`◆ 敏感带：${Object.entries(st.zones).map(([k, n]) => `${k} ${zoneLevel(n)}级`).join('、')}`);
    if (F.exam !== false) {
      L.push(`◆ 精确数据（平时任何角色都不知道；剧情里做了检查、扫描或魔法探测时才能得知，届时照这里写）：${examText(st)}`);
      const ex = st.exam;
      // 上次检查的结果：还在同一个周期 / 同一次怀孕 / 同一段恢复期里才算数
      const still = ex && ((st.preg && ex.t >= st.preg.lmp) || (st.cycle && ex.t >= st.cycle.start) || (!st.preg && !st.cycle && st.post && ex.t >= st.post.start));
      if (still) L.push(`◆ 上次检查（${fmtFull(ex.t)}）：${u}和当时在场的人已经得知——${ex.text}。那之后的变化要再检查才知道。`);
    }
    return L.join('\n');
  }

  // ---------------- 检查 / 扫描 / 魔法探测能得知的精确数据（这一刻、这个周期的全部准确内容） ----------------
  function examText(st) {
    fmtCtx = st;
    const P = [];
    const res = reservoirNow(st);
    const spermTxt = res.S > 0.001 ? `体内有活力的精液共 ${round(res.S, 2)}ml（${res.list.map(x => `${x.p} ${round(x.e, 2)}ml 占 ${pct(x.share, 0)}`).join('、')}）` : '体内没有有活力的精液';
    if (st.preg) {
      const p = st.preg;
      const ga = Math.max(0, Math.floor((st.now - p.lmp) / 24));
      const fp = fetusParts(p);
      P.push(`已怀孕，孕 ${Math.floor(ga / 7)} 周+${ga % 7} 天，${fp.label}（${fp.kids}）`);
      P.push(`孩子父亲 ${[...new Set(p.fetuses.map(f => f.father))].join('、')}`);
      if (Number.isFinite(p.ov)) P.push(`受孕于 ${fmtShort(p.ov)} 的排卵${Number.isFinite(p.implantT) ? `，${fmtShort(p.implantT)} 前后着床` : ''}`);
      P.push(`预产期 ${fmtDate(p.edd)}`);
    } else if (!st.cycle && st.post) {
      P.push(`尚未恢复排卵，目前不会怀孕${Number.isFinite(st.post.resume) ? `，预计 ${fmtDate(st.post.resume)} 前后恢复月经周期` : ''}`);
      P.push(spermTxt);
    } else if (st.cycle) {
      const c = st.cycle;
      const ph = cyclePhase(st);
      const f = st.fert;
      P.push(`周期第 ${ph.day} 天 / 共 ${c.len} 天（${ph.label}）`);
      P.push(`排卵${st.now >= c.ov ? '已于' : '预计在'} ${fmtShort(c.ov)}（周期第 ${ph.ovDay} 天${c.induced ? `，${c.induced}促排卵` : ''}）`);
      if (activeEffects(st).length) P.push(`药物与道具：${effectsText(st)}`);
      P.push(spermTxt);
      if (!c.resolved) {
        const cf = computeFertility(st, c.ov);
        if (cf.S > 0) P.push(`照现在体内的精液算，受精率 ${pct(cf.pFert, 1)} × 着床率 ${pct(cf.pImpl, 1)} = 本周期受孕率 ${pct(cf.pConc, 1)}${cf.parts.length > 1 ? `（其中 ${cf.parts.map(x => `${x.p} ${pct(x.pConc, 1)}`).join('、')}）` : ''}`);
        else P.push(`体内没有能存活到排卵的精液，目前受孕率 0%（若受精，着床率约 ${pct(cf.pImpl, 1)}）`);
        const today = cycleOdds(st)[ph.day - 1];
        if (today !== undefined) P.push(`今天若有一次正常量的无套内射，受孕率约 ${today}%`);
        P.push(`不怀孕的话，下次月经预计 ${fmtDate(cycleEnd(c))}`);
      } else if (!f || f.result === 'none') P.push(`本周期排卵时体内没有有效精液，没有受精；下次月经预计 ${fmtDate(cycleEnd(c))}`);
      else if (f.result === 'failed') P.push(`本周期没有受精（当时受精率 ${pct(f.calc.pFert, 1)}）；下次月经预计 ${fmtDate(cycleEnd(c))}`);
      else if (f.result === 'fertilized') {
        const p = implantProb(ageAt(st, f.implantT), f.implantDay, effMult(st, 'implantation'));
        P.push(`已受精：受精卵 ${f.embryos.length} 枚（${f.embryos.map((e, i) => `子${i + 1} ${e.race} ${e.sex}，父亲 ${e.father}`).join('；')}），还没有着床`);
        P.push(`预计 ${fmtShort(f.implantT)} 前后着床，着床率 ${pct(p, 1)}`);
      } else P.push(`受精卵没能着床（当时着床率 ${pct(f.implP, 1)}），本周期没有怀孕；下次月经预计 ${fmtDate(cycleEnd(c))}`);
    }
    return P.join('；');
  }
  /** 剧情里做了检查：记下当时查到的内容；怀孕时等于确认了怀孕和孩子父亲（不受验孕时机限制） */
  function applyExam(st, t, notes) {
    st.exam = { t, text: examText(st) };
    let extra = '';
    if (st.preg) {
      st.fatherKnown = true;
      if (st.aware !== AWARE_ORDER[3]) {
        st.aware = AWARE_ORDER[3];
        extra = '，确认了怀孕和孩子父亲';
      }
    }
    log(st, t, `🔬 检查：得知了此刻的精确数据${extra}`, notes);
  }

  // ---------------- 手动修正 ----------------
  function editableText(st) {
    fmtCtx = st;
    const L = ['# 修改需要的行后点确定；以 # 开头的内容会被忽略。未孕时“怀孕=否”，并用“周期第几天”调整。'];
    L.push(`当前时间 = ${fmtIso(st.now)}${st.timeKnown === false ? '    # 日期未定：改成具体日期（如 2026-09-14 22:30）即可校准' : ''}`);
    if (st.cycle) {
      L.push(`周期第几天 = ${cycleDay(st.cycle, st.now)}`);
      L.push(`本周期长度 = ${st.cycle.len}`);
    } else {
      L.push('周期第几天 = ');
      L.push(`本周期长度 = ${U.cycle_length || 28}`);
    }
    L.push(`长期避孕 = ${st.contra}    # ${Object.keys(CONTRA).join('/')}`);
    L.push(`怀孕 = ${st.preg ? '是' : '否'}`);
    if (st.preg) {
      const ga = Math.floor((st.now - st.preg.lmp) / 24);
      L.push(`孕周 = ${Math.floor(ga / 7)}+${ga % 7}    # 周+天`);
      L.push(`胎儿 = ${st.preg.fetuses.map(f => `${f.race} ${f.sex} ${f.father}`).join('; ')}    # 种族 性别 父亲，多胎用 ; 分隔`);
      L.push(`知情状态 = ${st.aware}    # ${AWARE_ORDER.join('/')}`);
    } else {
      L.push('孕周 = ');
      L.push('胎儿 = ');
      L.push('知情状态 = ');
    }
    L.push(`生产次数 = ${st.births}`);
    L.push(`哺乳中 = ${st.post && st.post.kind === 'birth' && st.post.breastfeeding && !st.post.weanT ? '是' : '否'}`);
    return L.join('\n');
  }

  function applyEdits(prev, text) {
    const st = clone(prev);
    const kv = {};
    for (const line of String(text).split(/\r?\n/)) {
      const clean = line.replace(/#.*$/, '').trim();
      const m = clean.match(/^([^=＝]+)[=＝](.*)$/);
      if (m) kv[m[1].trim()] = m[2].trim();
    }
    fmtCtx = st;
    const t = parseTime(kv['当前时间']);
    if (t !== null && st.timeKnown === false) {
      shiftState(st, t - st.now);
      st.timeKnown = true;
    } else if (t !== null && Math.abs(t - st.now) > 0.01) {
      if (t > st.now) advanceTo(st, t, []);
      else st.now = t;
    }
    if (kv['长期避孕'] && CONTRA[kv['长期避孕']]) st.contra = kv['长期避孕'];
    if (/^\d+$/.test(kv['生产次数'] || '')) st.births = +kv['生产次数'];
    const wantPreg = /^(是|true|yes|1)$/i.test(kv['怀孕'] || '');
    if (wantPreg) {
      const gm = String(kv['孕周'] || '').match(/(\d+)\s*(?:\+\s*(\d+))?/);
      const gaDays = gm ? +gm[1] * 7 + (+gm[2] || 0) : st.preg ? Math.floor((st.now - st.preg.lmp) / 24) : 28;
      const fetuses = String(kv['胎儿'] || '')
        .split(/[;；]/)
        .map(s => s.trim())
        .filter(Boolean)
        .map(s => {
          const [race, sex, ...fa] = s.split(/\s+/);
          return { race: race || '人类', sex: /女|雌|f/i.test(sex || '') ? '女' : '男', father: fa.join(' ') || '未知' };
        });
      const oldFetuses = st.preg ? st.preg.fetuses : null;
      const fs = fetuses.length ? fetuses : oldFetuses || [{ race: '人类', sex: rng() < MALE_RATE ? '男' : '女', father: '未知' }];
      const lmp = st.now - gaDays * 24;
      if (!st.preg || Math.abs(st.preg.lmp - lmp) > 12 || JSON.stringify(fs) !== JSON.stringify(oldFetuses)) {
        const trace = st.preg ? st.preg.trace : { legacy: true };
        st.preg = buildPregnancy(st, { lmp, ov: lmp + 13 * 24, fetuses: fs, trace: null });
        st.preg.trace = trace;
      }
      st.cycle = null;
      st.fert = null;
      st.post = null;
      if (AWARE_ORDER.includes(kv['知情状态'])) st.aware = kv['知情状态'];
      else if (!AWARE_ORDER.includes(st.aware)) st.aware = '未察觉';
      st.fatherKnown = st.aware === '已确认怀孕且知晓父亲';
    } else {
      if (st.preg) {
        st.preg = null;
        st.aware = '无';
      }
      const day = parseInt(kv['周期第几天'], 10);
      const len = parseInt(kv['本周期长度'], 10);
      const curDay = st.cycle ? cycleDay(st.cycle, st.now) : null;
      if ((day > 0 && day !== curDay) || (len >= 20 && st.cycle && len !== st.cycle.len) || (!st.cycle && day > 0)) {
        const d = day > 0 ? day : curDay || 1;
        st.cycleNo = Math.max(0, (st.cycleNo || 1) - (st.cycle ? 1 : 0));
        st.cycle = makeCycle(st, dayStart(st.now) - (d - 1) * 24, len >= 20 ? len : undefined);
        if (st.cycle.len < d) st.cycle.len = d + 1;
        st.fert = null;
        st.post = st.post && st.post.kind === 'birth' ? { ...st.post, resumed: true } : null;
        if (st.cycle.ov + POST_OV_H <= st.now) {
          st.cycle.resolved = true;
          st.fert = { t: st.cycle.ov, result: 'none', calc: null };
        }
      }
    }
    if (st.post && st.post.kind === 'birth' && kv['哺乳中']) applyBreastfeeding(st, /^(是|true|yes|1)$/i.test(kv['哺乳中']), st.now, []);
    log(st, st.now, '✏ 手动修正状态');
    return st;
  }

  // ---------------- 旧版面板迁移 ----------------
  function parseLegacyPanel(text) {
    const blocks = String(text || '').match(/<status_profile[^>]*>(?:(?!<status_profile\b)[\s\S])*?<\/status_profile>/g);
    if (!blocks) return null;
    const b = blocks[blocks.length - 1];
    const get = key => {
      const m = b.match(new RegExp(`${key}\\s*[:：]\\s*([^\\n]*)`));
      return m ? m[1].trim() : '';
    };
    const val = key => (get(key).split(/[|｜]/)[1] || '').trim();
    const seed = {};
    const tm = get('次要描述').match(/当前时间\s*[:：]\s*([^/／]+)/);
    if (tm) seed.now = tm[1].trim();
    let m = get('进度描述').match(/Day\s*(\d+)/i);
    if (m) seed.cycleDay = +m[1];
    m = get('进度描述').match(/孕\s*(\d+)\s*周(?:\s*\+\s*(\d+)\s*天)?/);
    if (m && /孕期|妊娠|怀孕/.test(get('状态标题'))) {
      seed.pregnant = true;
      seed.gaDays = +m[1] * 7 + (+m[2] || 0);
      const fa = val('数据项四').replace(/（.*?）|\(.*?\)/g, '').replace(/[[\]]/g, '');
      seed.fathers = fa && fa !== '无' ? fa.split(/[,，、]/).map(s => s.trim()).filter(Boolean) : [];
      const six = val('数据项六');
      const cm = six.match(/(单|双|三|四|五)胎/);
      seed.count = cm ? { 单: 1, 双: 2, 三: 3, 四: 4, 五: 5 }[cm[1]] : seed.fathers.length || 1;
      seed.aware = val('数据项五');
    }
    m = val('数据项八').match(/(\d+)/);
    if (m) seed.births = +m[1];
    return seed;
  }

  return {
    step,
    initState,
    computeFertility,
    renderPanel,
    renderAiStatus,
    editableText,
    applyEdits,
    parseLegacyPanel,
    parseTime,
    anchorText,
    examText,
    activeEffects,
    fmtIso,
    fmtFull,
    milkAt,
    reservoirNow,
    _internals: { TIMING_W, EXPECTED_IMPLANT_SURVIVAL, contraFactor, implantProb, expectedImplant, advanceTo },
  };
}

function defaultRng() {
  try {
    const a = new Uint32Array(1);
    crypto.getRandomValues(a);
    return a[0] / 4294967296;
  } catch (e) {
    return Math.random();
  }
}

export { createBioEngine, defaultRng };
