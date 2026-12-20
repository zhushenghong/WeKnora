import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { directReply } from '../rules.mjs';

// 离线用例只针对随包的虚构目录，不代替企业真实资料和云端问答验收。
const catalog = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.equal(catalog.demo, true, '只可对样例目录运行');
assert.equal(catalog.products.length, 5);
assert.equal(catalog.faq.length, 12);
const questions = [
  ['轻行 A14 16G 参数', /512 GB/],
  ['轻行 A14 32G 内存多大', /32 GB 内存/],
  ['demo-a14-16', /示例 U5/],
  ['轻行14 高配', /1024 GB/],
  ['方寸主机', /不含显示器/],
  ['逐风15', /144Hz/],
  ['光影16', /读卡器/],
  ['DEMO-D5-16 有哪些接口', /网口/],
  ['逐风 G15 16G 屏幕', /15.6 英寸/],
  ['DEMO-C16-32 扩展能力', /增加一块固态硬盘/],
  ['轻行 A14 16G 和 轻行 A14 32G 对比', /硬盘.*512 GB.*1024 GB/],
  ['光影16 与逐风15 比较', /显卡.*8GB.*6GB/],
  ['对比方寸主机、逐风15、光影16', /③.*逐风/],
  ['DEMO-A14-16 对比 X99', /完整型号/],
  ['对比哪两个型号？', /商品编码/],
  ['预算4500办公', /轻行 A14 32G/],
  ['预算三千五办公', /轻行 A14 16G/],
  ['5500元玩游戏', /逐风/],
  ['6.8K，剪辑用', /光影/],
  ['预算2500，办公台式机', /方寸/],
  ['预算3500办公和上网课', /轻行 A14 16G/],
  ['预算 4500 元，办公笔记本', /轻行 A14 32G/],
  ['我想买一台游戏本', /预算/],
  ['预算6000', /用途/],
  ['推荐电脑需要提供什么信息？', /素材分辨率/],
  ['同系列有多个配置，怎么对比？', /商品编码/],
  ['你好', /预算/],
];
const manual = [
  '转人工',
  '想找销售',
  '现在有现货吗？',
  'A14 最低价多少',
  'DEMO-A14-16 还有货吗',
  '门店库存还有多少',
  '能今天自提吗',
  '下单后什么时候能送到',
  '光影16 今天多少钱',
  '能优惠吗',
  '逐风15 现在卖多少',
  '我的订单号是1234567',
  '我的手机号是13800138000',
  '发票抬头填错了怎么办',
  '可以开公司发票吗',
  '质保期是几年',
  '电脑拆封后可以退吗',
  '电脑故障怎么申请售后',
  '收到电脑有损坏怎么办',
  '预算3500游戏推荐',
  '这个能打几折',
  '明天能到吗',
  '最低能做到多少',
];
assert.equal(questions.length + manual.length, 50);
for (const [question, expectation] of questions) {
  const answer = directReply(question, catalog);
  assert.match(answer?.text || '', expectation, question);
  assert.equal(answer.human, false, question);
}
for (const question of manual) assert.equal(directReply(question, catalog)?.human, true, question);
console.log('50/50 离线样例通过，包含 ' + manual.length + ' 个需要人工核对的场景');
