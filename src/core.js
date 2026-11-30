/**
 * 扩展的核心逻辑：设置、每个 user（人设）的生理参数、追踪对象、楼层存档、结算、提示词注入。
 * 不直接碰页面：需要的酒馆能力由 env 传入，方便单独测试。
 *
 * env = {
 *   ctx()            返回 SillyTavern.getContext()
 *   fetch(url, opt)  发请求（解析模型走酒馆后端转发）
 *   toast(type, msg) 右上角提示
 *   personaId()      当前人设的头像文件名（拿不到时返回 null，改用名字区分）
 *   onMessageText(id) 楼层文字被改动后刷新显示
 *   onChange(id)     某一楼的档案变了（刷新面板）
 * }
 */
import { createBioEngine } from './engine.js';
import { PARSER, extractJson } from './parser-prompt.js';
import { extractInline, extractStoryTime, stripRecords, cleanForParser, buildRules } from './prompts.js';

export const MODULE = 'cycle';
export const PROMPT_KEY = 'cycle_status';
const LEGACY_STATE_KEY = 'bio_state'; // 旧版酒馆助手脚本存在楼层变量里的档案

/** 一个角色的生理参数（每个 user / 每个登记的角色各有一份；没填的项用“默认参数”） */
export const DEFAULT_PROFILE = {
  age: 25, // 年龄（影响受精率、着床率、多卵排出率）
  species: '人类',
  cycle_length: 28, // 平均周期长度（天）
  period_days: 5, // 经期天数
  cycle_variation: true, // 每个周期长度与排卵日随机波动
  constitution: 1.0, // 体质系数：乘在受精率上
  implantation_factor: 1.0, // 着床系数：乘在着床率上
  base_lactation_ml: 0, // 非孕期基础泌乳量（ml/天）
  contraception: 'none', // 初始长期避孕
  contraception_use: 'typical', // typical 典型使用 | perfect 完美使用
  start_datetime: '', // 剧情没有明确日期时的起始时间
  start_cycle_day: 0, // 建档时处于周期第几天；0 = 随机
};

export const DEFAULT_SPECIES_PROFILES = [
  { name: '犬科/狼人', match: '狼|犬|狗|狐|wolf|dog|fox', volume_ml: 12, litter: [[40, 1], [35, 2], [17, 3], [8, 4]], gestation_days: 240 },
  { name: '猫科/兽人', match: '猫|虎|豹|狮|兽人|orc|cat', volume_ml: 5, litter: [[40, 1], [35, 2], [17, 3], [8, 4]], gestation_days: 245 },
  { name: '精灵', match: '精灵|elf', volume_ml: 3, gestation_days: 380 },
  { name: '矮人/半身人', match: '矮人|半身人|dwarf|hobbit|halfling', volume_ml: 3, gestation_days: 215 },
  { name: '龙/爬行类', match: '龙|蜥|蛇|爬行|鳞|dragon|lizard|naga', volume_ml: 20, litter: [[30, [3, 4]], [30, [5, 7]], [25, [8, 12]], [15, [13, 20]]], gestation_days: 150, oviparous: true },
  { name: '水生/两栖', match: '鱼|人鱼|两栖|蛙|水生|mermaid|fish', volume_ml: 15, litter: [[25, [10, 30]], [30, [31, 60]], [25, [61, 100]], [20, [101, 300]]], gestation_days: 40, oviparous: true },
  { name: '虫族/节肢', match: '虫|蜂|蚁|蛛|节肢|insect|bug', volume_ml: 30, litter: [[25, [20, 50]], [30, [51, 150]], [25, [151, 400]], [20, [401, 1000]]], gestation_days: 30, oviparous: true, male_rate: 0.1 },
  { name: '触手/魔物', match: '触手|魔物|史莱姆|tentacle|slime|monster', volume_ml: 50, litter: [[40, 1], [30, 2], [20, 3], [10, 4]], gestation_days: 150 },
];

