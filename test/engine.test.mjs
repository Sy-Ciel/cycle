// 结算引擎测试（由酒馆助手脚本版移植）：node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBioEngine } from '../src/engine.js';
import { extractJson, PARSER } from '../src/parser-prompt.js';
import { DEFAULT_PROFILE, DEFAULT_SETTINGS } from '../src/core.js';

// 引擎的配置：扩展里由设置和角色参数拼成，这里直接给一份默认的
const CONFIG = {
  user: { ...DEFAULT_PROFILE },
  features: { ...DEFAULT_SETTINGS.features },
  twins: { ...DEFAULT_SETTINGS.twins },
  partners: {},
  species_profiles: DEFAULT_SETTINGS.species_profiles,
  output: { uterus_capacity_ml: DEFAULT_SETTINGS.capacity_ml },
  contents: { overflow_per_hour: DEFAULT_SETTINGS.overflow_per_hour, wash_remove: DEFAULT_SETTINGS.wash_remove },
};

function seeded(seed) {
  // mulberry32
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function makeCfg(over = {}) {
  const cfg = JSON.parse(JSON.stringify(CONFIG));
  cfg.user.cycle_variation = false;
  cfg.user.start_cycle_day = 1;
  for (const [k, v] of Object.entries(over)) Object.assign(cfg[k], v);
  return cfg;
}
const iso = h => {
  const d = new Date(h * 3600000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
const sex = (t, partner, extra = {}) => ({ time: iso(t), partner, species: '人类', act: 'vaginal', ejaculation: 'inside', count: 1, volume: 'normal', volume_ml: null, condom: 'none', after: 'none', ...extra });

// 建档于周期第 1 天 00:00，返回 (engine, state, ovulationTime)
function fresh(seed, cfgOver) {
  const E = createBioEngine(makeCfg(cfgOver), seeded(seed));
  const { state } = E.step(null, { now: '2026-01-01 00:00', events: [] });
  return { E, st: state, ov: state.cycle.ov };
}

test('Wilcox 校准：精子存活权重在排卵日为 1 且单调递减', () => {
  const E = createBioEngine(makeCfg(), seeded(1));
  const W = E._internals.TIMING_W;
  assert.equal(W[0][1], 1);
  for (let i = 1; i < W.length; i++) assert.ok(W[i][1] <= W[i - 1][1]);
  assert.equal(W[W.length - 1][1], 0);
});

test('单次正常射精的日受孕率符合 Wilcox 1995（排卵日≈33%，排卵前5天≈10%）', () => {
  const expectFor = (daysBefore, target, tol) => {
    let preg = 0;
    const N = 6000;
    for (let i = 0; i < N; i++) {
      const { E, st, ov } = fresh(1000 + i);
      let r = E.step(st, { now: iso(ov - daysBefore * 24), events: [sex(ov - daysBefore * 24, '甲')] });
      r = E.step(r.state, { now: iso(ov + 20 * 24), events: [] });
      if (r.state.preg) preg++;
    }
    const rate = preg / N;
    assert.ok(Math.abs(rate - target) < tol, `距排卵 ${daysBefore} 天：${rate.toFixed(3)}，期望约 ${target}`);
  };
  expectFor(0, 0.33, 0.035);
  expectFor(2, 0.27, 0.035);
  expectFor(5, 0.1, 0.025);
  expectFor(8, 0, 0.001);
});

test('确定性：各角色受精率 = 总受精率 × 精液占比（15/10/5ml → 50/33/17%）', () => {
  const { E, st, ov } = fresh(3);
  const t = ov - 24;
  const r = E.step(st, {
    now: iso(t),
    events: [sex(t, 'A', { volume_ml: 15 }), sex(t, 'B', { volume_ml: 10 }), sex(t, 'C', { volume_ml: 5 })],
  });
  const calc = E.computeFertility(r.state, ov);
  const byName = Object.fromEntries(calc.parts.map(p => [p.p, p]));
  assert.ok(Math.abs(byName.A.share - 0.5) < 1e-9);
  assert.ok(Math.abs(byName.B.share - 1 / 3) < 1e-9);
  assert.ok(Math.abs(byName.C.share - 1 / 6) < 1e-9);
  const sum = calc.parts.reduce((s, p) => s + p.pFert, 0);
  assert.ok(Math.abs(sum - calc.pFert) < 1e-12);
  assert.ok(calc.pFert <= 0.97);
});

test('父系判定频率与精液占比一致', () => {
  const count = { A: 0, B: 0, C: 0 };
  let total = 0;
  for (let i = 0; i < 5000; i++) {
    const { E, st, ov } = fresh(5000 + i, { user: { constitution: 3 } });
    const t = ov - 24;
    let r = E.step(st, { now: iso(t), events: [sex(t, 'A', { volume_ml: 15 }), sex(t, 'B', { volume_ml: 10 }), sex(t, 'C', { volume_ml: 5 })] });
    r = E.step(r.state, { now: iso(ov + 2 * 24), events: [] });
    const f = r.state.fert;
    if (f && f.embryos) {
      for (const e of f.embryos) {
        count[e.father]++;
        total++;
      }
    }
  }
  assert.ok(total > 3000);
  assert.ok(Math.abs(count.A / total - 0.5) < 0.03, JSON.stringify(count));
  assert.ok(Math.abs(count.B / total - 1 / 3) < 0.03, JSON.stringify(count));
  assert.ok(Math.abs(count.C / total - 1 / 6) < 0.03, JSON.stringify(count));
});

test('越早射入的精子到排卵时存活越少（精子竞争）', () => {
  const { E, st, ov } = fresh(9);
  const r = E.step(st, { now: iso(ov - 12), events: [sex(ov - 4 * 24, '早'), sex(ov - 12, '晚')] });
  const calc = E.computeFertility(r.state, ov);
  const byName = Object.fromEntries(calc.parts.map(p => [p.p, p.share]));
  assert.ok(byName['晚'] > 0.7, JSON.stringify(byName));
});

function yearly(seed, cfgOver, extra) {
  // 13 个周期、易孕期内隔天一次，统计一年内怀孕比例
  let preg = 0;
  const N = 1500;
  for (let i = 0; i < N; i++) {
    const { E, st, ov } = fresh(seed + i, cfgOver);
    let s = st;
    let ovT = ov;
    for (let c = 0; c < 13 && !s.preg; c++) {
      const evs = [-6, -4, -2, 0].map(d => sex(ovT + d * 24, '伴侣', extra));
      let r = E.step(s, { now: iso(ovT), events: evs });
      r = E.step(r.state, { now: iso(r.state.cycle ? r.state.cycle.start + r.state.cycle.len * 24 + 1 : ovT + 20 * 24), events: [] });
      s = r.state;
      if (s.cycle) ovT = s.cycle.ov;
    }
    if (s.preg) preg++;
  }
  return preg / N;
}

test('完好避孕套：一年失败率约 2%（Trussell 完美使用）', () => {
  const rate = yearly(20000, {}, { condom: 'intact' });
  assert.ok(rate > 0.003 && rate < 0.05, `${rate}`);
});

test('无避孕、易孕期规律性生活：一年内怀孕率 >90%（年轻夫妇）', () => {
  const rate = yearly(30000, {}, {});
  assert.ok(rate > 0.9, `${rate}`);
});

test('短效避孕药显著降低受孕率', () => {
  const rate = yearly(40000, { user: { contraception: 'pill' } }, {});
  const none = yearly(30000, {}, {});
  assert.ok(rate < none * 0.5, `pill=${rate} none=${none}`);
});

test('年龄：35–39 岁单周期受孕率约为 19–26 岁的一半（Dunson 2002）', () => {
  const rate = age => {
    let p = 0;
    for (let i = 0; i < 5000; i++) {
      const { E, st, ov } = fresh(60000 + i, { user: { age } });
      let r = E.step(st, { now: iso(ov - 24), events: [sex(ov - 48, '甲'), sex(ov - 24, '甲')] });
      r = E.step(r.state, { now: iso(ov + 20 * 24), events: [] });
      if (r.state.preg) p++;
    }
    return p / 5000;
  };
  const young = rate(24);
  const old = rate(37);
  assert.ok(old / young > 0.35 && old / young < 0.65, `young=${young} old=${old}`);
});

test('双胎率约 1–2%（异卵 + 同卵）', () => {
  let preg = 0;
  let multi = 0;
  for (let i = 0; i < 20000; i++) {
    const { E, st, ov } = fresh(80000 + i);
    let r = E.step(st, { now: iso(ov - 24), events: [sex(ov - 48, '甲'), sex(ov - 24, '甲')] });
    r = E.step(r.state, { now: iso(ov + 20 * 24), events: [] });
    if (r.state.preg) {
      preg++;
      if (r.state.preg.fetuses.length > 1) multi++;
    }
  }
  const rate = multi / preg;
  assert.ok(rate > 0.004 && rate < 0.03, `${rate} (${multi}/${preg})`);
});

test('紧急避孕药在排卵前数天服用会推迟排卵', () => {
  const { E, st, ov } = fresh(7);
  const t = ov - 4 * 24;
  const r = E.step(st, { now: iso(t + 2), events: [sex(t, '甲')], emergency_contraception: { time: iso(t + 1), type: 'LNG' } });
  const log = r.state.log.map(l => l.text).join('\n');
  assert.match(log, /紧急避孕/);
  if (/成功推迟/.test(log)) assert.ok(r.state.cycle.ov > ov + 4 * 24);
});

test('体外射精与肛交不产生宫内精液；前列腺液有极小风险', () => {
  const { E, st, ov } = fresh(11);
  const r = E.step(st, { now: iso(ov), events: [sex(ov - 24, '甲', { ejaculation: 'outside' }), sex(ov - 20, '乙', { act: 'anal', ejaculation: 'inside' })] });
  const calc = E.computeFertility(r.state, ov);
  assert.ok(calc.pFert > 0 && calc.pFert < 0.02, `${calc.pFert}`);
  assert.deepEqual(calc.parts.map(p => p.p), ['甲']);
});

test('完整孕程：受孕 → 临产 → 剧情跳过自动分娩 → 产后泌乳 → 月经恢复', () => {
  let st;
  let E;
  for (let seed = 1; seed < 500; seed++) {
    const f = fresh(seed, { user: { constitution: 3 } });
    const r = f.E.step(f.st, { now: iso(f.ov + 15 * 24), events: [sex(f.ov - 24, '阿杰')] });
    if (r.state.preg) {
      st = r.state;
      E = f.E;
      break;
    }
  }
  assert.ok(st && st.preg, '应能受孕');
  assert.equal(st.aware, '未察觉');
  let r = E.step(st, { now: iso(st.now + 40 * 24), events: [], awareness: { suspects: true, confirmed: true, father_known: false } });
  assert.equal(r.state.aware, '已确认怀孕且知晓父亲'); // 只有一位候选父亲
  const panel = E.renderPanel(r.state, '小雪');
  assert.match(panel, /孕期健康监测/);
  assert.match(panel, /致孕方 \| 阿杰/);
  r = E.step(r.state, { now: iso(r.state.preg.laborT + 10 * 24), events: [] });
  assert.equal(r.state.preg, null);
  assert.equal(r.state.births, 1);
  assert.ok(E.milkAt(r.state, r.state.now).ml > 300);
  r = E.step(r.state, { now: iso(r.state.now + 30 * 24), events: [], breastfeeding: false });
  r = E.step(r.state, { now: iso(r.state.now + 60 * 24), events: [] });
  assert.ok(r.state.cycle, '停止哺乳后月经周期应恢复');
  assert.equal(E.milkAt(r.state, r.state.now).ml, 0);
});

test('剧情描写的分娩', () => {
  const { E, st } = fresh(1);
  const r0 = E.applyEdits(st, '怀孕 = 是\n孕周 = 39+2\n胎儿 = 人类 女 阿明\n知情状态 = 已确认怀孕且知晓父亲');
  assert.ok(r0.preg);
  const r = E.step(r0, { now: iso(r0.now + 5), events: [], pregnancy_end: { type: 'birth', time: iso(r0.now + 4) } });
  assert.equal(r.state.births, 1);
  assert.equal(r.state.post.kind, 'birth');
});

test('手动修正：周期第几天', () => {
  const { E, st } = fresh(2);
  const s2 = E.applyEdits(st, E.editableText(st).replace(/周期第几天 = \d+/, '周期第几天 = 12'));
  assert.ok(s2.cycle);
  assert.equal(Math.floor((s2.now - s2.cycle.start) / 24) + 1, 12);
});

test('异种：狼人不被误判为人类；开启 xeno 后按胎数表整窝着床', () => {
  let litters = 0;
  let found = false;
  for (let i = 0; i < 300 && !found; i++) {
    const { E, st, ov } = fresh(90000 + i, { user: { constitution: 3 }, features: { xeno: true } });
    let r = E.step(st, { now: iso(ov - 12), events: [sex(ov - 24, '灰狼', { species: '狼人' })] });
    r = E.step(r.state, { now: iso(ov + 20 * 24), events: [] });
    if (r.state.preg) {
      found = true;
      assert.equal(r.state.preg.profile, '犬科/狼人');
      assert.ok(r.state.preg.fetuses.every(f => f.father === '灰狼'));
      litters = r.state.preg.fetuses.length;
    }
  }
  assert.ok(found && litters >= 1);
  // 关闭 xeno：按人类生理处理，孩子种族随父方记录
  const { E, st } = fresh(5);
  const s2 = E.applyEdits(st, '怀孕 = 是\n孕周 = 8+0\n胎儿 = 狼人 男 灰狼');
  assert.equal(s2.preg.profile, null);
});

test('剧情时间解析：中文日期、星期、下午/晚上、架空纪年', () => {
  const E = createBioEngine(makeCfg(), seeded(1));
  const f = s => E.fmtIso(E.parseTime(s));
  assert.equal(f('2026-09-14 22:30'), '2026-09-14 22:30');
  assert.equal(f('2026年9月14日（周一）晚上10点'), '2026-09-14 22:00');
  assert.equal(f('2026/9/14 下午3:15'), '2026-09-14 15:15');
  assert.equal(f('1023-03-03 06:00'), '1023-03-03 06:00');
  assert.equal(E.parseTime('剧情第3天 22:00'), null);
});

test('正文给出的剧情时间优先于解析模型；倒退的时间被忽略', () => {
  const E = createBioEngine(makeCfg(), seeded(2));
  let r = E.step(null, { now: '2026-09-01 10:00', events: [] }, { storyTime: '2026-09-14 22:30' });
  assert.equal(E.fmtIso(r.state.now), '2026-09-14 22:30');
  r = E.step(r.state, { now: '2026-09-15 08:00', events: [] }, { storyTime: '2026-09-15 09:00' });
  assert.equal(E.fmtIso(r.state.now), '2026-09-15 09:00');
  r = E.step(r.state, { now: null, elapsed_hours: 2, events: [] }, { storyTime: '2026-09-10 09:00' });
  assert.equal(E.fmtIso(r.state.now), '2026-09-15 11:00');
  assert.match(r.state.log.map(l => l.text).join('\n'), /早于档案时间/);
});

test('日期未知时显示“剧情第N天”，拿到日期后整体校准且周期天数不变', () => {
  const E = createBioEngine(makeCfg({ user: { start_cycle_day: 5 } }), seeded(3));
  let r = E.step(null, { now: null, events: [] });
  assert.equal(r.state.timeKnown, false);
  const p1 = E.renderPanel(r.state, '小雪');
  assert.match(p1, /当前时间: 剧情第1天 08:00/);
  assert.doesNotMatch(p1, /20\d\d\./);
  assert.match(E.renderAiStatus(r.state, '小雪'), /故事尚未给出具体日期/);
  r = E.step(r.state, { now: null, elapsed_hours: 26, events: [] });
  assert.match(E.renderPanel(r.state, '小雪'), /当前时间: 剧情第2天 10:00/);
  const day = st => Math.floor((st.now - st.cycle.start) / 24) + 1;
  const before = day(r.state);
  r = E.step(r.state, { now: null, elapsed_hours: 3, events: [] }, { storyTime: '2026-09-14 13:00' });
  assert.equal(r.state.timeKnown, true);
  assert.equal(E.fmtIso(r.state.now), '2026-09-14 13:00');
  assert.equal(day(r.state), before);
  assert.match(E.renderPanel(r.state, '小雪'), /当前时间: 2026\.09\.14 13:00/);
});

test('旧版存档（用了现实时钟）拿到正文时间后校准，而不是被当作倒退忽略', () => {
  const E = createBioEngine(makeCfg(), seeded(4));
  const old = E.step(null, { now: '2026-09-25 13:54', events: [] }).state;
  delete old.timeKnown;
  const r = E.step(old, { now: null, events: [] }, { storyTime: '2026-03-01 20:00' });
  assert.equal(E.fmtIso(r.state.now), '2026-03-01 20:00');
  assert.equal(r.state.timeKnown, true);
});

test('精液明细：每人一段（体内量｜占比｜活性｜最近行为），活性按仍有活力的比例；没有精液进入时活性为 -', () => {
  const { E, st } = fresh(3);
  const t = st.now + 24;
  const r = E.step(st, {
    now: iso(t + 48),
    events: [
      sex(t, '阿杰'), // 两天前射入
      sex(t + 47, '阿明', { volume: 'large' }), // 刚射入
      sex(t + 47.5, '阿杰', { act: 'insemination', volume_ml: 3, semen_age_hours: 8.5 }), // 放了 8.5 小时才注入
      sex(t + 46, '老王', { act: 'oral', ejaculation: 'oral' }), // 口交，没有精液进入阴道
    ],
  });
  const line = E.renderPanel(r.state, '小雪').split('\n').find(l => l.startsWith('精液明细：'));
  assert.ok(line, '面板里有精液明细');
  const people = line.slice('精液明细：'.length).split(' ‖ ').map(x => x.split('｜'));
  const by = Object.fromEntries(people.map(f => [f[0], f]));
  assert.deepEqual(Object.keys(by), ['阿明', '阿杰', '老王'], '按体内量从多到少');
  assert.ok(Number(by['阿明'][3]) >= 95, '刚射入的活性接近 100%');
  assert.ok(Number(by['阿杰'][3]) < 60, '两天前的精液加上放久了才注入的，活性偏低');
  assert.equal(by['老王'][1], '0');
  assert.equal(by['老王'][3], '-', '没有精液进入');
  assert.match(by['阿杰'][4], /阴道内射精 ≈3ml；.*精液注入阴道\(离体约8\.5小时\) ≈3ml/);
  const total = people.reduce((a, f) => a + Number(f[2]), 0);
  assert.ok(total >= 99 && total <= 101, '占比合计 100%');
});

test('周期日：取代身体状况；每天的受孕率在排卵前 6 天内升高、排卵后归零，峰值约 33%（Wilcox）', () => {
  const { E, st } = fresh(5);
  const lines = E.renderPanel(st, '小雪').split('\n');
  assert.ok(!lines.some(l => /身体状况/.test(l)), '面板里不再有身体状况');
  assert.match(lines.find(l => l.startsWith('状态条二：')), /📅 \| 周期日 \| 第 1 天 \/ 共 28 天，排卵日 Day14；易孕日 Day\d+–1[45]；今天受孕率约 0%/);
  const [days, today, ov, period, odds] = lines.find(l => l.startsWith('周期日历：')).slice(5).split('｜');
  assert.equal(days, '28');
  assert.equal(today, '1');
  assert.equal(ov, '14');
  assert.equal(period, '5');
  const p = odds.split(',').map(Number);
  assert.equal(p.length, 28);
  assert.ok(p.slice(0, 7).every(x => x === 0), '经期和卵泡早期为 0');
  const peak = Math.max(...p);
  assert.ok(peak > 25 && peak < 40, `峰值 ${peak}%`);
  assert.ok([13, 14].includes(p.indexOf(peak) + 1), '峰值在排卵日或前一天');
  assert.ok(p.slice(15).every(x => x === 0), '排卵后第 2 天起为 0');
  for (let i = 8; i < p.indexOf(peak); i++) assert.ok(p[i] >= p[i - 1], '排卵前逐日升高');
});

test('卵子状态：卵泡 → 优势卵泡 → 排卵 → 受精卵各期 → 着床；没受精时为退化的卵子', () => {
  const line = (E, s) => E.renderPanel(s, '小雪').split('\n').find(l => l.startsWith('卵子状态：')).slice(5).split('｜');
  // 必定受精
  const A = createBioEngine(makeCfg(), () => 0.01);
  let s = A.step(null, { now: '2026-01-01 08:00', events: [] }).state;
  assert.equal(line(A, s)[0], 'follicles');
  const ov = s.cycle.ov;
  const keys = [];
  for (const h of [-72, -6, 30, 54, 75, 100, 125]) {
    s = A.step(s, { now: iso(ov + h), events: h === -6 ? [sex(ov - 8, '阿杰')] : [] }).state;
    keys.push(line(A, s)[0]);
  }
  assert.deepEqual(keys, ['dominant', 'dominant', 'cell2', 'cell4', 'cell8', 'morula', 'blastocyst']);
  assert.equal(line(A, s)[5], 'pending', '带上周期阶段（决定内膜厚度）');
  assert.ok(['L', 'R'].includes(line(A, s)[6]), '排卵侧');
  s = A.step(s, { now: iso(ov + 24 * 14), events: [] }).state;
  assert.equal(line(A, s)[0], 'implanted');
  assert.equal(line(A, s)[5], 'preg');
  s = A.step(s, { now: iso(ov + 24 * 60), events: [] }).state;
  assert.equal(line(A, s)[0], 'fetus', '孕 9 周起画孕囊和胎儿');
  // 必定不受精
  const B = createBioEngine(makeCfg(), () => 0.99);
  let t = B.step(null, { now: '2026-01-01 08:00', events: [] }).state;
  const ov2 = t.cycle.ov;
  t = B.step(t, { now: iso(ov2 + 2), events: [sex(ov2 - 10, '阿杰')] }).state;
  const rel = line(B, t);
  assert.equal(rel[0], 'released');
  assert.equal(rel[4], '1', '体内有精子');
  t = B.step(t, { now: iso(ov2 + 40), events: [] }).state;
  assert.equal(line(B, t)[0], 'degenerated');
});

test('宫内液体：未孕时输出“体内精液量｜宫腔容积｜溢出速度”（容积默认 25ml，可在 CONFIG.output.uterus_capacity_ml 修改）；孕期不输出', () => {
  const { E, st } = fresh(3);
  const t = st.now + 24;
  const r = E.step(st, { now: iso(t + 2), events: [sex(t, '阿杰'), sex(t + 1, '阿明', { volume: 'large' })] });
  const lines = E.renderPanel(r.state, '小雪').split('\n');
  const [ml, cap] = lines.find(l => l.startsWith('宫内液体：')).slice(5).split('｜').map(Number);
  assert.equal(cap, 25);
  const sum = lines.find(l => l.startsWith('精液明细：')).slice(5).split(' ‖ ').reduce((a, x) => a + Number(x.split('｜')[1]), 0);
  assert.ok(Math.abs(ml - sum) < 0.02, `与精液明细的体内量合计一致（${ml} / ${sum}）`);
  const capLine = v => {
    const E2 = createBioEngine({ ...makeCfg(), output: { ...CONFIG.output, uterus_capacity_ml: v } }, seeded(3));
    return E2.renderPanel(E2.step(null, { now: '2026-01-01 00:00', events: [] }).state, '小雪').split('\n').find(l => l.startsWith('宫内液体：'));
  };
  assert.equal(capLine(40), '宫内液体：0｜40｜20', '第三项是超出部分每小时流出的百分比（默认 20%）');
  for (const bad of [0, -5, 'abc', null, Infinity]) assert.equal(capLine(bad), '宫内液体：0｜25｜20', `容积填 ${bad} 时按 25ml`);
  const A = createBioEngine(makeCfg(), () => 0.01);
  let s = A.step(null, { now: '2026-01-01 08:00', events: [] }).state;
  s = A.step(s, { now: iso(s.cycle.ov + 24 * 20), events: [sex(s.cycle.ov - 8, '阿杰')] }).state;
  assert.ok(s.preg);
  assert.ok(!A.renderPanel(s, '小雪').includes('宫内液体：'), '孕期不输出');
});

test('缓慢溢出：超过宫腔容积的部分按 CONFIG.contents.overflow_per_hour 每小时流出，没超过时不动；速度可调', () => {
  const run = (rate, hours) => {
    const { E, st } = fresh(3, { contents: { overflow_per_hour: rate } });
    const t = st.now + 24;
    let s = E.step(st, { now: iso(t), events: [sex(t, '阿杰', { volume_ml: 60 })] }).state;
    const at = h => {
      s = E.step(s, { now: iso(t + h), events: [] }).state;
      return Number(E.renderPanel(s, '小雪').split('\n').find(l => l.startsWith('宫内液体：')).slice(5).split('｜')[0]);
    };
    return hours.map(at);
  };
  const [h0, h1, h3, h10] = run(0.2, [0, 1, 3, 10]);
  assert.ok(h0 > 55, `刚射入时 ${h0}ml`);
  assert.ok(h1 < h0 && h1 > 25, '一小时后慢慢流出了一些');
  assert.ok(Math.abs(h3 - 25 - (h0 - 25) * 0.8 ** 3) < 1.5, `超出部分每小时流出 20%：3 小时后约 ${25 + (h0 - 25) * 0.512}（实际 ${h3}）`);
  assert.ok(h10 < 28 && h10 > 20, '十小时后接近容积');
  const fast = run(0.6, [3])[0], slow = run(0.05, [3])[0], none = run(0, [3])[0];
  assert.ok(fast < h3 && h3 < slow && slow < none, `速度可调：0.6→${fast}，0.2→${h3}，0.05→${slow}，0→${none}`);
  assert.ok(Math.abs(run(1, [0.5])[0] - 25) < 0.5, '1 = 一下子流到容积');
  // 没超过容积：不流出（只按精子存活变少）
  const { E, st } = fresh(3);
  const t = st.now + 24;
  const a = E.step(st, { now: iso(t + 3), events: [sex(t, '阿杰')] }).state;
  const { E: E0, st: st0 } = fresh(3, { contents: { overflow_per_hour: 0 } });
  const b = E0.step(st0, { now: iso(t + 3), events: [sex(t, '阿杰')] }).state;
  assert.equal(E.renderPanel(a, '小雪').match(/宫内液体：([\d.]+)/)[1], E0.renderPanel(b, '小雪').match(/宫内液体：([\d.]+)/)[1]);
  assert.equal(E.renderPanel(a, '小雪').match(/宫内液体：[^\n]*/)[0].split('｜')[2], '20');
});

test('清洗子宫/阴道：体内精液清掉 95%（可调），受孕率随之下降，不会全部清空', () => {
  const { E, st, ov } = fresh(3);
  const t = ov - 30;
  let s = E.step(st, { now: iso(t + 1), events: [sex(t, '阿杰')] }).state;
  const ml = x => Number(E.renderPanel(x, '小雪').match(/宫内液体：([\d.]+)/)[1]);
  const before = ml(s);
  const oddsBefore = E.renderAiStatus(s, '小雪').match(/本周期受孕可能：约 ([\d.]+)%/)[1];
  const r = E.step(s, { now: iso(t + 2), events: [], wash: { time: iso(t + 2) } });
  const after = ml(r.state);
  assert.ok(after > 0 && Math.abs(after / before - 0.05) < 0.01, `清掉 95%：${before} → ${after}`);
  assert.match(r.notes.join('\n'), /🚿 清洗：体内精液约 [\d.]+ml → [\d.]+ml（清掉 95%）/);
  const oddsAfter = E.renderAiStatus(r.state, '小雪').match(/本周期受孕可能：约 ([\d.]+)%/)[1];
  assert.ok(Number(oddsAfter) > 0 && Number(oddsAfter) < Number(oddsBefore) / 4, `受孕率下降：${oddsBefore}% → ${oddsAfter}%`);
  // 可调；清洗之后新的精液不受影响
  const { E: E2, st: st2 } = fresh(3, { contents: { wash_remove: 0.5 } });
  let s2 = E2.step(st2, { now: iso(t + 1), events: [sex(t, '阿杰')] }).state;
  s2 = E2.step(s2, { now: iso(t + 3), events: [sex(t + 3, '阿明')], wash: { time: iso(t + 2) } }).state;
  const by = Object.fromEntries(E2.renderPanel(s2, '小雪').match(/精液明细：([^\n]*)/)[1].split(' ‖ ').map(x => x.split('｜')).map(f => [f[0], f]));
  assert.ok(Number(by['阿杰'][1]) < Number(by['阿明'][1]) * 0.6, '清洗前的减半，清洗后射入的不受影响');
  assert.ok(Number(by['阿杰'][3]) > 90, '活性不因清洗变低（只是变少）');
  // 解析模型把清洗写在 subjects.wash：脚本按角色拆分时带上
  assert.ok(E.step(s, { now: iso(t + 2), events: [], wash: { time: null } }).notes.some(n => n.startsWith('🚿')), '没写时间按本段结束时');
});

test('知情 / 不知情：解析模型标 aware=false 的那次，面板小框、近期性行为和只读档案都标出她本人不知情', () => {
  const { E, st } = fresh(3);
  const t = st.now + 24 * 8;
  const s = E.step(st, { now: iso(t + 3), events: [sex(t, '阿杰'), sex(t + 1, '阿明', { aware: false }), sex(t + 2, '老王', { aware: 'false' }), sex(t + 2.5, '老王')] }).state;
  const panel = E.renderPanel(s, '小雪');
  const by = Object.fromEntries(panel.match(/精液明细：([^\n]*)/)[1].split(' ‖ ').map(x => x.split('｜')).map(f => [f[0], f]));
  assert.equal(by['阿杰'][5], 'Y');
  assert.equal(by['阿明'][5], 'N');
  assert.equal(by['老王'][5], 'P', '有的知道有的不知道');
  assert.match(by['阿明'][4], /≈3ml〔不知情〕$/);
  assert.match(panel, /近期性行为 \| [^\n]*阿明 阴道内射精≈3ml〔她不知情〕/);
  const ai = E.renderAiStatus(s, '小雪');
  assert.match(ai, /阿明 约[\d.]+ml（\d+%）〔她本人不知情〕/);
  assert.doesNotMatch(ai, /阿杰 约[\d.]+ml（\d+%）〔/);
  // 没写 aware（旧解析结果）按知情处理
  const s2 = E.step(st, { now: iso(t + 1), events: [{ ...sex(t, '阿杰'), aware: undefined }] }).state;
  assert.match(E.renderPanel(s2, '小雪'), /精液明细：阿杰｜[^\n]*｜Y/);
});

test('只读档案：角色对自己周期只有大概的感觉（按她平时的周期估算，不给确切排卵日和概率）', () => {
  const { E, st, ov } = fresh(3);
  const at = h => E.renderAiStatus(E.step(st, { now: iso(h), events: [] }).state, '小雪').match(/◆ 小雪对自己周期的感觉（她只知道大概）：([^\n]*)/)[1];
  assert.match(at(st.now + 24 * 2 + 1), /^正在来例假（来了三四天左右）/);
  const mid = at(ov - 24);
  assert.match(mid, /上次例假大约是两周左右前开始的，估计再过两周左右会来下一次；按日子算差不多在两次例假中间，也许是容易怀孕的那几天，但她说不准/);
  assert.match(at(st.now + 24 * 25), /估计再过三四天会来下一次。/);
  assert.doesNotMatch(at(st.now + 24 * 25), /容易怀孕/);
  for (const x of [mid, at(st.now + 24 * 25)]) assert.match(x, /她不知道确切的排卵日，也不知道受孕概率、体内精液的量和存活情况$/);
  assert.doesNotMatch(mid, /Day|\d+%|排卵日 \d/);
});

test('取出卵子 / 人流 / 取出胚胎：终止当前的周期或妊娠，从那一刻开始新的周期', () => {
  // 排卵前取卵（未受精）
  let { E, st, ov } = fresh(3);
  let r = E.step(st, { now: iso(ov - 20), events: [sex(ov - 30, '阿杰')], pregnancy_end: { type: 'removal', time: iso(ov - 21) } });
  assert.match(r.notes.join('\n'), /🩺 从卵泡中取出了卵子，本周期终止，进入新的周期/);
  assert.equal(r.state.cycle.start, ov - 21, '新周期从取卵那一刻开始');
  assert.equal(r.state.cycle.resolved, false);
  assert.match(E.renderPanel(r.state, '小雪'), /进度描述：月经期 \| 周期 Day1 \/ 28/);
  assert.match(E.renderPanel(r.state, '小雪'), /上个周期：中途终止：从卵泡中取出了卵子/);
  // 受精后、着床前（rng 很小：必定受精）
  const A = createBioEngine(makeCfg(), () => 0.01);
  let s = A.step(null, { now: '2026-01-01 00:00', events: [] }).state;
  const ov2 = s.cycle.ov;
  s = A.step(s, { now: iso(ov2 + 40), events: [sex(ov2 - 8, '阿杰')] }).state;
  assert.equal(s.fert.result, 'fertilized');
  r = A.step(s, { now: iso(ov2 + 50), events: [], pregnancy_end: { type: 'abortion', time: iso(ov2 + 45) } });
  assert.match(r.notes.join('\n'), /🩺 人工流产：取出了尚未着床的受精卵（\d+ 枚），本周期终止，进入新的周期/);
  assert.equal(r.state.preg, null);
  assert.equal(r.state.cycle.start, ov2 + 45);
  // 已着床：取出胚胎或人流都终止妊娠，直接进入新周期（不再经过恢复期）
  const preg = A.step(s, { now: iso(ov2 + 24 * 30), events: [] }).state;
  assert.ok(preg.preg);
  for (const type of ['removal', 'abortion', '取出胚胎', '药流']) {
    const q = A.step(preg, { now: iso(ov2 + 24 * 31), events: [], pregnancy_end: { type, time: iso(ov2 + 24 * 30 + 5) } });
    assert.equal(q.state.preg, null, type);
    assert.equal(q.state.post, null, `${type}：不经过恢复期`);
    assert.equal(q.state.cycle.start, ov2 + 24 * 30 + 5, type);
    assert.match(q.notes.join('\n'), /💔 妊娠终止（.+），孕 \d+周\+\d+天，进入新的周期/, type);
    assert.equal(q.state.aware, '无');
  }
  // 什么都没有时：流产/人流被忽略；排卵后、没受精时取卵也开始新周期
  r = E.step(st, { now: iso(ov + 30), events: [], pregnancy_end: { type: 'abortion', time: iso(ov + 30) } });
  assert.ok(r.state.cycle.start === st.cycle.start, '没怀孕的人流被忽略');
  r = E.step(st, { now: iso(ov + 30), events: [], pregnancy_end: { type: 'removal', time: iso(ov + 30) } });
  assert.match(r.notes.join('\n'), /取出了本周期排出的卵子/);
  // 分娩仍按原来的规则
  const born = A.step(preg, { now: iso(ov2 + 24 * 31), events: [], pregnancy_end: { type: 'birth', time: iso(ov2 + 24 * 30 + 5) } }).state;
  assert.equal(born.preg, null);
  assert.equal(born.cycle.start, ov2 + 24 * 30 + 5, '孕早期写成分娩的按流产处理，也进入新周期');
});


test('注入精液（人工授精，没有性交）：按送到的位置和量计算，离体越久活力越低，不会被当成体外', () => {
  const effOf = ev => {
    const { E, st } = fresh(3);
    const t = st.now + 24;
    const r = E.step(st, { now: iso(t + 1), events: [sex(t, '阿杰', { act: 'insemination', volume_ml: 3, semen_age_hours: null, ...ev })] });
    return { eff: r.state.deposits.reduce((a, d) => a + d.eff, 0), r, E };
  };
  assert.equal(effOf({ ejaculation: 'inside', semen_age_hours: 0 }).eff, 3, '刚射出的倒进阴道：全部算数');
  assert.equal(effOf({ ejaculation: 'unknown' }).eff, 3, '没写送到哪：按阴道内');
  assert.equal(effOf({ ejaculation: 'uterus' }).eff, 3.6, '送进宫颈/子宫');
  assert.equal(effOf({ ejaculation: 'vulva' }).eff, 0.24, '只涂在入口');
  assert.equal(effOf({ ejaculation: 'outside' }).eff, 0, '洒了没进去');
  assert.equal(effOf({ ejaculation: 'inside', semen_age_hours: 4.5 }).eff, 1.5, '离体 4.5 小时：活力减半');
  assert.equal(effOf({ ejaculation: 'inside', semen_age_hours: 80 }).eff, 0, '放了 3 天以上：失活');
  assert.equal(effOf({ ejaculation: 'inside', condom: 'intact' }).eff, 3, '注入时避孕套字段无意义（精液可能就是从套里倒出来的）');
  assert.equal(effOf({ act: '用注射器自行注入', ejaculation: '阴道内' }).eff, 3, '中文写法也能认出');
  // 面板与只读档案里显示为注入
  const { r, E } = effOf({ ejaculation: 'inside', semen_age_hours: 6 });
  const panel = E.renderPanel(r.state, '小雪');
  assert.match(panel, /阿杰 精液注入阴道\(离体约6小时\)/);
  assert.doesNotMatch(panel, /非阴道性行为/);
  // 解析提示词告诉模型要记录这类行为
  assert.match(PARSER.system, /insemination 注入精液/);
  assert.match(PARSER.system, /倒入的液体里含有精液才记录/);
  const item = PARSER.schema.properties.events.items;
  assert.ok(item.properties.act.enum.includes('insemination'));
  assert.ok(item.required.includes('semen_age_hours'));
});


test('解析模型输出的容错：代码块、注释、尾逗号', () => {
  const raw = '好的：\n```json\n{\n  "now": "2026-09-14 22:00", // 时间\n  "events": [],\n  "note": "无",\n}\n```';
  assert.equal(extractJson(raw).now, '2026-09-14 22:00');
});

test('检查 / 扫描 / 魔法探测：能得知这一刻的全部精确数据（排卵时间、受精率 × 着床率 = 受孕率、每个人的份额）', () => {
  const { E, st, ov } = fresh(3);
  const t = ov - 30;
  const s = E.step(st, { now: iso(t + 2), events: [sex(t, '阿杰'), sex(t + 1, '阿明', { volume: 'large' })] }).state;
  const cf = E.computeFertility(s, s.cycle.ov);
  const text = E.examText(s);
  const pct1 = x => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;
  assert.match(text, /^周期第 \d+ 天 \/ 共 28 天（易孕期·排卵前\d天）；排卵预计在 \d\d\.\d\d \d\d:\d\d（周期第 14 天）；体内有活力的精液共 [\d.]+ml（阿明 [\d.]+ml 占 \d+%、阿杰 [\d.]+ml 占 \d+%）/);
  assert.ok(text.includes(`受精率 ${pct1(cf.pFert)} × 着床率 ${pct1(cf.pImpl)} = 本周期受孕率 ${pct1(cf.pConc)}`), '和结算用的是同一组数字');
  assert.ok(text.includes(`（其中 ${cf.parts.map(x => `${x.p} ${pct1(x.pConc)}`).join('、')}）`), '每个人各占多少');
  assert.match(text, /今天若有一次正常量的无套内射，受孕率约 [\d.]+%；不怀孕的话，下次月经预计 2026\.01\.29$/);
  // 只读档案里常驻这一行；还没做过检查时没有“上次检查”
  const ai = E.renderAiStatus(s, '小雪');
  assert.ok(ai.includes(`◆ 精确数据（平时任何角色都不知道；剧情里做了检查、扫描或魔法探测时才能得知，届时照这里写）：${text}`));
  assert.doesNotMatch(ai, /上次检查/);
  // 体内没有精液时
  assert.match(E.examText(st), /体内没有有活力的精液；体内没有能存活到排卵的精液，目前受孕率 0%（若受精，着床率约 [\d.]+%）/);
});

test('检查：记下当时查到的内容，之后的档案里带着“上次检查”；换了周期就不再算数；关掉功能则忽略', () => {
  const { E, st, ov } = fresh(3);
  const t = ov - 30;
  let s = E.step(st, { now: iso(t + 1), events: [sex(t, '阿杰')] }).state;
  const r = E.step(s, { now: iso(t + 5), events: [], exam: { time: iso(t + 3) } });
  assert.ok(r.notes.includes('🔬 检查：得知了此刻的精确数据'));
  assert.equal(r.state.exam.t, t + 3);
  assert.match(r.state.exam.text, /本周期受孕率 [\d.]+%/);
  const ai = E.renderAiStatus(r.state, '小雪');
  assert.ok(ai.includes(`◆ 上次检查（${E.fmtFull(t + 3)}）：小雪和当时在场的人已经得知——${r.state.exam.text}。那之后的变化要再检查才知道。`));
  // 时间没写：按本段结束时
  assert.equal(E.step(s, { now: iso(t + 5), events: [], exam: true }).state.exam.t, t + 5);
  // 进入下一个周期后，上次检查的内容不再提（这里用没有性行为的周期，免得她怀孕）
  const checked = E.step(st, { now: iso(t + 5), events: [], exam: { time: iso(t + 3) } }).state;
  assert.match(E.renderAiStatus(checked, '小雪'), /◆ 上次检查/);
  const next = E.step(checked, { now: iso(ov + 24 * 30), events: [] }).state;
  assert.ok(next.cycle.start > t + 3);
  assert.doesNotMatch(E.renderAiStatus(next, '小雪'), /上次检查/);
  assert.match(E.renderAiStatus(next, '小雪'), /◆ 精确数据/);
  // 关掉功能：不记检查，档案里也没有这一行
  const { E: E0, st: st0 } = fresh(3, { features: { exam: false } });
  const off = E0.step(st0, { now: iso(t + 5), events: [], exam: { time: iso(t + 3) } });
  assert.equal(off.state.exam, undefined);
  assert.equal(off.notes.length, 0);
  assert.doesNotMatch(E0.renderAiStatus(off.state, '小雪'), /精确数据|上次检查/);
});

test('检查：受精后着床前能看到受精卵和着床率；怀孕后不受验孕时机限制，直接确认怀孕和孩子父亲', () => {
  const A = createBioEngine(makeCfg(), () => 0.01); // 随机数很小：必定受精、着床
  let s = A.step(null, { now: '2026-01-01 00:00', events: [] }).state;
  const ov = s.cycle.ov;
  s = A.step(s, { now: iso(ov + 40), events: [sex(ov - 8, '阿杰')] }).state;
  assert.equal(s.fert.result, 'fertilized');
  assert.match(A.examText(s), /排卵已于 [^；]*；[^；]*；已受精：受精卵 \d+ 枚（子1 人类 [男女]，父亲 阿杰[^）]*），还没有着床；预计 \d\d\.\d\d \d\d:\d\d 前后着床，着床率 [\d.]+%$/);
  // 着床后才过了几天，普通验孕还测不出来；检查可以直接确认
  const early = A.step(s, { now: iso(s.fert.implantT + 24), events: [] }).state;
  assert.ok(early.preg && early.aware === '未察觉');
  const plain = A.step(early, { now: iso(early.now + 1), events: [], awareness: { confirmed: true } }).state;
  assert.equal(plain.aware, '未察觉', '普通验孕：hCG 还测不出来');
  const r = A.step(early, { now: iso(early.now + 1), events: [], exam: { time: null } });
  assert.equal(r.state.aware, '已确认怀孕且知晓父亲');
  assert.equal(r.state.fatherKnown, true);
  assert.ok(r.notes.some(n => n === '🔬 检查：得知了此刻的精确数据，确认了怀孕和孩子父亲'));
  assert.match(r.state.exam.text, /^已怀孕，孕 \d+ 周\+\d+ 天，[^；]*；孩子父亲 阿杰；受孕于 [^；]* 的排卵，[^；]* 前后着床；预产期 \d{4}\.\d\d\.\d\d$/);
  const ai = A.renderAiStatus(r.state, '小雪');
  assert.doesNotMatch(ai, /【隐藏】/, '查过之后怀孕和父亲不再是隐藏内容');
  assert.match(ai, /◆ 上次检查（[^）]*）：小雪和当时在场的人已经得知——已怀孕/);
  // 没受精的周期
  const B = fresh(3);
  const none = B.E.step(B.st, { now: iso(B.ov + 48), events: [] }).state;
  assert.match(B.E.examText(none), /本周期排卵时体内没有有效精液，没有受精；下次月经预计 2026\.01\.29$/);
});

test('药物与道具：临时改变受精率（体质系数）、着床率、多排卵概率，只在本周期内有效，下个周期恢复', () => {
  const { E, st, ov } = fresh(3);
  const t = ov - 30;
  const base = E.step(st, { now: iso(t + 1), events: [sex(t, '阿杰')] }).state;
  const p0 = E.computeFertility(base, base.cycle.ov);
  const drug = (effect, strength, name = '受孕药') => E.step(st, { now: iso(t + 1), events: [sex(t, '阿杰')], effects: [{ name, effect, strength, time: iso(t + 0.5) }] });
  // 受精率
  const up = drug('fertility_up', 'medium');
  assert.ok(up.notes.includes('💊 受孕药：受精率 ×1.8，本周期内有效，下个周期恢复'));
  const p1 = E.computeFertility(up.state, up.state.cycle.ov);
  assert.ok(Math.abs(p1.pFert / p0.pFert - 1.8) < 1e-6, `受精率 ×1.8：${p0.pFert} → ${p1.pFert}`);
  assert.equal(p1.pImpl, p0.pImpl);
  assert.equal(E.computeFertility(drug('fertility_up', 'absolute').state, ov).pFert, 0.97, '必定生效：受精率到上限');
  assert.equal(E.computeFertility(drug('fertility_down', 'absolute', '避孕药水').state, ov).pFert, 0, '降为 0');
  assert.ok(Math.abs(E.computeFertility(drug('fertility_down', 'medium').state, ov).pFert / p0.pFert - 0.4) < 1e-6);
  // 着床率
  const im = E.computeFertility(drug('implant_up', 'medium', '安胎药').state, ov);
  assert.equal(im.pImpl, E._internals.expectedImplant(p0.age, 1.5), '着床率 ×1.5（单枚上限 98%）');
  assert.ok(im.pImpl > p0.pImpl && im.pImpl / p0.pImpl <= 1.5 + 1e-9);
  const imDown = E.computeFertility(drug('implant_down', 'medium', '落胎草').state, ov);
  assert.ok(Math.abs(imDown.pImpl / p0.pImpl - 0.5) < 1e-6, '着床率 ×0.5');
  assert.equal(im.pFert, p0.pFert);
  // 面板和档案
  const panel = E.renderPanel(up.state, '小雪');
  assert.match(panel, /数据项三：体质系数 \| 1\.00 × 药效 ×1\.8/);
  assert.match(panel, /状态条四：💊 \| 药物与道具 \| 受孕药（受精率 ×1\.8，本周期内有效）；到期后自动恢复/);
  assert.match(E.renderAiStatus(up.state, '小雪'), /◆ 药物与道具（临时效果，到期自动恢复）：受孕药（受精率 ×1\.8，本周期内有效）/);
  assert.match(E.examText(up.state), /药物与道具：受孕药（受精率 ×1\.8，本周期内有效）/);
  assert.doesNotMatch(E.renderPanel(base, '小雪'), /状态条四|药效/);
  // 同一种药反复记录只算一次，不叠加；不同的药相乘
  const twice = E.step(up.state, { now: iso(t + 2), events: [], effects: [{ name: '受孕药', effect: 'fertility_up', strength: 'medium' }] }).state;
  assert.equal(twice.effects.length, 1);
  const two = E.step(up.state, { now: iso(t + 2), events: [], effects: [{ name: '助孕香', effect: 'fertility_up', strength: 'weak' }] }).state;
  const p2 = E.computeFertility(E.step(base, { now: iso(t + 2), events: [] }).state, ov).pFert; // 同一时刻、没用药
  assert.ok(Math.abs(E.computeFertility(two, ov).pFert - Math.min(0.97, p2 * 1.8 * 1.3)) < 1e-9, '两种药相乘（受精率上限 97%）');
  assert.ok(Math.abs(E.computeFertility(twice, ov).pFert - Math.min(0.97, p2 * 1.8)) < 1e-9, '同一种药不叠加');
  // 下个周期恢复（用没有性行为的周期，免得怀孕）
  const solo = E.step(st, { now: iso(t + 1), events: [], effects: [{ name: '受孕药', effect: 'fertility_up', strength: 'strong' }] }).state;
  assert.equal(E.activeEffects(solo).length, 1);
  const next = E.step(solo, { now: iso(ov + 24 * 30), events: [] }).state;
  assert.equal(next.effects, undefined, '到期后清掉');
  assert.equal(E.activeEffects(next).length, 0);
  assert.doesNotMatch(E.renderAiStatus(next, '小雪'), /药物与道具/);
  // 没写清是哪种效果：不生效，只记日志
  const vague = E.step(st, { now: iso(t + 1), events: [], effects: [{ name: '怪药', effect: '不知道', strength: 'strong' }] });
  assert.equal(vague.state.effects, undefined);
  assert.equal(vague.notes.length, 0);
  // 效果写成中文也认
  assert.ok(E.step(st, { now: iso(t + 1), events: [], effects: [{ name: '多子丹', effect: '多胎', strength: '很强' }] }).notes.includes('💊 多子丹：多排卵概率 ×30，本周期内有效，下个周期恢复'));
});

test('药物与道具：多胎药让这个周期多排卵；怀孕后用药不影响这次妊娠；设置里写死的数值优先', () => {
  // 随机数固定 0.5：平时只排 1 个卵（多排卵概率约 2.5%），多胎药拉到最高后必定多排
  const mk = items => createBioEngine({ ...makeCfg(), items }, () => 0.5);
  const run = (A, effects) => {
    let s = A.step(null, { now: '2026-01-01 00:00', events: [] }).state;
    const ov = s.cycle.ov;
    s = A.step(s, { now: iso(ov - 20), events: [sex(ov - 24, '阿杰', { volume_ml: 30 })], effects }).state;
    return A.step(s, { now: iso(ov + 30), events: [] }).state;
  };
  const A = mk([]);
  assert.equal(run(A, []).fert?.oocytes ?? 1, 1);
  const multi = run(A, [{ name: '多子丹', effect: 'multiple_up', strength: 'absolute' }]);
  assert.ok((multi.fert?.oocytes ?? multi.preg?.trace?.oocytes) >= 2, '多排卵');
  // 设置里写死：受孕药 ×5、持续 3 个周期
  const B = mk([{ match: '受孕药', kind: 'fertility', mult: 5, cycles: 3 }]);
  let s = B.step(null, { now: '2026-01-01 00:00', events: [] }).state;
  const r = B.step(s, { now: '2026-01-02 00:00', events: [], effects: [{ name: '强效受孕药', effect: 'fertility_down', strength: 'weak' }] });
  assert.ok(r.notes.includes('💊 强效受孕药：受精率 ×5，持续 3 个周期'), '按设置的来，不看记录里写的效果');
  const later = B.step(r.state, { now: iso(r.state.cycle.start + 24 * 28 * 2 + 48), events: [] }).state;
  assert.equal(B.activeEffects(later).length, 1, '第三个周期还有效');
  assert.match(B.renderAiStatus(later, '小雪'), /受孕药（受精率 ×5，本周期内有效）/);
  assert.equal(B.activeEffects(B.step(later, { now: iso(later.cycle.start + 24 * 29), events: [] }).state).length, 0, '第四个周期恢复');
  // 怀孕后用药：不影响这次妊娠
  const C = createBioEngine(makeCfg(), () => 0.01);
  let p = C.step(null, { now: '2026-01-01 00:00', events: [] }).state;
  p = C.step(p, { now: iso(p.cycle.ov + 24 * 30), events: [sex(p.cycle.ov - 8, '阿杰')] }).state;
  assert.ok(p.preg);
  const q = C.step(p, { now: iso(p.now + 2), events: [], effects: [{ name: '受孕药', effect: 'fertility_up', strength: 'strong' }, { name: '排卵药', effect: 'ovulate', strength: 'medium' }] });
  assert.equal(q.state.effects, undefined);
  assert.equal(q.notes.length, 0);
  assert.ok(q.state.preg);
});

test('排卵药：用药当天成为排卵日前三天；已经排过卵的会再排一次；产后还没恢复周期时直接恢复', () => {
  const { E, st, ov } = fresh(3);
  // 周期第 3 天用药：排卵定在三天后
  const t = st.now + 24 * 2 + 10;
  const r = E.step(st, { now: iso(t + 1), events: [], effects: [{ name: '排卵药', effect: 'ovulate', strength: 'medium', time: iso(t) }] });
  assert.ok(r.notes.includes(`💊 排卵药：今天成为排卵日前 3 天，排卵定在 ${E.fmtFull(t + 72).slice(5)}`), r.notes.join('|'));
  const c = r.state.cycle;
  assert.equal(c.ov, t + 72);
  assert.equal(c.induced, '排卵药');
  assert.equal(c.len, 6 + c.luteal, '周期长度跟着排卵日走：第 6 天排卵 + 黄体期');
  assert.match(E.renderPanel(r.state, '小雪'), /进度描述：易孕期·排卵前3天 \| 周期 Day3 \/ 20/);
  assert.match(E.renderPanel(r.state, '小雪'), /〔排卵药促排卵〕/);
  assert.match(E.examText(r.state), /排卵预计在 [^（]*（周期第 6 天，排卵药促排卵）/);
  // 这三天里的精液赶得上：受孕率不再是 0
  const withSex = E.step(r.state, { now: iso(t + 30), events: [sex(t + 24, '阿杰')] }).state;
  assert.ok(E.computeFertility(withSex, withSex.cycle.ov).pFert > 0.2);
  // 本来的排卵日已经过了（没受精）：再排一次
  const after = E.step(st, { now: iso(ov + 72), events: [] }).state;
  assert.equal(after.cycle.resolved, true);
  const again = E.step(after, { now: iso(ov + 73), events: [], effects: [{ name: '催卵剂', effect: '促排卵' }] });
  assert.ok(again.notes.some(n => /^💊 催卵剂：今天成为排卵日前 3 天，排卵定在 .*（本周期再排一次卵）$/.test(n)));
  assert.equal(again.state.cycle.resolved, false);
  assert.equal(again.state.cycle.ov, ov + 73 + 72);
  assert.equal(again.state.fert, null);
  // 设置里可以改成“排卵日前几天”，0 = 当场排卵
  const Z = createBioEngine({ ...makeCfg(), items: [{ match: '速效排卵针', kind: 'ovulate', mult: 0 }] }, seeded(3));
  const z0 = Z.step(null, { now: '2026-01-01 00:00', events: [] }).state;
  const z = Z.step(z0, { now: '2026-01-03 12:00', events: [], effects: [{ name: '速效排卵针', effect: 'ovulate' }] });
  assert.equal(z.state.cycle.ov, z.state.now);
  // 已有受精卵等着床：无效
  const A = createBioEngine(makeCfg(), () => 0.01);
  let s = A.step(null, { now: '2026-01-01 00:00', events: [] }).state;
  const ov2 = s.cycle.ov;
  s = A.step(s, { now: iso(ov2 + 40), events: [sex(ov2 - 8, '阿杰')] }).state;
  assert.equal(s.fert.result, 'fertilized');
  const no = A.step(s, { now: iso(ov2 + 41), events: [], effects: [{ name: '排卵药', effect: 'ovulate' }] });
  assert.equal(no.state.cycle.ov, ov2);
  assert.equal(no.notes.length, 0);
  // 产后还没恢复周期：用药后从当天起恢复周期，三天后排卵
  let b = A.step(s, { now: iso(ov2 + 24 * 30), events: [] }).state;
  b = A.step(b, { now: iso(b.preg.lmp + 24 * 270), events: [], pregnancy_end: { type: 'birth', time: iso(b.preg.lmp + 24 * 268) } }).state;
  assert.ok(!b.cycle && b.post);
  const res = A.step(b, { now: iso(b.now + 1), events: [], effects: [{ name: '排卵药', effect: 'ovulate' }] });
  assert.ok(res.state.cycle && !res.state.cycle.resolved);
  assert.equal(res.state.cycle.ov, b.now + 1 + 72);
  assert.match(A.renderPanel(res.state, '小雪'), /进度描述：易孕期·排卵前3天/);
});
