import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, settings } from '../server.mjs';
import { createAccounts } from '../customer-account.mjs';

const env = {
  MODE: 'excel_pdf', SITE_ORIGIN: 'https://shop.example', CHANNEL_ID: 'shop',
  PUBLIC_KBS: 'public', EMBED_TOKEN: 'em_xxxxxxxxxxxxxxx',
  WX_LOGIN: 'required', WX_APP_ID: 'wx0123456789abcdef',
  WX_APP_SECRET: 's'.repeat(32), WX_HISTORY_KEY: 'a'.repeat(64),
};

async function setup(t, extra = {}, file = ':memory:') {
  const cfg = settings({ ...env, ...extra }, null);
  cfg.account.file = file;
  cfg.account.exchange = async (_, code) => 'example_openid_' + code;
  const server = createApp(cfg).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { if (server.listening) server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = async (url, data, token, headers) => {
    const response = await fetch(base + url, {
      method: 'POST', body: JSON.stringify(data),
      headers: { 'content-type': 'application/json', ...(url === '/wx/login' ? {} : { origin: cfg.origin }),
        ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers },
    });
    return { status: response.status, data: await response.json(), retry: response.headers.get('Retry-After') };
  };
  async function login(code = 'first_user') {
    const { data } = await post('/wx/login', { code });
    assert.deepEqual(Object.keys(data), ['ticket']);
    const r = await post('/wx/session', data);
    assert.match(r.data.token, /^[a-f0-9]{64}$/);
    return r.data.token;
  }
  return { cfg, base, server, login, post,
    history: (token, action = 'list') => post('/wx/history', { action }, token),
    ask: (token, text = '你好', ip = '127.0.0.1', conversation) =>
      post('/ask', { text, conversation }, token, { 'x-real-ip': ip }),
  };
}

test('凭据、联系方式和展示配置独立验证，不向浏览器透出密钥', async t => {
  for (const patch of [
    { WX_LOGIN: 'off' }, { WX_APP_SECRET: '' }, { WX_HISTORY_KEY: '' }, { MODE: 'excel' },
    { HUMAN_URL: 'https://example.org/' }, { BACKUP_PHONE: 'invalid' }, { WX_CONTACT: 'yes' },
  ]) assert.throws(() => settings({ ...env, ...patch }, null));
  const { base, ask } = await setup(t, { HUMAN_URL: 'https://work.weixin.qq.com/kf/example',
    WX_LOGIN: 'optional', AI_DISCLOSURE: '测试模型（仅限本机）' });
  const info = await (await fetch(base + '/info')).json();
  assert.equal(info.login, 'optional');
  assert.match(info.provider, /测试模型/);
  assert.doesNotMatch(JSON.stringify(info), /secret|wx0123|ssssssss|aaaaaaaa/i);
  const r = await ask(null, '有现货吗');
  assert.equal(r.data.human, true);
  assert.match(r.data.text, /联系人工/);
});

test('原生客服配置只改变小程序的联系提示，不改变登录要求', async t => {
  const { post } = await setup(t, { WX_CONTACT: 'true', WX_LOGIN: 'optional' });
  const q = { text: '转人工' };
  assert.equal((await post('/ask', q)).data.human, false);
  assert.equal((await post('/ask', q, null, { 'x-xiaolan-view': 'mini' })).data.human, true);
});

test('微信侧兑换、原生登录和同源换票，拒绝过期票据与失效会话', async t => {
  const { post, ask, cfg, history } = await setup(t);
  delete cfg.account.exchange;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url.startsWith('http://127.0.0.1:')) return realFetch(url, options);
    const target = new URL(url);
    assert.equal(target.origin + target.pathname, 'https://api.weixin.qq.com/sns/jscode2session');
    assert.equal(target.searchParams.get('appid'), env.WX_APP_ID);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    const code = target.searchParams.get('js_code');
    if (code === 'wechat_error') return Response.json({ errcode: 40029 });
    if (code === 'unavailable') return new Response('', { status: 503 });
    return Response.json({ openid: 'example_openid', session_key: 'private' });
  });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const ticket = () => post('/wx/login', { code: 'wechat_code' });
  assert.equal((await post('/wx/login', { code: 'wechat_error' })).status, 401);
  assert.equal((await post('/wx/login', { code: 'unavailable' })).status, 503);
  assert.equal((await post('/wx/login', { openid: 'client_choice' })).status, 400);
  assert.equal((await ask()).status, 401);
  const first = (await ticket()).data;
  assert.deepEqual(Object.keys(first), ['ticket']);
  assert.equal((await post('/wx/session', first, null, { origin: 'https://other.example' })).status, 403);
  now += 60000;
  assert.equal((await post('/wx/session', first)).status, 401);
  const next = (await ticket()).data;
  const { data } = await post('/wx/session', next);
  assert.deepEqual(Object.keys(data), ['token']);
  assert.equal((await post('/wx/session', next)).status, 401);
  assert.equal((await history(data.token)).status, 200);
  now += 7200000;
  assert.equal((await ask(data.token)).status, 401);
  assert.equal((await history(data.token)).status, 401);
});

