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
  async function editState(id, name = active) {
    const panels = core.panelsAt(id).filter(x => !x.inactive);
    const target = panels.find(x => x.name === name) || panels[0];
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
    refreshBar();
    try {
      await core.reparse(id);
    } finally {
      busy.delete(id);
      renderAll();
      refreshBar();
    }
  }

  // ---------------- 输入框上方的按钮栏 ----------------
  const BAR = [
    ['reparse', '↻ 重新解析', '用解析模型重新解析最新一楼（不会重新生成正文）'],
    ['track', '＋ 登记角色', '在当前聊天里多追踪一个角色'],
    ['untrack', '－ 移除角色', '在当前聊天里停止追踪某个角色'],
    ['edit', '✎ 修正状态', '修正最新一楼某个角色的状态'],
    ['log', '📜 日志', '查看最新一楼的结算日志'],
    ['prompts', '📝 提示词', '给解析模型加自定义提示词'],
  ];
  /** 弹一个下拉框让用户选一项；取消时返回 null */
  async function choose(title, options) {
    const box = doc.createElement('div');
    box.className = 'cyc-pop';
    box.innerHTML = `<b>${safe(title)}</b><select class="text_pole" style="margin-top:8px">${options.map(([v, t]) => `<option value="${safe(v)}">${safe(t)}</option>`).join('')}</select>`;
    const ok = await popup(box, 'CONFIRM', '', { okButton: '确定', cancelButton: '取消' });
    return ok === 1 || ok === true ? box.querySelector('select').value : null;
  }
  const afterTracking = () => {
    core.refreshPrompt();
    renderAll(true);
    env.onSettings?.();
  };
  async function barTrack() {
    const name = await popup('<div class="cyc-pop"><b>登记要追踪的角色</b><div style="font-size:.85em;opacity:.75">填她在剧情里的名字。只对当前聊天生效；她的参数在扩展设置的“正在编辑”里选她的名字修改。</div></div>', 'INPUT', '', { okButton: '登记', cancelButton: '取消' });
    if (typeof name !== 'string' || !name.trim()) return;
    if (!core.trackCharacter(name)) return env.toast?.('warning', `${name.trim()} 已经在追踪了`);
    const seeded = core.seedSubject(name);
    env.toast?.('success', seeded ? `已登记 ${name.trim()}，并在最新一楼为她建档` : `已登记 ${name.trim()}，下一次回复后为她建档`);
    afterTracking();
  }
  async function barUntrack() {
    const list = core.subjects();
    if (!list.length) return env.toast?.('warning', '当前聊天没有在追踪任何角色');
    const pick = await choose('在当前聊天里停止追踪谁？（已有的档案不会删除）', list.map(x => [x.name, x.isUser ? `${x.name}（当前 user）` : x.name]));
    if (pick === null) return;
    const subj = list.find(x => x.name === pick);
    if (subj?.isUser) core.setUserTracked(false);
    else core.untrackCharacter(pick);
    env.toast?.('success', subj?.isUser ? `本聊天不再追踪 ${pick}。想恢复，在扩展设置里勾上“追踪当前 user”` : `本聊天不再追踪 ${pick}`);
    afterTracking();
  }
  async function barEdit() {
    const id = latestStateId();
    if (id < 0) return env.toast?.('warning', '当前聊天还没有档案');
    const names = core.panelsAt(id).filter(x => !x.inactive).map(x => x.name);
    if (!names.length) return env.toast?.('warning', '最新一楼没有可以修正的档案');
    const name = names.length > 1 ? await choose('修正谁的状态？', names.map(n => [n, n])) : names[0];
    if (name !== null) await editState(id, name);
  }
  async function barPrompts() {
    const p = core.settings().parser;
    const box = doc.createElement('div');
    box.className = 'cyc-pop';
    box.innerHTML = `<h3>解析提示词</h3><div style="font-size:.85em;opacity:.75">只影响解析模型（↻ 重新解析时用），不影响正文。可以用 {{user}}、{{char}}。</div>
<label style="display:block;margin-top:8px">放在提示词最前面（例如身份设定）<textarea class="text_pole" data-f="head" rows="5" style="width:100%"></textarea></label>
<label style="display:block;margin-top:8px">补充抽取规则（例如本卡特有的说法、谁是谁）<textarea class="text_pole" data-f="extra" rows="7" style="width:100%"></textarea></label>`;
    const head = box.querySelector('[data-f="head"]');
    const extra = box.querySelector('[data-f="extra"]');
    head.value = p.head_prompt || '';
    extra.value = p.extra_prompt || '';
    const ok = await popup(box, 'CONFIRM', '', { wide: true, okButton: '保存', cancelButton: '取消' });
    if (!(ok === 1 || ok === true)) return;
    p.head_prompt = head.value;
    p.extra_prompt = extra.value;
    core.saveSettings();
    env.onSettings?.();
    env.toast?.('success', '解析提示词已保存');
  }
  function onBarClick(e) {
    const el = e.target.closest?.('[data-bar]');
    if (!el || el.classList.contains('busy')) return;
    const act = el.dataset.bar;
    if (act === 'reparse') {
      const id = core.lastAssistantId();
      if (id < 0) return env.toast?.('warning', '当前聊天还没有 AI 回复');
      reparse(id);
    } else if (act === 'track') barTrack();
    else if (act === 'untrack') barUntrack();
    else if (act === 'edit') barEdit();
    else if (act === 'log') {
      const id = latestStateId();
      if (id < 0) return env.toast?.('warning', '当前聊天还没有档案');
      showLog(id);
    } else if (act === 'prompts') barPrompts();
  }
  /** 把按钮栏放到输入框上方（酒馆自带的快速回复栏下面）；设置里可以关掉 */
  function refreshBar() {
    const s = core.settings();
    let bar = doc.getElementById('cyc-bar');
    if (!s.enabled || s.panel.bar === false) {
      bar?.remove();
      return;
    }
    if (!bar) {
      const form = doc.getElementById('send_form');
      if (!form) return;
      bar = doc.createElement('div');
      bar.id = 'cyc-bar';
      bar.innerHTML = BAR.map(([act, label, title]) => `<div class="cyc-bar-btn" data-bar="${act}" title="${safe(title)}">${label}</div>`).join('');
      bar.addEventListener('click', onBarClick);
      const qr = form.querySelector(':scope > #qr--bar');
      if (qr) qr.insertAdjacentElement('afterend', bar);
      else form.prepend(bar);
    }
    bar.querySelector('[data-bar="reparse"]').classList.toggle('busy', busy.size > 0);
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

  return { mount, renderMessage, renderAll, renderSoon, reparse, editState, showLog, popup, refreshBar };
}
