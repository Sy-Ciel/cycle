/** 解析模型（独立 API，例如 DeepSeek）的提示词与输出结构：只抽取，不计算 */
const PARSER = {
  system: `你是“剧情事件抽取器”，只做信息抽取：不计算任何概率、不掷骰、不续写、不评价。
阅读【新增剧情】，抽取与【追踪对象】（见背景）的生殖/生理相关的客观事实，只输出一个 JSON 对象，不要输出 JSON 以外的任何文字，JSON 里不要带注释。

JSON 结构（所有键都必须出现；// 后面是说明）：
{
  "now": "YYYY-MM-DD HH:mm",        // 新增剧情结束时的剧情时间。【背景】里给出了“本段结束时间”就原样照抄；否则以【时间锚点】为基准推算（如“第二天早上”→次日08:00，“三个月后”→加三个月），剧情写出明确日期时以剧情为准；日期未知时填 null
  "elapsed_hours": 0,                // 从【时间锚点】到本段结束大约经过了多少小时（估计值，日期未知时尤其重要）
  "events": [                        // 只记录【追踪对象】作为接受方的：①对方射精或有体液接触的性行为；②把精液送进她阴道/宫颈的行为（见 insemination）；都没有则为 []
    {
      "target": "接受方名字",          // 必须是【追踪对象】之一，写法与背景完全一致
      "time": "YYYY-MM-DD HH:mm",    // 该次行为发生的剧情时间（不能晚于 now；日期未知时填 null）
      "partner": "射精方名字",         // 可以是任何人，包括 {{USER}}；与【已知对象】同一人时必须用完全相同的写法；insemination 时写精液的提供者，看不出是谁写“不明”
      "species": "人类",              // 射精方（精液提供者）种族；普通人写“人类”
      "act": "vaginal",              // vaginal 阴道插入 | anal 肛交 | oral 口交 | manual 手/腿等 | insemination 注入精液（没有性交：她自己或别人用注射器、杯子、滴管、瓶子、手指、避孕套等把精液倒进/注入/推进阴道或宫颈，即人工授精）| other
      "ejaculation": "inside",       // uterus 射入子宫/宫颈口内 | deep 阴道深处、抵着宫颈 | inside 阴道内(未说明深浅) | vulva 射在外阴/入口 | outside 体外/身上/拔出后 | none 未射精 | unknown 看不出；insemination 时表示精液送到哪里（uterus 宫颈/子宫内、deep 阴道深处、inside 阴道内、vulva 只涂在入口、outside 洒了没进去）
      "count": 1,                    // 本次射精次数；insemination 时为注入次数
      "volume": "unknown",           // small 很少 | normal 正常 | large 很多 | huge 远超常人(灌满/溢出) | unknown 未描写；insemination 时指注入的精液量
      "volume_ml": null,             // 仅当原文明确写出毫升数时填数字
      "semen_age_hours": null,       // 仅 insemination：精液射出后过了多久才注入（小时）。“刚射出的”填 0，“昨晚留下的”“放了一下午”等按剧情估算；没提到填 null；其他行为一律 null
      "condom": "none",              // none 未戴/未提及 | intact 戴套且完好 | broken 破裂/滑脱 | removed 中途摘掉
      "after": "none",               // none | washed 事后立即冲洗清理 | retained 刻意保持/堵住
      "aware": true,                 // 接受方本人知不知道这次有精液进了她体内：睡着、昏迷、醉得不省人事、被下药、被骗（对方偷偷摘套、谎称射在外面、趁她不注意偷偷注入）等她不知道的情况填 false；其余 true
      "repeat_daily_until": null     // 仅当原文是概括性描述（如“那一周每天都做”）时填结束时间，time 填开始时间
    }
  ],
  "subjects": [                      // 某个追踪对象在本段发生了下列任一情况时，为她列一项；都没有则为 []
    {
      "name": "追踪对象名字",
      "emergency_contraception": null, // 本段服用紧急避孕药：{"time": "YYYY-MM-DD HH:mm", "type": "LNG 或 UPA"}（毓婷等左炔诺孕酮=LNG，艾拉/ella=UPA）
      "contraception_change": null,  // 本段开始/停止长期避孕：none | pill | patch | ring | injection | iud_cu | iud_lng | implant | sterilization
      "awareness": { "suspects": false, "confirmed": false, "father_known": false },
                                     // suspects：本段开始怀疑自己怀孕；confirmed：本段通过验孕/就医/被告知确认怀孕；father_known：本段确认了孩子父亲
      "pregnancy_end": null,         // 本段发生分娩、流产、人流，或把卵子/受精卵/胚胎取出（不论是否受精、是否已经着床；没怀孕时取卵也算），或用其他手段终止怀孕：
                                     //   {"type": "birth 分娩 | miscarriage 流产 | abortion 人流/药流/其他手段终止 | removal 取出卵子、受精卵或胚胎", "time": "YYYY-MM-DD HH:mm"}
      "wash": null,                  // 本段把她阴道/子宫里的精液彻底清掉（冲洗、灌洗、洗子宫、用器具吸出、抠出等）：{"time": "YYYY-MM-DD HH:mm"}；只擦拭外阴、普通洗澡不算
      "effects": [],                 // 本段她用了会影响怀孕的药物、道具或法术（包括剧情里虚构的，如受孕药、排卵药、多子丹、避孕药水），每样一项：
                                     //   {"name": "名字", "effect": "fertility_up 更容易受精 | fertility_down 更难受精 | implant_up 更容易着床 | implant_down 更难着床 | multiple_up 更容易多胎 | ovulate 排卵药/促使排卵",
                                     //    "strength": "weak 轻微 | medium 明显 | strong 很强 | absolute 剧情里说必定生效", "time": "YYYY-MM-DD HH:mm"}
                                     //   紧急避孕药、长期避孕（短效避孕药、节育器等）有专门的键，不要写在这里
      "exam": null,                  // 本段她接受了能看到体内情况的检查（医生检查、B超、验血，高科技扫描仪，魔法探测，或其他等效手段）：{"time": "YYYY-MM-DD HH:mm"}；只是问诊、聊天不算
      "breastfeeding": null,         // 本段明确开始哺乳 true / 明确停止哺乳、回奶 false；未提及 null
      "zones": []                    // {{ZONES_RULE}}
    }
  ],
  "note": ""                         // 40 字以内的事件摘要
}

判定细则：
- 只有明确写出“射在里面/内射/灌满/中出”等才算 inside 及以上；“拔出来射”“射在肚子上”=outside；只写了做爱但看不出射在哪=unknown。
- 前戏、只插入未射精 → ejaculation 填 none（仍要记录这次行为，脚本会计算前列腺液风险）。
- 把精液倒进/注入/推进阴道或宫颈（不论她自己做还是别人帮她，也不论精液装在杯子、注射器、瓶子、避孕套里还是射在身上后用手指推进去）→ act 填 insemination，不需要有性交。先射在体外、再推进去时记两条：一条原来的性行为（outside），一条 insemination（量按推进去的估计）。
- 倒入的液体里含有精液才记录，量按其中的精液估计；只有水、润滑液、药水等不含精液的液体，一律不记录。
- aware 只看接受方本人当时知不知道精液进了体内；她事后才发现的，这一次仍填 false。
- 用水、药液等把体内的精液冲掉、洗掉、吸出来，写在 subjects 的 wash（不要记成 insemination）。
- 接受方不是【追踪对象】的行为一律不记录；多个追踪对象各自的行为分别记录，target 不要写错人。
- 回忆、梦境、幻想、计划、假设、他人转述的过去事件，以及【时间锚点】之前已发生的事件，一律不记录。
- 不要根据常识“补全”没写出来的性行为。`,
  zonesOn: '该追踪对象身体部位被刺激时记录 [{"part":"部位名","level":1|2|3}]，1=短暂/隔衣，2=直接持续刺激，3=反复刺激或与高潮直接相关；同一部位只写一次',
  zonesOff: '固定输出 []',
  schema: {
    type: 'object',
    properties: {
      now: { type: ['string', 'null'] },
      elapsed_hours: { type: 'number' },
      events: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            target: { type: 'string' },
            time: { type: ['string', 'null'] },
            partner: { type: 'string' },
            species: { type: 'string' },
            act: { type: 'string', enum: ['vaginal', 'anal', 'oral', 'manual', 'insemination', 'other'] },
            ejaculation: { type: 'string', enum: ['uterus', 'deep', 'inside', 'vulva', 'outside', 'none', 'unknown'] },
            count: { type: 'integer' },
            volume: { type: 'string', enum: ['small', 'normal', 'large', 'huge', 'unknown'] },
            volume_ml: { type: ['number', 'null'] },
            semen_age_hours: { type: ['number', 'null'] },
            condom: { type: 'string', enum: ['none', 'intact', 'broken', 'removed'] },
            after: { type: 'string', enum: ['none', 'washed', 'retained'] },
            aware: { type: 'boolean' },
            repeat_daily_until: { type: ['string', 'null'] },
          },
          required: ['target', 'time', 'partner', 'species', 'act', 'ejaculation', 'count', 'volume', 'volume_ml', 'semen_age_hours', 'condom', 'after', 'aware', 'repeat_daily_until'],
          additionalProperties: false,
        },
      },
      subjects: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            emergency_contraception: {
              anyOf: [{ type: 'null' }, { type: 'object', properties: { time: { type: ['string', 'null'] }, type: { type: 'string' } }, required: ['time', 'type'], additionalProperties: false }],
            },
            contraception_change: { type: ['string', 'null'] },
            awareness: {
              type: 'object',
              properties: { suspects: { type: 'boolean' }, confirmed: { type: 'boolean' }, father_known: { type: 'boolean' } },
              required: ['suspects', 'confirmed', 'father_known'],
              additionalProperties: false,
            },
            pregnancy_end: {
              anyOf: [{ type: 'null' }, { type: 'object', properties: { type: { type: 'string' }, time: { type: ['string', 'null'] } }, required: ['type', 'time'], additionalProperties: false }],
            },
            wash: {
              anyOf: [{ type: 'null' }, { type: 'object', properties: { time: { type: ['string', 'null'] } }, required: ['time'], additionalProperties: false }],
            },
            effects: {
              type: 'array',
              items: {
                type: 'object',
                properties: { name: { type: 'string' }, effect: { type: 'string', enum: ['fertility_up', 'fertility_down', 'implant_up', 'implant_down', 'multiple_up', 'ovulate'] }, strength: { type: 'string', enum: ['weak', 'medium', 'strong', 'absolute'] }, time: { type: ['string', 'null'] } },
                required: ['name', 'effect', 'strength', 'time'],
                additionalProperties: false,
              },
            },
            exam: {
              anyOf: [{ type: 'null' }, { type: 'object', properties: { time: { type: ['string', 'null'] } }, required: ['time'], additionalProperties: false }],
            },
            breastfeeding: { type: ['boolean', 'null'] },
            zones: {
              type: 'array',
              items: { type: 'object', properties: { part: { type: 'string' }, level: { type: 'integer' } }, required: ['part', 'level'], additionalProperties: false },
            },
          },
          required: ['name', 'emergency_contraception', 'contraception_change', 'awareness', 'pregnancy_end', 'wash', 'effects', 'exam', 'breastfeeding', 'zones'],
          additionalProperties: false,
        },
      },
      note: { type: 'string' },
    },
    required: ['now', 'elapsed_hours', 'events', 'subjects', 'note'],
    additionalProperties: false,
  },
};

function extractJson(raw) {
  let s = typeof raw === 'string' ? raw : raw && typeof raw === 'object' && 'content' in raw ? String(raw.content) : String(raw ?? '');
  s = s.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '');
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1];
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('解析模型没有返回 JSON');
  s = s.slice(a, b + 1);
  try {
    return JSON.parse(s);
  } catch (e) {
    const fixed = s
      .replace(/[“”]/g, '"')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/(["\d\]}]|true|false|null)(\s*,?)\s*\/\/[^\n]*$/gm, '$1$2')
      .replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(fixed);
  }
}

export { PARSER, extractJson };
