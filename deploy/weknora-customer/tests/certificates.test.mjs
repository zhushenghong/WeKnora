import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { asksCertificate, certificateReply, loadCertificates } from '../certificates.mjs';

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
  save([entry]);
  writeFileSync(pdf, sample + 'changed');
  assert.throws(() => loadCertificates(folder));
});
