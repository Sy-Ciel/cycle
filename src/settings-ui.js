/**
 * 设置页（扩展面板里的“生理与孕育”抽屉）。
 * 普通设置项用 data-k="路径" 绑定到扩展设置；角色参数用 data-p="参数名" 绑定到“正在编辑”的那份参数。
 */
import { DEFAULT_PROFILE, DEFAULT_SETTINGS } from './core.js';
import { safe } from './art.js';
import { DEFAULT_RULES } from './prompts.js';

const CONTRA = [
  ['none', '无'],
  ['pill', '短效避孕药'],
  ['patch', '避孕贴'],
  ['ring', '阴道环'],
  ['injection', '避孕针'],
  ['iud_cu', '含铜节育器'],
  ['iud_lng', '激素节育器'],
  ['implant', '皮下埋植'],
  ['sterilization', '绝育'],
];
const f = (label, inner) => `<label class="cyc-f"><span>${label}</span>${inner}</label>`;
const num = (attr, label, step = 'any', min = '') => f(label, `<input type="number" class="text_pole" ${attr} step="${step}"${min !== '' ? ` min="${min}"` : ''}>`);
const txt = (attr, label, ph = '') => f(label, `<input type="text" class="text_pole" ${attr} placeholder="${safe(ph)}">`);
const chk = (attr, label) => `<label class="cyc-c"><input type="checkbox" ${attr}><span>${label}</span></label>`;
const sel = (attr, label, opts) => f(label, `<select class="text_pole" ${attr}>${opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>`);

