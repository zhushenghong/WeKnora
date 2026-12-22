import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openQuota, readUsage } from '../quota.mjs';

const alice = 'a'.repeat(64), bob = 'b'.repeat(64);
const usage = { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 };
const event = { usage, data: { usage } };

test('只采用一次最终用量，兼容两种位置、仅有总数和缺失总数，缓存不重复计入', () => {
  assert.deepEqual(readUsage(event), { input: 30, output: 10, total: 40 });
  assert.deepEqual(readUsage({ data: { usage } }), readUsage(event));
  assert.deepEqual(readUsage({ usage: { prompt_tokens: 30, completion_tokens: 10, cached_tokens: 20 } }), readUsage(event));
  assert.deepEqual(readUsage({ usage: { total_tokens: 42 } }), { input: 0, output: 0, total: 42 });
  for (const bad of [null, {}, { total_tokens: '50' }, { total_tokens: -2 }, { total_tokens: 1.5 },
    { total_tokens: 0 }, { prompt_tokens: 8 }, { ...usage, total_tokens: 4 }])
    assert.equal(readUsage({ usage: bad }), null);
});

test('预占与结算在不同连接间可见，重复结算不多扣，清空历史或重建进程不恢复额度', t => {
  const dir = mkdtempSync(join(tmpdir(), 'xiaolan-quota-'));
  const path = join(dir, 'usage.sqlite');
  const a = openQuota(path), b = openQuota(path);
  t.after(() => { b.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  a.set({ userTokens: 40, siteTokens: 80, hold: 40 });
  const first = a.reserve(alice);
  assert.equal(b.reserve(alice).reason, 'userTokens');
  assert.equal(b.personal(alice).held, 40);
  first.finish(event);
  first.finish(event);
  assert.equal(b.personal(alice).total, 40);
  assert.equal(b.personal(alice).held, 0);
  a.close();
  b.reserve(bob).finish(event);
  assert.equal(b.reserve().reason, 'siteTokens');
  assert.equal(b.report().site.total, 80);
  assert.equal(b.personal(alice).remainingTokens, 0);
  const reopened = openQuota(path);
  assert.equal(reopened.reserve(alice).reason, 'userTokens');
  assert.equal(reopened.report().site.calls, 2);
  reopened.close();
});

test('未回传用量和中断保留占用，明确未发送的问题可撤回，不伪造输入输出', t => {
  const q = openQuota(':memory:');
  t.after(q.close);
  q.set({ hold: 1000, userCalls: 2 });
  q.reserve(alice).cancel();
  q.reserve(alice).finish({});
  q.reserve(alice);
  assert.equal(q.reserve(alice).reason, 'userCalls');
  assert.equal(q.personal(alice).held, 2000);
  assert.equal(q.personal(alice).total, 0);
  assert.equal(q.personal(alice).unknown, 2);
  assert.equal(q.personal(bob).calls, 0);
});

test('按北京时间零点换日，迟到的结果结算到发起日，保留最近 30 个自然日', t => {
  let now = Date.parse('2026-12-21T15:59:59Z');
  t.mock.method(Date, 'now', () => now);
  const q = openQuota(':memory:');
  t.after(q.close);
  q.set({ siteCalls: 1 });
  const previous = q.reserve(alice);
  assert.equal(q.reserve().reason, 'siteCalls');
  now += 1000;
  assert.equal(q.personal(alice).calls, 0);
  q.reserve().finish(event);
  previous.finish(event);
  assert.equal(q.report('2026-12-21').site.total, 40);
  assert.equal(q.report().site.total, 40);
  now += 29 * 86400000;
  q.sweep();
  assert.equal(q.report('2026-12-21').site.calls, 0);
  assert.equal(q.report('2026-12-22').site.calls, 1);
});

test('后台调整全站或指定账号额度，不清零已用量，不接受错误配置', t => {
  const q = openQuota(':memory:');
  t.after(q.close);
  q.reserve(alice).finish(event);
  const id = q.personal(alice).account;
  assert.equal(q.personal(alice).remainingCalls, 49);
  assert.equal(q.personal(alice).remainingTokens, 99960);
  assert.equal(q.report().limits.siteTokens, 2000000);
  q.set({ userCalls: 1 });
  assert.equal(q.reserve(alice).reason, 'userCalls');
  q.set({ userCalls: 5 }, id);
  assert.equal(q.personal(alice).remainingCalls, 4);
  assert.equal(q.personal(bob).remainingCalls, 1);
  assert.doesNotMatch(JSON.stringify(q.report()), new RegExp(alice));
  for (const bad of [{ userTokens: -10 }, { hold: 0 }, { siteCalls: 1.2 }, { other: 20 }])
    assert.throws(() => q.set(bad));
  assert.throws(() => q.set({ siteTokens: 100 }, id));
  assert.throws(() => q.set({ userCalls: 1 }, 'guest'));
  q.reset(id);
  assert.equal(q.personal(alice).remainingCalls, 0);
});
