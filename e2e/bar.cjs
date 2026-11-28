// 实机测试 3：输入框上方的按钮栏（重新解析、登记角色、移除角色、修正状态、结算日志、解析提示词）
const path = require('path');
const { chromium } = require('./playwright.cjs');
const ST_URL = process.env.ST_URL || 'http://127.0.0.1:8000/';
const rec = obj => `<!--cycle ${JSON.stringify(obj)} -->`;

let stage = '启动';
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
  const errors = [];
  page.on('pageerror', e => { if (!/Internal S/.test(e.message)) errors.push(e.message); });
  const requests = [];
  const parserReplies = [];
  await page.route('**/api/backends/chat-completions/status', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: 'mock-model' }] }) }));
  await page.route('**/api/backends/chat-completions/generate', async r => {
    const body = JSON.parse(r.request().postData());
    const isParser = body.type === 'quiet' && body.proxy_password === 'sk-test';
    requests.push({ isParser, body });
    const content = isParser ? JSON.stringify(parserReplies.shift()) : `他射在了里面。\n${rec({ now: '2026-09-12 23:30', events: [{ target: 'User', time: '2026-09-12 23:00', partner: '阿杰', act: 'vaginal', ejaculation: 'inside' }], subjects: [] })}`;
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }) });
  });
  await page.goto(ST_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.CycleExtension && document.querySelector('.cyc-settings'), null, { timeout: 90000 });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) {
    const ok = page.locator('dialog[open] .popup-button-ok');
    if (await ok.count()) { await ok.first().click(); await page.waitForTimeout(1500); } else break;
  }
  await page.evaluate(() => {
    const c = SillyTavern.getContext();
    c.extensionSettings.cycle = {};
    CycleExtension.core.settings();
    CycleExtension.core.clearEngines();
    c.saveSettingsDebounced();
    $('#main_api').val('openai').trigger('change');
    $('#chat_completion_source').val('custom').trigger('change');
    $('#custom_api_url_text').val('http://mock.invalid/v1').trigger('input');
    $('#custom_model_id').val('mock-model').trigger('input');
    $('#oai_max_context_unlocked').prop('checked', true).trigger('input');
    $('#openai_max_context').val(100000).trigger('input');
    if ($('#stream_toggle').prop('checked')) $('#stream_toggle').prop('checked', false).trigger('change');
    $('#api_button_openai').trigger('click');
  });
  await page.waitForFunction(() => SillyTavern.getContext().onlineStatus && SillyTavern.getContext().onlineStatus !== 'no_connection', null, { timeout: 30000 });
  await page.evaluate(() => SillyTavern.getContext().selectCharacterById(0));
  await page.waitForFunction(() => SillyTavern.getContext().chat.length >= 1 && document.querySelector('#chat .mes'), null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  // 每次都新开一个聊天，不受上一次测试留下的楼层影响
  await page.evaluate(async () => { await SillyTavern.getContext().executeSlashCommandsWithOptions('/newchat'); });
  await page.waitForFunction(() => SillyTavern.getContext().chat.length === 1 && document.querySelectorAll('#chat .mes').length === 1, null, { timeout: 30000 });
  await page.waitForTimeout(1000);
  // 本聊天之前登记过的角色清掉，从干净状态开始
  await page.evaluate(() => { const c = SillyTavern.getContext(); c.chatMetadata.cycle = {}; CycleExtension.core.refreshPrompt(); });
  const C = fn => page.evaluate(fn);
  const bar = act => page.locator(`#cyc-bar [data-bar="${act}"]`);
  const dialog = () => page.locator('dialog[open]').last();
  const toasts = () => C(() => [...document.querySelectorAll('#toast-container .toast-message')].map(x => x.textContent));
  const out = {};

  stage = '按钮栏在输入框上方';
  out.bar = await C(() => { const b = document.getElementById('cyc-bar'); const input = document.getElementById('nonQRFormItems'); return { labels: [...b.querySelectorAll('.cyc-bar-btn')].map(x => x.textContent), inForm: b.parentElement.id, above: b.getBoundingClientRect().bottom <= input.getBoundingClientRect().top + 1, visible: b.getBoundingClientRect().height > 0 }; });

  stage = '先生成一楼，建好档案';
  const n0 = await C(() => SillyTavern.getContext().chat.length);
  await page.fill('#send_textarea', '（靠近他）');
  await page.click('#send_but');
  await page.waitForFunction(n => { const c = SillyTavern.getContext().chat; return c.length >= n + 2 && c[c.length - 1].extra?.cycle?.state; }, n0, { timeout: 30000 });
  const last = await C(() => SillyTavern.getContext().chat.length - 1);

  stage = '重新解析：没填解析模型时只提示';
  await bar('reparse').click();
  await page.waitForTimeout(600);
  out.reparseNoKey = { toast: (await toasts()).some(t => /没有填写解析模型的密钥/.test(t)), parserCalls: requests.filter(r => r.isParser).length };

  stage = '解析提示词：弹窗里填写并保存';
  await bar('prompts').click();
  await dialog().locator('textarea[data-f="extra"]').fill('“播种”算阴道内射精');
  await dialog().locator('.popup-button-ok').click();
  await page.waitForTimeout(500);
  out.prompts = await C(() => ({ saved: SillyTavern.getContext().extensionSettings.cycle.parser.extra_prompt, inSettings: document.querySelector('.cyc-settings [data-k="parser.extra_prompt"]').value }));

  stage = '重新解析：填好解析模型后只请求解析模型';
  await page.evaluate(() => { const el = document.querySelector('.cyc-settings [data-k="parser.key"]'); el.value = 'sk-test'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  parserReplies.push({ now: '2026-09-12 23:30', elapsed_hours: 1, events: [{ target: 'User', time: '2026-09-12 23:00', partner: '阿杰', species: '人类', act: 'vaginal', ejaculation: 'deep', count: 1, volume: 'large', volume_ml: null, semen_age_hours: null, condom: 'none', after: 'none', aware: true, repeat_daily_until: null }], subjects: [], note: '' });
  const mainBefore = requests.filter(r => !r.isParser).length;
  await bar('reparse').click();
  await page.waitForFunction(i => SillyTavern.getContext().chat[i].extra.cycle.src === 'parser', last, { timeout: 30000 });
  const pr = requests.filter(r => r.isParser).pop().body;
  out.reparse = { parserCalls: requests.filter(r => r.isParser).length, mainUnchanged: requests.filter(r => !r.isParser).length === mainBefore, extraRuleSent: /【补充规则】[\s\S]*“播种”算阴道内射精/.test(pr.messages[0].content), ejac: await page.evaluate(i => SillyTavern.getContext().chat[i].extra.cycle.state.subjects.User.acts[0].ejac, last), mes: await page.evaluate(i => SillyTavern.getContext().chat[i].mes, last) };

  stage = '登记角色';
  await bar('track').click();
  await dialog().locator('textarea, input[type="text"]').first().fill('艾琳');
  await dialog().locator('.popup-button-ok').click();
  await page.waitForTimeout(800);
  out.track = await page.evaluate(i => ({ tracked: SillyTavern.getContext().chatMetadata.cycle.tracked, seeded: !!SillyTavern.getContext().chat[i].extra.cycle.state.subjects['艾琳'], tabs: [...document.querySelectorAll(`#chat .mes[mesid="${i}"] .cyc-tab`)].map(x => x.textContent), tag: document.querySelector('.cyc-settings [data-role="tracked"]').textContent }), last);

  stage = '修正状态：先选角色，再改';
  await bar('edit').click();
  await dialog().locator('select').selectOption('艾琳');
  await dialog().locator('.popup-button-ok').click();
  await page.waitForTimeout(600);
  const ta = dialog().locator('textarea').first();
  const text = await ta.inputValue();
  await ta.fill(text.replace('生产次数 = 0', '生产次数 = 3'));
  await dialog().locator('.popup-button-ok').click();
  await page.waitForTimeout(800);
  out.edit = await page.evaluate(i => ({ births: SillyTavern.getContext().chat[i].extra.cycle.state.subjects['艾琳'].births, userBirths: SillyTavern.getContext().chat[i].extra.cycle.state.subjects.User.births, src: SillyTavern.getContext().chat[i].extra.cycle.src }), last);

  stage = '结算日志';
  await bar('log').click();
  await page.waitForTimeout(600);
  out.log = { text: (await dialog().textContent()).replace(/\s+/g, ' ').slice(0, 60), hasBoth: /User[\s\S]*艾琳/.test(await dialog().textContent()) };
  await page.locator('#chat').screenshot({ path: path.join(process.env.SHOT_DIR || require('os').tmpdir(), 'bar_log_bg.png') }).catch(() => {});
  await dialog().locator('.popup-button-ok').click();
  await page.waitForTimeout(400);

  stage = '移除角色';
  await bar('untrack').click();
  await dialog().locator('select').selectOption('艾琳');
  await dialog().locator('.popup-button-ok').click();
  await page.waitForTimeout(800);
  out.untrack = await page.evaluate(i => ({ tracked: SillyTavern.getContext().chatMetadata.cycle.tracked, subjects: CycleExtension.core.subjects().map(x => x.name), stillInArchive: !!SillyTavern.getContext().chat[i].extra.cycle.state.subjects['艾琳'] }), last);

  stage = '截图、设置里关掉按钮栏';
  await page.locator('#form_sheld').screenshot({ path: path.join(process.env.SHOT_DIR || require('os').tmpdir(), 'bar.png') });
  await page.evaluate(() => { const el = document.querySelector('.cyc-settings [data-k="panel.bar"]'); el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); });
  out.hidden = await C(() => !document.getElementById('cyc-bar'));
  await page.evaluate(() => { const el = document.querySelector('.cyc-settings [data-k="panel.bar"]'); el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); });
  out.shownAgain = await C(() => !!document.getElementById('cyc-bar'));

  console.log(JSON.stringify(out, null, 1));
  console.log('页面错误:', errors.length ? errors : '无');
  await browser.close();
})().catch(e => { console.error('停在：' + stage); console.error('失败:', e.message.split('\n').slice(0, 6).join('\n')); process.exit(1); });