export const DEFAULT_SETTINGS = {
  enabled: true,
  // 解析方式：inline = 正文 AI 在回复末尾附带一行记录，不另外请求；parser = 每楼都请求解析模型
  mode: 'inline',
  // 正文没给出记录（或格式不对）时，如果填了解析模型，自动请求一次补上（不会重新生成正文）
  fallback: true,
  // 解析模型（独立 API）。只用这里填的接口，不会改用酒馆当前的主 API；每次只请求一次，失败不重试
  parser: {
    apiurl: 'https://api.deepseek.com/v1',
    key: '',
    model: 'deepseek-flash',
    source: 'deepseek', // deepseek | openai（OpenAI 兼容）
    temperature: 0.1,
    max_tokens: 4000,
    thinking: false,
    head_prompt: '',
    extra_prompt: '',
    max_context_chars: 12000,
  },
  track_user: true,
  defaults: { ...DEFAULT_PROFILE }, // 没有专属参数的角色用这份
  profiles: {}, // { 键: { name, ...参数 } }；键 = 'p:人设头像文件名' 或 'n:名字'
  partners: {}, // 射精方个别设定 { 名字: { volume_ml, fertility, age, species } }
  // 给特定的药物 / 道具写死效果 [{ match 名字或关键词, kind: fertility|implantation|multiple|ovulate, mult 倍率（排卵药是“排卵日前几天”）, cycles 持续几个周期 }]
  items: [],
  features: { xeno: false, zones: false, miscarriage: false, auto_birth: true, exam: true }, // exam：检查 / 扫描 / 魔法探测可以得知精确数据
  twins: { multiple_ovulation_rate: 0.025, monozygotic_rate: 0.004 },
  capacity_ml: 25,
  overflow_per_hour: 0.2,
  wash_remove: 0.95,
  species_profiles: DEFAULT_SPECIES_PROFILES,
  inject: { position: 1, depth: 1, role: 0 }, // position 1 = 聊天记录内按深度插入；role 0 = system
  rules: '', // 留空用内置的写作须知
  panel: { theme: 'sun', show: 'latest', toast: true, bar: true }, // show: latest 只展开最新一楼 | all 全部展开 | none 不显示；bar：输入框上方的按钮栏
};

const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
/** 把缺的设置项补成默认值（原地修改并返回） */
export function fillDefaults(target, defaults) {
  for (const [k, v] of Object.entries(defaults)) {
    if (target[k] === undefined || target[k] === null) target[k] = isObj(v) || Array.isArray(v) ? structuredClone(v) : v;
    else if (isObj(v) && isObj(target[k]) && k !== 'profiles' && k !== 'partners') fillDefaults(target[k], v);
  }
  return target;
}

const normName = x => String(x ?? '').replace(/[\s·・.。]/g, '').toLowerCase();
const clone = x => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const hashText = s => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return `${s.length}:${h}`;
};

