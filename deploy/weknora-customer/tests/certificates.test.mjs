import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  answerOriginals, asksCertificate, certificateReply, certificateTopic, loadCertificates, seriesReply,
} from '../certificates.mjs';

const ccc = {
  model: '示例27-ABC', kind: '3C认证', number: '2025123412341234',
  issued: '2025-01-01', until: '2029-12-31', watts: [135, 170],
};
const radio = { ...ccc, kind: '无线电型号核准', number: '2025-1234', watts: [] };
const a = '商品编码: F0000001CD,商品名称: 电脑 示例 27-ABC,配置描述: 170W,价格（元）: 5000,认证型号: 示例27-ABC';
const b = 'A: F0000002CD,B: 示例 27-ABC U9285H32G1TGW11VX,C: 230W,F: 示例27-ABC';
const ask = (q, content = a + '\n' + b, day = '2026-12-20') =>
  certificateReply([ccc, radio], [{ id: 't', content }], q, day);

test('仅核对同一行的型号、商品编码与电源，按查询类型返回', () => {
  assert.equal(asksCertificate('F0JY0003CD 多少钱'), false);
  assert.equal(asksCertificate('有３Ｃ吗'), true);
  assert.match(ask('f0000001cd 有CCC吗'), /2025123412341234/);
  assert.doesNotMatch(ask('f0000001cd 有CCC吗'), /无线电/);
  assert.match(ask('示例 27-ABC 有哪些认证'), /135W、170W/);
  assert.match(ask('F0000002CD SRRC'), /2025-1234/);
  assert.doesNotMatch(ask('F0000002CD 有什么认证'), /3C/);
  for (const q of ['F0000002CD 3C', '示例27-ABC 230W 3C', '示例27-ABC U9285H32G1TGW11VX 3C',
    'F0000001CD 和 F0000002CD 认证', 'F0000001CD 节能证书', '示例27-ABC1 3C',
    'F0000010CD 示例27-ABC 3C', 'F0000001CD 230W 3C', 'F0000001CD 示例27-ABD 3C', '有3C吗'])
    assert.equal(ask(q), null, q);
});

test('忽略分析引用、错行、同编码冲突以及缺少功率或超期的记录', () => {
  const q = 'F0000001CD 3C';
  assert.equal(certificateReply([ccc], [{ id: 'analysis_doc', content: a }], q, '2026-01-01'), null);
  for (const row of [a.replace('170W', '未知'), a.replace('170W', '170W / 230W'),
    a.replace('27-ABC', '27-ABCD'), a.replace(',认证', '\n认证'), a + '\n' + a.replace('170W', '135W'),
    a + '\n' + a.split(',认证')[0]])
    assert.equal(ask(q, row), null);
  assert.equal(ask(q, a, '2024-12-31'), null);
  assert.ok(ask(q, a, '2029-12-31'));
  assert.equal(ask(q, a, '2030-01-01'), null);
});

test('旧表一体机只按完整型号和同一行的电源适配器核对，不能拿 CPU 功耗代替', () => {
  const q = 'F0000001CD 3C';
  const row = '| AIO | F0000001CD | 示例 27-ABC 16G | 处理器45W/170W_89电源适配器/灰 | 5000 | 是 |';
  assert.match(ask(q, row), /2025123412341234/);
  assert.ok(ask(q, row.replace('_89', '')));
  for (const invalid of [row.replace('170W', '230W'), row.replace('27-ABC', '27-ABCD'),
    row.replace('170W_89电源适配器', 'CPU 170W'), row.replace('AIO', '显示器'),
    row.replace('灰', '135W电源适配器'), '| F0000001CD | 示例 27-ABC | 170W电源适配器 | 5000 | | |'])
    assert.equal(ask(q, invalid), null);
});

