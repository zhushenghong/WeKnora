import assert from 'node:assert/strict';
import test from 'node:test';
import { directReply, screenAnswer, trialReply, publicPrices } from '../rules.mjs';

const priceData = {
  visibility: '对外公开',
  items: [
    ['F0K20050CD', '小新Pro 27-IWC C532016G512WCB-11Q', 7199],
    ['F0K20049CD', '小新 27-IWC C532016G512WCB-11Q', 6699],
    ['F0K20069CD', '小新Pro 27-IWC C532016G1TWLG-11Q', 7699],
    ['90XS007BCD', '天逸510S-08IRR I31410016G512W-11Q2', 4999],
    ['67CEKCCNCC', '联想2024款23.8英寸IPS云灰色液晶显示器', 600, 'L2435'],
  ].map(([sku, model, yuan, alias = '']) => ({
    sku,
    model,
    yuan,
    alias,
    kind: alias ? 'agent' : 'retail',
    featured: false,
  })),
};

test('公开目录按完整型号或编码精确查价，区分普通版、Pro 和显示器代理价', () => {
  const prices = publicPrices(priceData);
  for (const q of [
    '小新Pro 27-IWC C532016G512WCB-11Q价格是什么',
    '小新 Pro 27－IWC c532016g512wcb-11q 多少钱',
    'f0k20050cd 售价',
  ]) {
    const result = trialReply(q, prices);
    assert.match(result.text, /7199 元/);
    assert.doesNotMatch(result.text, /6699|7699/);
  }
  assert.match(trialReply('小新 27-IWC C532016G512WCB-11Q多少钱', prices).text, /6699 元/);
  assert.match(trialReply('天逸510S-08IRR I31410016G512W-11Q2价格', prices).text, /4999 元/);
  assert.match(trialReply('L2435的价格', prices).text, /代理参考价.*600 元/);
  assert.match(trialReply('67CEKCCNCC代理价多少', prices).text, /代理参考价.*600 元/);
  assert.match(trialReply('小新Pro 27-IWC 多少钱', prices).text, /7199[\s\S]*7699/);
  const similar = trialReply('C532016G512WCB-11Q价格', prices).text;
  assert.match(similar, /7199 元/);
  assert.match(similar, /6699 元/);
  assert.match(trialReply('F0K20050CD和F0K20049CD分别多少钱', prices).text, /7199[\s\S]*6699/);
});
test('不猜测缺失价格，不把零售价当作代理价，也不替销售承诺交易', () => {
  const prices = publicPrices(priceData);
  for (const q of [
    'F0K20050CD代理价',
    'F0K20050CD有现货吗',
    '这款优惠后到手多少钱',
    'F0K20050CD今天实时报价',
    'F0K20050CD最低多少钱',
    'F0K20050CD给我成本价',
    'F0K20050CD发货要几天',
    'F0K20050CDX价格',
    '小新Pro 27-IWC C532016G512WCB-12Q多少钱',
    '其他电脑价格',
    '我的电话 13800138000 问 F0K20050CD 价格',
    'F0K20050CD价格和库存',
  ]) {
    const result = trialReply(q, prices);
    assert.ok(result, q);
    assert.doesNotMatch(result.text, /\d+ 元/, q);
  }
  assert.equal(trialReply('F0K20050CD的屏幕是什么', prices), null);
  assert.match(trialReply('F0K20050CD多少钱').text, /原销售人员/);
  assert.throws(() => publicPrices({ ...priceData, visibility: '待审核' }));
  assert.throws(() =>
    publicPrices({ ...priceData, items: [...priceData.items, priceData.items[0]] }),
  );
  for (const patch of [{ yuan: 0 }, { yuan: '6500' }, { kind: 'cost' }, { model: '<b>' }])
    assert.throws(() =>
      publicPrices({ ...priceData, items: [{ ...priceData.items[0], ...patch }] }),
    );
});

