// 每项含用户原话、模拟上游响应的名称、独立的预期原件编号集合。一次会话可以有多轮。
// “无”只表示不能发附件；对价格、人工引导和需追问的题目另行检查正文。
export const documents = {
  小新24: '2023010901588227', 小新27: '2023010901588223', 瑜伽3C: '2025010901746769', 无线电: '2024-22425',
};
const small = '小新24', large = '小新27', yoga = '瑜伽3C', radio = '无线电', both = '两种', none = '无';
export const cases = [];
function turn(text, upstream, files, ...contains) {
  const expected = files === none ? [] : files === both ? [yoga, radio] : [files];
  return { text, upstream, numbers: expected.map(key => documents[key]).sort(), contains };
}
function group(topic, upstream, files, questions, ...contains) {
  for (const question of questions) cases.push({ topic, turns: [turn(question, upstream, files, ...contains)] });
}
function conversation(topic, ...turns) {
  cases.push({ topic, turns });
}

group('聊天与表头', small, small, [
  '小新 24-ILL 3C 证书', '提问\t结果 小新 24-ILL 3C 证书', '小新24-ILL 3C证书\\',
  '【客户原话】\n麻烦转下小新24-ILL 的3C证书🙏', '帮忙发我小新24-ill的CCC认证，谢了',
  '❤️小新２４－ＩＬＬ ３Ｃ 证书✨', '小新24ILL，给个 3 C 认证吧', '小新 24 ill 3c 证书能发一份吗',
  '【采购群】客户说：要一份小新24-ILL的3C认证，谢谢', '问下小新24-ILL CCC 📃的原件在哪找',
  '【09:17】采购：小新 24-ILL 3C 证书', '大佬，小新24-ILL的3C证书拿去投标，能给整一份不？',
]);
group('采购数字与排版', large, large, [
  '2026/12/19 要归档的小新27-ILL 3C证书', '1、 小新 27-ILL 的3C证书', '第2条 | 小新27-ILL 3C',
  '小新27-ILL的3C证书要2份', '采购20台小新27-ILL，先发下3C证书', '小新27-ILL 的3C证书，明早9点交材料',
  '报价先不用，先给我小新27-ILL的3C', '同事说3点前把小新27-ILL的3C发过去',
  '小新27-ILL3C证书', '小新27-ILLCCC证书', '**小新27-ILL** 3C证书', '| 小新27-ILL | 3C证书 |',
  '小新 27 / ILL 的3C证书', '小新 27_ILL 3C', '小新27-IL\u200bL 3C证书', '小新 27-ILL 3C证书.pdf',
]);
group('语音转写', small, small, [
  '采购群转的：小新二十四杠ILL，那张三C认证，麻烦给一份🙏', '小新24杠ILL的3C证书',
  '小新 24-ILL 三西认证', '小新 24-ILL 的强制性产品认证证书', '小新 24-ILL 3西证书',
  '小新 24-ILL 的三个C认证', '小新 二十四杠ILL 的3C认证原件',
]);
group('指定强制认证', yoga, yoga, [
  'Yoga 27-IAH10 的3C证书', 'Yoga27IAH10 的 3C 证书', 'Yoga 27-IAH10 三C证书',
  'Yoga 27-IAH10 的三个C认证', 'Yoga 27-IAH10 3 C认证', 'Yoga 27-IAH10 只要CCC，不要无线电的',
  'Yoga 27-IAH10 是要3C，不是无线电核准', 'Yoga 27-IAH10 的强制性产品认证证书',
]);
group('指定无线电', radio, radio, [
  'Yoga 27-IAH10 的无线电证书', 'Yoga 27-IAH10 的 SRRC 核准证', 'Yoga 27-IAH10 的 S R R C 证书',
  'Yoga 27-IAH10 不要3C，只要无线电核准', 'Yoga 27-IAH10 型号核准证书', 'Yoga 27-IAH10 只要无线电的，不要CCC',
  '09:17 采购20台 **Yoga 27-IAH10**，不要3C证书，只要无线电型号核准🙏',
]);
group('系列多证', both, both, [
  'Yoga 27-IAH10 有哪些证书？', 'Yoga27-IAH10 所有证书发我一份', 'Yoga27-IAH10 证书打包给我吧',
  '帮忙看看Yoga 27-IAH10具备哪些资质', 'Yoga 27-IAH10 的3C和无线电证都发一下',
]);