test('同一微信账号换网络或重新登录共用限额，不同账号共用 IP 限额', async t => {
  const { ask, login, cfg } = await setup(t);
  cfg.perMinute = 2;
  const a = await login(), b = await login('second_user'), again = await login();
  assert.equal((await ask(a)).status, 200);
  assert.equal((await ask(b)).status, 200);
  assert.equal((await ask(a)).status, 429);
  assert.equal((await ask(again, '你好', '192.0.2.1')).status, 200);
  const limited = await ask(a, '你好', '192.0.2.2');
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.retry) > 0);
});

test('默认不记录，主动开启后过滤敏感问题，跨账号不可读，清空和退出生效', async t => {
  const { login, history, ask, post } = await setup(t);
  const a = await login(), b = await login('second_user');
  await ask(a);
  {
    const { recording, entries, quota } = (await history(a)).data;
    assert.deepEqual({ recording, entries }, { recording: false, entries: [] });
    assert.equal(quota.calls, 0);
  }
  assert.equal((await history(a, 'enable')).data.recording, true);
  await ask(a, '手机 13800138000');
  await ask(a, '订单ABC-001');
  await ask(a, '你好');
  const { entries } = (await history(a)).data;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].question, '你好');
  assert.deepEqual(Object.keys(entries[0]), ['asked', 'question', 'answer']);
  assert.equal((await history(b)).data.entries.length, 0);
  assert.equal((await post('/wx/history', { action: 'list', owner: 'first_user' }, b)).status, 400);
  await history(b, 'clear');
  assert.equal((await history(a)).data.entries.length, 1);
  const again = await login();
  assert.equal((await history(again)).data.recording, false);
  assert.equal((await history(again)).data.entries.length, 1);
  await history(again, 'clear');
  {
    const { recording, entries, quota } = (await history(a)).data;
    assert.deepEqual({ recording, entries }, { recording: false, entries: [] });
    assert.equal(quota.calls, 0);
  }
  await history(a, 'logout');
  assert.equal((await history(a)).status, 401);
  assert.equal((await ask(a)).status, 401);
});

test('重建后按账号读取最近 50 条，超过 30 天清理，不保存明文 OpenID', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'xiaolan-'));
  const file = join(dir, 'history.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const first = await setup(t, {}, file);
  const token = await first.login();
  first.cfg.perMinute = 60;
  await first.history(token, 'enable');
  for (let i = 0; i < 51; i++) await first.ask(token, '现货' + i);
  await new Promise(resolve => first.server.close(resolve));
  assert.equal(readFileSync(file).includes('example_openid_'), false);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  chmodSync(file, 0o644);
  const second = await setup(t, {}, file);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal((await second.history(token)).status, 401);
  const { entries } = (await second.history(await second.login())).data;
  assert.equal(entries.length, 50);
  assert.equal(entries.at(-1).question, '现货1');
  now += 30 * 86400000;
  assert.equal((await second.history(await second.login())).data.entries.length, 0);
});

test('暂停、清空或退出后延迟到达的回答不再写入历史', async t => {
  const account = settings(env, null).account;
  const accounts = createAccounts({ ...account, file: ':memory:', exchange: async () => 'example_openid' });
  t.after(accounts.close);
  const req = { headers: {} };
  const call = (path, body) => accounts.handle('/wx/' + path, req, body, (_, data) => data);
  for (const action of ['pause', 'clear', 'logout']) {
    const ticket = await call('login', { code: 'wechat_code' });
    req.headers.authorization = 'Bearer ' + (await call('session', ticket)).token;
    await call('history', { action: 'enable' });
    const save = accounts.writer(accounts.identify(req), '测试问题');
    await call('history', { action });
    save('迟到的回答');
    if (action !== 'logout') assert.equal((await call('history', { action: 'list' })).entries.length, 0);
  }
});
