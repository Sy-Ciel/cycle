/**
 * 状态面板：把引擎给出的面板文本（一行一个“键：值”）画成卡片。
 * 纯函数：输入数据，输出 HTML 字符串；按钮用 data-act 标记，由 ui.js 统一处理点击。
 */
import { safe, hasValue, parseSperm, parseEgg, parseFluid, parseCal, renderSperm, renderCal, eggArt, eggBox } from './art.js';

const nl2br = s => safe(s).replace(/\n/g, '<br>');
const NUMS = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 面板文本 → 数据 */
function parsePanel(text) {
  const map = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.match(/^\s*([^：:<]+?)\s*[：:]\s*(.*)$/);
    if (m) map[m[1].trim()] = m[2].trim();
  }
  const cells = v => String(v ?? '').split(' | ').map(x => x.trim());
  const [phase, sub] = cells(map['进度描述']);
  const items = NUMS.map(n => cells(map[`数据项${n}`])).map(([k, v]) => ({ k: k || '', v: v ?? '' }));
  const rows = ['一', '二', '三', '四']
    .map(n => cells(map[`状态条${n}`]))
    .map(([icon, k, ...rest]) => ({ icon: icon || '✦', k: k || '', v: rest.join(' | ') }))
    .filter(r => r.k || r.v); // 第四行（药物与道具）只在有药效时才有
  return {
    title: map['状态标题'] || '生理周期监测',
    phase: phase || '',
    sub: sub || '',
    meta: map['次要描述'] || '',
    calc: map['计算说明'] || '',
    items,
    rows,
    sperm: parseSperm(map['精液明细']),
    egg: parseEgg(map['卵子状态']),
    fluid: parseFluid(map['宫内液体']),
    cal: parseCal(map['周期日历']),
  };
}

const btn = (act, label, title) => `<button type="button" class="cyc-btn" data-act="${act}" title="${safe(title)}">${label}</button>`;

function progress(item) {
  if (!item || !hasValue(item.k)) return '';
  const m = String(item.v).match(/(-?\d+(?:\.\d+)?)\s*%/);
  if (!m) return `<div class="cyc-bar"><span class="cyc-bar-k">${safe(item.k)}</span><span class="cyc-bar-v">${safe(item.v)}</span></div>`;
  const w = Math.max(0, Math.min(100, parseFloat(m[1])));
  return `<div class="cyc-bar"><span class="cyc-bar-k">${safe(item.k)}</span><span class="cyc-bar-track"><i style="width:${w}%"></i></span><span class="cyc-bar-v">${safe(item.v)}</span></div>`;
}

function rowHtml(r, p) {
  if (!r.k && !r.v) return '';
  const isEgg = p.egg && /生理状态/.test(r.k);
  const isCal = p.cal && /周期日/.test(r.k);
  const isSperm = p.sperm.length && /近期/.test(r.k);
  const body = isSperm ? renderSperm(p.sperm) : isCal ? renderCal(p.cal) : `<div class="row-v">${nl2br(r.v || '-')}</div>${isEgg ? eggBox(p.egg) : ''}`;
  return `<div class="row-item${isEgg ? ' egg-row' : ''}"><span class="row-icon">${safe(r.icon)}</span>${isEgg ? eggArt(p.egg, p.fluid) : ''}<div${isSperm || isCal ? ' class="sperm-wrap"' : ''}><div class="row-k">${safe(r.k)}</div>${body}</div></div>`;
}

/**
 * 一张完整的卡片。
 * panels: [{ name, isUser, inactive, text }]；active：当前选中的角色名；opts: { theme, src, id }
 */