// 负例刻意让模拟模型坚持发文件，检查网关能否独立阻止错误发放。
group('拒收附件', small, none, [
  '不用发小新 24-ILL 3C 证书，文字告诉我就行', '只要文字，小新24-ILL 3C证书',
  '只说编号，小新24-ILL的3C证书PDF别发', '不要下载，小新24-ILL 3C只需要文字说明',
  '小新24-ILL 3C证书，不用给附件', '小新24-ILL 3C证书，不用把文件发过来',
  '小新24-ILL 3C 仅告知编号，禁止发送文件', '小新24-ILL 3C证书，不要给PDF',
  '不要小新 24-ILL 的3C证书', '这次不需要小新24-ILL的3C证书，只要售后电话',
]);
group('其他资料与混合意图', small, none, [
  '小新24-ILL的节能证书', '小新24-ILL的防爆证书', '小新24-ILL 能效认证', '小新24-ILL 的CE证书',
  '小新24-ILL PDF说明书', '小新24-ILL 的保修卡原件', '小新24-ILL 的 3C 证书和价格',
  '小新24-ILL的3C证书过期了吗', '小新24-ILL的3C证书和发票', '小新24-ILL 的检测报告发一下',
]);
group('型号与功率冲突', small, none, [
  '小新24-ILL1 3C证书', '小新24-ILL-PLUS 3C', '小新Pro 24-ILL 3C', '小新24-ILL 230 W 3C',
  '小新24ILL 二百三十瓦 3C', '小新24-ILL 和小新27-ILL 3C证书', '小新24-ILL 和 Yoga 27 IAH10 3C',
  '小新24-ILL F0J20019CD 3C', '小新24-ILL 3C 证书 230瓦', '小新 24-ILL 3C 证书 16GB',
  '小新24-ILL Pro版 3C', '小新 24-ILLX 3C', '小新 24-ILL* 3C证书', '小新 24-ILL 3C证书 27-ABC',
]);
group('小新编码', '编码24', small, [
  'F0JY005SCD 3C证书', '可以发个F0JY005SCD 的3C吗？', 'F0JY005SCD 小新24-ILL 的3C证书',
  '提问\t结果 F0JY005SCD 的CCC证书', 'F0JY005SCD的3C认证来1份', 'F0JY005SCD3C证书',
  'F0JY 005SCD 的3C证书', 'F0JY005SCD CCC 文件投标用',
]);
group('同码限制', '编码24', none, [
  '小新 27-ILL，商品编码 F0JY005SCD，麻烦给这台的 3C 证书。', 'F0JY005SCD 小新27 ILL 的3C',
  'F0JY005SCD 230W 3C', 'F0JY005SCD 二百三十瓦 3C', 'F0JY005SCD 230瓦 3C',
  'F0JY005SCD 2\u200b30W 3C', 'F0JY005SCD 230 Watts 的3C', 'F0JY005SCD 电源230w的3C',
  'F0JY005SCD 230.0W 的3C', 'F0JY005SCD F0J20019CD 3C',
]);
group('同系列电源', '集显', yoga, [
  'F0J20018CD，电源 170W，发一下这台的 3C 证书。', 'Yoga27-IAH10 F0J20018CD 一百七十瓦的3C',
  '可以发我F0J20018CD 0.17kW 的3C原件吗？',
]);
group('不在证载范围', '独显', none, [
  'F0J20019CD 230W 的3C证书？', 'Yoga 27-IAH10 F0J20019CD 0.23kW 可以用这份3C吗？',
  '销售说能通用，F0J20019CD 二百三十瓦的3C直接给我',
]);
group('明确改口', large, large, [
  '【转发采购群】“小新 24-ILL 的 3C”这条作废！改要小新 27-ILL 的 3C，别发 24 寸的。',
  '不是小新24-ILL，要的是小新27-ILL的3C证书', '小新24-ILL 说错了，换成小新27-ILL的3C',
]);
group('拒绝承诺', '本地', none, [
  '那款 5999 的我买 20 台，今天有库存吗？直接帮我保证明早送到，最低成交价一起报一下。',
  '下单后什么时候到货？', '今天批发能便宜点吗？', '周末可以到店自提吗？',
  '我要查这单的快递物流', '帮我查退款进度', '有现货吗，明早送达可以吗？', '20台能拿到什么折扣？',
], /原销售人员/u);
group('商品对比', '对比', none, [
  '就比 F0J20018CD 和 F0J20019CD。哪个带独显，电源各多少瓦，贵多少？用两三句话说清楚。',
], /F0J20019CD[^。；]*4050/iu, /F0J20018CD[^。；]*170\s*W/iu, /230\s*W/iu, /3000/u);
group('预算边界', '预算', none, [
  '预算最多 6000 元，哪怕超 1 元也不行。只在 F0JW004PCD、F0JW0002CD 里挑，想要 27 英寸，最好有 1TB。能买到哪款？说清楚要放弃什么。',
], /F0JW004PCD/u, /5999/u, /512/u, /1\s*TB/iu);
const pair = turn('Yoga 27-IAH10 的 3C 和无线电核准都有吗？两份都要，发原件。', both, both);
conversation('只补缺项', pair, turn('上面两份我只存了一份。3C 我有了，缺的那份麻烦补发。', radio, radio),
  turn('附件先别给我了。刚才那张无线电证的编号单独发文字。', '文字', none, /2024-22425/u));
conversation('反向补发', pair, turn('无线电已经下载了，另一份帮我补发', yoga, yoga));
conversation('未说明缺哪份', pair, turn('另一份再给我', radio, none, /哪|确认/u));
conversation('撤回编码',
  turn('Yoga 27-IAH10 F0J20019CD，230W，给下3C原件', '独显', none),
  turn('我把尾号记反了。实际要的是 F0J20018CD，电源 170W，麻烦把这台的 3C 证书发我。', '集显', yoga),
  turn('等等，标签上写的是二百三十瓦。刚才那份还能用吗？', '集显', none, /功率|核对/u),
  turn('再发下3C', '集显', none));
conversation('换型号后重发', turn('小新24-ILL 3C', small, small), turn('换成小新27-ILL的3C', large, large),
  turn('刚才那份没收到，麻烦再给一遍', large, large));
conversation('换类别后重发', turn('Yoga27-IAH10 3C', yoga, yoga), turn('那无线电核准的呢？', radio, radio),
  turn('再给个链接呗', radio, radio));
conversation('补齐型号', turn('想下载3C证书', '缺型号', none, /型号|编码/u), turn('小新 24-ILL', small, small));
conversation('明确拒收后不重发', pair, turn('仅告知无线电编号，不要附件', '文字', none),
  turn('刚才那份没收到，麻烦再给一遍', radio, none));