const HTML = `
<div class="cyc-settings">
<div class="inline-drawer">
<div class="inline-drawer-toggle inline-drawer-header"><b>生理与孕育（Cycle）</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
<div class="inline-drawer-content">

<div class="cyc-row">${chk('data-k="enabled" data-t="bool"', '启用')}</div>

<h4>解析方式</h4>
<div class="cyc-row">${sel('data-k="mode"', '每一楼的事件从哪来', [
  ['inline', '正文 AI 在回复末尾附带记录（不另外请求）'],
  ['parser', '每楼都请求解析模型'],
])}</div>
<div class="cyc-row">${chk('data-k="fallback" data-t="bool"', '正文没给出记录时，自动请求一次解析模型补上（需要填好下面的解析模型）')}</div>
<div class="cyc-hint">两种方式都不会重新生成正文。面板上的 ↻ 按钮随时可以用解析模型重新解析某一楼。</div>

<h4>当前 user 与角色参数</h4>
<div class="cyc-row"><span>当前 user：</span><span class="cyc-who" data-role="who"></span><span class="cyc-hint" data-role="who-state" style="margin:0"></span></div>
<div class="cyc-row">${f('正在编辑', '<select class="text_pole" data-role="target"></select>')}<div class="menu_button" data-role="profile-reset" title="删除这份专属参数，改用默认参数">恢复默认</div></div>
<div class="cyc-hint">每个 user（人设）各有一份参数，换 user 时自动换成他/她自己的；没有专属参数的角色用“默认参数”。</div>
<div class="cyc-row">
${num('data-p="age" data-t="num"', '年龄', '1', '10')}
${num('data-p="cycle_length" data-t="num"', '周期长度（天）', '1', '20')}
${num('data-p="period_days" data-t="num"', '经期（天）', '1', '1')}
${num('data-p="start_cycle_day" data-t="num"', '建档时周期第几天（0=随机）', '1', '0')}
</div>
<div class="cyc-row">
${num('data-p="constitution" data-t="num"', '体质系数（受精率倍率）', '0.1', '0')}
${num('data-p="implantation_factor" data-t="num"', '着床系数', '0.1', '0')}
${num('data-p="base_lactation_ml" data-t="num"', '基础泌乳（ml/天）', '1', '0')}
${txt('data-p="species"', '种族', '人类')}
</div>
<div class="cyc-row">
${sel('data-p="contraception"', '建档时的长期避孕', CONTRA)}
${sel('data-p="contraception_use"', '避孕失败率按', [
  ['typical', '典型使用'],
  ['perfect', '完美使用'],
])}
${txt('data-p="start_datetime"', '剧情没有日期时的起始时间', '2026-09-01 08:00')}
</div>
<div class="cyc-row">${chk('data-p="cycle_variation" data-t="bool"', '每个周期的长度和排卵日随机波动')}</div>

<h4>本聊天追踪谁</h4>
<div class="cyc-row">${chk('data-role="track-user"', '追踪当前 user')}</div>
<div class="cyc-tracked" data-role="tracked"></div>
<div class="cyc-row"><input type="text" class="text_pole" data-role="track-name" placeholder="其他角色在剧情里的名字" style="flex:1"><div class="menu_button" data-role="track-add">登记</div></div>
<div class="cyc-hint">只追踪登记过的角色，不会自动给剧情里的人建档。登记只对当前聊天生效；参数在上面“正在编辑”里选她的名字修改。</div>
<div class="cyc-row">${chk('data-k="track_user" data-t="bool"', '新聊天默认追踪 user')}</div>

<h4>解析模型（独立接口）</h4>
<div class="cyc-row">
${txt('data-k="parser.apiurl"', '接口地址', 'https://api.deepseek.com/v1')}
${txt('data-k="parser.model"', '模型名', 'deepseek-flash')}
</div>
<div class="cyc-row">
${f('密钥', '<input type="password" class="text_pole" data-k="parser.key" autocomplete="off" placeholder="sk-…">')}
${sel('data-k="parser.source"', '接口类型', [
  ['deepseek', 'DeepSeek 官方'],
  ['openai', 'OpenAI 兼容'],
])}
</div>
<div class="cyc-row">
${num('data-k="parser.max_tokens" data-t="num"', '输出上限 max_tokens', '100', '200')}
${num('data-k="parser.temperature" data-t="num"', '温度', '0.1', '0')}
${num('data-k="parser.max_context_chars" data-t="num"', '送去解析的正文最多字数', '1000', '1000')}
</div>
<div class="cyc-row">${chk('data-k="parser.thinking" data-t="bool"', '让解析模型先思考（更慢更贵；开启时 max_tokens 请调到 16000 以上）')}</div>
<div class="cyc-row">${f('放在解析提示词最前面（可选）', '<textarea class="text_pole" data-k="parser.head_prompt"></textarea>')}</div>
<div class="cyc-row">${f('补充抽取规则（可选，例如本卡特有的说法、谁是谁）', '<textarea class="text_pole" data-k="parser.extra_prompt"></textarea>')}</div>
<div class="cyc-hint">只使用这里填的接口，不会改用酒馆当前的主 API；每次只请求一次，失败不重试。密钥和酒馆其它设置一样保存在本机的设置文件里。</div>
<div class="cyc-row"><div class="menu_button" data-role="reparse">用解析模型重新解析最新一楼</div><div class="menu_button" data-role="show-prompt">查看注入给正文的内容</div></div>

<h4>体内内容物</h4>
<div class="cyc-row">
${num('data-k="capacity_ml" data-t="num"', '宫腔容积（ml）', '1', '1')}
${num('data-k="overflow_per_hour" data-t="num"', '超出部分每小时流出（0~1）', '0.05', '0')}
${num('data-k="wash_remove" data-t="num"', '清洗清掉的比例（0~1）', '0.05', '0')}
</div>

<h4>功能</h4>
<div class="cyc-row">
${chk('data-k="features.xeno" data-t="bool"', '异种 / 人外规则（胎数、孕期、种族判定）')}
${chk('data-k="features.zones" data-t="bool"', '敏感带记录')}
${chk('data-k="features.miscarriage" data-t="bool"', '临床流产（按年龄的真实流产率）')}
${chk('data-k="features.auto_birth" data-t="bool"', '临产后剧情跳过 3 天以上时，自动记为已分娩')}
${chk('data-k="features.exam" data-t="bool"', '检查 / 扫描 / 魔法探测可以得知精确数据（排卵时间、受精率、着床率、受孕率、受精与着床情况）')}
</div>
<div class="cyc-row">
${num('data-k="twins.multiple_ovulation_rate" data-t="num"', '单周期排 2 个卵的基础概率', '0.005', '0')}
${num('data-k="twins.monozygotic_rate" data-t="num"', '同卵分裂率', '0.001', '0')}
</div>
<div class="cyc-row">${f('药物与道具（可选，每行一个：名字, 效果, 数值, 持续几个周期。效果写 受精 / 着床 / 多胎 / 排卵；数值是倍率，排卵药的数值是“用药当天是排卵日前几天”）', '<textarea class="text_pole" data-role="items" placeholder="受孕药, 受精, 3&#10;避孕药水, 受精, 0&#10;多子丹, 多胎, 20&#10;排卵药, 排卵, 3"></textarea>')}</div>
<div class="cyc-hint">没写在这里的药物和道具也会生效：正文记录里写明是哪种效果、强弱如何，程序按“轻微 / 明显 / 很强 / 必定”换算（受精率 ×1.3 / ×1.8 / ×3 / 拉到最高；排卵药默认把当天设成排卵日前 3 天）。效果默认只在本周期内有效，下个周期恢复。</div>
<div class="cyc-row">${f('射精方个别设定（每行一个：名字, 单次射精量ml, 生育力倍率, 年龄, 种族；后面几项可以省略）', '<textarea class="text_pole" data-role="partners" placeholder="阿杰, 4, 1, 28, 人类"></textarea>')}</div>

<h4>面板与注入</h4>
<div class="cyc-row">
${sel('data-k="panel.show"', '楼层下方的面板', [
  ['latest', '只展开最新一楼（其它楼收成一行）'],
  ['all', '全部展开'],
  ['none', '不显示'],
])}
${sel('data-k="panel.theme"', '配色', [
  ['sun', '日光'],
  ['moon', '月光'],
])}
</div>
<div class="cyc-row">${chk('data-k="panel.bar" data-t="bool"', '在输入框上方显示按钮栏（重新解析、登记角色、修正状态、结算日志…）')}${chk('data-k="panel.toast" data-t="bool"', '结算有结果时在右上角提示')}</div>
<div class="cyc-row">
${sel('data-k="inject.position" data-t="num"', '注入位置', [
  ['1', '聊天记录内（按深度）'],
  ['0', '提示词靠前（故事设定之后）'],
  ['2', '提示词最前'],
])}
${num('data-k="inject.depth" data-t="num"', '深度（0 = 最末尾）', '1', '0')}
${sel('data-k="inject.role" data-t="num"', '身份', [
  ['0', 'system'],
  ['1', 'user'],
  ['2', 'assistant'],
])}
</div>
<div class="cyc-row">${f('写作须知（留空用内置的；{{STATUS}} = 只读档案，{{OUTPUT}} = 回复末尾要输出什么）', '<textarea class="text_pole" data-k="rules" style="min-height:120px"></textarea>')}</div>
<div class="cyc-row"><div class="menu_button" data-role="rules-default">把内置的写作须知填进来修改</div></div>

</div></div></div>`;

