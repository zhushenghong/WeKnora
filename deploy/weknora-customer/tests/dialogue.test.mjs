import { cases } from './business-cases.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createApp, settings } from '../server.mjs';

// 固定公开样例的型号、编码和功率。检索与意图由样例提供，网关真实处理 SSE、会话和附件。
const originals = [
  ['小新24-ILL', '3C认证', '2023010901588227', [90, 135]],
  ['小新27-ILL', '3C认证', '2023010901588223', [90, 135]],
  ['Yoga27-IAH10', '3C认证', '2025010901746769', [135, 170]],
  ['Yoga27-IAH10', '无线电型号核准', '2024-22425', []],
].map(([model, kind, number, watts]) => ({
  model, kind, number, watts, stem: [model, kind, number].join('_'), issued: '2020-01-01', until: '2099-12-31',
}));
const [small, large, yoga, radio] = originals;
const products = [
  ['F0JY005SCD', small, 90, 'U7256V16G512WL-11Q', 5799],
  ['F0JW0002CD', large, 90, 'U7256V16G1TWL-11Q', 7299],
  ['F0JW004PCD', large, 90, 'U7256V16G512WL-11Q', 5999],
  ['F0J20018CD', yoga, 170, 'U9285H32G1TW11VX', 12499],
  ['F0J20019CD', yoga, 230, 'U9285H32G1TGW11VX', 15499],
];
const sheet = {
  id: 'table', knowledge_id: 'table', knowledge_base_id: 'public', knowledge_filename: '商品.xlsx',
  content: products.map(([code, e, power, suffix, price]) =>
    '| ' + [code, e.model + ' ' + suffix, power + 'W', price, '', e.model].join(' | ') + ' |').join('\n'),
};
const pdf = e => ({
  id: 'p' + e.number, knowledge_id: 'd' + e.number, knowledge_base_id: 'public',
  knowledge_filename: e.stem + '.pdf', content: e.model + ' 证书编号 ' + e.number,
});
const all = [sheet, ...originals.map(pdf)];
function reply(entry, extra = {}, refs = all) {
  const intent = {
    action: 'attach', model: entry.model, sku: '', kind: entry === radio ? 'SRRC' : '3C', watts: null, ...extra,
  };
  const ref = pdf(entry);
  const body = (intent.sku || '') + ' 证书编号 ' + entry.number + '。<kb doc="' +
    ref.knowledge_filename + '" chunk_id="' + ref.id + '" kb_id="public" />';
  return { refs, answer: 'CERT_INTENT ' + JSON.stringify(intent) + '\n' + body };
}
const both = () => reply(yoga, { kind: 'ALL' });
const correct = () => reply(yoga, { sku: 'F0J20018CD', watts: 170 });
const wrong = () => reply(yoga, { sku: 'F0J20019CD', watts: 230 });

async function listen(server, t) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}

async function gateway(t) {
  let fixture;
  const prompts = [];
  const upstream = await listen(createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    if (req.url.endsWith('/sessions'))
      return res.end(JSON.stringify({ success: true, data: { id: 'demo', sig: 'test' } }));
    prompts.push(JSON.parse(input).query);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const event of [
      { response_type: 'tool_result', data: { tool_name: 'knowledge_search', success: true, search_source: 'knowledge', web_count: 0 } },
      { response_type: 'references', knowledge_references: fixture.refs },
      { response_type: 'answer', content: fixture.answer },
      { response_type: 'complete', done: true, usage: { prompt_tokens: 500, completion_tokens: 100, total_tokens: 600 } },
    ]) res.write('data: ' + JSON.stringify(event) + '\n\n');
    res.end();
  }), t);
  const cfg = settings({ MODE: 'excel_pdf', SITE_ORIGIN: 'https://demo.invalid', PUBLIC_KBS: 'public',
    CHANNEL_ID: 'demo', EMBED_TOKEN: 'em_xxxxxxxxxxxxxxx' });
  const origin = await listen(createApp({ ...cfg, originals, upstream, perMinute: 1000, daily: 1000 }), t);
  async function ask(text, response, expected, conversation) {
    fixture = response;
    const r = await fetch(origin + '/ask', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: cfg.origin },
      body: JSON.stringify({ text, conversation }),
    });
    const data = await r.json();
    assert.equal(r.status, 200, text);
    assert.doesNotMatch(JSON.stringify(data), /CERT_INTENT|knowledge_|chunk_id|excluded|lastNumbers|"pending"|"state"/u);
    assert.deepEqual((data.attachments || []).map(a => a.number).sort(), expected.map(e => e.number).sort(),
      text + ' → ' + data.text);
    for (const file of expected) assert.ok(data.text.includes(file.number));
    return data;
  }
  return { ask, prompts };
}

