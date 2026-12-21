'use strict';
const get = (id) => document.getElementById(id);
const input = get('question'),
  send = get('send'),
  content = get('content');
const demo = window.offlineExample;
let info = { mode: 'setup' },
  conversation = null,
  busy = false,
  group = 0;

// 首页展示完整问题，聊天时保留短标题和相同的提问内容，避免遮挡对话。
const examples = [
  [
    ['office', '办公选购', '预算 4500 元，办公用'],
    ['compare', '配置对比', '同系列有多个配置，怎么对比？'],
    ['service', '退换货', '电脑拆封后可以退吗？'],
    ['stock', '查询现货', '现在有现货吗？'],
  ],
  [
    ['video', '剪辑选购', '预算 6800 元，剪辑用'],
    ['game', '游戏选购', '预算 5500 元，玩游戏'],
    ['receipt', '开具发票', '可以开公司发票吗？'],
    ['service', '保修期限', '这款电脑保修多久？'],
  ],
];
const trialExamples = [
  [
    ['compare', '小新对比', '小新 27 和 Pro 版|屏幕有何区别？'],
    ['office', '天逸内存', '天逸 510S i3 版|内存有多大？'],
    ['game', '刃系显卡', '拯救者刃 7000K|有哪些显卡？'],
    ['office', 'IPS 屏', '哪些显示器|用了 IPS 面板？'],
  ],
  [
    ['video', '独显版本', 'Yoga 27 一体机|有独显版吗？'],
    ['stock', '随附键鼠', '联想 AI 主机 MINI|带键盘鼠标吗？'],
    ['game', '大内存', 'GeekPro i7 版|有 32GB 内存吗？'],
    ['service', '上门服务', '小新 24 一体机|有上门服务吗？'],
  ],
];
function askExamples() {
  const groups = info.mode === 'trial' ? trialExamples : examples;
  const choices = get('choices');
  choices.replaceChildren();
  for (const [icon, title, display] of groups[group]) {
    // 竖线仅指定窄屏换行位置，提交时仍发送完整的自然语言问题。
    const parts = display.split('|');
    const query = parts.join('');
    const btn = get('choice-template').content.firstElementChild.cloneNode(true);
    btn.querySelector('use').setAttribute('href', '#' + icon);
    const label = btn.querySelector('.label');
    label.classList.add('full');
    for (const segment of parts) {
      const phrase = document.createElement('span');
      phrase.textContent = segment;
      label.append(phrase);
    }
    const short = document.createElement('span');
    short.className = 'label short';
    short.textContent = title;
    btn.append(short);
    btn.title = query;
    btn.setAttribute('aria-label', title + '，' + query);
    btn.onclick = () => ask(query, true);
    choices.append(btn);
  }
}
function setBusy(pending) {
  busy = pending;
  send.disabled = busy || !input.value.trim();
  get('more').disabled = busy;
  get('reset').disabled = busy;
  for (const button of get('choices').children) button.disabled = busy;
}
function contact() {
  const canOpen = Boolean(info.human);
  get('tip').textContent = canOpen
    ? '请在微信客服中发送型号、配置和数量。这里的对话不会自动转发。'
    : demo
      ? '演示页不会联系真实客服。正式接入后，这里会打开公司的微信客服，并显示备用电话。'
      : '客服入口暂未连接，请通过原咨询渠道联系销售人员。';
  get('weixin').hidden = !canOpen;
  if (canOpen) get('weixin').href = info.human;
  get('phone').hidden = !info.phone;
  if (info.phone) {
    get('phone').href = 'tel:' + info.phone;
    get('phone').textContent = '拨打 ' + info.phone;
  }
  if (get('help').showModal) get('help').showModal();
  else get('help').setAttribute('open', '');
}
// 只在微信小程序里点击证书时加载 SDK，脚本失败不影响聊天和普通浏览器下载。
const wechatPin = document.querySelector('meta[name="wechat-sdk-integrity"]')?.content;
let sdkReady;
function wechatBridge() {
  if (sdkReady) return sdkReady;
  sdkReady = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(fail, 8000);
    function fail() {
      clearTimeout(timer);
      script.remove();
      sdkReady = null;
      reject(Error('微信组件不可用'));
    }
    script.onload = () => {
      clearTimeout(timer);
      if (!window.wx?.miniProgram?.navigateTo) return fail();
      resolve(window.wx.miniProgram);
    };
    script.onerror = fail;
    script.integrity = wechatPin;
    script.crossOrigin = 'anonymous';
    script.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js';
    document.head.append(script);
  });
  return sdkReady;
}

