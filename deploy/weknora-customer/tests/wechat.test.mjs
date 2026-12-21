import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { once } from 'node:events';
import { createApp } from '../server.mjs';

const source = path => readFileSync(new URL('../miniprogram/' + path, import.meta.url), 'utf8');
const id = 'f285e24b-f331-4e44-9dff-f2d045d256ca';
const origin = 'https://kf.booksee.top';

function load(name, wx = {}) {
  let page;
  runInNewContext(source('pages/' + name + '/index.js'), {
    wx, getCurrentPages: () => [{}, {}], Page(def) { page = def; },
    require(path) {
      assert.equal(path, '../../site');
      const module = {};
      runInNewContext(source('site.js'), { module });
      return module.exports;
    },
  });
  page.setData = (patch, done) => { Object.assign(page.data, patch); done?.(); };
  return page;
}

test('小程序包只有公开客服和证书两页，所有页面均有视图和控制器', () => {
  const app = JSON.parse(source('app.json'));
  assert.deepEqual(app.pages, ['pages/chat/index', 'pages/certificate/index']);
  for (const page of app.pages) {
    assert.ok(source(page + '.js').includes('Page('));
    assert.equal(typeof JSON.parse(source(page + '.json')), 'object');
    assert.ok(source(page + '.wxml').trim());
  }
  assert.match(source('pages/chat/index.wxml'), /<web-view/);
});

test('入口不接收外部地址，重试和分享均不带对话或临时证书', () => {
  let copied;
  const page = load('chat', { setClipboardData({ data }) { copied = data; } });
  page.onLoad?.({ url: 'https://invalid.example', id });
  assert.equal(page.data.src, origin + '/?from=miniprogram');
  page.onError();
  assert.ok(page.data.failed);
  page.copyLink();
  assert.equal(copied, origin + '/');
  page.retry();
  assert.equal(page.data.failed, false);
  const share = page.onShareAppMessage({ webViewUrl: origin + '/?id=' + id });
  assert.equal(share.path, '/pages/chat/index');
  assert.equal(share.imageUrl, '/share.png');
  assert.ok(readFileSync(new URL('../miniprogram/share.png', import.meta.url)).length > 0);
});

test('证书仅接受网关签发的 UUID，下载成功后交给微信 PDF 查看器', () => {
  let task, viewer;
  const page = load('certificate', {
    downloadFile(opts) { task = opts; },
    openDocument(opts) { viewer = opts; },
  });
  page.onLoad({ id, url: 'https://invalid.example' });
  assert.equal(task.url, origin + '/certificates/' + id + '/download');
  assert.ok(task.timeout > 0);
  task.success({ statusCode: 200, tempFilePath: 'wxfile://test.pdf' });
  assert.equal(viewer.filePath, 'wxfile://test.pdf');
  assert.equal(viewer.fileType, 'pdf');
  assert.equal(viewer.showMenu, true);
  viewer.fail();
  assert.match(page.data.message, /打开/);
  assert.equal(page.data.retryable, true);
  assert.equal(page.onShareAppMessage, undefined);
});

test('无效证书不发请求，过期和限流分别引导重查或稍后重试', () => {
  let task;
  const wx = { downloadFile(opts) { task = opts; }, openDocument() { assert.fail(); } };
  for (const bad of ['', null, '../other', id + '?x', 'https://invalid.example/', 'a'.repeat(36)]) {
    const page = load('certificate', wx);
    page.onLoad({ id: bad });
    assert.equal(task, undefined);
    assert.equal(page.data.retryable, false);
  }
  for (const statusCode of [404, 429, 500]) {
    const page = load('certificate', wx);
    page.onLoad({ id });
    task.success({ statusCode, tempFilePath: 'wxfile://error' });
    assert.equal(page.data.retryable, statusCode !== 404);
    if (statusCode === 404) assert.match(page.data.message, /重新查/);
    if (statusCode === 429) assert.match(page.data.message, /频繁/);
  }
});

test('微信 fail 回调区分下载失败原因，不在提示里泄露临时地址', () => {
  const cases = [
    [{ errMsg: 'downloadFile:fail url not in domain list' }, /域名/],
    [{ errMsg: 'downloadFile:fail timeout' }, /超时/],
    [{ errMsg: 'downloadFile:fail ssl handshake failed' }, /安全连接/],
    [{ errMsg: 'downloadFile:fail no space left on device' }, /空间/],
    [{ errMsg: 'downloadFile:fail response status code 404' }, /重新查/],
    [{ statusCode: 429 }, /频繁/],
    [{ errMsg: 'downloadFile:fail unknown' }, /下载/],
  ];
  for (const [err, expected] of cases) {
    let task;
    const page = load('certificate', { downloadFile(opts) { task = opts; } });
    page.onLoad({ id });
    task.fail({ ...err, errMsg: (err.errMsg || '') + ' ' + task.url });
    assert.match(page.data.message, expected);
    assert.doesNotMatch(page.data.message, /https:|f285e24b/);
    if (/安全连接|重新查|频繁/.test(page.data.message)) assert.equal(page.data.canCopy, false);
  }
});

test('下载仅返回 filePath 也能打开，没有本地路径时不调用阅读器', () => {
  let task, viewer;
  const page = load('certificate', {
    downloadFile(opts) { task = opts; },
    openDocument(opts) { viewer = opts; },
  });
  page.onLoad({ id });
  task.success({ statusCode: 200 });
  assert.equal(viewer, undefined);
  assert.match(page.data.message, /未能保存/);
  page.download();
  task.success({ statusCode: 200, filePath: 'wxfile://test.pdf' });
  assert.equal(viewer.filePath, 'wxfile://test.pdf');
  viewer.success();
  assert.equal(page.data.canCopy, false);
});

