/**
 * 注入给正文 AI 的内容：只读档案 + 写作须知 + “回复末尾附带记录”的格式（正文内联解析）。
 * 以及从正文里取出、去掉这些记录的工具函数。全部是纯函数。
 */
import { extractJson } from './parser-prompt.js';

// 正文 AI 在回复末尾附带的记录：<!--cycle {...} -->（也兼容 <cycle>{...}</cycle>）
const INLINE_RE = /<!--\s*cycle\b\s*([\s\S]*?)-->|<cycle>\s*([\s\S]*?)\s*<\/cycle>/gi;
// 只给时间的旧写法：<!-- bio_time: 2026-09-14 22:30 -->（解析模型模式下仍然使用）
const STORY_TIME_RE = /<!--\s*bio_time\s*[:：]?\s*([\s\S]*?)\s*-->|<bio_time>\s*([\s\S]*?)\s*<\/bio_time>|【\s*剧情时间\s*[:：]\s*([^】]+)】/gi;
// 旧版脚本追加在楼层末尾的面板（扩展不再往正文里写面板；遇到旧聊天时只在送去解析前去掉）
const LEGACY_PANEL_RE = /\s*<status_profile\b[^>]*>(?:(?!<status_profile\b)[\s\S])*?<\/status_profile>/gi;

/** 回复里最后一段内联记录：{ found, json, error, raw } */
function extractInline(text) {
  let raw = null;
  for (const m of String(text ?? '').matchAll(INLINE_RE)) raw = (m[1] ?? m[2] ?? '').trim();
  if (raw === null) return { found: false, json: null, error: null, raw: '' };
  try {
    const json = extractJson(raw);
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('不是 JSON 对象');
    return { found: true, json, error: null, raw };
  } catch (e) {
    return { found: true, json: null, error: e?.message || String(e), raw };
  }
}

/** 回复里最后一次给出的剧情时间（bio_time 写法） */
function extractStoryTime(text) {
  let last = null;
  for (const m of String(text ?? '').matchAll(STORY_TIME_RE)) last = (m[1] ?? m[2] ?? m[3] ?? '').trim() || last;
  return last;
}

/** 去掉正文里只给脚本看的记录（内联记录、bio_time），正文其余部分原样保留 */
function stripRecords(text) {
  return String(text ?? '')
    .replace(INLINE_RE, '')
    .replace(/<!--\s*bio_time\s*[:：]?\s*[\s\S]*?-->|<bio_time>[\s\S]*?<\/bio_time>/gi, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\s+$/, '');
}

/** 送去解析的正文：去掉记录、旧面板、思维链和其他注释 */
function cleanForParser(text) {
  return stripRecords(text)
    .replace(LEGACY_PANEL_RE, '')
    .replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
}

// 解析模型模式下，事件靠另一个模型从正文里读出来，所以正文要把关键信息写明白
const WRITE_CLEARLY = `【把关键信息写清楚】
- 发生性行为时，交代双方是谁（谁是接受方）、是否阴道插入、是否戴套（套是否破裂/中途摘掉）、射精位置（体内/深处/外阴/体外）、大致时间；
- 服用短效避孕药、紧急避孕药，放置或取出节育器，验孕、就医、分娩、流产、人流、取出卵子或胚胎、清洗子宫/阴道、开始或停止哺乳等事件要明确写出；
- 她在睡着、昏迷、被下药、被骗等不知情的情况下被内射或注入，也要在叙述里交代清楚；
- 用了会影响怀孕的药物、道具或法术（包括虚构的，如受孕药、排卵药）时，写明用的是什么、起什么作用、效果强弱；
- 时间跳跃要写明经过了多久，或给出具体日期。`;


