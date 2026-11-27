// 实机测试 3：在酒馆里切换 user（人设），参数跟着换
const { chromium } = require('./playwright.cjs');
const ST_URL = process.env.ST_URL || 'http://127.0.0.1:8000/';
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
  const errors = [];
  page.on('pageerror', e => { if (!/Internal S/.test(e.message)) errors.push(e.message); });
  await page.goto(ST_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.CycleExtension && document.querySelector('.cyc-settings'), null, { timeout: 90000 });
  await page.waitForTimeout(3000);
  const snap = () => page.evaluate(() => ({ key: CycleExtension.core.userKey(), name: CycleExtension.core.userName(), who: document.querySelector('.cyc-settings [data-role="who"]').textContent, state: document.querySelector('.cyc-settings [data-role="who-state"]').textContent.slice(0, 12), age: document.querySelector('.cyc-settings [data-p="age"]').value, cyc: document.querySelector('.cyc-settings [data-p="cycle_length"]').value, engineAge: CycleExtension.core.subjects()[0].params.age }));
  const out = { before: await snap() };
  // 新建第二个人设并切过去
  await page.evaluate(async () => {
    const p = await import('/scripts/personas.js');
    await p.initPersona('mei.png', '阿梅', '', '');
    await p.setUserAvatar('mei.png');
  });
  await page.waitForTimeout(1500);
  out.switched = await snap();
  // 给阿梅改参数
  await page.evaluate(() => { for (const [k, v] of [['age', '41'], ['cycle_length', '31']]) { const el = document.querySelector(`.cyc-settings [data-p="${k}"]`); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); } });
  out.edited = await snap();
  // 切回原来的 user
  await page.evaluate(async () => { const p = await import('/scripts/personas.js'); await p.setUserAvatar('user-default.png'); });
  await page.waitForTimeout(1500);
  out.back = await snap();
  await page.evaluate(async () => { const p = await import('/scripts/personas.js'); await p.setUserAvatar('mei.png'); });
  await page.waitForTimeout(1500);
  out.again = await snap();
  out.profiles = await page.evaluate(() => SillyTavern.getContext().extensionSettings.cycle.profiles);
  await page.evaluate(async () => { const p = await import('/scripts/personas.js'); await p.setUserAvatar('user-default.png'); });
  console.log(JSON.stringify(out, null, 1));
  console.log('页面错误:', errors.length ? errors : '无');
  await browser.close();
})().catch(e => { console.error('失败:', e.message.split('\n').slice(0, 5).join('\n')); process.exit(1); });
