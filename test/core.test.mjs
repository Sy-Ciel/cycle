// 扩展核心逻辑测试：用一个假的酒馆上下文跑完整流程。node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCore, MODULE, PROMPT_KEY, DEFAULT_PROFILE, fillDefaults, DEFAULT_SETTINGS } from '../src/core.js';
import { extractInline, extractStoryTime, stripRecords, cleanForParser, buildRules, DEFAULT_RULES } from '../src/prompts.js';
import { parsePanel, renderCard, renderChip, renderFailed, renderLog } from '../src/panel.js';

function seeded(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 假的酒馆：聊天数组、设置、聊天元数据、提示词注入、后端请求 */
function makeEnv({ replies = [], settings = {} } = {}) {
  const S = { chat: [], extensionSettings: { [MODULE]: structuredClone(settings) }, chatMetadata: {}, name1: '小雪', name2: '阿杰', persona: 'xue.png', chatId: 'chat-1', prompts: {}, fetches: [], toasts: [], saves: 0, textUpdates: [], changes: [] };
  const ctx = {
    get chat() { return S.chat; },
    get extensionSettings() { return S.extensionSettings; },
    get chatMetadata() { return S.chatMetadata; },
    get name1() { return S.name1; },
    get name2() { return S.name2; },
    saveSettingsDebounced() {},
    saveMetadataDebounced() {},
    saveChat() { S.saves++; },
    setExtensionPrompt(key, value, position, depth, scan, role) { S.prompts[key] = { value, position, depth, scan, role }; },
    getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
    getCurrentChatId: () => S.chatId,
  };
  const core = createCore({
    ctx: () => ctx,
    rng: seeded(7),
    personaId: () => S.persona,
    toast: (type, msg) => S.toasts.push([type, msg]),
    onMessageText: id => S.textUpdates.push(id),
    onChange: id => S.changes.push(id),
    fetch: async (url, opts) => {
      const body = JSON.parse(opts.body);
      S.fetches.push({ url, body });
      const r = replies.shift();
      if (!r) return { ok: false, status: 500, text: async () => JSON.stringify({ error: { message: '没有预设回复' } }) };
      if (r.error) return { ok: false, status: r.status || 400, text: async () => JSON.stringify({ error: { message: r.error } }) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: typeof r === 'string' ? r : JSON.stringify(r) }, finish_reason: 'stop' }] }) };
    },
  });
  const say = (mes, extra = {}) => S.chat.push({ name: S.name2, is_user: false, mes, extra: {}, ...extra }) - 1;
  const user = mes => S.chat.push({ name: S.name1, is_user: true, mes, extra: {} }) - 1;
  return { S, ctx, core, say, user };
}
const ev = (target, partner, time, extra = {}) => ({ target, time, partner, species: '人类', act: 'vaginal', ejaculation: 'inside', count: 1, volume: 'normal', volume_ml: null, semen_age_hours: null, condom: 'none', after: 'none', aware: true, ...extra });
const inline = obj => `<!--cycle ${JSON.stringify(obj)} -->`;
const PARSER_OK = { parser: { key: 'sk-test', apiurl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', source: 'deepseek' } };

test('正文内联：读回复末尾的记录结算，从正文里去掉，不请求任何接口', async () => {
  const { S, core, say, user } = makeEnv();
  say('开场白：2026年9月12日晚。');
  user('（靠近他）');
  const id = say(`他没有拔出来，全部射在了里面。\n${inline({ now: '2026-09-12 23:30', events: [ev('小雪', '阿杰', '2026-09-12 23:00')], subjects: [] })}`);
  const r = await core.settle(id);
  assert.equal(r.ok, true);
  assert.equal(r.src, 'inline');
  assert.equal(S.fetches.length, 0, '没有请求解析模型');
  assert.equal(S.chat[id].mes, '他没有拔出来，全部射在了里面。', '记录已从正文里去掉');
  assert.deepEqual(S.textUpdates, [id], '通知界面刷新这一楼的文字');
  const rec = S.chat[id].extra[MODULE];
  assert.equal(rec.v, 1);
  assert.equal(rec.src, 'inline');
  assert.equal(rec.time, '2026-09-12 23:30');
  assert.deepEqual(rec.state.subjects['小雪'].acts.map(a => a.p), ['阿杰']);
  assert.match(rec.raw, /"partner":"阿杰"/, '原始记录留在档案里备查');
  // 只读档案已注入，内容是结算后的最新状态 + 回复末尾要输出的格式
  const p = S.prompts[PROMPT_KEY];
  assert.equal(p.position, 1);
  assert.equal(p.depth, 1);
  assert.match(p.value, /追踪对象：小雪（玩家角色）/);
  assert.match(p.value, /◆ 档案时间：2026\.09\.12 23:30/);
  assert.match(p.value, /体内残留有效精液：阿杰/);
  assert.match(p.value, /◆ 近期性行为：.*阿杰 阴道内射精/);
  assert.match(p.value, /<!--cycle \{"now":"YYYY-MM-DD HH:mm","events":\[\],"subjects":\[\]\} -->/);
  assert.match(p.value, /【角色知道什么（重要）】/);
  assert.equal(core.findStateBefore(S.chat.length).idx, id);
});

test('回复刚到时先把记录从正文里去掉（赶在显示之前），结算随后排队进行', async () => {
  const { S, core, say } = makeEnv();
  const id = say(`正文。\n${inline({ now: '2026-09-12 23:30', events: [ev('小雪', '阿杰', '2026-09-12 23:00')], subjects: [] })}`);
  core.prepare(id);
  assert.equal(S.chat[id].mes, '正文。', '同步去掉，不用等结算');
  assert.equal(S.chat[id].extra[MODULE], undefined);
  const p = core.settleQueued(id);
  assert.equal(core.isBusy(), true);
  const r = await p;
  assert.equal(r.ok, true);
  assert.equal(r.src, 'inline', '用的是刚才取出的那份记录');
  assert.deepEqual(S.chat[id].extra[MODULE].state.subjects['小雪'].acts.map(a => a.p), ['阿杰']);
  await core.idle();
  assert.equal(core.isBusy(), false);
});

test('正文内联：下一楼接着上一楼的档案往下算；没写的键按默认处理', async () => {
  const { S, core, say, user } = makeEnv();
  const a = say(`第一段。${inline({ now: '2026-09-12 23:30', events: [ev('小雪', '阿杰', '2026-09-12 23:00')], subjects: [] })}`);
  await core.settle(a);
  user('第二天');
  const b = say(`她去洗了个澡，把里面冲洗干净。\n${inline({ now: '2026-09-13 08:00', events: [], subjects: [{ name: '小雪', wash: { time: '2026-09-13 07:30' } }] })}`);
  await core.settle(b);
  const st = S.chat[b].extra[MODULE].state.subjects['小雪'];
  assert.ok(st.deposits[0].keep > 0.04 && st.deposits[0].keep < 0.06, '清洗后留下约 5%');
  assert.ok(st.log.some(l => l.text.startsWith('🚿 清洗')));
  assert.ok(st.now > S.chat[a].extra[MODULE].state.subjects['小雪'].now);
});

test('正文没给出记录：不请求、不重试，这一楼标为未结算；填了解析模型并开启补救时自动请求一次', async () => {
  // 没填解析模型
  let E = makeEnv();
  let id = E.say('他抱住了她。');
  let r = await E.core.settle(id);
  assert.equal(r.ok, false);
  assert.equal(E.S.fetches.length, 0);
  assert.equal(E.S.chat[id].extra[MODULE].state, null);
  assert.match(E.S.chat[id].extra[MODULE].err, /正文末尾没有给出记录/);
  assert.ok(E.S.toasts.some(([t]) => t === 'warning'));
  assert.equal(E.core.findStateBefore(1).idx, -1, '没有档案');
  // 填了解析模型，但关掉了补救
  E = makeEnv({ settings: { ...PARSER_OK, fallback: false } });
  id = E.say('他抱住了她。');
  await E.core.settle(id);
  assert.equal(E.S.fetches.length, 0);
  // 填了解析模型，开启补救：只请求一次
  E = makeEnv({ settings: PARSER_OK, replies: [{ now: '2026-09-12 23:30', elapsed_hours: 1, events: [ev('小雪', '阿杰', '2026-09-12 23:00')], subjects: [], note: '' }] });
  E.user('（靠近他）');
  id = E.say('他射在了里面。<!-- bio_time: 2026-09-12 23:30 -->');
  r = await E.core.settle(id);
  assert.equal(r.ok, true);
  assert.equal(r.src, 'parser');
  assert.equal(E.S.fetches.length, 1);
  const req = E.S.fetches[0];
  assert.equal(req.url, '/api/backends/chat-completions/generate');
  assert.equal(req.body.chat_completion_source, 'deepseek');
  assert.equal(req.body.reverse_proxy, 'https://api.deepseek.com/v1');
  assert.equal(req.body.proxy_password, 'sk-test');
  assert.equal(req.body.model, 'deepseek-flash');
  assert.equal(req.body.include_reasoning, false, '关闭思考');
  assert.equal(req.body.stream, false);
  assert.match(req.body.messages[0].content, /剧情事件抽取器/);
  assert.match(req.body.messages[1].content, /【小雪】\n（靠近他）\n\n【阿杰】\n他射在了里面。/);
  assert.match(req.body.messages[1].content, /本段结束时间（正文已给出，now 必须照抄，事件时间据此倒推）：2026-09-12 23:30/);
  assert.equal(E.S.chat[id].mes, '他射在了里面。', 'bio_time 也从正文里去掉');
  assert.equal(E.S.chat[id].extra[MODULE].src, 'parser');
});

test('记录格式不对：说明原因；解析模型也失败时不重试，这一楼标为未结算', async () => {
  const E = makeEnv({ settings: PARSER_OK, replies: [{ error: 'Insufficient Balance', status: 402 }] });
  const id = E.say('正文。<!--cycle {"now": 2026-09, events} -->');
  const r = await E.core.settle(id);
  assert.equal(r.ok, false);
  assert.equal(E.S.fetches.length, 1, '只请求一次');
  assert.match(E.S.chat[id].extra[MODULE].err, /正文末尾的记录不是有效的 JSON.*接口报错（HTTP 402）：Insufficient Balance/);
  assert.equal(E.S.chat[id].mes, '正文。');
  assert.ok(E.S.toasts.some(([t, m]) => t === 'error' && /未重试/.test(m)));
});

test('重新解析：用解析模型重读正文重新结算，不动正文；会把之前没结算的楼层一并读进去', async () => {
  const E = makeEnv({ settings: { ...PARSER_OK, fallback: false }, replies: [{ now: '2026-09-13 09:00', elapsed_hours: 10, events: [ev('小雪', '阿明', '2026-09-12 23:00'), ev('小雪', '阿杰', '2026-09-13 08:00')], subjects: [], note: '' }] });
  E.user('晚上');
  const a = E.say('阿明射在了里面。'); // 没有记录 → 未结算
  await E.core.settle(a);
  E.user('早上');
  const b = E.say(`阿杰也射在了里面。${inline({ now: '2026-09-13 09:00', events: [ev('小雪', '阿杰', '2026-09-13 08:00')], subjects: [] })}`);
  await E.core.settle(b);
  assert.deepEqual(E.S.chat[b].extra[MODULE].state.subjects['小雪'].acts.map(x => x.p), ['阿杰'], '内联只记了这一楼');
  const before = E.S.chat.map(m => m.mes);
  const r = await E.core.reparse(b);
  assert.equal(r.ok, true);
  assert.equal(r.src, 'parser');
  assert.equal(E.S.fetches.length, 1);
  assert.match(E.S.fetches[0].body.messages[1].content, /阿明射在了里面。[\s\S]*阿杰也射在了里面。/, '从上次有档案的楼层之后读起');
  assert.doesNotMatch(E.S.fetches[0].body.messages[1].content, /cycle|bio_time/);
  assert.deepEqual(E.S.chat.map(m => m.mes), before, '正文没有任何变化');
  assert.deepEqual(E.S.chat[b].extra[MODULE].state.subjects['小雪'].acts.map(x => x.p), ['阿明', '阿杰']);
  assert.equal(E.S.chat[b].extra[MODULE].src, 'parser');
  // 没填解析模型时重新解析：报错说明，不改已有档案
  const F = makeEnv();
  const c = F.say(`x${inline({ now: '2026-09-13 09:00', events: [], subjects: [] })}`);
  await F.core.settle(c);
  const r2 = await F.core.reparse(c);
  assert.equal(r2.ok, false);
  assert.equal(F.S.fetches.length, 0);
});

test('重复的消息事件不会把已结算的楼层冲掉；解析模型模式下文字没变也不重复请求', async () => {
  const E = makeEnv();
  const id = E.say(`x${inline({ now: '2026-09-12 23:30', events: [ev('小雪', '阿杰', '2026-09-12 23:00')], subjects: [] })}`);
  await E.core.settle(id);
  const at = E.S.chat[id].extra[MODULE].at;
  const r = await E.core.settle(id);
  assert.equal(r.kept, true);
  assert.equal(E.S.chat[id].extra[MODULE].at, at);
  assert.ok(E.S.chat[id].extra[MODULE].state);
  const P = makeEnv({ settings: { ...PARSER_OK, mode: 'parser' }, replies: [{ now: '2026-09-12 23:30', elapsed_hours: 0, events: [], subjects: [], note: '' }] });
  const p = P.say('正文。<!-- bio_time: 2026-09-12 23:30 -->');
  await P.core.settle(p);
  await P.core.settle(p);
  assert.equal(P.S.fetches.length, 1);
  assert.match(P.S.prompts[PROMPT_KEY].value, /<!-- bio_time: YYYY-MM-DD HH:mm -->/, '解析模型模式下正文只需给出时间');
  assert.doesNotMatch(P.S.prompts[PROMPT_KEY].value, /<!--cycle/);
});

test('分支各存各的：档案同步进当前分支，切到别的分支时不会读到旧档案', async () => {
  const E = makeEnv();
  const id = E.say(`甲${inline({ now: '2026-09-12 23:30', events: [ev('小雪', '阿杰', '2026-09-12 23:00')], subjects: [] })}`, { swipe_id: 0, swipes: [`甲${inline({ now: '2026-09-12 23:30', events: [], subjects: [] })}`], swipe_info: [{ extra: {} }] });
  await E.core.settle(id);
  const m = E.S.chat[id];
  assert.equal(m.swipes[0], '甲', '分支里的文字也去掉了记录');
  assert.equal(m.swipe_info[0].extra[MODULE].swipe, 0);
  assert.ok(E.core.record(id));
  // 酒馆生成新分支：swipe_id 变了，extra 里可能还留着上一个分支的档案
  m.swipes.push('乙');
  m.swipe_info.push({ extra: {} });
  m.swipe_id = 1;
  m.mes = '乙';
  assert.equal(E.core.record(id), null, '上一个分支的档案不算数');
  assert.equal(E.core.findStateBefore(E.S.chat.length).idx, -1);
});

test('每个 user 各有一份参数：换 user 就换参数；没有专属参数的用默认参数', async () => {
  const E = makeEnv({ settings: { defaults: { age: 30 } } });
  assert.equal(E.core.userKey(), 'p:xue.png');
  assert.equal(E.core.subjects()[0].params.age, 30, '默认参数');
  assert.equal(E.core.hasProfile(E.core.userKey()), false);
  E.core.saveProfile(E.core.userKey(), '小雪', { age: 19, cycle_length: 30, cycle_variation: false });
  assert.deepEqual([E.core.subjects()[0].params.age, E.core.subjects()[0].params.cycle_length, E.core.subjects()[0].params.cycle_variation], [19, 30, false]);
  assert.equal(E.core.subjects()[0].params.period_days, DEFAULT_PROFILE.period_days, '没填的项用默认值');
  // 换成另一个 user
  E.S.name1 = '阿梅';
  E.S.persona = 'mei.png';
  assert.equal(E.core.userKey(), 'p:mei.png');
  assert.deepEqual([E.core.subjects()[0].name, E.core.subjects()[0].params.age], ['阿梅', 30]);
  E.core.saveProfile(E.core.userKey(), '阿梅', { age: 41 });
  assert.equal(E.core.subjects()[0].params.age, 41);
  // 换回来：还是小雪自己的参数
  E.S.name1 = '小雪';
  E.S.persona = 'xue.png';
  assert.equal(E.core.subjects()[0].params.age, 19);
  // 引擎确实用上了：周期长度 30 天
  const id = E.say(`x${inline({ now: '2026-09-12 23:30', events: [], subjects: [] })}`);
  await E.core.settle(id);
  assert.equal(E.S.chat[id].extra[MODULE].state.subjects['小雪'].cycle.len, 30);
  // 拿不到人设头像文件名时按名字区分
  E.S.persona = null;
  assert.equal(E.core.userKey(), 'n:小雪');
  E.core.deleteProfile('p:xue.png');
  assert.equal(E.core.subjects()[0].params.age, 30);
});

test('同一个聊天里换 user：新 user 单独建档，原来那位的档案保留并继续显示', async () => {
  const E = makeEnv();
  const a = E.say(`x${inline({ now: '2026-09-12 23:30', events: [ev('小雪', '阿杰', '2026-09-12 23:00')], subjects: [] })}`);
  await E.core.settle(a);
  E.S.name1 = '阿梅';
  E.S.persona = 'mei.png';
  const b = E.say(`y${inline({ now: '2026-09-13 10:00', events: [ev('阿梅', '阿杰', '2026-09-13 09:00')], subjects: [] })}`);
  await E.core.settle(b);
  const st = E.S.chat[b].extra[MODULE].state.subjects;
  assert.deepEqual(Object.keys(st), ['阿梅'], '这一楼只结算当前追踪的角色');
  assert.deepEqual(st['阿梅'].acts.map(x => x.p), ['阿杰']);
  assert.deepEqual(E.core.panelsAt(a).map(x => [x.name, x.inactive]), [['小雪', true]], '旧楼层里小雪的档案还在，标为未追踪');
});

test('登记其他角色：只对当前聊天生效，登记后在最新一楼建档，之后按她自己的参数结算', async () => {
  const E = makeEnv();
  const a = E.say(`x${inline({ now: '2026-09-12 23:30', events: [], subjects: [] })}`);
  await E.core.settle(a);
  assert.equal(E.core.trackCharacter('艾琳'), true);
  assert.equal(E.core.trackCharacter(' 艾琳 '), false, '不重复登记');
  assert.equal(E.core.trackCharacter('小雪'), false, '当前 user 不用登记');
  E.core.saveProfile(E.core.charKey('艾琳'), '艾琳', { age: 22, cycle_length: 31, cycle_variation: false });
  assert.equal(E.core.seedSubject('艾琳'), true);
  assert.equal(E.S.chat[a].extra[MODULE].state.subjects['艾琳'].cycle.len, 31);
  assert.deepEqual(E.S.chatMetadata[MODULE].tracked, ['艾琳']);
  const b = E.say(`y${inline({ now: '2026-09-13 10:00', events: [ev('艾琳', '阿杰', '2026-09-13 09:00'), ev('路人', '阿杰', '2026-09-13 09:30')], subjects: [{ name: '艾琳', contraception_change: 'pill' }] })}`);
  await E.core.settle(b);
  const st = E.S.chat[b].extra[MODULE].state.subjects;
  assert.deepEqual(st['艾琳'].acts.map(x => x.p), ['阿杰']);
  assert.equal(st['艾琳'].contra, 'pill');
  assert.equal(st['小雪'].acts.length, 0);
  assert.match(E.S.prompts[PROMPT_KEY].value, /【小雪（玩家角色）】[\s\S]*【艾琳】/);
  assert.match(E.S.prompts[PROMPT_KEY].value, /（小雪、艾琳）作为接受方/);
  E.core.untrackCharacter('艾琳');
  assert.deepEqual(E.core.subjects().map(x => x.name), ['小雪']);
  // 本聊天不追踪 user
  E.core.setUserTracked(false);
  assert.deepEqual(E.core.subjects(), []);
  assert.equal(E.core.refreshPrompt(), '', '没有追踪对象时不注入');
});

test('注入内容：重新生成/继续最后一楼时，档案取这一楼之前的；关掉扩展不注入', async () => {
  const E = makeEnv();
  const a = E.say(`x${inline({ now: '2026-09-12 23:30', events: [], subjects: [] })}`);
  await E.core.settle(a);
  E.user('…');
  const b = E.say(`y${inline({ now: '2026-09-14 10:00', events: [], subjects: [] })}`);
  await E.core.settle(b);
  assert.match(E.core.promptText(), /档案时间：2026\.09\.14 10:00/);
  assert.match(E.core.promptText({ excludeLast: true }), /档案时间：2026\.09\.12 23:30/);
  E.S.chat.pop(); // 酒馆已经删掉最后一楼（重新生成）：最后一条是用户消息，不再往前跳
  assert.match(E.core.promptText({ excludeLast: true }), /档案时间：2026\.09\.12 23:30/);
  const fresh = makeEnv();
  assert.match(fresh.core.promptText(), /（尚无记录：本轮回复后会自动建档）/);
  fresh.core.settings().enabled = false;
  assert.equal(fresh.core.promptText(), '');
  fresh.core.settings().enabled = true;
  fresh.core.settings().rules = '自定义须知\n{{STATUS}}\n——\n{{OUTPUT}}';
  assert.match(fresh.core.promptText(), /^自定义须知\n追踪对象：小雪（玩家角色）\n（尚无记录[^\n]*\n——\n【剧情记录（每次回复都必须输出）】/);
});

test('手动修正：改这一楼的档案，之后按新的状态往下算', async () => {
  const E = makeEnv();
  const a = E.say(`x${inline({ now: '2026-09-12 23:30', events: [], subjects: [] })}`);
  await E.core.settle(a);
  const text = E.core.editableText(a, '小雪');
  assert.match(text, /生产次数 = 0/);
  E.core.applyEdit(a, '小雪', text.replace('生产次数 = 0', '生产次数 = 2'));
  assert.equal(E.S.chat[a].extra[MODULE].state.subjects['小雪'].births, 2);
  assert.equal(E.S.chat[a].extra[MODULE].src, 'manual');
  assert.match(E.S.prompts[PROMPT_KEY].value, /累计生产：2 次/);
  assert.throws(() => E.core.applyEdit(a, '不存在', text));
});

test('旧版酒馆助手脚本留下的档案（楼层变量 bio_state）可以接着用', async () => {
  const E = makeEnv();
  const donor = makeEnv();
  const d = donor.say(`x${inline({ now: '2026-09-12 23:30', events: [ev('小雪', '阿杰', '2026-09-12 23:00')], subjects: [] })}`);
  await donor.core.settle(d);
  const legacy = donor.S.chat[d].extra[MODULE].state;
  const a = E.S.chat.push({ name: '阿杰', is_user: false, mes: '旧楼层\n<status_profile name="小雪">旧面板</status_profile>', extra: {}, swipe_id: 0, variables: [{ bio_state: legacy }] }) - 1;
  assert.equal(E.core.findStateBefore(E.S.chat.length).idx, a);
  assert.equal(E.core.panelsAt(a)[0].name, '小雪');
  const b = E.say(`新楼层${inline({ now: '2026-09-13 10:00', events: [], subjects: [] })}`);
  await E.core.settle(b);
  assert.deepEqual(E.S.chat[b].extra[MODULE].state.subjects['小雪'].acts.map(x => x.p), ['阿杰'], '沿用了旧档案里的记录');
  assert.equal(cleanForParser(E.S.chat[a].mes), '旧楼层', '旧面板不会送去解析');
});

test('排队结算：一次只处理一楼，可以等它做完', async () => {
  let release;
  const gate = new Promise(r => (release = r));
  const E = makeEnv({ settings: { ...PARSER_OK, mode: 'parser' } });
  const { core, S } = E;
  // 第一楼的解析请求卡住
  const realFetchCount = () => S.fetches.length;
  const id = E.say('正文');
  const origSettings = core.settings();
  origSettings.parser.key = 'sk-test';
  const p = core.settleQueued(id);
  assert.equal(core.isBusy(), true);
  release();
  await gate;
  await core.idle();
  await p;
  assert.equal(core.isBusy(), false);
  assert.equal(realFetchCount(), 1);
});

test('内联记录的提取与清理', () => {
  const a = extractInline('正文<!--cycle {"now":"2026-01-01 08:00","events":[]} -->\n又一段<!-- cycle\n{"now":"2026-01-02 09:00","events":[],} -->');
  assert.equal(a.found, true);
  assert.equal(a.json.now, '2026-01-02 09:00', '取最后一段，容忍尾逗号和换行');
  assert.equal(extractInline('正文<cycle>{"now":null}</cycle>').json.now, null, '也认 <cycle> 标签');
  assert.deepEqual(extractInline('没有记录'), { found: false, json: null, error: null, raw: '' });
  const bad = extractInline('x<!--cycle 不是json -->');
  assert.equal(bad.found, true);
  assert.equal(bad.json, null);
  assert.ok(bad.error);
  assert.equal(extractInline('x<!--cycle [1,2] -->').json, null, '必须是对象');
  assert.equal(stripRecords('第一行  \n第二行<!--cycle {} -->\n<!-- bio_time: 2026-01-01 08:00 -->\n'), '第一行\n第二行');
  assert.equal(stripRecords('保留<!-- 普通注释 -->和<b>标签</b>'), '保留<!-- 普通注释 -->和<b>标签</b>');
  assert.equal(extractStoryTime('a<!-- bio_time: 2026-01-01 08:00 -->b<!-- bio_time：2026-01-02 09:30 -->'), '2026-01-02 09:30');
  assert.equal(cleanForParser('<think>想</think>正文<!-- 注释 --><status_profile name="a">面板</status_profile>'), '正文');
  assert.match(buildRules({ rules: '', status: 'S', mode: 'inline', names: ['甲', '乙'], zones: true }), /（甲、乙）作为接受方[\s\S]*"zones":\[\{"part":"部位","level":1\}\]/);
  assert.doesNotMatch(buildRules({ rules: '', status: 'S', mode: 'inline', names: ['甲'], zones: false }), /zones/);
  assert.match(buildRules({ rules: '只有一句', status: 'S', mode: 'parser', names: ['甲'] }), /^只有一句\n\nS\n\n【剧情时间（每次回复都必须输出）】/);
  assert.ok(DEFAULT_RULES.includes('{{STATUS}}') && DEFAULT_RULES.includes('{{OUTPUT}}'));
});

test('设置补默认值：不覆盖已有的值，专属参数和射精方设定原样保留', () => {
  const s = fillDefaults({ mode: 'parser', parser: { key: 'k' }, profiles: { 'n:甲': { age: 1 } } }, DEFAULT_SETTINGS);
  assert.equal(s.mode, 'parser');
  assert.equal(s.parser.key, 'k');
  assert.equal(s.parser.model, 'deepseek-flash');
  assert.deepEqual(s.profiles, { 'n:甲': { age: 1 } });
  assert.equal(s.features.auto_birth, true);
  s.defaults.age = 99;
  assert.equal(DEFAULT_SETTINGS.defaults.age, 25, '默认值本身不被改动');
});

test('面板：卡片、收起的一行、未结算提示、日志', async () => {
  const E = makeEnv();
  const id = E.say(`x${inline({ now: '2026-09-12 23:30', events: [ev('小雪', '阿杰', '2026-09-12 23:00'), ev('小雪', '老王', '2026-09-12 23:10', { aware: false })], subjects: [] })}`);
  await E.core.settle(id);
  const panels = E.core.panelsAt(id);
  const p = parsePanel(panels[0].text);
  assert.equal(p.rows.length, 3);
  assert.equal(p.rows[0].k, '生理状态');
  assert.ok(p.egg && p.cal && p.fluid && p.sperm.length === 2);
  const card = renderCard(panels, '小雪', { theme: 'moon', src: 'inline' });
  assert.match(card, /^<div class="cyc-card" data-theme="moon">/);
  assert.match(card, /<span class="cyc-tab on solo">✦ 小雪<\/span>/);
  for (const act of ['reparse', 'edit', 'log', 'theme', 'fold']) assert.match(card, new RegExp(`data-act="${act}"`));
  assert.match(card, /<div class="row-item egg-row">.*class="egg-art egg-ink".*<svg viewBox="7 3 106 90"/s);
  assert.match(card, /class="cal-day today[^"]*"[^>]*><i class="cal-today-tag">今天<\/i>/);
  assert.match(card, /<span class="sperm-name">老王<\/span><span class="sperm-know k-n"/);
  assert.match(card, /<span class="cyc-src"[^>]*>正文记录<\/span>/);
  assert.match(card, /<details class="cyc-calc"><summary>✦ 计算过程<\/summary>/);
  assert.match(card, /<span class="cyc-bar-k">预估受孕率<\/span><span class="cyc-bar-track"><i style="width:[\d.]+%"><\/i>/);
  assert.doesNotMatch(card, /<script|onerror=/i);
  assert.match(renderChip(panels, { theme: 'sun' }), /^<div class="cyc-chip" data-theme="sun" data-act="unfold".*<b>小雪<\/b> .*周期 Day\d+ \/ \d+/s);
  assert.match(renderFailed('原因<b>', { canParse: true }), /还没有结算：原因&lt;b&gt;.*data-act="reparse"/s);
  assert.doesNotMatch(renderFailed('x', { canParse: false }), /data-act="reparse"/);
  assert.match(renderLog(panels), /<h4>小雪<\/h4><ul class="cyc-log"><li><span>2026\.09\.12[^<]*<\/span> 建档：周期第 \d+ 天<\/li>/);
  // 多个角色：名字标签可以切换
  const two = [...panels, { name: '<艾琳>', text: panels[0].text, log: [] }];
  assert.match(renderCard(two, '<艾琳>', {}), /<span class="cyc-tab" data-act="tab" data-name="小雪">✦ 小雪<\/span><span class="cyc-tab on" data-act="tab" data-name="&lt;艾琳&gt;">/);
});

test('检查与探测：正文记录里写了 exam 就记下当时的精确数据；须知里带检查规则；功能可以关', async () => {
  const E = makeEnv();
  const a = E.say(`x${inline({ now: '2026-09-12 23:30', events: [ev('小雪', '阿杰', '2026-09-12 23:00')], subjects: [] })}`);
  await E.core.settle(a);
  let p = E.S.prompts[PROMPT_KEY].value;
  assert.match(p, /◆ 精确数据（平时任何角色都不知道；剧情里做了检查、扫描或魔法探测时才能得知，届时照这里写）：周期第 \d+ 天/);
  assert.match(p, /【检查与探测】\n剧情里真的做了能看到体内情况的检查时——医生的检查（内诊、B 超、验血等）、高科技扫描仪、魔法探测，或其他等效的手段/);
  assert.match(p, /"wash":\{"time":"YYYY-MM-DD HH:mm"\},"effects":\[[^\]]*\],"exam":\{"time":"YYYY-MM-DD HH:mm"\},"breastfeeding":true/);
  assert.match(p, /- exam：她接受了能看到体内情况的检查/);
  assert.doesNotMatch(p, /◆ 上次检查/);
  E.user('医生给她做了扫描');
  const b = E.say(`扫描仪亮了。${inline({ now: '2026-09-13 10:00', events: [], subjects: [{ name: '小雪', exam: { time: '2026-09-13 09:30' } }] })}`);
  const r = await E.core.settle(b);
  assert.ok(r.notes.includes('🔬 检查：得知了此刻的精确数据'));
  const st = E.S.chat[b].extra[MODULE].state.subjects['小雪'];
  assert.match(st.exam.text, /体内有活力的精液共 [\d.]+ml（阿杰 /);
  p = E.S.prompts[PROMPT_KEY].value;
  assert.match(p, /◆ 上次检查（2026\.09\.13 09:30）：小雪和当时在场的人已经得知——周期第/);
  // 关掉功能：档案、须知、记录格式里都不再出现
  E.core.settings().features.exam = false;
  E.core.clearEngines();
  p = E.core.promptText();
  assert.doesNotMatch(p, /精确数据|检查与探测|上次检查|"exam"|- exam：/);
  // 解析模型的提示词里也有这一项
  E.core.settings().features.exam = true;
  const sys = E.core.buildParserPrompt(null, E.core.subjects(), '正文', null)[0].content;
  assert.match(sys, /"exam": null,\s+\/\/ 本段她接受了能看到体内情况的检查（医生检查、B超、验血，高科技扫描仪，魔法探测，或其他等效手段）/);
});

test('药物与道具：正文记录里写了 effects 就生效，面板多一行，档案里写明药效；设置里可以给特定药物写死数值', async () => {
  const E = makeEnv();
  E.core.saveProfile(E.core.userKey(), '小雪', { cycle_variation: false, start_cycle_day: 8 });
  const a = E.say(`她喝下了受孕药。${inline({ now: '2026-09-12 23:30', events: [ev('小雪', '阿杰', '2026-09-12 23:00')], subjects: [{ name: '小雪', effects: [{ name: '受孕药', effect: 'fertility_up', strength: 'strong', time: '2026-09-12 22:00' }] }] })}`);
  const r = await E.core.settle(a);
  assert.ok(r.notes.includes('💊 受孕药：受精率 ×3，本周期内有效，下个周期恢复'));
  const st = E.S.chat[a].extra[MODULE].state.subjects['小雪'];
  assert.deepEqual(st.effects.map(e => [e.name, e.kind, e.mult]), [['受孕药', 'fertility', 3]]);
  const p = E.S.prompts[PROMPT_KEY].value;
  assert.match(p, /◆ 药物与道具（临时效果，到期自动恢复）：受孕药（受精率 ×3，本周期内有效）/);
  assert.match(p, /5\. 药物与道具：剧情里的药物、道具、法术（包括虚构的，如受孕药、排卵药、多子丹、避孕药水）/);
  assert.match(p, /"effects":\[\{"name":"药名","effect":"fertility_up","strength":"medium","time":"YYYY-MM-DD HH:mm"\}\]/);
  assert.match(p, /ovulate 排卵药（用药当天成为排卵日前三天）/);
  const panels = E.core.panelsAt(a);
  assert.equal(parsePanel(panels[0].text).rows.length, 4);
  const card = renderCard(panels, '小雪', {});
  assert.match(card, /<span class="row-icon">💊<\/span><div><div class="row-k">药物与道具<\/div><div class="row-v">受孕药（受精率 ×3，本周期内有效）；到期后自动恢复<\/div>/);
  assert.match(card, /<div class="cyc-tile-k">体质系数<\/div><div class="cyc-tile-v">1\.00 × 药效 ×3<\/div>/);
  // 设置里写死：排卵药 = 排卵日前 2 天；多子丹持续 2 个周期
  E.core.settings().items = [{ match: '排卵药', kind: 'ovulate', mult: 2 }, { match: '多子丹', kind: 'multiple', mult: 20, cycles: 2 }];
  E.core.clearEngines();
  const b = E.say(`她又吃了排卵药和多子丹。${inline({ now: '2026-09-13 09:00', events: [], subjects: [{ name: '小雪', effects: [{ name: '排卵药', effect: 'ovulate', strength: 'medium' }, { name: '祖传多子丹', effect: 'fertility_up', strength: 'weak' }] }] })}`);
  const r2 = await E.core.settle(b);
  assert.ok(r2.notes.some(n => /^💊 排卵药：今天成为排卵日前 2 天，排卵定在 09\.15 09:00$/.test(n)), r2.notes.join('|'));
  assert.ok(r2.notes.includes('💊 祖传多子丹：多排卵概率 ×20，持续 2 个周期'), '名字里包含设置的关键词就按设置的来');
  const st2 = E.S.chat[b].extra[MODULE].state.subjects['小雪'];
  assert.equal(st2.cycle.induced, '排卵药');
  assert.deepEqual(st2.effects.map(e => e.name), ['受孕药', '祖传多子丹']);
  // 解析模型的提示词里也有这一项
  const sys = E.core.buildParserPrompt(null, E.core.subjects(), '正文', null)[0].content;
  assert.match(sys, /"effects": \[\],\s+\/\/ 本段她用了会影响怀孕的药物、道具或法术/);
});

test('设置：“药物与道具”一行一个，名字 + 效果 + 数值 + 持续几个周期', async () => {
  const { parseItems, formatItems } = await import('../src/settings-ui.js');
  const items = parseItems('受孕药, 受精, 3\n避孕药水，受精，0\n多子丹, 多胎, 20, 2\n排卵药, 排卵\n安胎符, 着床, 1.5\n\n乱写的, 不认识, 5\n只有名字');
  assert.deepEqual(items, [
    { match: '受孕药', kind: 'fertility', mult: 3 },
    { match: '避孕药水', kind: 'fertility', mult: 0 },
    { match: '多子丹', kind: 'multiple', mult: 20, cycles: 2 },
    { match: '排卵药', kind: 'ovulate', mult: 3 },
    { match: '安胎符', kind: 'implantation', mult: 1.5 },
  ]);
  assert.deepEqual(parseItems(formatItems(items)), items, '写回输入框再读出来不变');
  assert.equal(formatItems(undefined), '');
});