// ---------------------------------------------------------------------
// 写作须知（默认文本；设置里可以整段改写。{{STATUS}} = 只读档案，{{OUTPUT}} = 回复末尾要输出什么）
// ---------------------------------------------------------------------
const DEFAULT_RULES = `[生理与孕育档案 · 只读]
以下档案由后台程序自动维护，追踪下面列出的角色；有多个角色时按【角色名】分段。所有概率计算与随机判定都已由程序完成，你只需读取，并让正文与档案保持一致。

{{STATUS}}

{{OUTPUT}}

【正文写作须知】
1. 只读不算：不要推演或提及任何受孕、着床概率，不要掷骰，也不要自行决定是否怀孕、是否着床、胎数、性别或孩子父亲，一律以档案为准。
2. 不输出面板：除了上面要求的那一行记录，不要输出状态栏或任何数值面板/代码块。
3. 与档案一致：每个被追踪角色的经期、易孕期体征、孕周症状、胎动、泌乳、产后恢复等身体描写，都须符合她那一段档案中的阶段。档案时间是上一段剧情结束的时刻，新剧情从它之后开始。
4. 知情边界：某个角色的档案写着“尚未察觉”时，她本人和其他任何角色都不能凭空知道她怀孕或孩子父亲是谁，只能通过月经推迟、乏力、恶心等身体信号侧面描写。标注【隐藏】的内容绝不能在正文中直接出现。
5. 药物与道具：剧情里的药物、道具、法术（包括虚构的，如受孕药、排卵药、多子丹、避孕药水）对怀孕的影响，由程序结算后写进档案的“药物与道具”一行。你只负责写出用了什么、效果强弱，不要自己决定结果；档案里有药效时，身体感受可以照着写。

【角色知道什么（重要）】
档案是写给你（叙述者）看的，角色看不到。档案里的精确数字——周期第几天、排卵日、受孕概率、体内精液多少毫升、占比和存活情况——任何角色都不知道，不要让角色说出、想到或精确推算这些数字。
- 她对自己的周期只有大概的感觉，以档案里“对自己周期的感觉”那一行为准：大概记得上次例假是什么时候、估计下次大概什么时候来，可能会猜“这几天也许容易怀孕”，但说不准；她不知道确切的排卵日。
- 她不知道体内还剩多少精液、还有没有活性；标着〔她本人不知情〕或〔她不知情〕的那些，她连发生过都不知道，不能出现在她的想法、对话和反应里，除非剧情里她自己发现了。
- 其他角色知道得更少：只知道她亲口说过的、他们亲眼看到的、或剧情里明确交代过的事，不会知道她的周期日、易孕期和体内情况。
- 是否受精、着床、怀孕、几个胎儿、性别和孩子父亲，在剧情里验孕、就医确认之前，任何角色都不知道；确认之后也只知道检查告诉他们的部分。

档案出现“已临产”时，应在接下来的剧情中推进分娩。亲密描写中避免出现“概率、系数、结算、判定、系统、数值”等出戏词汇。`;

const TIME_NOTES = `- 这是故事世界里的时间，不是现实时间。从档案时间往后推算，例如“第二天早上”写次日 08:00，“三个月后”加三个月；时间只能前进，不能早于档案时间。
- 档案还没有日期时，按角色卡、开场白、世界观的设定定下一个合理的日期，之后一直沿用。架空纪年也换算成数字格式，例如“星历1023年霜月3日清晨” → 1023-03-03 06:00。`;

/** 解析模型模式：正文只需要在末尾给出剧情时间 */
const OUTPUT_TIME_ONLY = `【剧情时间（每次回复都必须输出）】
在每次回复正文的最末尾，另起一行，按下面的格式写出本段剧情结束时的故事内时间（24 小时制）：
<!-- bio_time: YYYY-MM-DD HH:mm -->
${TIME_NOTES}
- 这一行只写时间，不写任何其它内容；它不会显示在正文里，只供程序读取。

${WRITE_CLEARLY}`;

/** 正文内联模式：正文 AI 在回复末尾附带一行 JSON 记录，程序据此结算，不再另外请求解析模型 */
// 检查与探测：平时角色不知道精确数字，做了检查才知道
const EXAM_RULE = `【检查与探测】
剧情里真的做了能看到体内情况的检查时——医生的检查（内诊、B 超、验血等）、高科技扫描仪、魔法探测，或其他等效的手段——做检查的人和被告知结果的人，可以得知她档案里这个周期的全部准确内容：“精确数据”那一行（周期第几天、排卵时间、体内精液、受精率、着床率、受孕率、是否已经受精或着床、胎儿与父亲），以及标着【隐藏】的内容。
- 这时照着档案里的数字写，不要自己编，也不要改动；检查只是“看到”，不会改变结果。
- 没做检查就不知道，仍按上面的知情规则写。只是问诊、聊天、凭经验猜，不算检查。
- 检查之后发生的变化，要再检查才知道；档案里“上次检查”那一行是她们已经知道的内容。`;