function useMiniViewer(card, item) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '微信打开 PDF';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = '复制链接';
  copy.className = 'preview';
  const note = card.querySelector('small');
  const original = note.textContent;
  note.setAttribute('role', 'status');
  // 模拟器和部分微信版本无法调起原生阅读器，允许用户手动在浏览器打开同一份原件。
  // 卡片来自尚未挂载的模板，此时链接的 href 可能仍是相对路径。
  const url = new URL('/certificates/' + item.id + '/download', window.location.origin).href;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(url);
      note.textContent = '链接已复制，请在浏览器中打开。链接自签发起 15 分钟内有效。';
    } catch {
      const field = document.createElement('input');
      field.readOnly = true;
      field.setAttribute('aria-label', '证书临时链接');
      field.value = url;
      note.replaceChildren('请长按复制链接，15 分钟内有效。', field);
      field.focus();
      field.select();
    }
  };
  button.onclick = async () => {
    if (button.disabled) return;
    button.disabled = copy.disabled = true;
    note.textContent = '正在打开证书…';
    let timer;
    try {
      const bridge = await wechatBridge();
      if (!window.WeixinJSBridge) throw Error('微信环境未就绪');
      await new Promise((resolve, reject) => {
        timer = setTimeout(reject, 6000);
        bridge.navigateTo({
          url: '/pages/certificate/index?id=' + item.id,
          success: resolve,
          fail: reject,
        });
      });
      note.textContent = original;
    } catch {
      note.textContent = '微信阅读器暂不可用，请复制链接后在浏览器中打开。';
    } finally {
      clearTimeout(timer);
      button.disabled = copy.disabled = false;
    }
  };
  card.querySelector('.pdf-actions').replaceChildren(button, copy);
}

function appendCertificate(bubble, item) {
  if (!item || typeof item.id !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(item.id)) return;
  const card = get('certificate-template').content.firstElementChild.cloneNode(true);
  const title = item.model + ' · ' + item.kind;
  card.querySelector('strong').textContent = title;
  const watts = item.watts?.length ? ' · ' + item.watts.join('W、') + 'W' : '';
  card.querySelector('.serial').textContent = '编号 ' + item.number + watts;
  // 微信环境标志有时晚于首屏脚本就绪，在实际渲染证书时判断。
  const inMini = wechatPin &&
    (window.__wxjs_environment === 'miniprogram' || /miniProgram/i.test(navigator.userAgent));
  // 路径和动作固定在本站，不跳转到模型生成的地址。
  for (const action of ['preview', 'download']) {
    const link = card.querySelector('.' + action);
    link.href = '/certificates/' + item.id + '/' + action;
    link.setAttribute('aria-label', link.textContent.trim() + ' ' + title + ' ' + item.number);
  }
  if (inMini) useMiniViewer(card, item);
  bubble.append(card);
}

function appendChoices(bubble, choices) {
  if (!Array.isArray(choices) || !choices.length || choices.length > 4) return;
  const list = document.createElement('div');
  list.className = 'products';
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', '选择您要咨询的商品');
  const actions = choices.length > 1 ? ['帮我推荐', '都不是'] : ['都不是'];
  for (const [i, label] of [...choices, ...actions].entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    const action = i >= choices.length;
    if (action) button.className = 'alternative';
    else button.dataset.order = i + 1;
    button.onclick = () => ask(action ? label : '第' + (i + 1) + '款', true, label);
    list.append(button);
  }
  bubble.append(list);
}

function line(text, mine = false, human = false, attachments = [], choices) {
  if (!mine && ['preview', 'trial', 'unavailable'].includes(info.mode) && human) {
    text = '试用服务暂时不可用，请稍后再试或与原销售人员核实。';
    human = false;
  }
  const node = document.createElement('div');
  node.className = mine ? 'msg ask' : 'msg';
  if (!mine) node.append(get('avatar').content.cloneNode(true));
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = text;
  if (!mine && !human && info.certificates && Array.isArray(attachments)) {
    for (const item of attachments) appendCertificate(bubble, item);
  }
  if (!mine && !human && info.excel) appendChoices(bubble, choices);
  node.append(bubble);
  if (human) {
    const btn = document.createElement('button');
    btn.className = 'human';
    btn.textContent = '联系人工';
    btn.onclick = contact;
    bubble.append(btn);
  }
  get('chat').append(node);
  content.scrollTop = content.scrollHeight;
  return node;
}
async function request(url, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), info.excel && body ? 42000 : 18000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      ...(body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
    if (response.status === 429 && !response.headers.get('content-type')?.includes('application/json'))
      return { text: '提问过于频繁，请稍后再试。', human: false };
    const result = await response.json();
    if (response.status === 409) conversation = null;
    if (!response.ok && !result.text) throw Error('暂时无法咨询');
    return result;
  } finally {
    clearTimeout(timer);
  }
}
async function ask(raw, keepDraft = false, display) {
  const text = raw.trim();
  if (!text || busy || get('form').hidden) return;
  // 点击推荐问题时保留客户尚未发送的草稿。
  if (!keepDraft) input.value = '';
  // 选项编号只在当前追问有效，历史卡片不得再次提交。
  for (const button of get('chat').querySelectorAll('.products button:enabled')) button.disabled = true;
  setBusy(true);
  get('intro').hidden = true;
  get('reset').hidden = false;
  get('shell').classList.add('talking');
  line(display || text, true);
  const waiting = line('小蓝正在查资料…');
  waiting.classList.add('waiting');
  try {
    const result = demo ? demo(text) : await request('/ask', { text, conversation });
    if ('conversation' in result) conversation = result.conversation;
    if (!result.text) throw Error('暂时无法咨询');
    waiting.remove();
    line(result.text, false, result.human, result.attachments, result.choices);
  } catch {
    conversation = null;
    waiting.remove();
    line('服务暂时不可用，请稍后再试或联系人工。', false, true);
  } finally {
    setBusy(false);
  }
}
get('about').onclick = () => get('details').showModal();
get('contact').onclick = contact;
get('close').onclick = () =>
  get('help').close ? get('help').close() : get('help').removeAttribute('open');
