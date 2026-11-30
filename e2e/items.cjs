// 实机测试 5：药物与道具（受孕药、排卵药、设置里写死数值的药物、到下个周期恢复）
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

  const drug = (name, effect, strength = 'medium', time) => ({ name, effect, strength, ...(time ? { time } : {}) });
  const cardOf = i => page.evaluate(i => {
    const el = document.querySelector(`#chat .mes[mesid="${i}"]`);
    const rows = [...el.querySelectorAll('.cyc-card .row-k')].map(k => [k.textContent, k.nextElementSibling?.textContent]);
    const tiles = Object.fromEntries([...el.querySelectorAll('.cyc-card .cyc-tile')].map(t => [t.querySelector('.cyc-tile-k')?.textContent, t.querySelector('.cyc-tile-v')?.textContent]));
    const st = SillyTavern.getContext().chat[i].extra.cycle;
    return { rows, tiles, notes: st.notes, effects: st.state.subjects.User.effects, cycle: st.state.subjects.User.cycle, stage: el.querySelector('.cyc-card')?.textContent.match(/(易孕期·排卵前\d+天|排卵日|卵泡期|黄体期|月经期)[^｜|]*/)?.[0] };
  }, i);
  const turn = async (say, reply) => {
    mainReplies.push(reply);
    await send(say);
    const id = await lastId();
    await waitSettled(id);
    await page.waitForSelector(`#chat .mes[mesid="${id}"] .cyc-card`, { timeout: 15000 });
    return id;
  };

  // ---- A. 受孕药：面板多出“药物与道具”一行，体质系数旁边标出药效 ----
  stage = 'A. 受孕药';
  const a = await turn('（喝下那瓶药）', `她仰头喝下了那瓶粉色的受孕药。\n${rec({ now: '2026-09-03 21:00', events: [], subjects: [{ name: 'User', effects: [drug('受孕药', 'fertility_up', 'strong', '2026-09-03 20:50')] }] })}`);
  out.A = await cardOf(a);
  const reqA = requests.filter(r => !r.isParser).pop().body;
  const sysA = reqA.messages.map(m => (typeof m.content === 'string' ? m.content : '')).join('\n=====\n');
  out.A.promptHasFormat = /"effects":\[\{"name":"药名","effect":"fertility_up"/.test(sysA) && /5\. 药物与道具/.test(sysA);
  await page.locator(`#chat .mes[mesid="${a}"]`).screenshot({ path: path.join(process.env.SHOT_DIR || require('os').tmpdir(), 'items_A.png') });

  // ---- B. 排卵药：当天变成排卵日前 3 天；下一轮提示词的档案里写着药效 ----
  stage = 'B. 排卵药';
  const b = await turn('（又吃了一粒）', `她把排卵药也吞了下去。\n${rec({ now: '2026-09-04 09:00', events: [], subjects: [{ name: 'User', effects: [drug('排卵药', 'ovulate')] }] })}`);
  out.B = await cardOf(b);
  const reqB = requests.filter(r => !r.isParser).pop().body;
  const sysB = reqB.messages.map(m => (typeof m.content === 'string' ? m.content : '')).join('\n=====\n');
  out.B.archiveHasDrug = /◆ 药物与道具（临时效果，到期自动恢复）：受孕药（受精率 ×3，本周期内有效）/.test(sysB);
  await page.locator(`#chat .mes[mesid="${b}"]`).screenshot({ path: path.join(process.env.SHOT_DIR || require('os').tmpdir(), 'items_B.png') });

  // ---- C. 设置里写死数值：多子丹 = 多排卵 ×20、持续 2 个周期 ----
  stage = 'C. 设置里的药物';
  await page.evaluate(() => {
    const el = document.querySelector('.cyc-settings [data-role="items"]');
    el.value = '多子丹, 多胎, 20, 2\n避孕药水, 受精, 0';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  out.C = { saved: await C(() => SillyTavern.getContext().extensionSettings.cycle.items) };
  const c = await turn('（再吃一颗）', `她又服下一颗祖传多子丹。\n${rec({ now: '2026-09-04 12:00', events: [], subjects: [{ name: 'User', effects: [drug('祖传多子丹', 'fertility_up', 'weak')] }] })}`);
  Object.assign(out.C, await cardOf(c));
  const reqC = requests.filter(r => !r.isParser).pop().body;
  const sysC = reqC.messages.map(m => (typeof m.content === 'string' ? m.content : '')).join('\n=====\n');
  out.C.archiveInduced = /排卵药促排卵/.test(sysC);

  // ---- D. 过了一个多月：受孕药到期恢复，多子丹（2 个周期）还在 ----
  stage = 'D. 下个周期恢复';
  const d = await turn('（一个月后）', `一个月过去了，什么也没发生。\n${rec({ now: '2026-10-02 10:00', events: [], subjects: [] })}`);
  out.D = await cardOf(d);

  // ---- E. 刷新页面：药效、面板都还在 ----
  stage = 'E. 刷新';
  await page.waitForTimeout(2500);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.CycleExtension && document.querySelector('.cyc-settings'), null, { timeout: 90000 });
  await page.waitForTimeout(3000);
  if (!(await C(() => SillyTavern.getContext().chat.length > 2))) {
    await page.evaluate(() => SillyTavern.getContext().selectCharacterById(0));
  }
  await page.waitForFunction(() => SillyTavern.getContext().chat.length >= 9 && document.querySelector('#chat .cyc-card'), null, { timeout: 30000 });
  await page.waitForTimeout(2000);
  out.E = { itemsBox: await C(() => document.querySelector('.cyc-settings [data-role="items"]').value), last: (await cardOf(d)).rows.find(r => r[0] === '药物与道具') };

  console.log(JSON.stringify(out, null, 1));
  assert.ok(out.A.notes.includes('💊 受孕药：受精率 ×3，本周期内有效，下个周期恢复'), 'A 日志');
  assert.deepStrictEqual(out.A.rows.find(r => r[0] === '药物与道具'), ['药物与道具', '受孕药（受精率 ×3，本周期内有效）；到期后自动恢复'], 'A 面板');
  assert.strictEqual(out.A.tiles['体质系数'], '1.00 × 药效 ×3', 'A 体质系数');
  assert.ok(out.A.promptHasFormat, 'A 提示词');
  assert.ok(out.B.notes.some(n => /^💊 排卵药：今天成为排卵日前 3 天，排卵定在 09\.07 09:00/.test(n)), 'B 日志');
  assert.strictEqual(out.B.cycle.induced, '排卵药');
  assert.ok(out.B.archiveHasDrug, 'B 档案');
  assert.deepStrictEqual(out.C.saved, [{ match: '多子丹', kind: 'multiple', mult: 20, cycles: 2 }, { match: '避孕药水', kind: 'fertility', mult: 0 }], 'C 设置');
  assert.ok(out.C.notes.includes('💊 祖传多子丹：多排卵概率 ×20，持续 2 个周期'), 'C 日志');
  assert.ok(out.C.archiveInduced, 'C 档案里有促排卵');
  assert.deepStrictEqual(out.D.effects.map(e => e.name), ['祖传多子丹'], 'D 只剩多子丹');
  assert.strictEqual(out.D.tiles['体质系数'], '1.00', 'D 体质系数恢复');
  assert.strictEqual(out.E.itemsBox, '多子丹, 多胎, 20, 2\n避孕药水, 受精, 0', 'E 设置框');
  assert.ok(out.E.last, 'E 面板');
  console.log('页面错误:', errors.length ? errors : '无');
  assert.strictEqual(errors.length, 0);
  await browser.close();
})().catch(e => { console.error('失败于：' + stage + '\n', e); process.exit(1); });
