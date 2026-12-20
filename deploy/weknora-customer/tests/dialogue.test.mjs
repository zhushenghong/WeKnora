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
      { response_type: 'complete', done: true },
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