test('客户撤回群聊里的旧型号，再次下载只沿用改正后的商品', async t => {
  const { ask, prompts } = await gateway(t);
  const q = '【转发采购群】“小新 24-ILL 的 3C”这条作废！改要小新 27-ILL 的 3C，别发 24 寸的。';
  const first = await ask(q, reply(large), [large]);
  await ask('麻烦再发一次', reply(large), [large], first.conversation);
  assert.doesNotMatch(prompts.at(-1), /24-ILL|作废/);
  await ask(q, reply(small), []);
  await ask(q + '只发文字，别给附件。', reply(large), []);
});

test('换货号后从商品行核对模型补出的系列，不沿用错误功率或放宽成系列证书', async t => {
  const { ask, prompts } = await gateway(t);
  const first = await ask('Yoga 27-IAH10 F0J20019CD，230W，可以用这份3C吗？', wrong(), []);
  const q = '我把尾号记反了。实际要的是 F0J20018CD，电源 170W，麻烦把这台的 3C 证书发我。';
  const second = await ask(q, correct(), [yoga], first.conversation);
  assert.doesNotMatch(prompts.at(-1), /F0J20019CD|230W/);
  await ask('刚才那份再来一次', correct(), [yoga], second.conversation);
  assert.match(prompts.at(-1), /F0J20018CD/);
  await ask('铭牌其实是二百三十瓦', correct(), [], second.conversation);
  await ask('那把3C发来', correct(), [], second.conversation);
  await ask(q, reply(small, { sku: 'F0J20018CD', watts: 170 }), []);
  await ask(q, { ...correct(), refs: [pdf(yoga)] }, []);
});

test('已发两类证书按顾客已保存的类别求差集，只能从本轮重新命中的原件补发', async t => {
  const { ask, prompts } = await gateway(t);
  const start = () => ask('Yoga 27-IAH10 的 3C 和无线电核准都有吗？两份都要，发原件。', both(), [yoga, radio]);
  const q = '上面两份我只存了一份。3C 我有了，缺的那份麻烦补发。';
  const first = await start();
  const next = await ask(q, reply(radio), [radio], first.conversation);
  assert.match(prompts.at(-1), /无线电/);
  await ask('刚才那份没收到，再发一下', reply(radio), [radio], next.conversation);
  await ask(q, reply(yoga), [], (await start()).conversation);
  await ask(q, both(), [], (await start()).conversation);
  await ask(q, reply(radio, {}, [pdf(yoga)]), [], (await start()).conversation);
  await ask(q, reply(radio), []);
  await ask('缺的那份再发一下', reply(radio), [], (await start()).conversation);
  await ask('无线电已经下载了，另一份帮我补发', reply(yoga), [yoga], (await start()).conversation);
});

const plain = answer => ({ answer, refs: [sheet] });
const fixtures = {
  小新24: reply(small), 小新27: reply(large), 瑜伽3C: reply(yoga), 无线电: reply(radio), 两种: both(),
  编码24: reply(small, { sku: 'F0JY005SCD', model: '' }), 集显: correct(), 独显: wrong(),
  文字: reply(radio, { action: 'text' }), 缺型号: reply(small, { action: 'clarify', model: '' }, []),
  对比: plain('F0J20019CD 带 RTX 4050 6GB 独立显卡，电源适配器为 230W；F0J20018CD 是集成显卡，电源适配器为 170W。独显款贵 3000 元。'),
  预算: plain('只能选 F0JW004PCD，27 英寸、512GB SSD，零售参考价 5999 元。要放弃 1TB 硬盘容量。'),
  本地: plain('不应调用模型。'),
};

