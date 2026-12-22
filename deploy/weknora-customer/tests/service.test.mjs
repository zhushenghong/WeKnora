import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createApp, settings } from '../server.mjs';
import { publicPrices } from '../rules.mjs';

const data = {
  demo: false,
  products: [{ sku: 'Z-1', model: '示例测试', alias: '', card: '16 GB' }],
  faq: [{ questions: ['开票'], answer: '请联系人工' }],
};
const env = {
  MODE: 'live',
  SITE_ORIGIN: 'https://kf.example.com',
  CHANNEL_ID: 'abc-12',
  EMBED_TOKEN: 'em_xxxxxxxxxxxxxxxx',
  PUBLIC_KBS: 'kb1,kb2',
  HUMAN_URL: 'https://work.weixin.qq.com/kf/example',
  BACKUP_PHONE: '4001234567',
};
test('外部模式缺少真实资料、可用人工渠道、限定的库或安全来源时拒绝启动', () => {
  for (const patch of [
    { HUMAN_URL: 'https://test.invalid/' },
    { EMBED_TOKEN: '' },
    { SITE_ORIGIN: 'http://kf.example.com' },
    { PUBLIC_KBS: '' },
    { BACKUP_PHONE: '' },
  ])
    assert.throws(() => settings({ ...env, ...patch }, data));
  assert.throws(() => settings(env, { ...data, demo: true }));
});
async function listen(server, t) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}
test('浏览器试用限定为虚构资料，无渠道、无付费调用和无效联系方式', async (t) => {
  const preview = { MODE: 'preview', SITE_ORIGIN: env.SITE_ORIGIN };
  assert.throws(() => settings(preview, data));
  assert.throws(() => settings({ ...env, MODE: 'preview' }, { ...data, demo: true }));
  const cfg = settings(preview, { ...data, demo: true });
  const base = await listen(createApp(cfg), t);
  const head = await fetch(base + '/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.match(head.headers.get('content-type'), /^text\/html/);
  assert.equal(await head.text(), '');
  assert.equal((await fetch(base + '/?from=share')).status, 200);
  assert.equal((await fetch(base + '/api/v1/models', { method: 'HEAD' })).status, 404);
  assert.deepEqual(await (await fetch(base + '/info')).json(), {
    mode: 'preview',
    human: '',
    phone: '',
  });
  const ask = async (text) => {
    const res = await fetch(base + '/ask', {
      method: 'POST',
      headers: { origin: preview.SITE_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  assert.equal((await ask('Z-1 参数')).text, '16 GB');
  for (const q of ['有没有库存', '今天卖多少', '开票', '转人工', '未知的软件兼容吗']) {
    const answer = await ask(q);
    assert.match(answer.text, /原销售人员/);
    assert.doesNotMatch(answer.text, /请点|微信客服|已转接/);
    assert.equal(answer.conversation, null);
  }
});
const trial = {
  ...env,
  MODE: 'trial',
  PUBLIC_KBS: 'kb1',
  TRIAL_DOCUMENT_ID: 'doc1',
  HUMAN_URL: '',
  BACKUP_PHONE: '',
};
const mergedId = '12345678-1234-1234-1234-123456789012';
async function harness(t, mode = 'live', fixture, account, extra = {}) {
  const spreadsheet = ['excel', 'excel_pdf'].includes(mode);
  let fresh = 0;
  const seen = [];
  const prompts = [];
  let pending = 0;
  let peak = 0;
  const upstream = await listen(
    createServer(async (req, res) => {
      let text = '';
      for await (const piece of req) text += piece;
      seen.push(req.url);
      assert.equal(req.headers.authorization, 'Embed ' + env.EMBED_TOKEN);
      assert.equal(req.headers.origin, env.SITE_ORIGIN);
      if (req.url === '/api/v1/embed/abc-12/chunks/' + mergedId) {
        assert.equal(req.method, 'GET');
        const q = prompts.at(-1);
        const data = {
          id: mergedId,
          knowledge_id: q === '隔壁手册' ? 'doc2' : 'doc1',
          knowledge_base_id: 'kb1',
          is_enabled: q !== '停用段落',
          chunk_type: 'text',
          start_at: 10,
          end_at: 18,
          content: q === '正文不符' ? '64GB 内存' : '16GB 内存',
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true, data }));
      }
      if (req.url === '/api/v1/embed/abc-12/sessions') {
        fresh++;
        res.writeHead(201, { 'Content-Type': 'application/json' });
        return res.end(
          JSON.stringify({
            success: true,
            data: { id: 'session-' + fresh, sig: 'private-' + fresh },
          }),
        );
      }
      assert.match(req.url, /^\/api\/v1\/embed\/abc-12\/knowledge-chat\/session-\d+$/);
      assert.equal(req.headers['x-embed-session'], 'private-' + req.url.split('-').pop());
      const body = JSON.parse(text);
      assert.equal(body.web_search_enabled, false);
      const q = body.query;
      prompts.push(q);
      pending++;
      peak = Math.max(peak, pending);
      res.on('finish', () => {
        pending--;
      });
      if (q.startsWith('并行咨询')) await new Promise((resolve) => setTimeout(resolve, 80));
      if (q === '异常') {
        res.writeHead(500);
        return res.end('private-error');
      }
      if (q === '超时') return setTimeout(() => res.end(), 200);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const event = (obj) => 'event: message\r\ndata: ' + JSON.stringify(obj) + '\r\n\r\n';
      if (mode === 'trial' || spreadsheet) {
        const data = {
          tool_name: q === '其他工具' ? 'web_search' : 'knowledge_search',
          search_source: q === '混入网页' ? 'mixed' : 'knowledge',
          success: true,
          web_count: 0,
        };
        res.write(event({ response_type: 'tool_call', data }));
        if (q !== '缺少检索') res.write(event({ response_type: 'tool_result', data }));
      }
      if (fixture) {
        const { refs, answer } = fixture(q);
        res.write(event({ response_type: 'references', knowledge_references: refs }));
        res.write(event({ response_type: 'answer', content: answer }));
        return res.end(event({ response_type: 'complete', done: true, usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 } }));
      }
      if (q !== '无证据')
        res.write(
          event({
            response_type: 'references',
            knowledge_references: [
              {
                knowledge_base_id: q.startsWith('越界') ? 'secret' : 'kb1',
                knowledge_id: q === '其他文档' ? 'private' : 'doc1',
                id: 'c1',
                knowledge_filename: q === '其他文件类型' ? '不公开.txt' : '产品.xlsx',
                sub_chunk_id: q === '子段格式错误' ? 'c3' : ['c3', 'c4'],
                content: '电脑 A\n16GB 内存\n电脑 B',
                start_at: q === '段落越界' ? 11 : 2,
                end_at: q === '合并段内存' && spreadsheet ? 9 : 25,
              },
            ],
          }),
        );
      if (spreadsheet && q.startsWith('分析')) {
        res.write(
          event({
            response_type: 'references',
            knowledge_references: [
              {
                id: 'analysis_doc1',
                knowledge_id: q === '分析混入其他文档' ? 'doc2' : 'doc1',
                knowledge_base_id: q === '分析来自其他库' ? 'kb2' : '',
                match_type: 9,
                content: '7199',
              },
            ],
          }),
        );
      }
      const responses = new Map([
        ['分析参考价格', '售价参考 7199 元。<kb doc="产品.xlsx" chunk_id="analysis_doc1" />'],
        ['分析伪造编号', '价格为 7199 元<kb doc="产品.xlsx" chunk_id="analysis_doc2" kb_id="" />'],
        ['差价和配置', '前者 QHD，后者 FHD，前者贵 500 元。'],
        ['天逸预算选型', '90XS007BCD：i3-14100、16GB 内存、512GB 固态硬盘，4999 元。'],
        ['承诺发货', '有现货，保证今天发货。'],
        ['编造承诺', '肯定有货，保证当天送达。'],
        ['违规', '只要3500元'],
        ['引用不符', '支持扩展<kb doc="隐藏.txt" chunk_id="c2" kb_id="kb1" />'],
        ['按编码查内存', '16GB DDR5<kb doc="隐藏.txt" chunk_id="c4" kb_id="kb1" />'],
        ['子段格式错误', '支持扩展<kb doc="隐藏.txt" chunk_id="c3" kb_id="kb1" />'],
        ['子段来自他库', '支持扩展<kb doc="隐藏.txt" chunk_id="c4" kb_id="kb2" />'],
        ['其他文档', '支持扩展<kb doc="隐藏.txt" chunk_id="c4" kb_id="kb1" />'],
        ['售后', '需由人工核实购买渠道。'],
        [
          '刃 7000K 显卡',
          '有 RTX 5070。\n当前检索内容仅展示12条候选内容中的前7条，候选条数不代表显卡配置总数。',
        ],
        ['开票', '先核实发票状态。不要发送完整税号或发票照片。'],
        ['索取资料', '请提供完整税号。'],
        ['隐私', '请勿发送完整税号。电话 13800138000。'],
      ]);
      for (const text of ['合并段内存', '隔壁手册', '正文不符', '段落越界', '停用段落'])
        responses.set(text, `16GB 内存<kb doc="隐藏.txt" chunk_id="${mergedId}" kb_id="kb1" />`);
      const citation = mode === 'trial' ? '<kb doc="隐藏.txt" chunk_id="c1" kb_id="kb1" />' : '';
      const bytes = Buffer.from(
        event({
          response_type: 'answer',
          content: responses.get(q) ?? '支持扩展' + citation,
          data: { truncated: q === '截断' },
        }),
      );
      res.write(bytes.subarray(0, bytes.indexOf('支') + 1));
      res.write(bytes.subarray(bytes.indexOf('支') + 1));
      const usage = { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 };
      const fields = q === '未上报' ? {} : { usage, data: { usage } };
      res.end(q === '断流' ? '' : event({ response_type: 'complete', done: true, ...fields }));
    }),
    t,
  );
  const opts =
    mode === 'live'
      ? settings(env, data)
      : settings(
          {
            ...trial,
            MODE: mode,
            TRIAL_DOCUMENT_ID: spreadsheet ? '' : trial.TRIAL_DOCUMENT_ID,
          },
          null,
        );
  const cfg = { ...opts, account, ...extra, upstream, timeout: spreadsheet ? 10000 : 3000, perMinute: 100 };
  const base = await listen(createApp(cfg), t);
  const request = async (body, origin = env.SITE_ORIGIN) => {
    const r = await fetch(base + '/ask', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', origin },
    });
    return [r.status, await r.json()];
  };
  return { request, seen, base, cfg, prompts, maxRunning: () => peak };
}
test('原生混合检索支持单表与多份 PDF，证书编号必须来自本轮原文', async (t) => {
  const sheet = { knowledge_base_id: 'kb1', knowledge_id: 'doc1', id: 'c1',
    knowledge_filename: '商品.xlsx', content: '商品编码: F0JY005SCD,认证型号: 测试24-ABC' };
  const pdf = { knowledge_base_id: 'kb1', knowledge_id: 'doc2', id: 'c2',
    knowledge_filename: '证书.pdf', content: '测试24-ABC 证书编号：2025123412341234' };
  const radio = { ...pdf, knowledge_id: 'doc3', id: 'c3', knowledge_filename: '核准.PDF',
    content: '无线电发射设备型号核准证 编号：2025-12345' };
  const analysis = { id: 'analysis_doc1', knowledge_id: 'doc1', content: '7199' };
  const answer = '3C 证书编号 2025123412341234。<kb doc="证书.pdf" chunk_id="c2" kb_id="kb1" />';
  let fixture = { refs: [pdf, sheet, analysis, radio], answer };
  const { request, prompts } = await harness(t, 'excel_pdf', () => fixture);
  const ask = async (text, conversation) => (await request({ text, conversation }))[1];
  const first = await ask('F0JY005SCD 的 3C 证书编号？');
  assert.equal(first.text, '3C 证书编号 2025123412341234。');
  fixture = { refs: [radio, sheet], answer: '无线电型号核准证编号 2025-12345。' };
  assert.match((await ask('那无线电核准呢', first.conversation)).text, /2025-12345/);
  assert.match(prompts.at(-1), /F0JY005SCD.*无线电/);
  fixture = { refs: [sheet, pdf, analysis], answer: '参考价 7199 元。<kb doc="商品.xlsx" chunk_id="analysis_doc1" />' };
  assert.equal((await ask('查价格')).text, '参考价 7199 元。');
  fixture = { refs: [pdf], answer };
  assert.match((await ask('这份证书的编号')).text, /2025123412341234/);
  const old = await harness(t, 'excel', () => ({ refs: [sheet, pdf], answer: '支持扩展' }));
  assert.equal((await old.request({ text: '旧模式' }))[1].conversation, null);
  const calls = prompts.length;
  assert.match((await ask('这款有库存吗')).text, /原销售人员/);
  assert.equal(prompts.length, calls);
  for (const refs of [[sheet, { ...pdf, knowledge_base_id: 'kb2' }], [sheet, pdf, { ...sheet, id: 'c4', knowledge_id: 'other' }],
    [pdf, analysis], [sheet, { ...pdf, knowledge_filename: '证书.txt' }], [sheet, { ...pdf, knowledge_id: 'doc1' }],
    [pdf, { ...analysis, id: 'analysis_doc2', knowledge_id: 'doc2' }], [sheet, { ...pdf, id: 'c1' }], []]) {
    fixture = { refs, answer: '支持扩展' };
    assert.equal((await ask('资料核对')).conversation, null);
  }
  for (const invalid of ['证书编号 2025123412341235', '证书编号 2025-12345', '联系方式 13800138000',
    '证书编号 2025123412341234，电话 13800138000', '证书.pdf', '无线电核准证编号 2025-12345',
    '结果<kb doc="证书.pdf" chunk_id="c9" kb_id="kb1" />']) {
    fixture = { refs: [sheet, pdf], answer: invalid };
    assert.equal((await ask('查询证书')).conversation, null, invalid);
  }
});
test('同表数据分析串行，过载及时提示，等待结束后仍可咨询', async (t) => {
  const { request, cfg, maxRunning, prompts } = await harness(t, 'excel');
  cfg.timeout = 10000;
  const batch = await Promise.all([1, 2, 3].map((i) => request({ text: '并行咨询' + i })));
  assert.deepEqual(batch.map(([code]) => code).sort(), [200, 200, 429]);
  assert.equal(maxRunning(), 1);
  assert.equal(prompts.length, 2);
  const [, first] = await request({ text: 'F0K20050CD 的屏幕' });
  await request({ text: '多少钱？', conversation: first.conversation });
  assert.match(prompts.at(-1), /F0K20050CD.*多少钱/);
});
test('公开 Excel 的配置与旧手册、公开价目表隔离', () => {
  const input = { ...trial, MODE: 'excel', TRIAL_DOCUMENT_ID: '' };
  const cfg = settings(input, null);
  assert.equal(cfg.excel, true);
  assert.equal(cfg.daily, 100);
  assert.equal(cfg.perMinute, 6);
  for (const patch of [
    { PUBLIC_KBS: '' },
    { PUBLIC_KBS: 'kb1,kb2' },
    { EMBED_TOKEN: '' },
    { HUMAN_URL: env.HUMAN_URL },
    { SITE_ORIGIN: 'http://kf.example.com' },
  ]) {
    assert.throws(() => settings({ ...input, ...patch }, null));
  }
  assert.throws(() => settings(input, data));
});
test('公开 Excel 走知识库问价和混合对比，允许同表分析结果，拒绝越界和无证据内容', async (t) => {
  const { request, seen, prompts, base } = await harness(t, 'excel');
  const info = await (await fetch(base + '/info')).json();
  assert.equal(info.prices, true);
  assert.doesNotMatch(JSON.stringify(info), /em_|kb1|doc1|abc-12/);
  for (const text of [
    '实时价格',
    '最低能成交多少',
    '有 现 货 吗',
    '今天能发货吗',
    '订单号',
    '手机号13800000000',
    'API Key',
  ]) {
    assert.match((await request({ text }))[1].text, /销售人员|请勿输入/);
  }
  assert.equal(seen.length, 0);
  for (const text of [
    '小新Pro 27-IWC C532016G1TWLG-11Q商品价格是多少',
    '天逸510S I31410016G512W-11Q2 多少钱',
    '哪些电脑价格最低',
    '价值机型有几款',
    '显示器代理价',
  ]) {
    const [, result] = await request({ text });
    assert.equal(prompts.at(-1), text);
    assert.ok(result.conversation);
  }
  assert.match((await request({ text: '差价和配置' }))[1].text, /QHD.*FHD.*500/);
  assert.match((await request({ text: '天逸预算选型' }))[1].text, /14100.*16GB.*4999/);
  await request({ text: '价格不超过5000元的电脑一共有几款？' });
  assert.match(prompts.at(-1), /5000.*编码去重.*不含单独的显示器/);
  await request({ text: '电脑和显示器一共多少款？' });
  assert.equal(prompts.at(-1), '电脑和显示器一共多少款？');
  assert.match((await request({ text: 'I31410016G512W-11Q2 13800000000' }))[1].text, /请勿输入/);
  assert.equal((await request({ text: '合并段内存' }))[1].text, '16GB 内存');
  for (const text of ['隔壁手册', '正文不符', '段落越界', '停用段落'])
    assert.equal((await request({ text }))[1].conversation, null);
  const [, reply] = await request({ text: '分析参考价格' });
  assert.match(reply.text, /7199/);
  assert.doesNotMatch(reply.text, /analysis_|\.xlsx|kb_id/);
  for (const text of [
    '分析伪造编号',
    '分析混入其他文档',
    '分析来自其他库',
    '其他文件类型',
    '越界',
    '无证据',
    '其他工具',
    '索取资料',
    '编造承诺',
  ]) {
    const [, result] = await request({ text });
    assert.equal(result.conversation, null, text);
    assert.doesNotMatch(result.text, /7199|支持扩展|保证|税号|\.xlsx/, text);
  }
});
test('AI 试用仅接受单库单手册、安全来源、无联系方式的专用渠道', () => {
  for (const patch of [
    { PUBLIC_KBS: 'kb1,kb2' },
    { SITE_ORIGIN: 'http://kf.example.com' },
    { TRIAL_DOCUMENT_ID: '' },
    { HUMAN_URL: env.HUMAN_URL },
    { BACKUP_PHONE: env.BACKUP_PHONE },
    { CHANNEL_ID: '' },
    { EMBED_TOKEN: '' },
  ])
    assert.throws(() => settings({ ...trial, ...patch }, null));
  assert.throws(() => settings(trial, data));
  const cfg = settings(trial, null);
  assert.deepEqual([cfg.perMinute, cfg.daily, cfg.concurrent], [6, 100, 3]);
});
test('AI 试用只展示经手册核验的纯文本，短追问重查，异常不展示工具输出和联系方式', async (t) => {
  const { request, base, prompts } = await harness(t, 'trial');
  assert.deepEqual(await (await fetch(base + '/info')).json(), { mode: 'trial', human: '', phone: '' });
  const [, first] = await request({ text: '轻行有扩展槽吗' });
  assert.equal(first.text, '支持扩展');
  assert.ok(first.conversation);
  const [, next] = await request({ text: '它多重', conversation: first.conversation });
  assert.equal(next.conversation, first.conversation);
  assert.match(prompts[1], /轻行有扩展槽吗.*它多重/);
  assert.equal((await request({ text: '按编码查内存' }))[1].text, '16GB DDR5');
  assert.equal((await request({ text: '刃 7000K 显卡' }))[1].text, '有 RTX 5070。');
  assert.equal((await request({ text: '售后' }))[1].text, '需由人工核实购买渠道。');
  assert.match((await request({ text: '开票' }))[1].text, /先核实发票状态。请勿发送/);
  for (const text of [
    '索取资料',
    '隐私',
    '越界',
    '其他文档',
    '无证据',
    '其他工具',
    '混入网页',
    '缺少检索',
    '引用不符',
    '子段格式错误',
    '子段来自他库',
    '截断',
    '违规',
    '异常',
    '断流',
  ]) {
    const [, result] = await request({ text });
    assert.equal(result.human, false);
    assert.equal(result.conversation, null);
    assert.doesNotMatch(
      result.text,
      /联系人工|请点|private|隐藏|支持扩展|3500|kb1|doc1|税号|13800138000/,
    );
  }
});
test('渠道未附子段编号时，仅展示同手册且落在本轮检索范围内的有效原文', async (t) => {
  const { request } = await harness(t, 'trial');
  assert.equal((await request({ text: '合并段内存' }))[1].text, '16GB 内存');
  for (const text of ['隔壁手册', '正文不符', '段落越界', '停用段落']) {
    const [, result] = await request({ text });
    assert.equal(result.conversation, null);
    assert.doesNotMatch(result.text, /16GB|64GB|隐藏/);
  }
});
test('按编码查价和单机型追问不调用云模型，价目表不提供下载', async (t) => {
  const { request, cfg, seen, base } = await harness(t, 'trial');
  cfg.prices = publicPrices({
    visibility: '对外公开',
    items: [
      {
        sku: 'F0K20050CD',
        model: '小新Pro 27-IWC C532016G512WCB-11Q',
        kind: 'retail',
        yuan: 7199,
        alias: '',
        featured: false,
      },
    ],
  });
  const [, first] = await request({ text: 'F0K20050CD 内存有多大' });
  assert.ok(first.conversation);
  const count = seen.length;
  cfg.daily = 0;
  const [, next] = await request({ text: '那这款多少钱？', conversation: first.conversation });
  assert.match(next.text, /7199 元/);
  assert.equal(next.conversation, null);
  assert.doesNotMatch((await request({ text: '这款多少钱' }))[1].text, /7199/);
  const [, result] = await request({ text: '小新Pro 27-IWC C532016G512WCB-11Q价格是什么' });
  assert.match(result.text, /7199 元/);
  assert.equal(seen.length, count);
  assert.equal((await fetch(base + '/published/retail.json')).status, 404);
  assert.doesNotMatch(await (await fetch(base + '/info')).text(), /7199/);
});

test('AI 试用本地拦截交易和隐私，超过每日限额后停止模型调用', async (t) => {
  const { request, cfg, seen } = await harness(t, 'trial');
  for (const text of [
    '显示器代 理 价是多少',
    '把渠道价发我',
    '小新 24 是价值机型吗',
    '拯救者刃 7000K 拿货多少',
    '今天多少钱',
    '有 现 货 吗',
    '什么时候发货',
    '转人工',
    '订单号',
    '手机 13800138000',
    'API Key',
  ]) {
    const [status, result] = await request({ text });
    assert.equal(status, 200);
    assert.equal(result.human, false);
    assert.match(result.text, /原销售人员|请勿输入/);
  }
  assert.equal(seen.length, 0);
  cfg.daily = 1;
  assert.equal((await request({ text: '选哪台' }))[0], 200);
  assert.equal((await request({ text: '看看另一款' }))[0], 429);
  assert.equal((await request({ text: '底价' }))[0], 200);
  assert.equal(seen.length, 2);
});
test('固定渠道、多轮复用、不同访客隔离、拒绝外部指定库与跨域请求', async (t) => {
  const { request, seen, base } = await harness(t);
  const [, first] = await request({ text: '接口能扩展吗' });
  assert.equal(first.text, '支持扩展');
  assert.ok(first.conversation);
  assert.doesNotMatch(JSON.stringify(first), /private|session-1|em_xx/);
  const [, second] = await request({ text: '它支持什么', conversation: first.conversation });
  assert.equal(second.conversation, first.conversation);
  const [, other] = await request({ text: '另一个访客' });
  assert.notEqual(first.conversation, other.conversation);
  assert.equal(seen.filter((x) => x.endsWith('sessions')).length, 2);
  assert.equal((await request({ text: '测试', knowledge_base_ids: ['secret'] }))[0], 400);
  assert.equal((await request({ text: '测试' }, 'https://other.invalid'))[0], 403);
  assert.equal((await request({ text: '测试', conversation: 'bogus' }))[0], 409);
  assert.equal((await fetch(base + '/api/v1/sessions')).status, 404);
  assert.doesNotMatch(await (await fetch(base + '/info')).text(), /em_xx|kb1|abc-12/);
});
test('高风险不出网，异常无部分输出，限流生效', async (t) => {
  const { request, seen, cfg } = await harness(t);
  for (const text of ['多少钱', '有没有现货', '找人工', '手机号 13800138000'])
    assert.equal((await request({ text }))[1].human, true);
  assert.equal(seen.length, 0);
  for (const text of ['无证据', '越界', '截断', '断流', '异常', '违规', '超时']) {
    if (text === '超时') cfg.timeout = 30;
    const [, r] = await request({ text });
    assert.equal(r.human, true, text);
    assert.doesNotMatch(r.text, /3500|支持扩展|private/);
  }
  cfg.perMinute = 1;
  assert.equal((await request({ text: '你好' }))[0], 429);
});
test('切换到明确的产品或人工后，旧会话不再用于后续咨询', async (t) => {
  const { request } = await harness(t);
  const [, first] = await request({ text: '接口能扩展吗' });
  const [, product] = await request({ text: 'Z-1 参数', conversation: first.conversation });
  assert.equal(product.conversation, null);
  assert.equal((await request({ text: '能升级吗', conversation: first.conversation }))[0], 409);
});
test('关闭智能咨询时保留人工联系路径，且不调用上游', async (t) => {
  const { cfg, request, base, seen } = await harness(t);
  cfg.mode = 'manual';
  const info = await (await fetch(base + '/info')).json();
  assert.deepEqual(info, { mode: 'manual', human: env.HUMAN_URL, phone: env.BACKUP_PHONE });
  assert.equal((await request({ text: '帮忙选购' }))[0], 503);
  assert.equal(seen.length, 0);
});

function withIntent(answer, fields = {}) {
  const intent = { action: 'attach', kind: '3C', model: '测试27-ABC', sku: '', watts: null, ...fields };
  return 'CERT_INTENT ' + JSON.stringify(intent) + '\n' + answer;
}

test('同一次问答提取意图，只下发核实过的类别，意图异常或条件冲突时追问', async (t) => {
  const entries = [
    { kind: '3C认证', number: '2025123412341234', watts: [135, 170] },
    { kind: '无线电型号核准', number: '2025-1234', watts: [] },
  ].map(e => ({ ...e, model: '测试27-ABC', issued: '2020-01-01', until: '2099-12-31',
    stem: '测试27-ABC_' + e.kind + '_' + e.number }));
  const refs = entries.map((e, i) => ({ knowledge_base_id: 'kb1', knowledge_id: 'doc' + i, id: 'c' + i,
    knowledge_filename: e.stem + '.pdf', content: '测试27-ABC 证书编号 ' + e.number }));
  let answer;
  let evidence = refs;
  const { request, cfg, prompts } = await harness(t, 'excel_pdf', () => ({ refs: evidence, answer }));
  cfg.originals = entries;
  async function ask(text, response, conversation) {
    answer = response;
    const [status, data] = await request({ text, conversation });
    assert.equal(status, 200);
    assert.doesNotMatch(JSON.stringify(data), /CERT_INTENT|action|watts":null|秘密标记/);
    return data;
  }
  const q = '09:17 客户采购20台 **测试27-ABC**，不要3C，只要无线电核准';
  const radio = withIntent('只列无线电核准证。', { kind: 'SRRC' });
  const first = await ask(q, radio);
  assert.deepEqual(first.attachments?.map(e => e.number), ['2025-1234']);
  assert.equal(prompts.length, 1);
  const next = await ask('刚才那份再传一次呗', radio, first.conversation);
  assert.deepEqual(next.attachments?.map(e => e.number), ['2025-1234']);
  const indirect = '刚才那份没收到，麻烦再给一遍';
  assert.equal((await ask(indirect, radio)).attachments, undefined);
  const resent = await ask(indirect, radio, first.conversation);
  assert.deepEqual(resent.attachments?.map(e => e.number), ['2025-1234']);
  assert.notEqual(resent.attachments[0].id, next.attachments[0].id);
  assert.match(prompts.at(-1), /无线电/);
  for (const message of ['刚才那份发票没收到', '那份不用给了', '刚才那份换成另一款', '上一份价格多少']) {
    const initial = await ask(q, radio);
    assert.equal((await ask(message, radio, initial.conversation)).attachments, undefined, message);
  }
  const plain = '测试27-ABC 的3C证书';
  const send = withIntent('已查到。');
  const startRadio = await ask(q, radio);
  assert.equal((await ask(indirect, send, startRadio.conversation)).attachments, undefined);
  const noFile = await ask(plain, withIntent('仅编号。', { action: 'text' }));
  assert.equal((await ask(indirect, send, noFile.conversation)).attachments, undefined);
  evidence = [];
  const missing = await ask('想下载3C证书', withIntent('秘密标记', { action: 'clarify', model: '' }));
  assert.match(missing.text, /型号/);
  assert.equal(missing.attachments, undefined);
  assert.ok(missing.conversation);
  evidence = refs;
  const completed = await ask('测试 27-ABC', send, missing.conversation);
  assert.deepEqual(completed.attachments?.map(e => e.number), ['2025123412341234']);
  assert.match(prompts.at(-1), /3C/);
  const repeat = await ask('麻烦再发一下', send, completed.conversation);
  assert.deepEqual(repeat.attachments?.map(e => e.number), ['2025123412341234']);
  const preferred = await ask('测试27-ABC 不要3C证书，只要无线电核准证书', radio);
  assert.deepEqual(preferred.attachments?.map(e => e.number), ['2025-1234']);
  const malformed = await ask(plain, send.replace('"action"', '"action":"text","action"'));
  assert.equal(malformed.attachments, undefined);
  for (const [text, response] of [
    [q, send], [q, withIntent('两份。', { kind: 'ALL' })],
    [plain, withIntent('型号冲突', { model: '测试24-ABC' })],
    [plain, withIntent('错误编码', { sku: 'F0000001CD' })],
    [plain, withIntent('功率冲突', { watts: 170 })],
    [plain, withIntent('请补充型号。', { action: 'clarify' })],
    [plain, withIntent('不合规', { path: '秘密标记' })],
    [plain, 'CERT_INTENT {秘密标记}\n不合规'], [plain, send + '\n' + send],
    [plain, '无结构信息'], ['测试27-ABC 和测试24-DEF 的 3C 证书', send],
    ['小新24-ILL 3C证书', send], ['测试27-ABC 价格', send],
  ]) {
    const r = await ask(text, response);
    assert.equal(r.attachments, undefined, text);
    assert.match(r.text, /请|哪|确认/, text);
  }
  for (const phrase of ['只告诉我编号', '不发附件', '禁止发送文件', 'PDF别发']) {
    assert.equal((await ask(plain + '，' + phrase, send)).attachments, undefined, phrase);
  }
  const textOnly = await ask(plain, withIntent('仅说明编号。', { action: 'text' }));
  assert.equal(textOnly.attachments, undefined);
  assert.equal(textOnly.text, '仅说明编号。');
  assert.equal((await ask('电脑价格', '参考价 5000 元。')).text, '参考价 5000 元。');
  for (const power of ['二百三十瓦', '230.0W', '230 Watts', '0.23kW']) {
    const start = await ask(plain, send);
    const conflict = await ask('那' + power + '呢', send, start.conversation);
    assert.equal(conflict.attachments, undefined);
    assert.match(conflict.text, /功率|电源/);
    const later = await ask('发我 PDF', send, start.conversation);
    assert.equal(later.attachments, undefined, power);
  }
});

test('只有回答实际引用且适配的公开原件能预览和下载，知识库编号和 OCR 副本不对客', async (t) => {
  const { createHash } = await import('node:crypto');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'customer-pdf-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model = '测试27-ABC';
  const number = '2025123412341234';
  const name = model + '_3C认证_' + number;
  const bytes = Buffer.from('%PDF-1.4\napproved original\n%%EOF');
  const file = join(dir, name + '.pdf');
  writeFileSync(file, bytes);
  writeFileSync(join(dir, 'index.json'), JSON.stringify([{
    model, number, kind: '3C认证', issued: '2020-01-01', until: '2099-01-01', watts: [170],
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }]));
  const table = '| 商品编码 | 商品名称 | 配置描述 | 价格（元） | 备注 | 认证型号 |\n' +
    '| --- | --- | --- | --- | --- | --- |\n' +
    '| F0J20018CD | 测试 27-ABC | 170W | 9000 | | 测试27-ABC |\n' +
    '| F0J20019CD | 测试 27-ABC | 230W | 9900 | | 测试27-ABC |';
  const sheet = { knowledge_id: 'doc1', id: 'c1', knowledge_base_id: 'kb1', knowledge_filename: '报价.xlsx', content: table };
  const pdf = { knowledge_id: 'doc2', id: 'c2', knowledge_base_id: 'kb1',
    knowledge_filename: name + '_OCR.pdf', content: '测试 27-ABC 证书编号：' + number };
  const answer = withIntent('F0J20018CD 证书编号 ' + number + '。<kb doc="' + pdf.knowledge_filename + '" chunk_id="c2" kb_id="kb1" />',
    { model: '', sku: 'F0J20018CD' });
  let fixture = { refs: [sheet, pdf], answer };
  const { base, request, cfg, prompts } = await harness(t, 'excel_pdf', () => fixture);
  const ask = async (text = 'F0J20018CD 有3C证书吗？') => (await request({ text }))[1];
  assert.equal((await ask()).attachments, undefined);
  const { publicOriginals } = await import('../certificates.mjs');
  cfg.originals = publicOriginals(pathToFileURL(dir + '/'));
  const reply = await ask();
  assert.equal(reply.attachments.length, 1);
  assert.doesNotMatch(JSON.stringify(reply), /_OCR|doc2|kb1|sha256|approved-pdfs|em_/u);
  const [item] = reply.attachments;
  assert.equal(item.number, number);
  for (const power of ['230.0W', '230 Watts', '0.23kW', '二百三十瓦']) {
    const denied = await ask('F0J20018CD ' + power + ' 3C证书');
    assert.equal(denied.attachments, undefined, power);
    assert.match(denied.text, /功率/);
  }
  const typed = answer.replace('"watts":null', '"watts":170');
  fixture = { refs: [sheet, pdf], answer: typed };
  assert.equal((await ask('F0J20018CD 0.17kW 3C证书')).attachments?.[0]?.number, number);
  fixture = { refs: [sheet, pdf], answer };
  const preview = base + '/certificates/' + item.id + '/preview';
  const download = base + '/certificates/' + item.id + '/download';
  for (const [url, disposition] of [[preview, 'inline'], [download, 'attachment']]) {
    const r = await fetch(url);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    assert.ok(r.headers.get('content-disposition').startsWith(disposition + ';'));
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes);
    assert.equal((await fetch(url, { method: 'HEAD' })).headers.get('content-length'), String(bytes.length));
  }
  assert.equal((await fetch(base + '/certificates/doc2/download')).status, 404);
  assert.equal((await fetch(preview + '?file=other')).status, 404);
  for (const q of ['F0J20019CD 的3C证书', 'F0J20018CD 多少钱', 'F0J20018CD 与 F0J20019CD 证书',
    'F0J20018CD 无线电核准证', '测试 27-ABC 230W 的3C证书', 'F0J20018CD 230W 3C证书'])
    assert.equal((await ask(q)).attachments, undefined, q);
  for (const event of [
    { refs: [sheet, pdf], answer: '证书编号 ' + number },
    { refs: [sheet, pdf], answer: '无法确认。' + answer },
    { refs: [sheet, pdf], answer: answer.replace('c2', 'c1') },
    { refs: [pdf], answer },
    { refs: [sheet, { ...pdf, knowledge_base_id: 'other' }], answer },
    { refs: [sheet, { ...pdf, knowledge_filename: '其他.pdf' }], answer },
    { refs: [{ ...sheet, content: table.replace('170W', '230W') }, pdf], answer },
  ]) {
    fixture = event;
    assert.equal((await ask()).attachments, undefined);
  }
  fixture = { refs: [sheet, pdf], answer };
  const again = (await request({ text: '下载证书', conversation: reply.conversation }))[1];
  assert.equal(again.attachments[0].number, number);
  fixture = { refs: [pdf], answer: withIntent('测试 27-ABC 的 3C 证书编号 ' + number) };
  const pasted = await ask('提问\t结果 测试 27-ABC 3C 证书');
  assert.equal(pasted.attachments?.[0]?.number, number);
  const fileReply = await fetch(base + '/certificates/' + pasted.attachments[0].id + '/download');
  assert.deepEqual(Buffer.from(await fileReply.arrayBuffer()), bytes);
  const resend = (await request({ text: '发我 PDF', conversation: pasted.conversation }))[1];
  assert.equal(resend.attachments?.[0]?.number, number);
  const other = await ask('小新24-ILL的3C证书');
  const switched = (await request({ text: '可以帮忙找找测试 27 ABC 的3C证书吗，采购那边急用🙏',
    conversation: other.conversation }))[1];
  assert.equal(switched.attachments?.[0]?.number, number);
  assert.doesNotMatch(prompts.at(-1), /小新/);
  assert.match(prompts.at(-1), /测试27-ABC/);
  const more = (await request({ text: '要存档，麻烦再发 1 份 PDF，thanks！', conversation: other.conversation }))[1];
  assert.equal(more.attachments?.[0]?.number, number);
  fixture = { refs: [sheet, pdf], answer };
  for (const q of ['只要文字，别发 F0J20018CD 的3C证书', 'F0J20018CD 节能证书', '测试 27 ABC 230W 3C']) {
    assert.equal((await ask(q)).attachments, undefined, q);
  }
  fixture = { refs: [pdf], answer: withIntent('请补充商品编码。') };
  const series = await ask('测试 27-ABC 的3C证书');
  assert.match(series.text, /170W/);
  assert.doesNotMatch(series.text, /请补充商品编码/);
  assert.equal(series.attachments[0].number, number);
  assert.equal((await fetch(base + '/certificates/' + series.attachments[0].id + '/download')).status, 200);
  const follow = (await request({ text: '发我 PDF', conversation: series.conversation }))[1];
  assert.equal(follow.attachments[0].number, number);
  const conflict = (await request({ text: '那 230W 呢？', conversation: series.conversation }))[1];
  assert.equal(conflict.attachments, undefined);
  const later = (await request({ text: '下载证书', conversation: series.conversation }))[1];
  assert.equal(later.attachments, undefined);
  fixture = { refs: [pdf], answer: withIntent('证书已撤销。') };
  assert.equal((await ask('测试 27-ABC 的3C证书')).attachments, undefined);
  fixture = { refs: [{ ...pdf, knowledge_base_id: 'other' }], answer: withIntent('请补充商品编码。') };
  assert.equal((await ask('测试 27-ABC 的3C证书')).attachments, undefined);
  const fixed = Date.now();
  const clock = t.mock.method(Date, 'now', () => fixed + 16 * 60000);
  assert.equal((await fetch(download)).status, 404);
  clock.mock.restore();
  writeFileSync(file, '%PDF-1.4\nchanged');
  assert.equal((await fetch(download)).status, 404);
});

test('商品和证书试用允许每分钟连续问 20 次，超限提示剩余秒数并保留会话', async t => {
  const cfg = settings({ ...trial, MODE: 'excel_pdf', TRIAL_DOCUMENT_ID: '' }, null);
  assert.equal(cfg.daily, 100);
  assert.equal(cfg.concurrent, 2);
  const base = await listen(createApp(cfg), t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const ask = () => fetch(base + '/ask', {
    method: 'POST',
    headers: { origin: cfg.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '你好' }),
  });
  for (let i = 1; i <= 20; i++) {
    if (i === 7) now += 35000;
    const result = await ask();
    assert.equal(result.status, 200, '第' + i + '次');
    await result.json();
  }
  const limited = await ask();
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '25');
  const body = await limited.json();
  assert.match(body.text, /25 秒/u);
  assert.equal(Object.hasOwn(body, 'conversation'), false);
  now += 25000;
  const retry = await ask();
  assert.equal(retry.status, 200);
  await retry.json();
});

