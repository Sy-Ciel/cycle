/**
 * 生理与孕育（Cycle）· SillyTavern 扩展入口
 *
 * 工作方式：
 *   1. 追踪当前 user 以及本聊天登记的其他角色；每个 user（人设）各有一份生理参数，换 user 自动换参数。
 *   2. 每次生成前，把只读档案和写作须知注入提示词；正文 AI 在回复末尾附带一行记录（HTML 注释，不显示）。
 *   3. 回复到达后读出这行记录并从正文里去掉，所有概率、掷骰、周期推进由 src/engine.js 完成，
 *      结果存进这一楼的 extra（跟着聊天文件走，每个分支各存各的），面板画在楼层下面。
 *   4. 记录缺失或想重算时，用单独的解析模型（如 DeepSeek）重读正文——不会重新生成正文。
 */
import { createCore } from './src/core.js';
import { createUi } from './src/ui.js';
import { createSettingsUi } from './src/settings-ui.js';

const ctx = () => globalThis.SillyTavern.getContext();

// 当前人设（user）的头像文件名：换 user 时酒馆会通知；启动时从酒馆的人设模块读一次
let personaId = null;
let personaModule = null;
import(new URL('../../../personas.js', import.meta.url).href)
  .then(m => {
    personaModule = m;
  })
  .catch(() => {
    /* 读不到（路径不同的分支版本）时按名字区分 user */
  });
function currentPersonaId() {
  const live = personaModule?.user_avatar;
  if (typeof live === 'string' && live) return live;
  if (personaId) return personaId;
  // 退一步：人设列表里只有一个同名的，就用它
  const { powerUserSettings, name1 } = ctx();
  const hits = Object.entries(powerUserSettings?.personas || {}).filter(([, n]) => n === name1);
  return hits.length === 1 ? hits[0][0] : null;
}

const toast = (type, msg) => {
  const t = globalThis.toastr;
  if (t && typeof t[type] === 'function') t[type](msg, '生理与孕育', { timeOut: type === 'error' ? 12000 : 5000, preventDuplicates: true });
  else console.log(`[cycle] ${type}: ${msg}`);
};

let ui = null;
let settingsUi = null;
const core = createCore({
  ctx,
  fetch: (url, opts) => fetch(url, opts),
  toast,
  personaId: currentPersonaId,
  onMessageText: id => {
    const c = ctx();
    try {
      c.updateMessageBlock?.(id, c.chat[id]);
    } catch (e) {
      console.warn('[cycle] 刷新楼层文字失败', e);
    }
  },
  onChange: () => ui?.renderAll(),
});
ui = createUi(core, { ctx, toast, onSettings: () => settingsUi?.refresh() });
settingsUi = createSettingsUi(core, {
  toast,
  onChange: () => {
    ui.refreshBar();
    ui.renderAll(true);
  },
  reparse: () => {
    const id = core.lastAssistantId();
    if (id < 0) return toast('warning', '当前聊天还没有 AI 回复');
    ui.reparse(id);
  },
  popup: (...a) => ui.popup(...a),
});

const SKIP_TYPES = new Set(['first_message', 'command', 'impersonate']);
// 重新生成 / 继续最后一楼时，给正文看的档案要取这一楼之前的
const REDO_TYPES = new Set(['swipe', 'continue', 'regenerate', 'appendFinal']);
const wait = ms => new Promise(r => setTimeout(r, ms));

function start() {
  const { eventSource, eventTypes } = ctx();
  const E = eventTypes;
  const on = (name, fn) => name && eventSource.on(name, fn);
  const refreshAll = () => {
    core.refreshPrompt();
    settingsUi.mount();
    settingsUi.refresh();
    ui.mount();
    ui.refreshBar();
    ui.renderAll(true);
  };

  on(E.MESSAGE_RECEIVED, (id, type) => {
    if (SKIP_TYPES.has(type)) return;
    // 记录立刻从正文里去掉（赶在这一楼画出来之前）；结算排队进行，不拖住酒馆显示回复
    core.prepare(Number(id));
    core.settleQueued(Number(id));
  });
  on(E.GENERATION_AFTER_COMMANDS, async (type, opts, dryRun) => {
    // 后台的静默生成（其他扩展的总结等）不需要档案和输出格式
    if (type === 'quiet' || opts?.quiet_prompt) {
      ctx().setExtensionPrompt?.('cycle_status', '', 1, 0);
      return;
    }
    // 上一楼还在请求解析模型时，先等它结算完（最多两分钟），这样正文读到的是最新的档案
    if (!dryRun && core.isBusy()) await Promise.race([core.idle(), wait(120000)]);
    core.refreshPrompt({ excludeLast: REDO_TYPES.has(type) });
  });
  on(E.CHAT_CHANGED, refreshAll);
  on(E.PERSONA_CHANGED, avatar => {
    if (typeof avatar === 'string') personaId = avatar;
    core.clearEngines();
    refreshAll();
  });
  for (const name of [E.MESSAGE_SWIPED, E.MESSAGE_DELETED, E.MESSAGE_SWIPE_DELETED]) {
    on(name, () => {
      core.refreshPrompt();
      ui.renderSoon();
    });
  }
  for (const name of [E.CHARACTER_MESSAGE_RENDERED, E.USER_MESSAGE_RENDERED, E.MESSAGE_EDITED, E.MESSAGE_UPDATED, E.MORE_MESSAGES_LOADED]) on(name, () => ui.renderSoon());
  refreshAll();
}

// 酒馆的界面和设置就绪后再启动；已经就绪（热加载扩展）时直接启动
(function boot() {
  const { eventSource, eventTypes } = ctx();
  let started = false;
  const go = () => {
    if (started) return;
    started = true;
    try {
      start();
    } catch (e) {
      console.error('[cycle] 启动失败', e);
    }
  };
  eventSource.on(eventTypes.APP_READY, go);
  if (document.getElementById('extensions_settings2') && Array.isArray(ctx().chat) && document.readyState === 'complete') setTimeout(go, 1500);
})();

// 给调试和其他脚本用
globalThis.CycleExtension = { core, ui };