test('业务题库中的每次提问都要检查附件集合与指定的回答要点', async t => {
  const { ask, prompts } = await gateway(t);
  const unique = new Set(cases.map(c => c.turns.map(step => step.text).join(' → ')));
  assert.ok(unique.size >= 100);
  assert.equal(unique.size, cases.length);
  for (const [index, { topic, turns }] of cases.entries()) {
    await t.test((index + 1) + ' ' + topic + ' ' + turns.at(-1).text, async () => {
      let conversation;
      for (const step of turns) {
        assert.ok(Object.hasOwn(fixtures, step.upstream));
        const before = prompts.length;
        const expected = step.numbers.map(n => originals.find(e => e.number === n));
        const data = await ask(step.text, fixtures[step.upstream], expected, conversation);
        if (step.upstream === '本地') assert.equal(prompts.length, before);
        for (const pattern of step.contains) assert.match(data.text, pattern);
        assert.ok(data.conversation || step === turns.at(-1), '中途丢失会话');
        conversation = data.conversation;
      }
    });
  }
});

test('跨访客隔离，补发不能忽略用户限制或依赖已经撤下的文件', async t => {
  const { ask, prompts } = await gateway(t);
  const start = () => ask('Yoga27-IAH10 所有证书', both(), [yoga, radio]);
  const a = await start();
  const b = await ask('小新24-ILL 3C', reply(small), [small]);
  const next = '3C我已经有了，请把剩下那份补发一下';
  await ask(next, reply(radio), [], b.conversation);
  await ask(next, reply(radio), [radio], a.conversation);
  for (const q of ['3C我有了，缺的那份节能证书补发一下', '3C我有了，剩下那份先不要发',
    '3C我有了，缺的那份只给编号，不发文件', '3C我有了，缺的那份给另一款机器用',
    '3C我有了，缺的那份发下，两百三十瓦的', '3C我有了，缺的那份请发检测报告']) {
    await ask(q, reply(radio), [], (await start()).conversation);
  }
  const raw = '我已经拿到3C了，麻烦帮我把另一份传过来';
  await ask(raw, reply(radio), [radio], (await start()).conversation);
  assert.ok(prompts.at(-1).includes(raw), '模型需看到顾客原话');
  const missing = await start();
  await ask(next, reply(radio, {}, [pdf(yoga)]), [], missing.conversation);
});

test('换成同一款的商品编码不能绕过排除条件，原句里明确拒绝附件时不能因改口截掉限制', async t => {
  const { ask } = await gateway(t);
  await ask('小新24-ILL不是我要的，换成 F0JY005SCD 的3C证书', fixtures.编码24, []);
  await ask('只需要文字，之前小新24-ILL说错了，改要小新27-ILL的3C', reply(large), []);
  await ask('不需要PDF，小新24-ILL记错了，改成小新27-ILL的3C', reply(large), []);
  await ask('小新24-ILL记错了，改成小新27-ILL的3C，电源230W', reply(large), []);
});

test('真实问答评测逐轮校验文字、证书集合与下载内容，不回显临时链接', async () => {
  const { evaluate } = await import('./evaluate.mjs');
  const { createHash } = await import('node:crypto');
  const file = Buffer.from('%PDF-1.4\ndemo');
  const checksums = { [small.number]: createHash('sha256').update(file).digest('hex') };
  const step = { text: '小新24-ILL证书', numbers: [small.number], contains: [/小新/u] };
  const scenario = { topic: '示例', turns: [step, step] };
  const reply = { text: '小新 证书编号 ' + small.number, conversation: 'private-session',
    attachments: [{ number: small.number, id: '12345678-1234-1234-1234-123456789012' }] };
  const seen = [];
  const request = async (url, opts) => {
    if (url.endsWith('/ask')) {
      seen.push(JSON.parse(opts.body).conversation);
      return Response.json(reply);
    }
    assert.match(url, /\/download$/u);
    return new Response(file, { headers: { 'Content-Disposition': 'attachment', 'Content-Type': 'application/pdf' } });
  };
  const run = () => evaluate(scenario, 'http://127.0.0.1:18681', request, checksums, 0);
  assert.deepEqual(await run(), []);
  assert.deepEqual(seen, [undefined, 'private-session']);
  checksums[small.number] = 'different';
  assert.match((await run()).join(), /原件/u);
  reply.attachments = [];
  assert.match((await run()).join(), /附件/u);
  reply.text = '不匹配';
  const failures = (await run()).join();
  assert.match(failures, /正文/u);
  assert.doesNotMatch(failures, /private-session|12345678/u);
});