const products = [
  {
    sku: 'A-16',
    model: '轻行 A14 16G',
    alias: '轻行14 16G',
    use: '办公',
    low: 3000,
    high: 3999,
    card: '轻行 A14 16G，512 GB',
    limit: '内存板载',
  },
  {
    sku: 'A-32',
    model: '轻行 A14 32G',
    alias: '轻行14 高配',
    use: '办公',
    low: 4000,
    high: 4999,
    card: '轻行 A14 32G，1024 GB',
    limit: '无独显',
  },
];
const catalog = {
  products,
  faq: [{ questions: ['怎么开票', '开公司票'], answer: '按公司已审核流程办理。' }],
};
const reply = (q) => directReply(q, catalog);
test('按列比较，不用另一款的参数补缺，也不忽略额外条件', () => {
  const models = products.map((p, i) => ({
    ...p,
    specs: { 处理器: 'U5', 接口: i ? 'HDMI' : '', 内存: i ? '32 GB' : '16 GB' },
  }));
  const result = directReply('A-16 和 A-32 对比', { ...catalog, products: models });
  assert.match(result.text, /接口.*① 未提供.*② HDMI/);
  assert.doesNotMatch(result.text, /处理器/);
  assert.equal(reply('预算4500元办公，显卡必须支持专业软件').human, true);
});
test('交易口语、含型号的交期问题以及隐含金额需核实', () => {
  for (const q of [
    '这个售价多少',
    '单价呢',
    'A-16 打几折',
    'A-16还有几部',
    'A-16 什么时候能送到',
    '能报个价吗',
    '多少能买',
    'A-16 卖多少',
    'A-16 好久能拿到',
    '到店能拿吗',
    '能不能给个实价',
    '我的运单怎么查',
  ])
    assert.equal(reply(q)?.human, true, q);
  for (const a of [
    '只要4999',
    '还有三台',
    '可以明天发货',
    '今天可以发出',
    '价格为4999',
    '还有 5 台',
    '4999 RMB',
    '能打八折',
    '报价是 3200',
    '门店有十台',
  ])
    assert.equal(screenAnswer(a, true).human, true, a);
  assert.match(reply('预算4500元，推荐一台适合办公的电脑').text, /1024/);
  assert.doesNotMatch(reply('A-16、A-32对比').text, /请发来/);
});
test('询价、库存和敏感信息优先人工', () => {
  for (const q of [
    '转人工',
    'A-16 多少钱',
    'A-16 有 货 吗',
    '看下库 存',
    '库存还有几台',
    'A-16什么价',
    '4500预算今天能提吗',
    '五千能拿下吗',
    '能便宜点吗',
    '今天能发货吗',
    '订单号 1234567',
    '手机号13800138000',
    '两台给个底价',
    'A-16 到手价',
    'A-16 还有吗',
  ])
    assert.equal(reply(q)?.human, true, q);
});
test('同款配置分离，对比时两款都有资料', () => {
  assert.doesNotMatch(reply('轻行14 16G 参数').text, /1024/);
  assert.match(reply('a-16 和 A-32 对比').text, /512[\s\S]*1024/);
  assert.ok(!reply('轻行 A14 有几款')?.text.includes('512'));
  assert.doesNotMatch(reply('A-16 和 X-99 比较').text, /512/);
});
test('预算档筛选，不承诺成交价，缺信息追问', () => {
  for (const q of ['预算4500办公推荐', '办公用，4.5k预算', '办公预算四千五', '办公预算 4500 元']) {
    const r = reply(q);
    assert.match(r.text, /1024/);
    assert.doesNotMatch(r.text, /512|4999/);
  }
  assert.equal(reply('3500游戏推荐').human, true);
  assert.match(reply('想买台办公本').text, /预算/);
  assert.match(reply('预算5000').text, /用途/);
  assert.equal(reply('怎么开票？').text, '按公司已审核流程办理。');
  assert.equal(reply('想知道雷电接口的作用'), null);
});
test('生成结果需有依据，不展示报价、库存、外链或已转接承诺', () => {
  for (const answer of [
    '有现货',
    '这款代理价 3200',
    '该配置属于价值机型',
    '这款的渠 道 价是 1399',
    '到手只要 4299 元',
    '¥3999',
    '已转接人工',
    '现在只要三千块',
    'https://example.org',
    '库存充足',
    '明天送达',
    '可以无条件退货',
  ])
    assert.equal(screenAnswer(answer, true).human, true, answer);
  assert.equal(screenAnswer('16 GB', false).human, true);
  assert.equal(screenAnswer('16 GB', true).text, '16 GB');
});