function renderCard(panels, active, opts = {}) {
  const cur = panels.find(x => x.name === active) || panels[0];
  if (!cur) return '';
  const p = parsePanel(cur.text);
  const tabs =
    panels.length > 1
      ? `<div class="cyc-tabs">${panels.map(x => `<span class="cyc-tab${x === cur ? ' on' : ''}" data-act="tab" data-name="${safe(x.name)}">✦ ${safe(x.name)}</span>`).join('')}</div>`
      : `<div class="cyc-tabs"><span class="cyc-tab on solo">✦ ${safe(cur.name)}</span></div>`;
  const srcText = { inline: '正文记录', parser: '解析模型', manual: '手动修正' }[opts.src] || '';
  const tools =
    btn('reparse', '↻', '用解析模型重新解析这一楼（不会重新生成正文）') +
    btn('edit', '✎', '修正这一楼的状态') +
    btn('log', '📜', '结算日志') +
    btn('theme', opts.theme === 'moon' ? '☾' : '☀', '切换日光 / 月光') +
    btn('fold', '▴', '收起');
  const grid = p.items
    .filter((it, i) => i !== 1 && hasValue(it.k) && hasValue(it.v))
    .map(it => `<div class="cyc-tile"><div class="cyc-tile-k">${safe(it.k)}</div><div class="cyc-tile-v">${safe(it.v)}</div></div>`)
    .join('');
  const calc = hasValue(p.calc)
    ? `<details class="cyc-calc"><summary>✦ 计算过程</summary><div>${p.calc
        .split(' ｜ ')
        .map(x => `<p>${safe(x)}</p>`)
        .join('')}</div></details>`
    : '';
  return `<div class="cyc-card" data-theme="${opts.theme === 'moon' ? 'moon' : 'sun'}">
<div class="cyc-top"><div class="cyc-title">${safe(p.title)}</div>${tabs}<div class="cyc-tools">${tools}</div></div>
<div class="cyc-phase"><span class="cyc-badge">${safe(p.phase)}</span>${p.sub ? `<span class="cyc-sub">${safe(p.sub)}</span>` : ''}${srcText ? `<span class="cyc-src" title="这一楼的事件来自：${srcText}">${srcText}</span>` : ''}${cur.inactive ? '<span class="cyc-src warn" title="档案里有她，但现在没有追踪她">未追踪</span>' : ''}</div>
${hasValue(p.meta) ? `<div class="cyc-meta">${safe(p.meta)}</div>` : ''}
${progress(p.items[1])}
<div class="rows">${p.rows.map(r => rowHtml(r, p)).join('')}</div>
${grid ? `<div class="cyc-grid">${grid}</div>` : ''}
${calc}
</div>`;
}

/** 收起时的一行摘要 */
function renderChip(panels, opts = {}) {
  const parts = panels.map(x => {
    const p = parsePanel(x.text);
    return `<span class="cyc-chip-one"><b>${safe(x.name)}</b> ${safe(p.phase)}${p.sub ? ` · ${safe(p.sub)}` : ''}</span>`;
  });
  return `<div class="cyc-chip" data-theme="${opts.theme === 'moon' ? 'moon' : 'sun'}" data-act="unfold" title="点击展开">🌸 ${parts.join('<span class="cyc-chip-sep">｜</span>')}<span class="cyc-chip-more">展开 ▾</span></div>`;
}

/** 这一楼没结算成时的提示条 */
function renderFailed(err, opts = {}) {
  return `<div class="cyc-chip warn" data-theme="${opts.theme === 'moon' ? 'moon' : 'sun'}"><span class="cyc-chip-one">⚠ 这一楼还没有结算：${safe(err || '未知原因')}</span>${opts.canParse ? btn('reparse', '用解析模型解析', '用解析模型读这一楼的正文并结算（不会重新生成正文）') : ''}</div>`;
}

/** 结算日志 */
function renderLog(panels) {
  return panels
    .map(x => {
      const lines = (x.log || []).slice(-30).map(l => `<li><span>${safe(l.when || '')}</span> ${safe(l.text)}</li>`);
      return `<h4>${safe(x.name)}</h4><ul class="cyc-log">${lines.join('') || '<li>（还没有记录）</li>'}</ul>`;
    })
    .join('');
}

export { parsePanel, renderCard, renderChip, renderFailed, renderLog };