get('form').onsubmit = (e) => {
  e.preventDefault();
  ask(input.value);
};
input.oninput = () => {
  send.disabled = busy || !input.value.trim();
};
get('more').onclick = () => {
  group = 1 - group;
  askExamples();
};
get('reset').onclick = () => {
  conversation = null;
  input.value = '';
  send.disabled = true;
  get('chat').replaceChildren();
  get('shell').classList.remove('talking');
  get('intro').hidden = false;
  get('reset').hidden = true;
  content.scrollTop = 0;
};
async function init() {
  try {
    info = demo ? { mode: 'demo' } : await request('/info');
  } catch {
    info = { mode: 'unavailable' };
  }
  const modes = {
    demo: '离线演示',
    live: 'AI 咨询',
    manual: '人工服务',
    setup: '未开放',
    trial: 'AI 试用',
    preview: '浏览器试用',
  };
  get('badge').textContent = modes[info.mode] || '暂不可用';
  get('contact').hidden = !demo && !info.human;
  if (info.mode === 'trial') {
    get('intro').querySelector('p').textContent = '选联想电脑、比配置、挑显示器，尽管问我吧！';
    input.placeholder = info.prices ? '输入型号或编码，查价、比配置…' : '输入型号或商品编码，问问小蓝…';
    get('note').textContent = info.prices
      ? '发完整型号或商品编码，例如“F0K20050CD 多少钱？”。电脑显示零售参考价，显示器标明代理参考价。实际成交价、库存和交期请与销售人员核实。'
      : '小蓝可以帮你比较联想电脑和显示器的配置，也能查询部分机型的保修与上门服务。报价、库存和交期请与原销售人员核实。';
    get('privacy').textContent = info.excel
      ? 'AI 根据公开商品表回答，价格仅供参考。请勿输入个人信息。'
      : '云端 AI 根据公开参数回答，请勿输入个人信息。';
  }
  if (info.certificates) {
    input.placeholder = '说个商品名、尺寸或配置，问问小蓝…';
    get('note').textContent = '记不清型号也可以说“小新 27 寸”，我会帮您确认。核对具体设备的证书时，可能还需确认铭牌功率。匹配的证书可预览或下载。实际成交价、库存和交期请与销售人员核实。';
    get('privacy').textContent = 'AI 根据公开商品表和证书回答，请勿输入个人信息。';
    trialExamples[0][3] = ['service', '查询证书', '小新 24-ILL 的|3C 证书'];
  }
  if (demo || info.mode === 'preview') {
    examples[0][1][2] = '轻行 A14 16G 和 轻行 A14 32G 对比';
    get('note').textContent =
      '这是虚构机型演示。试试比较轻行 A14 的两个版本。报价和库存请与原销售人员核实。';
    get('privacy').textContent = '仅用虚构资料，不调用云模型。请勿输入个人信息。';
  }
  if (['trial', 'live'].includes(info.mode)) {
    get('data-note').textContent =
      '问题可能由云端 AI 处理并保留记录。请勿输入个人信息、密码或订单资料。重新咨询会清空本页对话。';
  }
  if (info.mode === 'live')
    get('privacy').textContent = '部分问题由云端 AI 处理。请勿输入个人信息或订单资料。';
  if (['demo', 'live', 'preview', 'trial'].includes(info.mode)) {
    askExamples();
    get('faq').hidden = false;
    get('form').hidden = false;
    return;
  }
  get('intro').hidden = true;
  get('shell').classList.add('talking');
  const message =
    {
      setup: '咨询页尚未开放，正在准备产品资料。',
      manual: '小蓝暂时休息，请联系人工。',
    }[info.mode] || '暂时无法连接服务，请稍后刷新页面重试。';
  get('note').textContent = message;
  line(message, false, Boolean(info.human));
}
init();