test('旧部署允许无清单，启用后核对清单与原件内容', (t) => {
  const path = mkdtempSync(join(tmpdir(), 'cert-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const folder = pathToFileURL(path + '/');
  const pdf = join(path, [ccc.model, ccc.kind, ccc.number].join('_') + '.pdf');
  const save = (data) => writeFileSync(join(path, 'index.json'), JSON.stringify(data));
  assert.equal(loadCertificates(folder), null);
  const sample = '%PDF-1.4\nsample';
  const entry = { ...ccc, sha256: createHash('sha256').update(sample).digest('hex') };
  save([entry]);
  assert.throws(() => loadCertificates(folder));
  writeFileSync(pdf, sample);
  assert.deepEqual(loadCertificates(folder), [entry]);
  for (const patch of [{ watts: [] }, { issued: '2026-02-30' }, { model: '../路径' }]) {
    save([{ ...entry, ...patch }]);
    assert.throws(() => loadCertificates(folder));
  }
  save([entry, entry]);
  assert.throws(() => loadCertificates(folder));
  const second = { ...entry, number: '2025123412341235', watts: [230] };
  writeFileSync(join(path, [second.model, second.kind, second.number].join('_') + '.pdf'), sample + '2');
  second.sha256 = createHash('sha256').update(sample + '2').digest('hex');
  save([entry, second]);
  assert.equal(loadCertificates(folder).length, 2);
  save([entry]);
  writeFileSync(pdf, sample + 'changed');
  assert.throws(() => loadCertificates(folder));
});

test('完整系列可直接核对公开 PDF，多证按类别和编号区分，不能推断某个配置适用', () => {
  const entries = [ccc, { ...ccc, number: '2025123412341235', watts: [230] }, radio].map((e) => ({
    ...e, model: '小新24-ILL', stem: '小新24-ILL_' + e.kind + '_' + e.number,
  }));
  const refs = entries.map((e) => ({
    knowledge_filename: e.stem + '_OCR.pdf', content: '小新 24-ILL 证书编号：' + e.number,
  }));
  const find = (q, docs = refs, topic = '') => seriesReply(entries, docs, q, '2026-12-20', topic);
  for (const q of ['小新 24-ILL 3C 证书\\', '小新24 - ill 的ＣＣＣ证书', '联想小新24-ILL的3C认证可以下载吗？']) {
    const result = find(q);
    assert.deepEqual(result.entries, entries.slice(0, 2), q);
    assert.match(result.text, /135W、170W/);
    assert.match(result.text, /230W/);
    assert.doesNotMatch(result.text, /无线电/);
  }
  assert.deepEqual(find('小新24-ILL有哪些证书？').entries, entries);
  assert.deepEqual(find('发我 PDF', refs, '小新24-ILL 3C证书').entries, entries.slice(0, 2));
  assert.deepEqual(find('那无线电呢？', refs, '小新24-ILL 3C证书').entries, [entries[2]]);
  const topic = certificateTopic('小新24-ILL 3C证书', [entries[2]]);
  assert.deepEqual(find('把证书发给我', refs, topic).entries, [entries[2]]);
  assert.equal(find('小新24-ILL 3C证书', [refs[0], refs[0]]).entries.length, 1);
  for (const q of ['小新 24 3C', '小新24-ILL1 3C', '小新24-ILL 65W 3C', '小新24-ILL 65瓦 3C',
    '小新24-ILL F0000001CD 3C', '小新24-ILL U9285H32G1TGW11VX 3C', '小新24-ILL和小新27-ILL证书',
    '小新24-ILL 节能证书', '小新24-ILL 价格', '小新24-ILL 的发票 PDF', '小新24-ILL 3C证书和价格'])
    assert.equal(find(q), null, q);
  for (const patch of [{ content: '小新 24-ILL' }, { content: '小新 27-ILL 证书编号 ' + ccc.number },
    { content: '小新 24-ILL***** 证书编号 ' + ccc.number },
    { knowledge_filename: '其他.pdf' }, { id: 'analysis_123' }])
    assert.equal(find('小新 24-ILL 3C 证书', [{ ...refs[0], ...patch }]), null);
  assert.equal(seriesReply(entries, refs, '小新24-ILL 3C', '2030-01-01'), null);
});

test('粘贴问答表或用口语索取系列证书时保留下载，不能丢弃实际商品限制', () => {
  const entry = { ...ccc, model: '小新24-ILL', stem: '小新24-ILL_3C认证_' + ccc.number };
  const pdf = { knowledge_filename: entry.stem + '_OCR.pdf', content: '小新 24-ILL 证书编号：' + entry.number };
  const find = (q, topic = '') => seriesReply([entry], [pdf], q, '2026-12-20', topic);
  const pasted = '提问\t结果 小新 24-ILL 3C 证书';
  for (const q of [pasted, '提问 结果\n小新 24-ILL 3C 证书\t✅ 支持预览、下载',
    '问题：小新 24-ILL 的 3C 证书支持下载吗？', '小蓝，麻烦把小新24-ILL的3C证书发给我吧，谢谢！',
    '请给我一个小新24-ILL 3C 证书的下载链接']) {
    assert.deepEqual(find(q)?.entries, [entry], q);
  }
  assert.deepEqual(find('能发我一份 PDF 吗？', pasted)?.entries, [entry]);
  for (const detail of ['230W', 'F0J20019CD', '和小新 27-ILL', '和价格', '已撤销', '节能证书', '不需要下载']) {
    assert.equal(find(pasted + '\t' + detail), null, detail);
  }
  assert.equal(find('下载证书', pasted + ' 230W'), null);
});

test('查询只提取型号和证书类别，不依赖外围文字、排版或型号分隔符', () => {
  const entries = [ccc, radio].map((e) => ({
    ...e, model: '小新24-ILL', stem: '小新24-ILL_' + e.kind + '_' + e.number,
  }));
  const refs = entries.map((e) => ({
    knowledge_filename: e.stem + '.pdf', content: '小新 24-ILL 证书编号 ' + e.number,
  }));
  const find = (q, topic) => seriesReply(entries, refs, q, '2026-12-20', topic)?.entries;
  for (const model of ['小新 24-ILL', '小新２４－ｉｌｌ', '小新 24 ill', '小新24ILL', '小新\u200b24−ILL']) {
    for (const wrap of [
      (m) => '📎 客户留言｜' + m + '｜3C 证书｜急着投标，劳驾啦🙏',
      (m) => '【申请部门】采购组\n设备：' + m + '\t资料：ＣＣＣ，拿来存档的',
      (m) => '老板，' + m + '那台的 3 C 认证能甩一份过来不～',
      (m) => 'please 🙏 ' + m + ' 3C certificate PDF, thanks!',
      (m) => '1. 【10:32】请转给采购：' + m + ' 3C 证书来 1 份',
      (m) => 'Please provide ' + m + ' CCC for our project',
    ]) {
      const q = wrap(model);
      assert.deepEqual(find(q), [entries[0]], q);
    }
  }
  assert.deepEqual(find('急用，还有无线电核准的呢？', '小新 24-ILL 的3C证书'), [entries[1]]);
  assert.deepEqual(find('招标用，能发一份 PDF 过来么', '小新24-ILL 的 SRRC'), [entries[1]]);
  assert.deepEqual(find('这台有3C吗？', '小新24-ILL 价格'), [entries[0]]);
  assert.deepEqual(find('小新24-ILL证书'), entries);
  assert.deepEqual(find('小新24-ILL 3C 证书', ''), [entries[0]]);
  assert.equal(find('发我 PDF', '小新24-ILL 的防爆证书'), undefined);
  for (const detail of ['230 W', '二百三十瓦', '16GB', 'PRO版', 'F0J20019CD', '和小新 27-XYZ',
    '与另外一款', '节能证书', '不要发附件', '只要文字', '和多少钱', '和保修政策', '证书过期了吗']) {
    assert.equal(find('麻烦找下小新24-ILL的3C证书，' + detail), undefined, detail);
  }
  for (const q of ['小新24-ILL1 3C', '小新24-ILL-PLUS 3C', '小新24-ILL* 3C', '小新24-ILL PDF',
    '小新24-ILL 的节能证书', '小新24-ILL 的防爆证书', '小新24-ILL 说明书原件', '小新24-ILL 多少钱']) {
    assert.equal(find(q), undefined, q);
  }
});

test('商品查询和系列查询对带噪声的型号使用同一标准，验证证书原文仍须严格匹配', () => {
  const entry = { ...ccc, stem: '示例27-ABC_3C认证_' + ccc.number };
  const other = { ...entry, model: '示例24-DEF' };
  const sheet = { knowledge_filename: '商品.xlsx', content: a };
  const send = (question, model = '示例27-ABC') => {
    const pdf = { knowledge_filename: entry.stem + '.pdf', content: model + ' 证书编号 ' + entry.number };
    return answerOriginals([entry, other], [sheet, pdf], new Set([pdf]),
      'F0000001CD 证书编号 ' + entry.number, question, '2026-12-20');
  };
  assert.deepEqual(send('转采购组：示例27 ABC，F0000001CD 3C 证书'), [entry]);
  assert.deepEqual(send('转采购组：示例24 DEF，F0000001CD 3C 证书'), []);
  assert.deepEqual(send('示例27ABC 3C 证书', '示例27ABC'), []);
  assert.deepEqual(send('示例27ABC F0000001CD 配 2\u200B30W，3C 证书'), []);
});

test('完整配置尾码可定位同系列中的单款，仍拒绝同尾码冲突和不符功率', () => {
  const entry = { ...ccc, stem: '示例27-ABC_3C认证_' + ccc.number };
  const pdf = { knowledge_filename: entry.stem + '.pdf', content: '示例27-ABC 证书编号 ' + ccc.number };
  const row = a.replace('27-ABC', '27-ABC U9285H32G1TW11VX');
  const send = (detail, extra = '') => answerOriginals([entry],
    [pdf, { knowledge_filename: '商品.xlsx', content: [row, b, extra].join('\n') }], new Set([pdf]),
    'F0000001CD 证书编号 ' + ccc.number, '示例27-ABC ' + detail + ' 3C证书', '2026-12-20');
  assert.deepEqual(send('U9285H32G1TW11VX'), [entry]);
  assert.deepEqual(send('U9285H32G1TGW11VX'), []);
  assert.deepEqual(send('U9285H32G1TW11VX 230W'), []);
  assert.deepEqual(send('U9285H32G1TW11VX', row.replace('F0000001CD', 'F0000003CD')), []);
  assert.deepEqual(send('U9285H32G1TW11VX', row.replace('170W', '230W')), []);
});