test('明确改口只给新商品时继承所求证种，不带旧编码和功率，未指定新商品先追问', async t => {
  const { ask, prompts } = await gateway(t);
  const start = () => ask('F0J20018CD 的170W 3C证书', correct(), [yoga]);
  const a = await start();
  const b = await ask('刚才我说错了，换成小新27-ILL', reply(large), [large], a.conversation);
  assert.match(prompts.at(-1), /3C/);
  assert.doesNotMatch(prompts.at(-1), /170W|F0J20018CD/);
  const c = await ask('不要这个了，换另一款', reply(large), [], b.conversation);
  assert.match(c.text, /型号|编码/);
  await ask('小新 24-ILL', reply(small), [small], c.conversation);
  await ask('换成小新27-ILL 的价格呢', reply(large), [], (await start()).conversation);
  await ask('换成小新27-ILL，不用发证书', reply(large), [], (await start()).conversation);
  await ask('我说错了，换成F0J20019CD', wrong(), [], (await start()).conversation);
});

test('明确指出缺的是哪张时不能把它当成已收，未核实用户意思不反向补发', async t => {
  const { ask } = await gateway(t);
  const start = () => ask('Yoga27-IAH10 的两种证书都要', both(), [yoga, radio]);
  const q = '我缺的那份是3C，麻烦补发';
  await ask(q, reply(yoga), [yoga], (await start()).conversation);
  await ask(q, reply(radio), [], (await start()).conversation);
  await ask('另一份我没收到3C，麻烦补发', reply(radio), [], (await start()).conversation);
  await ask('我有无线电，缺的那份是3C，发我一下', reply(yoga), [yoga], (await start()).conversation);
});

const catalogue = { ...sheet, content: [
  '| F0K20069CD | 联想 小新Pro 27-IWC C532016G1TWLG-11Q | Core 5 320 / 16GB / 1TB SSD | 7699 | | |',
  '| F0JY005SCD | 联想 小新 24-ILL U7256V16G512WL-11Q | 16GB / 512GB SSD / 90W | 5799 | | 小新24-ILL |',
  '| F0JW004PCD | 联想 小新 27-ILL U7256V16G512WL-11Q | 16GB / 512GB SSD / 深空 / 90W | 5999 | | 小新27-ILL |',
  '| F0JW0002CD | 联想 小新 27-ILL U7256V16G1TWL-11Q | 16GB / 1TB SSD / 深空 / 90W | 7299 | | 小新27-ILL |',
  '| F0J20019CD | 联想 Yoga 27-IAH10 U9285H32G1TGW11VX | 32GB / RTX 4050 / 230W | 15499 | | Yoga27-IAH10 |',
  '| F0J20018CD | 联想 Yoga 27-IAH10 U9285H32G1TW11VX | 32GB / 集成显卡 / 170W | 12499 | | Yoga27-IAH10 |',
].join('\n') };
const lookup = { refs: [catalogue], answer: '猜测其他商品，参考价 9999 元。' };

test('含糊问价先选系列再选配置，价格、参数、证书复用同一件已确认商品', async t => {
  const { ask, prompts } = await gateway(t);
  const a = await ask('小新一体机多少钱', lookup, []);
  assert.equal(a.choices?.length, 3);
  assert.doesNotMatch(JSON.stringify(a), /9999|5799|7299|5999|F0JW/u);
  const b = await ask('27的', lookup, [], a.conversation);
  assert.equal(b.choices.length, 2);
  const ordinary = b.choices.findIndex(label => /27-ILL/u.test(label));
  assert.ok(ordinary >= 0);
  const c = await ask('第' + (ordinary + 1) + '款', lookup, [], b.conversation);
  assert.ok(c.choices.some(label => /512GB/u.test(label)));
  assert.equal(prompts.length, 1);
  const d = await ask('1T的', lookup, [], c.conversation);
  assert.match(d.text, /F0JW0002CD.*7299/su);
  assert.doesNotMatch(d.text, /9999|5999/u);
  assert.match(prompts.at(-1), /F0JW0002CD.*多少钱/su);
  const e = await ask('内存多大', lookup, [], d.conversation);
  assert.match(e.text, /16GB/u);
  assert.match(prompts.at(-1), /F0JW0002CD/u);
  await ask('3C证书发我', reply(large, { sku: 'F0JW0002CD' }, [catalogue, pdf(large)]), [large], e.conversation);
  assert.match(prompts.at(-1), /F0JW0002CD/u);
});