export function createCore(env) {
  const ctx = () => env.ctx();
  const toast = (type, msg) => {
    try {
      if (settings().panel.toast !== false || type === 'error' || type === 'warning') env.toast?.(type, msg);
    } catch (e) {
      /* 提示失败不影响结算 */
    }
  };

  // ---------------- 设置 ----------------
  function settings() {
    const store = ctx().extensionSettings;
    if (!isObj(store[MODULE])) store[MODULE] = {};
    return fillDefaults(store[MODULE], DEFAULT_SETTINGS);
  }
  const saveSettings = () => ctx().saveSettingsDebounced?.();

  // ---------------- 每个 user 的参数 ----------------
  const userName = () => String(ctx().name1 || 'User');
  const charName = () => String(ctx().name2 || '角色');
  /** 当前 user 的参数键：有人设头像文件名就用它（改名不丢），否则用名字 */
  function userKey() {
    const id = env.personaId?.();
    return id ? `p:${id}` : `n:${userName()}`;
  }
  const charKey = name => `n:${String(name).trim()}`;
  /** 取一份参数：专属参数覆盖默认参数。keys 按优先顺序给 */
  function paramsFor(...keys) {
    const s = settings();
    const own = keys.map(k => s.profiles[k]).find(isObj) || {};
    const out = { ...DEFAULT_PROFILE, ...s.defaults };
    for (const k of Object.keys(DEFAULT_PROFILE)) if (own[k] !== undefined && own[k] !== null && own[k] !== '') out[k] = own[k];
    return out;
  }
  /** 当前 user 是否已有专属参数 */
  const hasProfile = key => isObj(settings().profiles[key]);
  function saveProfile(key, name, params) {
    const s = settings();
    const clean = { name: String(name) };
    for (const k of Object.keys(DEFAULT_PROFILE)) if (params[k] !== undefined) clean[k] = params[k];
    s.profiles[key] = clean;
    engines.clear();
    saveSettings();
  }
  function deleteProfile(key) {
    delete settings().profiles[key];
    engines.clear();
    saveSettings();
  }

  // ---------------- 本聊天追踪谁 ----------------
  function meta() {
    const md = ctx().chatMetadata;
    if (!md) return {};
    if (!isObj(md[MODULE])) md[MODULE] = {};
    return md[MODULE];
  }
  const saveMeta = () => {
    const c = ctx();
    (c.saveMetadataDebounced || c.saveMetadata)?.();
  };
  const trackedNames = () => (Array.isArray(meta().tracked) ? meta().tracked.filter(x => typeof x === 'string' && x.trim()) : []);
  function userTracked() {
    const v = meta().track_user;
    return typeof v === 'boolean' ? v : settings().track_user !== false;
  }
  function setUserTracked(on) {
    meta().track_user = !!on;
    saveMeta();
  }
  function trackCharacter(name) {
    name = String(name ?? '').trim();
    if (!name) return false;
    const list = trackedNames();
    if (list.some(x => normName(x) === normName(name)) || normName(name) === normName(userName())) return false;
    meta().tracked = [...list, name];
    saveMeta();
    return true;
  }
  function untrackCharacter(name) {
    meta().tracked = trackedNames().filter(x => normName(x) !== normName(name));
    saveMeta();
  }
  /** 当前聊天要追踪的全部角色：当前 user（可关）+ 本聊天登记的角色 */
  function subjects() {
    const list = [];
    if (userTracked()) list.push({ name: userName(), isUser: true, params: paramsFor(userKey(), charKey(userName())) });
    for (const name of trackedNames()) {
      if (list.some(x => normName(x.name) === normName(name))) continue;
      list.push({ name, isUser: false, params: paramsFor(charKey(name)) });
    }
    return list;
  }

  // ---------------- 引擎 ----------------
  const engines = new Map();
  function engineConfig(params) {
    const s = settings();
    return {
      user: params,
      features: s.features,
      twins: s.twins,
      partners: s.partners,
      items: s.items,
      species_profiles: s.species_profiles,
      output: { uterus_capacity_ml: s.capacity_ml },
      contents: { overflow_per_hour: s.overflow_per_hour, wash_remove: s.wash_remove },
    };
  }
  function engineFor(subj) {
    const cfg = engineConfig(subj.params);
    const key = JSON.stringify(cfg);
    if (!engines.has(key)) {
      if (engines.size > 40) engines.clear();
      engines.set(key, createBioEngine(clone(cfg), env.rng));
    }
    return engines.get(key);
  }

  /** 把记录里写的名字对应到追踪对象（容忍“你/我/{{user}}”和全名/简称） */
  function resolveSubject(name, list) {
    const raw = String(name ?? '').trim();
    const n = normName(raw);
    const user = list.find(x => x.isUser);
    if (!n) return user || (list.length === 1 ? list[0] : null);
    if (user && /^(\{\{user\}\}|user|我|你|玩家|主角)$/i.test(raw)) return user;
    return (
      list.find(x => normName(x.name) === n) ||
      list.find(x => {
        const m = normName(x.name);
        return m.length >= 2 && (n.includes(m) || m.includes(n));
      }) ||
      null
    );
  }
  /** 从整段记录中取出属于某个角色的部分 */
  function splitParsed(parsed, subj, list) {
    const events = (Array.isArray(parsed.events) ? parsed.events : []).filter(e => e && resolveSubject(e.target, list) === subj);
    const perSubject = Array.isArray(parsed.subjects) ? parsed.subjects : null;
    let extra = perSubject ? perSubject.find(x => x && resolveSubject(x.name, list) === subj) || {} : {};
    if (!perSubject && (subj.isUser || list.length === 1)) extra = parsed;
    return {
      now: parsed.now,
      elapsed_hours: parsed.elapsed_hours,
      note: parsed.note,
      events,
      emergency_contraception: extra.emergency_contraception ?? null,
      contraception_change: extra.contraception_change ?? null,
      awareness: extra.awareness || {},
      pregnancy_end: extra.pregnancy_end ?? null,
      wash: extra.wash ?? null,
      exam: extra.exam ?? null,
      effects: Array.isArray(extra.effects) ? extra.effects : [],
      breastfeeding: extra.breastfeeding ?? null,
      zones: Array.isArray(extra.zones) ? extra.zones : [],
    };
  }

  // ---------------- 楼层存档（存在楼层的 extra 里，跟着聊天文件走；每个分支各存各的） ----------------
  const chat = () => ctx().chat || [];
  const swipeOf = m => (typeof m?.swipe_id === 'number' ? m.swipe_id : 0);
  function toContainer(s) {
    if (!isObj(s)) return null;
    if (s.v === 3 && isObj(s.subjects)) return s;
    if (s.v === 2) return { v: 3, subjects: { [userName()]: s } };
    return null;
  }
  /** 这一楼当前分支的记录（没有、或属于别的分支时为 null） */
  function record(i) {
    const m = chat()[i];
    const r = m?.extra?.[MODULE];
    if (!isObj(r) || r.v !== 1) return null;
    if (typeof r.swipe === 'number' && r.swipe !== swipeOf(m)) return null;
    return r;
  }
  function stateAt(i) {
    const r = record(i);
    if (r?.state) return toContainer(r.state);
    // 旧版酒馆助手脚本留下的档案：只读，接着往下算
    const m = chat()[i];
    const legacy = m?.variables?.[swipeOf(m)]?.[LEGACY_STATE_KEY];
    return legacy ? toContainer(legacy) : null;
  }
  function findStateBefore(id) {
    for (let i = Math.min(id, chat().length) - 1; i >= 0; i--) {
      const s = stateAt(i);
      if (s) return { idx: i, state: s };
    }
    return { idx: -1, state: null };
  }
  function writeRecord(i, rec) {
    const m = chat()[i];
    if (!m) return;
    if (!isObj(m.extra)) m.extra = {};
    m.extra[MODULE] = rec;
    // 分支各存各的：同步进当前分支的 swipe_info，切换分支时酒馆会把它换回 extra
    const info = Array.isArray(m.swipe_info) ? m.swipe_info[swipeOf(m)] : null;
    if (isObj(info)) {
      if (!isObj(info.extra)) info.extra = {};
      info.extra[MODULE] = clone(rec);
    }
  }
  /** 改了楼层文字后，同步到当前分支 */
  function syncText(m) {
    if (Array.isArray(m.swipes) && typeof m.swipes[swipeOf(m)] === 'string') m.swipes[swipeOf(m)] = m.mes;
  }
  let saveTimer = null;
  function saveChatSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        ctx().saveChat?.();
      } catch (e) {
        console.warn('[cycle] 保存聊天失败', e);
      }
    }, 300);
  }
  const latestOf = container => {
    const states = container ? Object.values(container.subjects).filter(x => x && Number.isFinite(x.now)) : [];
    return states.length ? states.reduce((a, b) => (b.now > a.now ? b : a)) : null;
  };
  const anchorOf = container => {
    const l = latestOf(container);
    return l ? { now: l.now, timeKnown: l.timeKnown, origin: l.origin } : null;
  };
  const isStory = m => m && !m.is_system && !m.is_user;
  function lastAssistantId(before = Infinity) {
    const c = chat();
    for (let i = Math.min(before, c.length) - 1; i >= 0; i--) if (isStory(c[i])) return i;
    return -1;
  }

  // ---------------- 给正文 AI 的只读档案 ----------------
  function statusText(container, list) {
    const shown = list.filter(x => container.subjects[x.name]);
    return shown
      .map(x => {
        const eng = engineFor(x);
        const st = container.subjects[x.name];
        let body = eng.renderAiStatus(st, x.name);
        // 近期性行为（含她知不知情）：面板上有，档案里也给正文 AI 一份
        const acts = eng
          .renderPanel(st, x.name)
          .split('\n')
          .find(l => l.startsWith('状态条三：'));
        if (acts) body += `\n◆ 近期性行为：${acts.split(' | ').slice(2).join(' | ')}`;
        return shown.length > 1 ? `【${x.name}${x.isUser ? '（玩家角色）' : ''}】\n${body}` : body;
      })
      .join('\n\n');
  }
  /** 注入内容。excludeLast：正在重新生成/继续最后一楼时，档案取这一楼之前的 */
  function promptText({ excludeLast = false } = {}) {
    const s = settings();
    if (!s.enabled) return '';
    const list = subjects();
    if (!list.length) return '';
    const c = chat();
    const upto = excludeLast && isStory(c[c.length - 1]) ? c.length - 1 : c.length;
    const { state } = findStateBefore(upto);
    const who = `追踪对象：${list.map(x => `${x.name}${x.isUser ? '（玩家角色）' : ''}`).join('、')}`;
    const status = state ? statusText(state, list) || '（当前没有追踪中的角色）' : '（尚无记录：本轮回复后会自动建档）';
    return buildRules({ rules: s.rules, status: `${who}\n${status}`, mode: s.mode, names: list.map(x => x.name), zones: !!s.features.zones, exam: s.features.exam !== false });
  }
  function refreshPrompt(opts) {
    try {
      const s = settings();
      const text = promptText(opts);
      ctx().setExtensionPrompt?.(PROMPT_KEY, text, Number(s.inject.position), Number(s.inject.depth), false, Number(s.inject.role));
      return text;
    } catch (e) {
      console.warn('[cycle] 注入只读档案失败', e);
      return '';
    }
  }

  // ---------------- 解析模型（独立 API，经酒馆后端转发） ----------------
  function parserConfigError() {
    const p = settings().parser;
    const url = String(p.apiurl || '').trim();
    if (!url) return '没有填写解析模型的接口地址';
    if (!/^https?:\/\/\S+$/i.test(url)) return `接口地址格式不对：${url}（应以 http:// 或 https:// 开头）`;
    if (!String(p.key || '').trim()) return '没有填写解析模型的密钥';
    if (!String(p.model || '').trim()) return '没有填写解析模型的模型名';
    return null;
  }
  const parserReady = () => !parserConfigError();
  function parserApiUrl() {
    const p = settings().parser;
    let url = String(p.apiurl).trim().replace(/\/+$/, '');
    // 酒馆的 DeepSeek 通道会在地址后拼接 /chat/completions，只写域名会变成“//chat/completions”
    if (p.source === 'deepseek' && /^https?:\/\/[^/]+$/i.test(url)) url += '/v1';
    return url;
  }
  /** 上次结算之后到这一楼的正文（已去掉记录、旧面板、思维链） */
  function collectSegment(fromId, toId) {
    const c = chat();
    const parts = [];
    for (let i = Math.max(0, fromId); i <= toId && i < c.length; i++) {
      const m = c[i];
      if (!m || m.is_system) continue;
      const text = cleanForParser(m.mes);
      if (text) parts.push(`【${m.is_user ? userName() : m.name || charName()}】\n${text}`);
    }
    let joined = parts.join('\n\n');
    const max = Number(settings().parser.max_context_chars) || 12000;
    if (joined.length > max) joined = `……（更早的内容已省略）\n${joined.slice(joined.length - max)}`;
    return joined;
  }
  /** 这一段里正文最后一次给出的剧情时间（记录在各楼的档案里，或还留在正文里） */
  function findStoryTime(fromId, toId) {
    const c = chat();
    for (let i = Math.min(toId, c.length - 1); i >= Math.max(0, fromId); i--) {
      const m = c[i];
      if (!m || m.is_system) continue;
      const t = m.extra?.[MODULE]?.time || extractStoryTime(m.mes) || extractInline(m.mes).json?.now;
      if (t) return String(t);
    }
    return null;
  }
  function buildParserPrompt(base, list, text, storyTime) {
    const s = settings();
    const u = userName();
    const sub = t => String(t ?? '').trim().replaceAll('{{user}}', u).replaceAll('{{char}}', charName());
    const head = sub(s.parser.head_prompt);
    const extra = sub(s.parser.extra_prompt);
    const sys =
      (head ? `${head}\n\n` : '') +
      PARSER.system.replaceAll('{{ZONES_RULE}}', s.features.zones ? PARSER.zonesOn : PARSER.zonesOff).replaceAll('{{USER}}', u) +
      (extra ? `\n\n【补充规则】（由用户添加；与上面的 JSON 结构、字段含义冲突时以上面为准）\n${extra}` : '');
    const latest = latestOf(base);
    const anchor = latest ? engineFor(list[0]).anchorText(latest) : '无（首次建档：请根据剧情判断当前日期时间；剧情完全没有日期时 now 填 null）';
    const endLine = storyTime ? `\n- 本段结束时间（正文已给出，now 必须照抄，事件时间据此倒推）：${storyTime}` : '';
    const partners = {};
    for (const st of base ? Object.values(base.subjects) : []) for (const [k, v] of Object.entries(st.partners || {})) partners[k] = v.species;
    const partnerText = Object.keys(partners).length ? Object.entries(partners).map(([k, v]) => `${k}(${v})`).join('、') : '暂无';
    const who = list
      .map(x => {
        const st = base && base.subjects[x.name];
        const state = !st ? '新登记' : st.preg ? `已怀孕（孕${Math.floor((st.now - st.preg.lmp) / 24 / 7)}周）` : '未孕';
        return `  · ${x.name}${x.isUser ? `（即 ${u}）` : ''}：${state}；长期避孕 ${st ? st.contra : x.params.contraception || 'none'}`;
      })
      .join('\n');
    const user = `【背景】
- ${u} 是玩家角色；主要角色 = ${charName()}
- 【追踪对象】（只有她们作为接受方的行为需要记录，target 只能从这里选）：
${who}
- 时间锚点（上次结算时的剧情时间）：${anchor}${endLine}
- 已知对象：${partnerText}

【新增剧情】
${text}

请按规则输出 JSON。`;
    return [
      { role: 'system', content: sys },
      { role: 'user', content: user },
    ];
  }
  function emptyReplyReason({ reasoning, finish, usage }) {
    const p = settings().parser;
    const used = usage?.completion_tokens;
    if (finish === 'length') return `解析模型没有输出内容：输出到达 max_tokens 上限（${p.max_tokens}）${reasoning ? '，额度被思考过程用完了。请关闭“让解析模型先思考”，或把 max_tokens 调大' : '，请把 max_tokens 调大'}`;
    if (reasoning) return `解析模型只输出了思考过程、没有输出 JSON（结束原因 ${finish ?? '未知'}${used ? `，用了 ${used} tokens` : ''}）。请关闭“让解析模型先思考”再试`;
    return `解析模型返回了空内容（结束原因 ${finish ?? '未知'}）`;
  }
  async function requestParser(messages) {
    const p = settings().parser;
    const body = {
      type: 'quiet',
      chat_completion_source: p.source === 'deepseek' ? 'deepseek' : 'openai',
      reverse_proxy: parserApiUrl(),
      proxy_password: String(p.key).trim(),
      model: String(p.model).trim(),
      messages,
      max_tokens: Number(p.max_tokens) || 4000,
      temperature: Number(p.temperature) || 0,
      stream: false,
      include_reasoning: Boolean(p.thinking), // false：酒馆的 DeepSeek 通道发送 thinking: disabled
      user_name: userName(),
      char_name: charName(),
      group_names: [],
    };
    let res;
    try {
      res = await env.fetch('/api/backends/chat-completions/generate', { method: 'POST', headers: ctx().getRequestHeaders?.() || { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch (e) {
      throw new Error(`请求没有发出去（${e?.message || e}）`);
    }
    const textBody = await res.text();
    let data = null;
    try {
      data = JSON.parse(textBody);
    } catch (e) {
      /* 下面报错 */
    }
    if (!res.ok || !data || data.error) {
      const detail = data?.error?.message || (typeof data?.error === 'string' ? data.error : '') || data?.message || textBody || '无详细信息';
      throw new Error(`接口报错（HTTP ${res.status}）：${String(detail).slice(0, 300)}`);
    }
    const choice = (Array.isArray(data.choices) && data.choices[0]) || {};
    const m = choice.message || {};
    const content = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map(x => x?.text ?? '').join('') : '';
    return { content, reasoning: String(m.reasoning_content ?? m.reasoning ?? ''), finish: choice.finish_reason ?? null, usage: data.usage || null };
  }
  /** 请求一次解析模型（不重试），返回事件 JSON */
  async function callParser(base, list, text, storyTime) {
    const bad = parserConfigError();
    if (bad) throw new Error(`${bad}（在扩展设置的“解析模型”里填写；不会使用主 API）`);
    const out = await requestParser(buildParserPrompt(base, list, text, storyTime));
    if (!out.content.trim()) throw new Error(emptyReplyReason(out));
    try {
      return { parsed: extractJson(out.content), raw: out.content };
    } catch (e) {
      console.warn('[cycle] 解析模型原始返回：', out.content);
      throw new Error(`解析模型返回的不是有效 JSON（${e.message}${out.finish === 'length' ? '；输出被 max_tokens 截断，请调大' : ''}）`);
    }
  }

  // ---------------- 结算 ----------------
  /** 用一份事件记录结算第 id 楼，写入存档 */
  function applyParsed(id, { parsed, base, list, storyTime, src, raw }) {
    const m = chat()[id];
    const anchor = anchorOf(base);
    const next = { v: 3, subjects: {} };
    const notes = [];
    for (const subj of list) {
      const prev = (base && base.subjects[subj.name]) || null;
      const res = engineFor(subj).step(prev, splitParsed(parsed, subj, list), { storyTime, anchor });
      next.subjects[subj.name] = res.state;
      for (const n of res.notes) notes.push(list.length > 1 ? `【${subj.name}】${n}` : n);
    }
    const unknown = (Array.isArray(parsed.events) ? parsed.events : []).filter(e => e && !resolveSubject(e.target, list)).map(e => e.target);
    if (unknown.length) console.info('[cycle] 以下接受方不是追踪对象，已忽略：', [...new Set(unknown)]);
    writeRecord(id, { v: 1, swipe: swipeOf(m), state: next, src, time: storyTime || null, raw: raw ? String(raw).slice(0, 4000) : '', notes, text: hashText(m.mes), at: Date.now() });
    return notes;
  }
  /** 这一楼没结算成：只记下原因（和正文给的时间），不存档案——下次解析会把这一楼的正文一并读进去 */
  function markFailed(id, err, storyTime) {
    const m = chat()[id];
    writeRecord(id, { v: 1, swipe: swipeOf(m), state: null, src: 'none', err: String(err), time: storyTime || null, text: hashText(m.mes), at: Date.now() });
  }
  const chatKey = () => {
    try {
      return String(ctx().getCurrentChatId?.() ?? ctx().chatId ?? '');
    } catch (e) {
      return '';
    }
  };

  /**
   * 回复刚到时立刻做的事：取出正文末尾的记录，并从正文里去掉（不留在聊天记录里，也不会再发给 AI）。
   * 同步完成，赶在酒馆把这一楼画出来之前；真正的结算随后排队进行。
   */
  const prepared = new WeakMap();
  function prepare(id) {
    const m = chat()[id];
    if (!settings().enabled || !isStory(m)) return null;
    const inline = extractInline(m.mes);
    const timeTag = extractStoryTime(m.mes);
    const cleaned = stripRecords(m.mes);
    if (cleaned !== m.mes && cleaned.trim()) {
      m.mes = cleaned;
      syncText(m);
      env.onMessageText?.(id);
    }
    const out = { inline, timeTag, swipe: swipeOf(m) };
    prepared.set(m, out);
    return out;
  }

  /**
   * AI 回复到达后结算这一楼。
   * 正文内联模式：读回复末尾的记录；没有或格式不对时，按设置请求一次解析模型补上。
   * 解析模型模式：直接请求解析模型。两种方式都不会重新生成正文。
   */
  async function settle(id, { useParser = false } = {}) {
    const s = settings();
    const m = chat()[id];
    if (!s.enabled || !isStory(m)) return { ok: false, skipped: true };
    const list = subjects();
    if (!list.length) return { ok: false, skipped: true };
    const cid = chatKey();
    const swipe = swipeOf(m);

    // 1. 取出正文末尾的记录，并从正文里去掉（回复刚到时已经做过就直接用）
    let pre = prepared.get(m);
    if (!pre || pre.swipe !== swipe) pre = prepare(id);
    prepared.delete(m);
    const { inline, timeTag } = pre;
    if (!String(m.mes || '').trim()) return { ok: false, skipped: true };
    const { idx: baseIdx, state: base } = findStateBefore(id);
    const inlineOk = inline.found && inline.json;
    const storyTime = timeTag || (inlineOk && typeof inline.json.now === 'string' ? inline.json.now : null) || record(id)?.time || findStoryTime(baseIdx + 1, id);

    // 这一楼已经结算过、正文也没有带来新的记录：保留原来的结果，不重复结算
    // （记录已经从正文里去掉了，再跑一遍会误判成“没有记录”；重新掷骰也会改掉已有的结果）
    const existing = record(id);
    if (!useParser && !inline.found && existing?.state && (s.mode === 'inline' || existing.text === hashText(m.mes))) return { ok: true, kept: true };

    let parsed = null;
    let src = 'inline';
    let raw = inline.raw;
    let why = '';
    if (!useParser && s.mode === 'inline') {
      if (inlineOk) parsed = inline.json;
      else why = inline.found ? `正文末尾的记录不是有效的 JSON（${inline.error}）` : '正文末尾没有给出记录';
    }
    if (!parsed) {
      const wantParser = useParser || s.mode === 'parser' || (s.fallback && parserReady());
      if (!wantParser) {
        markFailed(id, `${why}。可以点面板上的“重新解析”用解析模型补上`, storyTime);
        saveChatSoon();
        env.onChange?.(id);
        toast('warning', `第 ${id} 楼：${why}，这一楼还没有结算`);
        return { ok: false, error: why };
      }
      try {
        if (why) console.info(`[cycle] 第 ${id} 楼：${why}，改用解析模型`);
        toast('info', `正在解析第 ${id} 楼…`);
        const out = await callParser(base, list, collectSegment(baseIdx + 1, id), storyTime);
        parsed = out.parsed;
        raw = out.raw;
        src = 'parser';
      } catch (e) {
        const msg = `${why ? `${why}；` : ''}${e?.message || e}`;
        if (chatKey() === cid && chat()[id] === m && swipeOf(m) === swipe) {
          markFailed(id, msg, storyTime);
          saveChatSoon();
          env.onChange?.(id);
        }
        toast('error', `第 ${id} 楼解析失败，未重试：${msg}`);
        return { ok: false, error: msg };
      }
      // 请求期间换了聊天、楼层被删或切了分支：放弃写入
      if (chatKey() !== cid || chat()[id] !== m || swipeOf(m) !== swipe) return { ok: false, skipped: true };
    }
    const notes = applyParsed(id, { parsed, base, list, storyTime, src, raw });
    saveChatSoon();
    refreshPrompt();
    env.onChange?.(id);
    for (const n of notes) if (/🎲|👶|⚠|💔|💊|🚿|🩺|🔬/.test(n)) toast('success', n);
    return { ok: true, src, notes };
  }

  // 结算排队：一次只处理一楼；发下一条消息时可以等它做完
  let queue = Promise.resolve();
  let pending = 0;
  function enqueue(task) {
    pending++;
    const run = queue.then(task).catch(e => {
      console.error('[cycle] 结算出错', e);
      toast('error', `结算出错：${e?.message || e}`);
    });
    queue = run.finally(() => {
      pending--;
    });
    return run;
  }
  const settleQueued = (id, opts) => enqueue(() => settle(id, opts));
  const idle = () => queue;
  const isBusy = () => pending > 0;

  /** 手动“重新解析”：用解析模型重读正文、重新结算这一楼（不重新生成正文） */
  function reparse(id = lastAssistantId()) {
    if (id < 0) {
      toast('warning', '当前聊天还没有 AI 回复');
      return Promise.resolve({ ok: false });
    }
    return settleQueued(id, { useParser: true });
  }

  // ---------------- 手动修正、日志 ----------------
  function editableText(id, name) {
    const st = stateAt(id)?.subjects?.[name];
    const subj = subjects().find(x => x.name === name);
    return st && subj ? engineFor(subj).editableText(st) : null;
  }
  function applyEdit(id, name, text) {
    const container = stateAt(id);
    const subj = subjects().find(x => x.name === name);
    if (!container?.subjects?.[name] || !subj) throw new Error('这一楼没有这个角色的档案');
    const next = { v: 3, subjects: { ...container.subjects, [name]: engineFor(subj).applyEdits(container.subjects[name], text) } };
    const old = record(id) || {};
    writeRecord(id, { ...old, v: 1, swipe: swipeOf(chat()[id]), state: next, src: 'manual', err: undefined, at: Date.now() });
    saveChatSoon();
    refreshPrompt();
    env.onChange?.(id);
  }
  /** 给新登记的角色在最新一楼建档（不请求解析模型） */
  function seedSubject(name) {
    const id = lastAssistantId();
    const subj = subjects().find(x => normName(x.name) === normName(name));
    if (id < 0 || !subj) return false;
    const { idx, state } = findStateBefore(id + 1);
    if (!state || state.subjects[subj.name]) return false;
    const anchor = anchorOf(state);
    const res = engineFor(subj).step(null, { now: null, events: [] }, { anchor });
    const next = { v: 3, subjects: { ...state.subjects, [subj.name]: res.state } };
    const old = record(idx) || {};
    writeRecord(idx, { ...old, v: 1, swipe: swipeOf(chat()[idx]), state: next, src: old.src || 'manual', at: Date.now() });
    saveChatSoon();
    refreshPrompt();
    env.onChange?.(idx);
    return true;
  }
  /** 面板文本（每个角色一段 <status_profile>），给界面渲染 */
  function panelsAt(id) {
    const container = stateAt(id);
    if (!container) return [];
    const list = subjects();
    const known = list.filter(x => container.subjects[x.name]);
    // 档案里有、但现在没在追踪的角色（比如换了 user）：照样显示，用默认参数
    for (const name of Object.keys(container.subjects)) {
      if (!known.some(x => x.name === name)) known.push({ name, isUser: false, params: paramsFor(charKey(name)), inactive: true });
    }
    return known.map(x => {
      const eng = engineFor(x);
      const st = container.subjects[x.name];
      const text = eng.renderPanel(st, x.name); // 同时让引擎按这个角色的时间格式化日志
      const log = (st.log || []).map(l => ({ when: eng.fmtFull(l.t), text: l.text }));
      return { name: x.name, isUser: x.isUser, inactive: !!x.inactive, text, log };
    });
  }

  return {
    settings,
    saveSettings,
    userName,
    charName,
    userKey,
    charKey,
    paramsFor,
    hasProfile,
    saveProfile,
    deleteProfile,
    meta,
    trackedNames,
    userTracked,
    setUserTracked,
    trackCharacter,
    untrackCharacter,
    subjects,
    engineFor,
    record,
    stateAt,
    findStateBefore,
    lastAssistantId,
    promptText,
    refreshPrompt,
    parserConfigError,
    parserReady,
    buildParserPrompt,
    collectSegment,
    prepare,
    settle,
    settleQueued,
    reparse,
    idle,
    isBusy,
    editableText,
    applyEdit,
    seedSubject,
    panelsAt,
    clearEngines: () => engines.clear(),
  };
}
