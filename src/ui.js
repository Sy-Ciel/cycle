/**
 * 界面层：把状态面板插到楼层下面、处理面板上的按钮、弹窗。
 * 只在浏览器里运行（依赖 document）；业务逻辑都在 core.js。
 */
import { renderCard, renderChip, renderFailed, renderLog } from './panel.js';
import { safe } from './art.js';

const LS_ACTIVE = 'cycle_active_subject';
const lsGet = k => {
  try {
    return localStorage.getItem(k) || '';
  } catch (e) {
    return '';
  }
};
const lsSet = (k, v) => {
  try {
    localStorage.setItem(k, v);
  } catch (e) {
    /* 隐私模式下存不了，不影响使用 */
  }
};

export function createUi(core, env) {
  const ctx = () => env.ctx();
  const doc = env.document || document;
  const chatEl = () => doc.getElementById('chat');
  let active = lsGet(LS_ACTIVE);
  // 用户手动展开/收起过的楼层：键 = 聊天 + 楼层 + 分支
  const folded = new Map();
  const foldKey = id => `${ctx().getCurrentChatId?.() ?? ''}#${id}#${ctx().chat?.[id]?.swipe_id ?? 0}`;
  const busy = new Set();

  function latestStateId() {
    return core.findStateBefore((ctx().chat || []).length).idx;
  }
  function hostOf(mesEl, create) {
    let host = mesEl.querySelector(':scope > .mes_block > .cyc-host');
    if (!host && create) {
      const text = mesEl.querySelector(':scope > .mes_block > .mes_text');
      if (!text) return null;
      host = doc.createElement('div');
      host.className = 'cyc-host';
      text.insertAdjacentElement('afterend', host);
    }
    return host;
  }
  function setHtml(mesEl, html, key = html) {
    if (!html) {
      hostOf(mesEl, false)?.remove();
      return;
    }
    const host = hostOf(mesEl, true);
    if (host && host._cycKey !== key) {
      host.innerHTML = html;
      host._cycKey = key;
    }
  }

  /** 画（或更新）某一楼下面的面板 */
  function renderMessage(id, latest = latestStateId()) {
    id = Number(id);
    const mesEl = chatEl()?.querySelector(`.mes[mesid="${id}"]`);
    if (!mesEl) return;
    const s = core.settings();
    const theme = s.panel.theme;
    if (!s.enabled || s.panel.show === 'none') return setHtml(mesEl, '');
    const rec = core.record(id);
    if (core.stateAt(id) && (rec?.state || !rec)) {
      const manual = folded.get(foldKey(id));
      const open = manual !== undefined ? !manual : s.panel.show === 'all' || id === latest;
      // 内容没变就不重画（聊天很长时，翻页、渲染事件会频繁触发）
      const key = [rec?.at ?? 'legacy', rec?.src ?? '', theme, active, open, busy.has(id), core.subjects().map(x => x.name).join(',')].join('|');
      if (hostOf(mesEl, false)?._cycKey === key) return;
      let panels = [];
      try {
        panels = core.panelsAt(id);
      } catch (e) {
        console.warn('[cycle] 面板渲染失败', id, e);
      }
      if (panels.length) {
        const html = open ? renderCard(panels, active, { theme, src: rec?.src }) : renderChip(panels, { theme });
        return setHtml(mesEl, busy.has(id) ? html.replace('data-act="reparse"', 'data-act="reparse" disabled') : html, key);
      }
    }
    if (rec?.err) return setHtml(mesEl, renderFailed(rec.err, { theme, canParse: core.parserReady() }));
    return setHtml(mesEl, '');
  }
  /** force：设置或角色参数变了，面板内容要按新参数重算，不看缓存 */
  function renderAll(force = false) {
    const root = chatEl();
    if (!root) return;
    const latest = latestStateId();
    for (const el of root.querySelectorAll(':scope > .mes[mesid]')) {
      if (force) {
        const host = hostOf(el, false);
        if (host) host._cycKey = null;
      }
      renderMessage(el.getAttribute('mesid'), latest);
    }
  }
  let timer = null;
  function renderSoon() {
    clearTimeout(timer);
    timer = setTimeout(() => renderAll(), 80);
  }

  // ---------------- 弹窗 ----------------
  async function popup(html, type, value = '', opts = {}) {
    const c = ctx();
    return c.callGenericPopup(html, c.POPUP_TYPE?.[type] ?? 1, value, opts);
  }
  async function editState(id) {
    const panels = core.panelsAt(id).filter(x => !x.inactive);
    const target = panels.find(x => x.name === active) || panels[0];
    if (!target) return env.toast?.('warning', '这一楼没有可以修正的档案');
    const text = core.editableText(id, target.name);
    if (text === null) return;
    const out = await popup(`<div class="cyc-pop"><b>修正第 ${id} 楼 ${safe(target.name)} 的状态</b><div style="font-size:.85em;opacity:.75">只改等号右边的值；保存后从这一楼开始按新的状态往下算。</div></div>`, 'INPUT', text, { rows: 16, wide: true, okButton: '保存', cancelButton: '取消' });
    if (typeof out !== 'string' || out === text) return;
    try {
      core.applyEdit(id, target.name, out);
      env.toast?.('success', `已修正第 ${id} 楼 ${target.name} 的状态`);
    } catch (e) {
      env.toast?.('error', `修正失败：${e?.message || e}`);
    }
  }
  async function showLog(id) {
    const panels = core.panelsAt(id);
    const rec = core.record(id);
    const src = { inline: '正文末尾的记录', parser: '解析模型', manual: '手动修正' }[rec?.src] || '—';
    const raw = rec?.raw ? `<details><summary>这一楼的原始记录（来自${safe(src)}）</summary><pre>${safe(rec.raw)}</pre></details>` : '';
    const notes = rec?.notes?.length ? `<h4>这一楼的结算</h4><ul class="cyc-log">${rec.notes.map(n => `<li>${safe(n)}</li>`).join('')}</ul>` : '';
    await popup(`<div class="cyc-pop"><h3>结算日志（第 ${id} 楼）</h3>${notes}${renderLog(panels)}${raw}</div>`, 'TEXT', '', { wide: true, allowVerticalScrolling: true });
  }
  async function reparse(id) {
    if (busy.has(id)) return;
    if (!core.parserReady()) return env.toast?.('warning', `${core.parserConfigError()}。请先在扩展设置的“解析模型”里填写`);
    busy.add(id);
    renderMessage(id);
    try {
      await core.reparse(id);
    } finally {
      busy.delete(id);
      renderAll();
    }
  }

  // ---------------- 点击 ----------------
  function onClick(e) {
    const el = e.target.closest?.('[data-act]');
    if (!el || !el.closest('.cyc-host')) return;
    const mesEl = el.closest('.mes');
    const id = Number(mesEl?.getAttribute('mesid'));
    if (!Number.isFinite(id)) return;
    e.stopPropagation();
    const act = el.dataset.act;
    if (act === 'tab') {
      active = el.dataset.name || '';
      lsSet(LS_ACTIVE, active);
      renderAll();
    } else if (act === 'theme') {
      const s = core.settings();
      s.panel.theme = s.panel.theme === 'moon' ? 'sun' : 'moon';
      core.saveSettings();
      renderAll();
      env.onSettings?.();
    } else if (act === 'fold' || act === 'unfold') {
      folded.set(foldKey(id), act === 'fold');
      renderMessage(id);
    } else if (act === 'reparse') reparse(id);
    else if (act === 'edit') editState(id);
    else if (act === 'log') showLog(id);
  }

  let observer = null;
  function mount() {
    const root = chatEl();
    if (!root || root._cycMounted) return;
    root._cycMounted = true;
    root.addEventListener('click', onClick);
    // 酒馆翻页加载、虚拟化重建楼层时，事件不一定都会触发：盯着聊天区的子节点变化补画
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => renderSoon());
      observer.observe(root, { childList: true });
    }
    renderAll();
  }

  return { mount, renderMessage, renderAll, renderSoon, reparse, editState, showLog, popup };
}
