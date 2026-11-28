// 实机测试 2：在真正的 SillyTavern 里跑完整流程（主模型和解析模型的回复都是拦截后伪造的）
const path = require('path');
const assert = require('assert');
const { chromium } = require('./playwright.cjs');
const ST_URL = process.env.ST_URL || 'http://127.0.0.1:8000/';
const rec = obj => `<!--cycle ${JSON.stringify(obj)} -->`;
const ev = (partner, time, extra = {}) => ({ target: 'User', time, partner, species: '人类', act: 'vaginal', ejaculation: 'inside', count: 1, volume: 'normal', volume_ml: null, semen_age_hours: null, condom: 'none', after: 'none', aware: true, ...extra });

let stage = '启动';
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
  const errors = [];
  page.on('pageerror', e => { if (!/Internal S/.test(e.message)) errors.push(e.message); });
  page.on('console', m => { if (m.type() === 'error' && /cycle/i.test(m.text())) errors.push(m.text()); });

  // ---- 拦截后端：主模型（非流式 / 流式）和解析模型 ----
  const mainReplies = [];
  const parserReplies = [];
  const requests = [];
  await page.route('**/api/backends/chat-completions/status', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: 'mock-model' }] }) }));
  await page.route('**/api/backends/chat-completions/generate', async r => {
    const body = JSON.parse(r.request().postData());
    const isParser = body.type === 'quiet' && body.proxy_password === 'sk-test';
    requests.push({ isParser, body });
    if (isParser) {
      const out = parserReplies.shift();
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) }, finish_reason: 'stop' }] }) });
    }
    const text = mainReplies.shift() ?? '（没有预设回复）';
    if (body.stream) {
      const chunks = text.match(/[\s\S]{1,12}/g) || [];
      const sse = chunks.map(c => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
      return r.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }) });
  });

  await page.goto(ST_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.CycleExtension && document.querySelector('.cyc-settings'), null, { timeout: 90000 });
  await page.waitForTimeout(3000);
  // 首次启动的欢迎弹窗：确认人设名
  for (let i = 0; i < 3; i++) {
    const ok = page.locator('dialog[open] .popup-button-ok');
    if (await ok.count()) { await ok.first().click(); await page.waitForTimeout(1500); } else break;
  }

  // ---- 扩展设置恢复成默认（上一次测试可能留下了解析模型密钥、user 参数） ----
  await page.evaluate(() => {
    const c = SillyTavern.getContext();
    c.extensionSettings.cycle = {};
    CycleExtension.core.settings();
    CycleExtension.core.clearEngines();
    c.saveSettingsDebounced();
    document.querySelector('.cyc-settings [data-role="target"]').dispatchEvent(new Event('change', { bubbles: true }));
  });

  // ---- 连接一个假的 Chat Completion 接口 ----
  await page.evaluate(() => {
    $('#main_api').val('openai').trigger('change');
    $('#chat_completion_source').val('custom').trigger('change');
    $('#custom_api_url_text').val('http://mock.invalid/v1').trigger('input');
    $('#custom_model_id').val('mock-model').trigger('input');
    // 测试用的假模型默认上下文只有 4095 token，放不下注入内容和聊天记录：调大
    $('#oai_max_context_unlocked').prop('checked', true).trigger('input');
    $('#openai_max_context').val(100000).trigger('input');
    if ($('#stream_toggle').prop('checked')) $('#stream_toggle').prop('checked', false).trigger('change');
  });
  await page.evaluate(() => $('#api_button_openai').trigger('click'));
  await page.waitForFunction(() => SillyTavern.getContext().onlineStatus && SillyTavern.getContext().onlineStatus !== 'no_connection', null, { timeout: 30000 });

  // ---- 打开角色，开始聊天 ----
  await page.evaluate(() => SillyTavern.getContext().selectCharacterById(0));
  await page.waitForFunction(() => SillyTavern.getContext().chat.length >= 1 && document.querySelector('#chat .mes'), null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  // 每次都新开一个聊天，不受上一次测试留下的楼层影响
  await page.evaluate(async () => { await SillyTavern.getContext().executeSlashCommandsWithOptions('/newchat'); });
  await page.waitForFunction(() => SillyTavern.getContext().chat.length === 1 && document.querySelectorAll('#chat .mes').length === 1, null, { timeout: 30000 });
  await page.waitForTimeout(1000);
  const C = fn => page.evaluate(fn);
  const send = async text => {
    const n0 = await page.evaluate(() => SillyTavern.getContext().chat.length);
    await page.fill('#send_textarea', text);
    await page.click('#send_but');
    await page.waitForFunction(n => SillyTavern.getContext().chat.length >= n + 2, n0, { timeout: 30000 });
  };
  const lastId = () => C(() => SillyTavern.getContext().chat.length - 1);
  const waitSettled = async id => page.waitForFunction(i => { const m = SillyTavern.getContext().chat[i]; return m && m.extra && m.extra.cycle && !document.querySelector('#send_but').classList.contains('displayNone') ; }, id, { timeout: 30000 });
  const out = {};
  out.userKey = await C(() => CycleExtension.core.userKey());
  out.greetingHasPanel = await C(() => !!document.querySelector('#chat .cyc-host'));

  // ---- A. 非流式：正文末尾带记录 ----
  stage = 'A. 非流式：正文末尾带记录';
  mainReplies.push(`他没有拔出来，全部射在了里面。\n\n${rec({ now: '2026-09-12 23:30', events: [ev('阿杰', '2026-09-12 23:00')], subjects: [] })}`);
  await send('（靠近他）');
  await page.waitForFunction(() => SillyTavern.getContext().chat.length >= 3, null, { timeout: 30000 });
  let id = await lastId();
  await waitSettled(id);
  await page.waitForSelector(`#chat .mes[mesid="${id}"] .cyc-card`, { timeout: 15000 });
  out.A = await page.evaluate(i => {
    const m = SillyTavern.getContext().chat[i];
    const el = document.querySelector(`#chat .mes[mesid="${i}"]`);
    return { mes: m.mes, src: m.extra.cycle.src, time: m.extra.cycle.time, acts: m.extra.cycle.state.subjects.User.acts.map(a => a.p), shown: el.querySelector('.mes_text').textContent.trim(), html: el.querySelector('.mes_text').innerHTML.includes('cycle'), badge: el.querySelector('.cyc-badge')?.textContent, sperm: [...el.querySelectorAll('.sperm-name')].map(x => x.textContent), svg: !!el.querySelector('.egg-art svg'), cal: el.querySelectorAll('.cal-day').length, hostAfterText: el.querySelector('.mes_text').nextElementSibling?.className };
  }, id);
  const reqA = requests.filter(r => !r.isParser).pop().body;
  const sysA = reqA.messages.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n=====\n');
  out.A.promptHasRules = /【剧情记录（每次回复都必须输出）】/.test(sysA) && /（尚无记录：本轮回复后会自动建档）/.test(sysA) && /追踪对象：User（玩家角色）/.test(sysA);
  out.A.parserCalls = requests.filter(r => r.isParser).length;
  await page.locator(`#chat .mes[mesid="${id}"]`).screenshot({ path: path.join(process.env.SHOT_DIR || require('os').tmpdir(), 'flow_A.png') });

  // ---- B. 下一楼：提示词里带上了最新档案；这一楼的记录没有事件 ----
  stage = 'B. 下一楼：提示词里带上了最新档案；这一楼的记录没有事件';
  mainReplies.push(`第二天早上，她醒了。\n${rec({ now: '2026-09-13 08:00', events: [], subjects: [] })}`);
  await send('（睡了）');
  await page.waitForFunction(n => SillyTavern.getContext().chat.length >= n, id + 3, { timeout: 30000 });
  const idB = await lastId();
  await waitSettled(idB);
  await page.waitForSelector(`#chat .mes[mesid="${idB}"] .cyc-card`, { timeout: 15000 });
  const reqB = requests.filter(r => !r.isParser).pop().body;
  const sysB = reqB.messages.map(m => (typeof m.content === 'string' ? m.content : '')).join('\n=====\n');
  out.B = {
    archive: /◆ 档案时间：2026\.09\.12 23:30/.test(sysB) && /体内残留有效精液：阿杰/.test(sysB),
    noRecordInHistory: !/<!--cycle \{"now":"2026/.test(sysB),
    older: await page.evaluate(i => ({ chip: !!document.querySelector(`#chat .mes[mesid="${i}"] .cyc-chip`), card: !!document.querySelector(`#chat .mes[mesid="${i}"] .cyc-card`) }), id),
    time: await page.evaluate(i => SillyTavern.getContext().chat[i].extra.cycle.time, idB),
  };

  // ---- C. 切分支（重新生成一条）：新分支各存各的，切回去还是原来的档案 ----
  stage = 'C. 切分支（重新生成一条）：新分支各存各的，切回去还是原来的档案';
  mainReplies.push(`（另一个版本）她没有醒。\n${rec({ now: '2026-09-13 06:00', events: [ev('阿明', '2026-09-13 05:00', { aware: false })], subjects: [] })}`);
  await page.locator(`#chat .mes[mesid="${idB}"] .swipe_right`).click();
  await page.waitForFunction(i => { const m = SillyTavern.getContext().chat[i]; return m.swipe_id === 1 && m.extra?.cycle?.swipe === 1 && m.extra.cycle.state; }, idB, { timeout: 30000 });
  await page.waitForTimeout(800);
  const reqC = requests.filter(r => !r.isParser).pop().body;
  const sysC = reqC.messages.map(m => (typeof m.content === 'string' ? m.content : '')).join('\n');
  out.C = await page.evaluate(i => { const m = SillyTavern.getContext().chat[i]; const el = document.querySelector(`#chat .mes[mesid="${i}"]`); return { swipe: m.swipe_id, acts: m.extra.cycle.state.subjects.User.acts.map(a => `${a.p}${a.unaware ? '(不知情)' : ''}`), know: [...el.querySelectorAll('.sperm-head .sperm-know')].map(x => x.textContent), infoSynced: m.swipe_info.map(x => x.extra?.cycle?.swipe) }; }, idB);
  out.C.archiveBeforeThisFloor = /◆ 档案时间：2026\.09\.12 23:30/.test(sysC);
  await page.locator(`#chat .mes[mesid="${idB}"] .swipe_left`).click();
  await page.waitForFunction(i => SillyTavern.getContext().chat[i].swipe_id === 0, idB, { timeout: 15000 });
  await page.waitForTimeout(800);
  out.C.back = await page.evaluate(i => { const m = SillyTavern.getContext().chat[i]; return { swipe: m.swipe_id, recSwipe: m.extra?.cycle?.swipe, acts: m.extra?.cycle?.state?.subjects.User.acts.map(a => a.p), card: !!document.querySelector(`#chat .mes[mesid="${i}"] .cyc-card`) }; }, idB);

  // ---- D. 流式：记录在流式输出的末尾 ----
  stage = 'D. 流式：记录在流式输出的末尾';
  await page.evaluate(() => $('#stream_toggle').prop('checked', true).trigger('change'));
  mainReplies.push(`（流式）中午，他们又做了一次，他射在了深处。\n${rec({ now: '2026-09-13 12:30', events: [ev('阿杰', '2026-09-13 12:00', { ejaculation: 'deep', volume_ml: 40 })], subjects: [] })}`);
  await send('（中午）');
  await page.waitForFunction(n => SillyTavern.getContext().chat.length >= n, idB + 3, { timeout: 30000 });
  const idD = await lastId();
  await waitSettled(idD);
  await page.waitForSelector(`#chat .mes[mesid="${idD}"] .cyc-card`, { timeout: 15000 });
  await page.waitForTimeout(1200);
  out.D = await page.evaluate(i => { const m = SillyTavern.getContext().chat[i]; const el = document.querySelector(`#chat .mes[mesid="${i}"]`); return { streamed: true, mes: m.mes, swipes0: m.swipes?.[m.swipe_id], shown: el.querySelector('.mes_text').textContent.trim(), cap: el.querySelector('.egg-cap')?.textContent, drip: !!el.querySelector('.drip.on'), acts: m.extra.cycle.state.subjects.User.acts.map(a => a.p) }; }, idD);
  await page.locator(`#chat .mes[mesid="${idD}"]`).screenshot({ path: path.join(process.env.SHOT_DIR || require('os').tmpdir(), 'flow_D.png') });
  await page.evaluate(() => $('#stream_toggle').prop('checked', false).trigger('change'));

  // ---- E. 正文没有给记录，也没填解析模型：标为未结算，不请求 ----
  stage = 'E. 正文没有给记录，也没填解析模型：标为未结算，不请求';
  mainReplies.push('他只是抱着她，什么也没说。');
  await send('（傍晚）');
  await page.waitForFunction(n => SillyTavern.getContext().chat.length >= n, idD + 3, { timeout: 30000 });
  const idE = await lastId();
  await waitSettled(idE);
  await page.waitForSelector(`#chat .mes[mesid="${idE}"] .cyc-chip.warn`, { timeout: 15000 });
  out.E = await page.evaluate(i => ({ err: SillyTavern.getContext().chat[i].extra.cycle.err, state: SillyTavern.getContext().chat[i].extra.cycle.state, text: document.querySelector(`#chat .mes[mesid="${i}"] .cyc-chip.warn`).textContent.slice(0, 60), btn: !!document.querySelector(`#chat .mes[mesid="${i}"] [data-act="reparse"]`) }), idE);
  out.E.parserCalls = requests.filter(r => r.isParser).length;

  // ---- F. 填上解析模型，点“用解析模型解析”：只请求解析模型，不重新生成正文 ----
  stage = 'F. 填上解析模型，点“用解析模型解析”：只请求解析模型，不重新生成正文';
  await page.evaluate(() => { const set = (k, v) => { const el = document.querySelector(`.cyc-settings [data-k="${k}"]`); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }; set('parser.key', 'sk-test'); });
  await page.waitForSelector(`#chat .mes[mesid="${idE}"] [data-act="reparse"]`, { timeout: 10000 });
  parserReplies.push({ now: '2026-09-13 19:00', elapsed_hours: 6, events: [], subjects: [{ name: 'User', emergency_contraception: null, contraception_change: null, awareness: { suspects: false, confirmed: false, father_known: false }, pregnancy_end: null, wash: { time: '2026-09-13 18:30' }, breastfeeding: null, zones: [] }], note: '清洗' });
  const mainBefore = requests.filter(r => !r.isParser).length;
  const textsBefore = await C(() => SillyTavern.getContext().chat.map(m => m.mes));
  await page.locator(`#chat .mes[mesid="${idE}"] [data-act="reparse"]`).click();
  await page.waitForFunction(i => SillyTavern.getContext().chat[i].extra.cycle.state && SillyTavern.getContext().chat[i].extra.cycle.src === 'parser', idE, { timeout: 30000 });
  await page.waitForSelector(`#chat .mes[mesid="${idE}"] .cyc-card`, { timeout: 15000 });
  const pr = requests.filter(r => r.isParser).pop().body;
  out.F = {
    parserCalls: requests.filter(r => r.isParser).length,
    mainCallsUnchanged: requests.filter(r => !r.isParser).length === mainBefore,
    textsUnchanged: JSON.stringify(await C(() => SillyTavern.getContext().chat.map(m => m.mes))) === JSON.stringify(textsBefore),
    source: pr.chat_completion_source, proxy: pr.reverse_proxy, model: pr.model, thinking: pr.include_reasoning, stream: pr.stream,
    segment: /【新增剧情】[\s\S]*他只是抱着她，什么也没说。/.test(pr.messages[1].content) && !/射在了深处/.test(pr.messages[1].content),
    srcLabel: await page.evaluate(i => document.querySelector(`#chat .mes[mesid="${i}"] .cyc-src`)?.textContent, idE),
    washed: await page.evaluate(i => SillyTavern.getContext().chat[i].extra.cycle.state.subjects.User.log.some(l => l.text.startsWith('🚿')), idE),
  };

  // ---- G. 设置页：改当前 user 的参数、切换配色 ----
  stage = 'G. 设置页：改当前 user 的参数、切换配色';
  await page.evaluate(() => { const el = document.querySelector('.cyc-settings [data-p="age"]'); el.value = '19'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  out.G = await C(() => ({ profile: SillyTavern.getContext().extensionSettings.cycle.profiles['p:user-default.png'], who: document.querySelector('.cyc-settings [data-role="who-state"]').textContent, age: CycleExtension.core.subjects()[0].params.age }));
  await page.locator(`#chat .mes[mesid="${idE}"] [data-act="theme"]`).click();
  await page.waitForTimeout(300);
  out.G.theme = await page.evaluate(i => document.querySelector(`#chat .mes[mesid="${i}"] .cyc-card`).dataset.theme, idE);
  await page.locator(`#chat .mes[mesid="${idE}"]`).screenshot({ path: path.join(process.env.SHOT_DIR || require('os').tmpdir(), 'flow_F_moon.png') });
  await page.locator(`#chat .mes[mesid="${idE}"] [data-act="theme"]`).click();

  // ---- I. 检查：正文记录里写了 exam，档案记下当时查到的精确数据 ----
  stage = 'I. 检查与探测';
  mainReplies.push(`医生打开扫描仪，把结果念给她听。\n${rec({ now: '2026-09-13 21:00', events: [], subjects: [{ name: 'User', exam: { time: '2026-09-13 20:30' } }] })}`);
  await send('（去做检查）');
  const idI = await lastId();
  await waitSettled(idI);
  await page.waitForSelector(`#chat .mes[mesid="${idI}"] .cyc-card`, { timeout: 15000 });
  const reqI = requests.filter(r => !r.isParser).pop().body;
  const sysI = reqI.messages.map(m => (typeof m.content === 'string' ? m.content : '')).join('\n');
  out.I = await page.evaluate(i => { const st = SillyTavern.getContext().chat[i].extra.cycle.state.subjects.User; return { examAt: st.exam?.t, examText: (st.exam?.text || '').slice(0, 40), logged: st.log.some(l => l.text.startsWith('🔬 检查')), after: /◆ 上次检查（2026\.09\.13 20:30）：User和当时在场的人已经得知——周期第/.test(SillyTavern.getContext().extensionPrompts.cycle_status.value) }; }, idI);
  out.I.ruleInPrompt = /【检查与探测】/.test(sysI) && /◆ 精确数据（平时任何角色都不知道/.test(sysI) && /"exam":\{"time":"YYYY-MM-DD HH:mm"\}/.test(sysI);

  // ---- H. 刷新页面：档案跟着聊天文件，重新打开后面板还在 ----
  stage = 'H. 刷新页面：档案跟着聊天文件，重新打开后面板还在';
  await page.waitForTimeout(2500);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.CycleExtension && document.querySelector('.cyc-settings'), null, { timeout: 90000 });
  await page.waitForTimeout(3000);
  // 首次启动的欢迎弹窗：确认人设名
  for (let i = 0; i < 3; i++) {
    const ok = page.locator('dialog[open] .popup-button-ok');
    if (await ok.count()) { await ok.first().click(); await page.waitForTimeout(1500); } else break;
  }
  if (!(await C(() => SillyTavern.getContext().chat.length > 2))) {
    await page.evaluate(() => SillyTavern.getContext().selectCharacterById(0));
  }
  await page.waitForFunction(() => SillyTavern.getContext().chat.length > 2 && document.querySelector('#chat .mes'), null, { timeout: 30000 });
  await page.waitForTimeout(2500);
  out.H = await C(() => { const c = SillyTavern.getContext().chat; const last = c.length - 1; return { len: c.length, state: !!c[last].extra?.cycle?.state, card: !!document.querySelector(`#chat .mes[mesid="${last}"] .cyc-card`), chips: document.querySelectorAll('#chat .cyc-chip').length, age: SillyTavern.getContext().extensionSettings.cycle.profiles['p:user-default.png']?.age, prompt: /档案时间：2026\.09\.13 21:00/.test(SillyTavern.getContext().extensionPrompts.cycle_status?.value || '') }; });
  await page.screenshot({ path: path.join(process.env.SHOT_DIR || require('os').tmpdir(), 'flow_H.png') });

  console.log(JSON.stringify(out, null, 1));
  console.log('页面错误:', errors.length ? errors : '无');
  await browser.close();
})().catch(e => { console.error('停在：' + stage); console.error('失败:', e.message.split('\n').slice(0, 6).join('\n')); process.exit(1); });