test('简称、错字和口述尺寸只用于建议，确认后才按完整系列核对证书', async t => {
  const { ask, prompts } = await gateway(t);
  for (const name of ['小心24寸', '小新二十四寸', '小新24-1LL', '小新 24']) {
    const first = await ask(name + '的3C证书', reply(small), []);
    assert.equal(first.choices?.length, 1, name);
    assert.match(first.choices[0], /小新24-ILL/u);
    assert.doesNotMatch(first.text, /202301/u);
    await ask('是的', reply(small), [small], first.conversation);
    assert.match(prompts.at(-1), /小新24-ILL.*3C/u);
  }
  const x = await ask('小心24的3C证书，只要编号不要附件', reply(small), []);
  await ask('确认', reply(small), [], x.conversation);
  assert.match(prompts.at(-1), /不要附件/u);
});

test('确认仅对当前访客有效，拒绝、换商品或资料已撤下都不沿用旧候选', async t => {
  const { ask, prompts } = await gateway(t);
  const start = () => ask('上次看的联想27寸，带独显的', lookup, []);
  const a = await start();
  assert.match(a.choices?.[0] || '', /RTX ?4050/u);
  const b = await ask('对，就是这个，多少钱？', lookup, [], a.conversation);
  assert.match(b.text, /15499/u);
  await ask('换成小新 24-ILL 的3C', reply(small), [small], b.conversation);
  assert.doesNotMatch(prompts.at(-1), /F0J20019CD/u);
  const other = await start();
  await ask('是的', reply(yoga), []);
  assert.doesNotMatch(prompts.at(-1), /F0J20019CD/u);
  const rejected = await ask('都不是', lookup, [], other.conversation);
  assert.match(rejected.text, /尺寸|型号/u);
  await ask('是的', reply(yoga), [], rejected.conversation);
  assert.doesNotMatch(prompts.at(-1), /F0J20019CD/u);
  const stale = await ask('对，多少钱', { refs: [sheet], answer: '9999 元' }, [], (await start()).conversation);
  assert.doesNotMatch(stale.text, /9999|15499/u);
});

test('选项以本轮公开表格为准，不能从分析文本、外库或模型猜测生成', async t => {
  const { ask } = await gateway(t);
  for (const refs of [[], [{ ...catalogue, knowledge_base_id: 'other' }],
    [{ ...sheet, content: '没有匹配结果' }, { ...catalogue, id: 'analysis_table' }]]) {
    const data = await ask('小心24寸多少钱', { refs, answer: '小新 24-ILL 9999 元' }, []);
    assert.equal(data.choices, undefined);
    assert.doesNotMatch(data.text, /9999/u);
  }
  const legacy = { ...sheet, content: '| AIO | F0JY005SCD | 小新 24-ILL U7256V16G512WL-11Q | 16GB/90W_89电源适配器/灰 | 5799 | 是 |' };
  const named = { ...sheet, content: '商品编码: F0JY005SCD,商品名称: 联想 小新 24-ILL,配置描述: 16GB / 90W,价格（元）: 5799,认证型号: 小新24-ILL' };
  for (const ref of [legacy, named]) {
    const a = await ask('小新24多少钱', { refs: [ref], answer: '请确认。' }, []);
    assert.equal(a.choices?.length, 1);
    const b = await ask('对', { refs: [ref], answer: '5999 元' }, [], a.conversation);
    assert.match(b.text, /5799/u);
  }
});