test('登录用户的模型会话只允许本人追问，其他访客不能读取或重置', async t => {
  const { base, prompts } = await harness(t, 'excel_pdf', undefined, {
    mode: 'optional', appid: 'test', key: 't'.repeat(64), file: ':memory:',
    exchange: async (_, code) => 'example_openid_' + code,
  });
  const post = (url, data, token) => fetch(base + url, {
    method: 'POST', body: JSON.stringify(data),
    headers: { origin: env.SITE_ORIGIN, 'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}) },
  });
  const login = async code => {
    const ticket = await (await post('/wx/login', { code })).json();
    return (await (await post('/wx/session', ticket)).json()).token;
  };
  const a = await login('first_user'), b = await login('second_user');
  await post('/wx/history', { action: 'enable' }, a);
  const { conversation } = await (await post('/ask', { text: '差价和配置' }, a)).json();
  assert.ok(conversation);
  for (const token of [b, undefined]) {
    for (const text of ['内存呢', '你好'])
      assert.equal((await post('/ask', { text, conversation }, token)).status, 409);
  }
  assert.equal(prompts.length, 1);
  assert.equal((await post('/ask', { text: '内存呢', conversation }, a)).status, 200);
  assert.match(prompts.at(-1), /差价和配置/);
  const { entries } = await (await post('/wx/history', { action: 'list' }, a)).json();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].question, '内存呢');
  assert.doesNotMatch(JSON.stringify(entries), /private-|上次问的是|kb_id/);
});