const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  let o = obj;
  for (const k of keys) {
    if (!o[k] || typeof o[k] !== 'object') o[k] = {};
    o = o[k];
  }
  o[last] = value;
}
function readInput(el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.dataset.t === 'num') {
    const n = Number(el.value);
    return el.value === '' || !Number.isFinite(n) ? null : n;
  }
  if (el.dataset.t === 'bool') return el.value === 'true';
  return el.value;
}
function writeInput(el, v) {
  if (el.type === 'checkbox') el.checked = !!v;
  else el.value = v === undefined || v === null ? '' : String(v);
}

/** “药物与道具”文本 ↔ 列表。效果可以写中文或英文 */
const ITEM_KINDS = [
  ['fertility', /受精|受孕|体质|fertil/i, '受精'],
  ['implantation', /着床|implant/i, '着床'],
  ['multiple', /多胎|多子|多卵|multi/i, '多胎'],
  ['ovulate', /排卵|ovul/i, '排卵'],
];
export function parseItems(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const [match, kindText, value, cycles] = line.split(/[,，]/).map(x => x.trim());
    if (!match || !kindText) continue;
    const kind = ITEM_KINDS.find(([, re]) => re.test(kindText))?.[0];
    if (!kind) continue;
    const num = value === undefined || value === '' ? NaN : Number(value);
    const item = { match, kind, mult: Number.isFinite(num) && num >= 0 ? num : kind === 'ovulate' ? 3 : 1 };
    const c = Number(cycles);
    if (Number.isFinite(c) && c > 1) item.cycles = Math.round(c);
    out.push(item);
  }
  return out;
}
export function formatItems(list) {
  return (Array.isArray(list) ? list : [])
    .map(it => [it.match, ITEM_KINDS.find(([k]) => k === it.kind)?.[2] || it.kind, it.mult, ...(it.cycles > 1 ? [it.cycles] : [])].join(', '))
    .join('\n');
}