test('口误接近的名称仅建议，不能把相同尺寸的陌生系列或不同功率当成目标', async t => {
  const { ask, prompts } = await gateway(t);
  const near = await ask('Yogo 27寸独显多少钱', lookup, []);
  assert.equal(near.choices?.length, 1);
  assert.match(near.choices[0], /Yoga27-IAH10/u);
  const other = await ask('ThinkPad 27寸多少钱', lookup, []);
  assert.equal(other.choices, undefined);
  const pending = await ask('联想27寸的独显，发3C证书', lookup, []);
  const no = await ask('确认，但电源170W', correct(), [], pending.conversation);
  assert.match(no.text, /核对|功率/u);
  await ask('是的', correct(), [], no.conversation);
  assert.doesNotMatch(prompts.at(-1), /F0J20019CD/u);
});

test('先按系列拿证，再问价格需选配置；改价后只展示最新一行，拒绝选择不能继承旧价格', async t => {
  const { ask } = await gateway(t);
  const first = await ask('小新27寸的3C证书', lookup, []);
  const s = await ask('小新27-ILL', reply(large), [large], first.conversation);
  const price = await ask('多少钱', lookup, [], s.conversation);
  assert.equal(price.choices?.length, 2);
  const refreshed = { ...lookup, refs: [{ ...catalogue, content: catalogue.content.replace('5999', '6199') }] };
  const final = await ask('512的', refreshed, [], price.conversation);
  assert.match(final.text, /6199/u);
  assert.doesNotMatch(final.text, /5999|9999/u);
});

test('多轮筛选保留原问题，复合条件和带改口的新商品不确认上一款', async t => {
  const { ask, prompts } = await gateway(t);
  const a = await ask('小新一体机多少钱', lookup, []);
  const b = await ask('要27寸普通版', lookup, [], a.conversation);
  assert.equal(b.choices?.length, 2);
  assert.match(b.text, /小新27-ILL/u);
  assert.doesNotMatch(JSON.stringify(b), /小新Pro/u);
  const c = await ask('第二个', lookup, [], b.conversation);
  assert.match(c.text, /7299/u);
  const d = await ask('小新24的3C', lookup, [], c.conversation);
  const e = await ask('不是，换成Yoga 27的3C证书', lookup, [], d.conversation);
  assert.ok(e.choices?.every(label => label.includes('Yoga')));
  await ask('嗯', reply(yoga), [yoga], e.conversation);
  assert.doesNotMatch(prompts.at(-1), /24-ILL/u);
});

test('没有编码的样例也能按完整名称查价，精确编码、询库存和预算推荐仍走原流程', async t => {
  const { ask, prompts } = await gateway(t);
  const row = { ...sheet, content: '| | 联想 小新Air14 2026 Ultra5-226V 16G 512G 25CD | Ultra 5 226V / 16GB / 512GB / 深空灰 | 5200 | 含税 | |' };
  const air = { refs: [row, catalogue], answer: '参考价 9999 元。' };
  const a = await ask('小新air14多少钱', air, []);
  assert.equal(a.choices?.length, 1);
  const b = await ask('对', air, [], a.conversation);
  assert.match(b.text, /5200/u);
  assert.match(prompts.at(-1), /25CD/u);
  const count = prompts.length;
  assert.match((await ask('小新27有现货吗', lookup, [])).text, /销售/u);
  assert.equal(prompts.length, count);
  for (const q of ['小新一体机预算6000求推荐', 'F0JY005SCD 小新24多少钱', '小新 27 和 Pro 版屏幕有何区别？']) {
    const data = await ask(q, lookup, []);
    assert.equal(data.choices, undefined);
    assert.equal(prompts.at(-1), q);
  }
});

test('空格和标点不能造成尺寸与证种粘连，独显版不得借用同系列的低功率证书', async t => {
  const { ask, prompts } = await gateway(t);
  for (const raw of ['小新 24 3C证书', '小心24寸，发我三C认证', '小新24-1LL 3C证书']) {
    const q = await ask(raw, lookup, []);
    assert.equal(q.choices?.length, 1, raw);
    await ask('第1款', reply(small), [small], q.conversation);
    assert.match(prompts.at(-1), /小新24-ILL.*3C/u);
  }
  const a = await ask('瑜伽27寸独显的3C', lookup, []);
  assert.equal(a.choices?.length, 1);
  await ask('对', { ...wrong(), refs: [catalogue, pdf(yoga)] }, [], a.conversation);
  assert.match(prompts.at(-1), /F0J20019CD/u);
});