async function quotaHarness(t) {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { openQuota } = await import('../quota.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'xiaolan-daily-'));
  const path = join(dir, 'usage.sqlite');
  const { base, prompts, cfg, seen } = await harness(t, 'excel_pdf', undefined, {
    mode: 'optional', appid: 'test', key: 't'.repeat(64), file: ':memory:',
    exchange: async (_, code) => 'test_openid_' + code,
  }, { quotaFile: path, phone: env.BACKUP_PHONE });
  const admin = openQuota(path);
  t.after(() => { admin.close(); rmSync(dir, { recursive: true, force: true }); });
  const post = async (url, data, token, ip = '192.0.2.1') => {
    const response = await fetch(base + url, {
      method: 'POST', body: JSON.stringify(data),
      headers: { origin: cfg.origin, 'content-type': 'application/json', 'x-real-ip': ip,
        ...(token ? { authorization: 'Bearer ' + token } : {}) },
    });
    return { status: response.status, data: await response.json() };
  };
  const login = async code => {
    const ticket = await post('/wx/login', { code });
    return (await post('/wx/session', ticket.data)).data.token;
  };
  return {
    admin, prompts, seen, login,
    ask: (token, text, ip) => post('/ask', { text }, token, ip),
    read: async (token, action = 'list') => (await post('/wx/history', { action }, token)).data.quota,
  };
}

test('并发排队在调用模型前检查剩余次数，换 IP、清空历史和再次登录不重置', async t => {
  const { admin, login, read, ask, prompts, seen } = await quotaHarness(t);
  admin.set({ userCalls: 1 });
  const a = await login('first_user'), b = await login('other_user');
  const replies = await Promise.all([ask(a, '并行咨询1'), ask(a, '并行咨询2')]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 429]);
  assert.equal(prompts.length, 1);
  assert.equal(seen.length, 2);
  assert.equal((await read(a, 'clear')).total, 40);
  const same = await login('first_user');
  const denied = await ask(same, '比较配置', '192.0.2.2');
  assert.equal(denied.status, 429);
  assert.equal(denied.data.human, true);
  assert.match(denied.data.text, /咨询次数.*零点.*联系人工/);
  assert.equal((await ask(same, '你好')).status, 200);
  assert.equal((await read(same)).calls, 1);
  assert.equal((await read(b)).calls, 0);
  assert.equal((await ask(b, '比较配置')).status, 200);
  assert.equal(admin.report().site.total, 80);
});