/** “射精方个别设定”文本 ↔ 对象 */
export function parsePartners(text) {
  const out = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const [name, vol, fert, age, species] = line.split(/[,，]/).map(x => x.trim());
    if (!name) continue;
    const o = {};
    if (vol !== undefined && vol !== '' && Number.isFinite(Number(vol))) o.volume_ml = Number(vol);
    if (fert !== undefined && fert !== '' && Number.isFinite(Number(fert))) o.fertility = Number(fert);
    if (age !== undefined && age !== '' && Number.isFinite(Number(age))) o.age = Number(age);
    if (species) o.species = species;
    out[name] = o;
  }
  return out;
}
export function formatPartners(obj) {
  return Object.entries(obj || {})
    .map(([name, o]) => {
      const cells = [name, o.volume_ml ?? '', o.fertility ?? '', o.age ?? '', o.species ?? ''];
      while (cells.length > 1 && cells[cells.length - 1] === '') cells.pop();
      return cells.join(', ');
    })
    .join('\n');
}

export function createSettingsUi(core, env) {
  const doc = env.document || document;
  let root = null;
  let target = '@user'; // 正在编辑哪份参数：@user 当前 user | @default 默认参数 | n:名字
  const $ = q => root.querySelector(q);
  const $$ = q => [...root.querySelectorAll(q)];

  const targetKey = () => (target === '@user' ? core.userKey() : target);
  const targetName = () => (target === '@user' ? core.userName() : target.startsWith('n:') ? target.slice(2) : '');
  function targetParams() {
    if (target === '@default') return { ...DEFAULT_PROFILE, ...core.settings().defaults };
    return target === '@user' ? core.paramsFor(core.userKey(), core.charKey(core.userName())) : core.paramsFor(target);
  }

  function refresh() {
    if (!root) return;
    const s = core.settings();
    for (const el of $$('[data-k]')) writeInput(el, getPath(s, el.dataset.k));
    $('[data-role="partners"]').value = formatPartners(s.partners);
    $('[data-role="items"]').value = formatItems(s.items);
    // 当前 user
    $('[data-role="who"]').textContent = core.userName();
    $('[data-role="who-state"]').textContent = core.hasProfile(core.userKey()) ? '（已有专属参数）' : '（还没有专属参数，现在用的是默认参数；改下面任意一项就会为他/她单独保存）';
    // 可以编辑的参数：当前 user、默认参数、本聊天登记的角色、其它已保存过参数的名字
    const names = new Set(core.trackedNames());
    for (const [k, v] of Object.entries(s.profiles)) if (k.startsWith('n:') && v?.name) names.add(v.name);
    names.delete(core.userName());
    const options = [['@user', `当前 user：${core.userName()}`], ['@default', '默认参数（没有专属参数的角色）'], ...[...names].map(n => [`n:${n}`, n])];
    if (!options.some(([v]) => v === target)) target = '@user';
    const selEl = $('[data-role="target"]');
    selEl.innerHTML = options.map(([v, t]) => `<option value="${safe(v)}">${safe(t)}</option>`).join('');
    selEl.value = target;
    const params = targetParams();
    for (const el of $$('[data-p]')) writeInput(el, params[el.dataset.p]);
    $('[data-role="profile-reset"]').style.display = target !== '@default' && core.hasProfile(targetKey()) ? '' : 'none';
    // 本聊天追踪谁
    $('[data-role="track-user"]').checked = core.userTracked();
    $('[data-role="tracked"]').innerHTML = core.trackedNames().map(n => `<span class="cyc-tag">${safe(n)}<i class="fa-solid fa-xmark" data-untrack="${safe(n)}" title="停止追踪"></i></span>`).join('') || '<span class="cyc-hint" style="margin:0">（没有登记其他角色）</span>';
  }

  function afterChange() {
    core.clearEngines();
    core.refreshPrompt();
    env.onChange?.();
  }

  function onInput(e) {
    const el = e.target;
    if (el.dataset.k) {
      const v = readInput(el);
      if (v === null) return; // 数字框清空时不写入，等用户填完
      setPath(core.settings(), el.dataset.k, v);
      core.saveSettings();
      afterChange();
    } else if (el.dataset.p) {
      const v = readInput(el);
      if (v === null) return;
      if (target === '@default') {
        core.settings().defaults[el.dataset.p] = v;
        core.saveSettings();
      } else {
        const own = core.settings().profiles[targetKey()] || {};
        core.saveProfile(targetKey(), targetName(), { ...own, [el.dataset.p]: v });
      }
      afterChange();
      refresh();
    } else if (el.dataset.role === 'target') {
      target = el.value;
      refresh();
    } else if (el.dataset.role === 'track-user') {
      core.setUserTracked(el.checked);
      afterChange();
    } else if (el.dataset.role === 'items') {
      core.settings().items = parseItems(el.value);
      core.saveSettings();
      afterChange();
    } else if (el.dataset.role === 'partners') {
      core.settings().partners = parsePartners(el.value);
      core.saveSettings();
      afterChange();
    }
  }
  async function onClick(e) {
    const un = e.target.closest?.('[data-untrack]');
    if (un) {
      core.untrackCharacter(un.dataset.untrack);
      afterChange();
      return refresh();
    }
    const el = e.target.closest?.('[data-role]');
    if (!el) return;
    const role = el.dataset.role;
    if (role === 'track-add') {
      const input = $('[data-role="track-name"]');
      const name = input.value.trim();
      if (!name) return;
      if (!core.trackCharacter(name)) return env.toast?.('warning', `${name} 已经在追踪了`);
      input.value = '';
      const seeded = core.seedSubject(name);
      env.toast?.('success', seeded ? `已登记 ${name}，并在最新一楼为她建档` : `已登记 ${name}，下一次回复后为她建档`);
      afterChange();
      refresh();
    } else if (role === 'profile-reset') {
      core.deleteProfile(targetKey());
      afterChange();
      refresh();
    } else if (role === 'reparse') {
      env.reparse?.();
    } else if (role === 'show-prompt') {
      const text = core.promptText() || '（扩展未启用，或当前聊天没有追踪任何角色）';
      env.popup?.(`<div class="cyc-pop"><h3>注入给正文 AI 的内容</h3><pre>${safe(text)}</pre></div>`, 'TEXT', '', { wide: true, allowVerticalScrolling: true });
    } else if (role === 'rules-default') {
      const ta = root.querySelector('[data-k="rules"]');
      if (!ta.value.trim()) {
        ta.value = DEFAULT_RULES;
        core.settings().rules = DEFAULT_RULES;
        core.saveSettings();
        afterChange();
      }
    }
  }

  function mount() {
    if (root) return true;
    const parent = doc.getElementById('extensions_settings2') || doc.getElementById('extensions_settings');
    if (!parent) return false;
    const wrap = doc.createElement('div');
    wrap.innerHTML = HTML;
    root = wrap.firstElementChild;
    parent.appendChild(root);
    root.addEventListener('change', onInput);
    root.addEventListener('click', onClick);
    refresh();
    return true;
  }

  return { mount, refresh, DEFAULT_SETTINGS };
}