test('点选系列下的多种配置时不自动确认某一台，拒收附件后不能靠简单确认恢复发放', async t => {
  const { ask } = await gateway(t);
  const q = await ask('小新27的价格', lookup, []);
  const pending = await ask('是的', lookup, [], q.conversation);
  assert.equal(pending.choices.length, 2);
  const first = await ask('小新24的3C', lookup, []);
  const stop = await ask('对，但不要发附件', reply(small), [], first.conversation);
  await ask('确认', reply(small), [], stop.conversation);
});

test('手机卡片只列不同配置，共同型号和内存仍显示，客户能看懂每个选项', async t => {
  const { ask } = await gateway(t);
  const a = await ask('小新27寸普通版多少钱', lookup, []);
  assert.match(a.text, /小新27-ILL.*16GB/su);
  assert.deepEqual(a.choices, ['512GB', '1TB']);
});

test('尺寸筛选不能确认尚未展示的型号，未确定商品时可以改为按用途推荐', async t => {
  const { ask, prompts } = await gateway(t);
  const rows = ['24-ILL', '24-IWC', '27-ILL', '27-IWC', '32-IPH'].map((model, i) =>
    '| F0JY005' + i + 'CD | 小新 ' + model + ' | 16GB | 5200 | | |').join('\n');
  const largeList = { refs: [{ ...sheet, content: rows }], answer: '已找到' };
  const a = await ask('小新一体机多少钱', largeList, []);
  assert.ok(a.choices.includes('32 英寸'));
  const b = await ask('32寸', largeList, [], a.conversation);
  assert.match(b.choices?.[0] || '', /32-IPH/u);
  const c = await ask('不确定，帮我推荐', largeList, [], b.conversation);
  assert.match(c.text, /预算.*用途/u);
  assert.equal(prompts.length, 1);
});

test('带显卡的英文简称和尺寸不能拼成编码，明确型号和货号遇到候选时优先处理', async t => {
  const { ask, prompts } = await gateway(t);
  const q = await ask('Yoga 27 RTX4050 多少钱', lookup, []);
  assert.equal(q.choices?.length, 1);
  assert.match(q.choices[0], /RTX 4050/u);
  await ask('换成 F0J20018CD 170W 的3C证书', correct(), [yoga], q.conversation);
  assert.match(prompts.at(-1), /F0J20018CD/u);
});

test('从多项里选择型号后，再补发不同证种不能忘记上一轮收到了哪些证书', async t => {
  const { ask } = await gateway(t);
  const a = await ask('瑜伽27寸3C和无线电证书都要', lookup, []);
  const b = await ask('是的', both(), [yoga, radio], a.conversation);
  await ask('3C我有了，缺的那份麻烦补发', reply(radio), [radio], b.conversation);
});

test('旧表的空格和下划线两种处理器写法都要展示，回答 U7 的只选 256V', async t => {
  const { ask } = await gateway(t);
  const legacy = { ...sheet, content: [
    '| AIO | F0JW004PCD | 小新 27-ILL U7256V16G512WL-11Q | CORE U7 256V/512GB M.2 PCIe 4.0 SSD/集成显卡/90W电源适配器/深空/16GB LPDDR5X 8533 MOP内存 | 5999 | 是 |',
    '| AIO | F0JW0000CD | 小新 27-ILL U5226V16G512WL-11Q | CORE_U5_226V/16GB LPDDR5X 8533内存/512GB M.2 PCIe 4.0 SSD/集成显卡/90W_89电源适配器/深空 | 6299 | 是 |',
  ].join('\n') };
  const response = { refs: [legacy], answer: '请确认' };
  const a = await ask('小新27寸普通版，512GB，深空色，多少钱？', response, []);
  assert.deepEqual(a.choices, ['Ultra 7 256V', 'Ultra 5 226V']);
  const b = await ask('U7的', response, [], a.conversation);
  assert.match(b.text, /F0JW004PCD.*5999/su);
  const c = await ask('这台内存多大？', response, [], b.conversation);
  assert.match(c.text, /16GB/u);
  assert.doesNotMatch(c.text, /SSD|电源适配器/u);
  const d = await ask('小新27寸 U5 的多少钱', response, []);
  assert.equal(d.choices.length, 1);
  assert.match(d.choices[0], /Ultra 5 226V/u);
});