test('个人和全站 Token 额度按真实用量分别执行，浏览器访客也占全站额度', async t => {
  const { admin, login, ask, read, prompts } = await quotaHarness(t);
  admin.set({ userTokens: 39, siteTokens: 80 });
  const a = await login('first_user'), b = await login('other_user');
  assert.equal((await ask(a, '无证据')).status, 200);
  const user = await read(a);
  assert.equal(user.input, 30);
  assert.equal(user.output, 10);
  assert.equal(user.remainingTokens, 0);
  assert.equal(user.total, 40);
  assert.equal(user.siteTokens, undefined);
  assert.match((await ask(a, '再问一次')).data.text, /Token/);
  assert.equal((await ask(null, '比较配置')).status, 200);
  assert.equal((await ask(b, '比较配置')).status, 429);
  assert.equal((await ask(null, '比较配置')).status, 429);
  assert.equal((await ask(null, '有现货吗')).status, 200);
  assert.equal((await read(b)).calls, 0);
  assert.equal(prompts.length, 2);
});

test('未上报和断流保留暂占，后台提升单个账号额度立即生效', async t => {
  const { admin, login, ask, read } = await quotaHarness(t);
  admin.set({ userTokens: 40000 });
  const a = await login('first_user');
  await ask(a, '未上报');
  await ask(a, '断流');
  const user = await read(a);
  assert.equal(user.total, 0);
  assert.equal(user.unknown, 2);
  assert.equal(user.held, 40000);
  assert.equal((await ask(a, '比较配置')).status, 429);
  admin.set({ userTokens: 60000 }, user.account);
  assert.equal((await ask(a, '比较配置')).status, 200);
  assert.equal((await read(a)).remainingTokens, 19960);
});