function outputInline({ names, zones, exam }) {
  const who = names.join('、');
  return `【剧情记录（每次回复都必须输出）】
在每次回复正文的最末尾，另起一行，输出一个 HTML 注释，里面是一行 JSON，记下从档案时间到这次回复结束之间发生的事（包括上一条用户消息里写明已经发生的）。它不会显示在正文里，只供程序读取：
<!--cycle {"now":"YYYY-MM-DD HH:mm","events":[],"subjects":[]} -->
now：这次回复结束时的故事内时间（24 小时制）。
${TIME_NOTES}
events：【追踪对象】（${who}）作为接受方的性行为，或有精液进入她体内的行为，每次一项；没有就写 []。每一项的格式：
{"target":"接受方","time":"YYYY-MM-DD HH:mm","partner":"射精方","species":"人类","act":"vaginal","ejaculation":"inside","count":1,"volume":"unknown","volume_ml":null,"semen_age_hours":null,"condom":"none","after":"none","aware":true}
- target 只能是追踪对象，名字写法保持一致；别人作为接受方的行为不记。partner 是射精方（精液的提供者），同一个人始终用同一个名字；species 是他的种族。
- act：vaginal 阴道插入 | anal 肛交 | oral 口交 | manual 手/腿等 | insemination 没有性交、把精液倒进/注入/推进阴道或宫颈 | other
- ejaculation：uterus 射入宫颈口内/子宫 | deep 阴道深处、抵着宫颈 | inside 阴道内 | vulva 外阴/入口 | outside 体外 | none 没有射精 | unknown 没写清；insemination 时表示精液送到了哪里
- count 射精次数；volume：small 很少 | normal 正常 | large 很多 | huge 远超常人（灌满、溢出）| unknown 没描写；volume_ml 只在正文写了毫升数时填数字
- semen_age_hours 只用于 insemination：精液离体多久才送进去（小时），刚射出的填 0，没提到填 null
- condom：none 没戴 | intact 戴着且完好 | broken 破了/滑脱 | removed 中途摘掉；after：none | washed 事后马上简单冲洗 | retained 刻意堵住留在里面
- aware：她本人知不知道有精液进了体内。睡着、昏迷、醉得不省人事、被下药、被骗（偷偷摘套、谎称射在外面、偷偷注入）填 false
subjects：某个追踪对象发生了下面的事才为她列一项，否则写 []。没发生的键可以省略：
{"name":"名字","emergency_contraception":{"time":"YYYY-MM-DD HH:mm","type":"LNG 或 UPA"},"contraception_change":"none|pill|patch|ring|injection|iud_cu|iud_lng|implant|sterilization","awareness":{"suspects":false,"confirmed":false,"father_known":false},"pregnancy_end":{"type":"birth|miscarriage|abortion|removal","time":"YYYY-MM-DD HH:mm"},"wash":{"time":"YYYY-MM-DD HH:mm"},"effects":[{"name":"药名","effect":"fertility_up","strength":"medium","time":"YYYY-MM-DD HH:mm"}],${exam ? '"exam":{"time":"YYYY-MM-DD HH:mm"},' : ''}"breastfeeding":true${zones ? ',"zones":[{"part":"部位","level":1}]' : ''}}
- emergency_contraception 服用紧急避孕药；contraception_change 开始或停止长期避孕
- awareness：suspects 开始怀疑自己怀孕；confirmed 通过验孕/就医/被告知确认怀孕；father_known 确认了孩子父亲
- pregnancy_end：birth 分娩 | miscarriage 流产 | abortion 人流、药流或其他手段终止 | removal 取出卵子、受精卵或胚胎（不论是否受精、是否已着床；没怀孕时取卵也算）
- wash：把阴道/子宫里的精液彻底清掉（冲洗、灌洗、洗子宫、用器具吸出、抠出）；只擦拭外阴、普通洗澡不算
- effects：她用了会影响怀孕的药物、道具或法术（包括剧情里虚构的），每样一项。effect：fertility_up 更容易受精 | fertility_down 更难受精 | implant_up 更容易着床 | implant_down 更难着床 | multiple_up 更容易多胎 | ovulate 排卵药（用药当天成为排卵日前三天）；strength：weak 轻微 | medium 明显 | strong 很强 | absolute 剧情里说必定生效。紧急避孕药、长期避孕有专门的键，不写在这里
${exam ? '- exam：她接受了能看到体内情况的检查（医生检查、B 超、验血，高科技扫描仪，魔法探测，或其他等效手段）；只是问诊、聊天不算\n' : ''}- breastfeeding：明确开始哺乳 true，明确停止哺乳/回奶 false${zones ? '\n- zones：她的身体部位被刺激时记录，level 1 短暂/隔衣、2 直接持续刺激、3 反复刺激或与高潮直接相关；同一部位只写一次' : ''}
只记实际发生的事，并且和正文写的一致；回忆、梦境、幻想、计划、别人转述的往事不记，也不要“补全”没写出来的性行为。只记录事实，不要计算概率，不要自己判定是否怀孕。JSON 必须写在一行里，里面不要出现连续两个减号。`;
}

/** 拼出最终注入的文本 */
function buildRules({ rules, status, mode, names, zones, exam = true }) {
  const output = mode === 'inline' ? outputInline({ names, zones, exam }) : OUTPUT_TIME_ONLY;
  const tpl = String(rules || '').trim() || DEFAULT_RULES;
  const withStatus = tpl.includes('{{STATUS}}') ? tpl.replaceAll('{{STATUS}}', status) : `${tpl}\n\n${status}`;
  const full = withStatus.includes('{{OUTPUT}}') ? withStatus.replaceAll('{{OUTPUT}}', output) : `${withStatus}\n\n${output}`;
  // 检查规则接在最后（自己改写了须知的也一样带上；设置里关掉“检查”功能就不加）
  return exam ? `${full}\n\n${EXAM_RULE}` : full;
}

export { extractInline, extractStoryTime, stripRecords, cleanForParser, buildRules, outputInline, DEFAULT_RULES, OUTPUT_TIME_ONLY, EXAM_RULE, INLINE_RE };