test('下载或阅读失败可复制同一临时链接，失效后不再复制', () => {
  let task, viewer;
  const copies = [];
  const page = load('certificate', {
    downloadFile(opts) { task = opts; },
    openDocument(opts) { viewer = opts; },
    setClipboardData(opts) { copies.push(opts.data); },
  });
  page.onLoad({ id, url: 'https://invalid.example' });
  page.copyLink();
  assert.equal(copies.length, 0);
  task.fail({ errMsg: 'downloadFile:fail timeout' });
  page.copyLink();
  page.download();
  task.success({ statusCode: 200, tempFilePath: 'wxfile://test.pdf' });
  viewer.fail();
  page.copyLink();
  page.download();
  task.success({ statusCode: 404 });
  page.copyLink();
  assert.deepEqual(copies, Array(2).fill(origin + '/certificates/' + id + '/download'));
  assert.match(source('pages/certificate/index.wxml'), /bindtap="copyLink"/);
});

test('返回聊天后中止下载，迟到的回调不会打开文件', () => {
  let task, aborted = false;
  const page = load('certificate', {
    downloadFile(opts) { task = opts; return { abort() { aborted = true; } }; },
    openDocument() { assert.fail(); },
  });
  page.onLoad({ id });
  page.onUnload();
  assert.ok(aborted);
  task.success({ statusCode: 200, tempFilePath: 'wxfile://late.pdf' });
});

test('同一时刻只下载一次，失败可重试，返回聊天不重建原来的对话页', () => {
  const tasks = [];
  const api = {
    downloadFile(opts) { tasks.push(opts); },
    openDocument(opts) { opts.success(); },
  };
  const page = load('certificate', api);
  page.onLoad({ id });
  page.download();
  assert.equal(tasks.length, 1);
  tasks[0].fail();
  assert.ok(page.data.retryable);
  page.download();
  tasks[1].success({ statusCode: 200, tempFilePath: 'wxfile://test.pdf' });
  assert.ok(page.data.opened);
  let wentBack = false;
  api.navigateBack = () => { wentBack = true; };
  page.back();
  assert.ok(wentBack);
});

test('仅小程序入口允许加载指定摘要的微信脚本，普通网页保持原有策略', async t => {
  const server = createApp({ mode: 'setup' }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const policy = async path => (await fetch(base + path, { method: 'HEAD' })).headers.get('content-security-policy');
  const normal = await policy('/');
  const mini = await policy('/?from=miniprogram');
  assert.match(normal, /default-src 'self'/);
  assert.doesNotMatch(normal, /sha384|res\.wx/);
  assert.equal(await policy('/?from=share'), normal);
  assert.match(mini, /script-src 'self' 'sha384-[a-zA-Z0-9+/]{64}'/);
  assert.doesNotMatch(mini, /unsafe-inline|unsafe-eval/);
  const html = await (await fetch(base + '/?from=miniprogram&lang=zh')).text();
  const pin = html.match(/name="wechat-sdk-integrity" content="([^"]+)"/)[1];
  assert.ok(mini.includes("'" + pin + "'"));
  assert.doesNotMatch(await (await fetch(base + '/')).text(), /wechat-sdk-integrity/);
});

test('微信登录须主动同意，只在网关换取一次性票据，重试和分享不复用票据', () => {
  let login, request;
  const page = load('chat', {
    login(opts) { login = opts; },
    request(opts) { request = opts; },
  });
  page.onLoad({ view: 'login', ticket: 'b'.repeat(64) });
  assert.equal(login, undefined);
  assert.equal(page.data.src, origin + '/?from=miniprogram');
  page.login();
  assert.ok(login.timeout > 0);
  login.success({ code: 'wechat_code' });
  assert.equal(request.url, origin + '/wx/login');
  assert.equal(request.method, 'POST');
  assert.equal(request.data.code, 'wechat_code');
  assert.ok(request.timeout > 0);
  request.success({ statusCode: 200, data: { ticket: 'a'.repeat(64) } });
  assert.equal(page.data.src, origin + '/?from=miniprogram#ticket=' + 'a'.repeat(64));
  assert.equal(page.data.view, 'chat');
  assert.equal(page.onShareAppMessage().path, '/pages/chat/index');
  page.onError();
  page.retry();
  assert.equal(page.data.src, origin + '/?from=miniprogram');
  assert.equal(page.data.view, 'login');
});

test('微信换票失败时不跳转，离开原生登录页后不处理回调', () => {
  let request, aborted = false;
  const page = load('chat', {
    login(opts) { opts.success({ code: 'wechat_code' }); },
    request(opts) { request = opts; return { abort() { aborted = true; } }; },
  });
  page.onLoad({ view: 'login' });
  page.login();
  request.success({ statusCode: 200, data: { ticket: '?other' } });
  assert.match(page.data.notice, /重试/);
  assert.equal(page.data.pending, false);
  page.login();
  page.onUnload();
  request.success({ statusCode: 200, data: { ticket: 'b'.repeat(64) } });
  assert.equal(aborted, true);
  assert.equal(page.data.view, 'login');
});

test('人工页只用微信原生客服，不接收外部跳转地址或客户资料', () => {
  const page = load('chat');
  page.onLoad({ view: 'service', url: 'https://other.example' });
  assert.equal(page.data.view, 'service');
  assert.equal(page.data.src, origin + '/?from=miniprogram');
  assert.match(source('pages/chat/index.wxml'), /open-type="contact"/);
  assert.doesNotMatch(source('pages/chat/index.wxml'), /getPhoneNumber|session-from/);
});
