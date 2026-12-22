import { openQuota, quotaFile } from './quota.mjs';
import { accountSettings, createAccounts } from './customer-account.mjs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  certificateClarification, productTopic, publicOriginals, resolveCertificate, seriesModel,
} from './certificates.mjs';
import { certificateSubject, deliveredState, prepareCertificateTurn } from './certificate-dialogue.mjs';
import {
  chooseProduct, productSuggestions, searchProduct, selectedAnswer, selectedFollowUp,
} from './product-selection.mjs';
import { splitCertificateAnswer } from './certificate-intent.mjs';
import {
  directReply,
  excelReply,
  handoff,
  privateQuestion,
  publicPrices,
  screenAnswer,
  screenExcelAnswer,
  trialReply,
} from './rules.mjs';

const fallback = () => handoff('现在暂时无法核实，请点「联系人工」继续咨询。');
const validId = (s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(s);

export function settings(env, catalog) {
  const {
    MODE: selected = 'setup',
    SITE_ORIGIN: origin = '',
    HUMAN_URL: human = '',
    BACKUP_PHONE: phone = '',
    CHANNEL_ID: channel,
    EMBED_TOKEN: token,
    PUBLIC_KBS: allowed = '',
    TRIAL_DOCUMENT_ID: document = '',
  } = env;
  const pdf = selected === 'excel_pdf';
  const account = accountSettings(env, pdf);
  const provider = env.AI_DISCLOSURE || undefined;
  if (provider && (!pdf || provider.length > 240 || /[<>\s]/u.test(provider)))
    throw Error('请核对公开模型及备案说明');
  const nativeContact = env.WX_CONTACT === 'true';
  if ((env.WX_CONTACT && !['true', 'false'].includes(env.WX_CONTACT)) || (nativeContact && !pdf))
    throw Error('微信原生客服仅适用于商品证书模式');
  if (pdf && ((human && !/^https:\/\/(?:work|kf)\.weixin\.qq\.com\/kf\/[a-zA-Z0-9_-]+$/.test(human)) ||
      (phone && !/^\+?\d{7,15}$/.test(phone)))) throw Error('请核对微信客服链接和备用电话');
  const excel = selected === 'excel' || pdf;
  const mode = excel ? 'trial' : selected;
  const kbs = new Set(
    allowed
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  );
  if (!['live', 'manual', 'setup', 'preview', 'trial'].includes(mode))
    throw Error('MODE 不是已知模式');
  if (mode !== 'trial' && document) throw Error('非 AI 试用模式请清空手册 ID');
  if (
    mode === 'trial' &&
    (!/^https:\/\/[a-z0-9.-]+$/.test(origin) ||
      !validId(allowed) ||
      (excel ? Boolean(document) : !validId(document)) ||
      !validId(channel) ||
      !/^em_[a-zA-Z0-9_.-]{12,}$/.test(token || '') ||
      (!pdf && (human || phone)) ||
      catalog)
  )
    throw Error('请核对专用渠道、单个公开库和资料模式。只有手册模式需要指定文档编号。');
  if (
    mode === 'preview' &&
    (catalog?.demo !== true ||
      !catalog.products?.length ||
      !catalog.faq?.length ||
      !/^https:\/\/[a-z0-9.-]+$/.test(origin) ||
      token ||
      channel ||
      kbs.size ||
      human ||
      phone)
  )
    throw Error('浏览器试用仅可加载演示资料，不能绑定渠道、知识库或联系方式');
  if (
    ['live', 'manual'].includes(mode) &&
    (!/^https:\/\/[a-z0-9.-]+$/.test(origin) ||
      !/^https:\/\/(?:work|kf)\.weixin\.qq\.com\/kf\/[a-zA-Z0-9_-]+$/.test(human) ||
      !/^\+?\d[\d-]{5,18}\d$/.test(phone) ||
      !/^\d{7,15}$/.test(phone.replace(/[+-]/g, '')))
  )
    throw Error('请检查站点域名、微信客服链接和备用电话');
  if (
    mode === 'live' &&
    (!validId(channel) ||
      !/^em_[a-zA-Z0-9_.-]{12,}$/.test(token || '') ||
      kbs.size !== 2 ||
      ![...kbs].every(validId) ||
      catalog?.demo !== false ||
      !catalog.products?.length ||
      !catalog.faq?.length)
  )
    throw Error('请配置渠道、两个公开库和正式资料');
  return {
    mode,
    account,
    provider,
    nativeContact,
    excel,
    pdf,
    origin,
    human,
    phone,
    channel,
    token,
    kbs,
    document,
    catalog,
    upstream: 'http://app:8080',
    timeout: excel ? 35000 : 14000,
    // 商品选项与追问共用 /ask，只有公开商品与证书模式放宽到每分钟 20 次。
    perMinute: pdf ? 20 : mode === 'trial' ? 6 : 12,
    daily: mode === 'trial' ? 100 : 1000,
    concurrent: excel ? 2 : mode === 'trial' ? 3 : 5,
  };
}

const trialUnknown = '公开资料中没有足够信息，请补充完整型号或与原销售人员核实。';

// 网页渠道会省略合并段的子段列表。用同一渠道只读回查，原段必须完整落在本轮检索结果内。
async function verifyMergedChunk(id, refs, endpoint, headers, signal, excel) {
  const response = await fetch(endpoint + '/chunks/' + id, { headers, signal, redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    return false;
  }
  const { success, data } = await response.json();
  if (
    !success ||
    data?.id !== id ||
    data.is_enabled !== true ||
    data.chunk_type !== 'text' ||
    typeof data.content !== 'string' ||
    !data.content.trim() ||
    !Number.isInteger(data.start_at) ||
    !Number.isInteger(data.end_at) ||
    data.start_at >= data.end_at
  )
    return false;
  return refs.some(
    (r) =>
      r.knowledge_base_id === data.knowledge_base_id &&
      r.knowledge_id === data.knowledge_id &&
      Number.isInteger(r.start_at) &&
      Number.isInteger(r.end_at) &&
      r.start_at <= data.start_at &&
      typeof r.content === 'string' &&
      // Excel 的分段会重复表头，合并后 end_at 可能只覆盖首段。另用合并正文的字符数核对上界。
      (r.end_at >= data.end_at ||
        (excel && /\.xlsx$/iu.test(r.knowledge_filename) &&
          r.end_at > r.start_at &&
          r.start_at + Array.from(r.content).length >= data.end_at)) &&
      r.content.includes(data.content.trim()),
  );
}

// 混合模式只放行同一个公开库中的一份工作簿和 PDF。分析结果必须能对应到本轮工作簿。
function excelReferences(refs, kbs, pdf) {
  const documents = new Map();
  const chunks = new Map();
  let workbook;
  for (const ref of refs) {
    if (!validId(ref?.id) || !validId(ref.knowledge_id)) return false;
    if (ref.id.startsWith('analysis_')) continue;
    const { knowledge_id: doc, knowledge_filename: file } = ref;
    if (!kbs.has(ref.knowledge_base_id) || typeof file !== 'string') return false;
    if (/\.xlsx$/iu.test(file)) {
      if (workbook && doc !== workbook) return false;
      workbook = doc;
    } else if (!pdf || !/\.pdf$/iu.test(file)) return false;
    if (documents.has(doc) && documents.get(doc) !== file) return false;
    documents.set(doc, file);
    for (const id of [ref.id, ...(Array.isArray(ref.sub_chunk_id) ? ref.sub_chunk_id : [])]) {
      if (!validId(id) || id.startsWith('analysis_') || (chunks.has(id) && chunks.get(id) !== doc))
        return false;
      chunks.set(id, doc);
    }
  }
  return documents.size > 0 && refs.every((r) => !r.id.startsWith('analysis_') ||
    (workbook && r.id === 'analysis_' + workbook && r.knowledge_id === workbook &&
      (!r.knowledge_base_id || kbs.has(r.knowledge_base_id)) &&
      (!r.knowledge_filename || r.knowledge_filename === documents.get(workbook))));
}

async function checkTrialAnswer(answer, refs, searched, endpoint, headers, signal, cfg) {
  const { excel, pdf } = cfg;
  // 候选只来自渠道核验过的工作簿。模型负责检索，首轮不展示推测的报价或附件。
  if (cfg.search) return productSuggestions(cfg.search, searched ? refs : []);
  if (cfg.selected) {
    const response = selectedAnswer(cfg.selected, cfg.question, searched ? refs : []);
    if (response) return response;
  }
  const parsed = pdf ? splitCertificateAnswer(answer) : { text: answer };
  if (parsed.invalid) return { text: '请再确认完整型号和所需证书类别，我会重新核对。', human: false };
  if (!refs.length && cfg.originals && parsed.intent?.action === 'clarify') {
    const { ask, pending } = certificateClarification(cfg.question, cfg.topic, parsed.intent);
    return { text: ask, pending, human: false };
  }
  // 引用由多个流式片段拼成，必须整条核验后再去除文件名和内部编号。
  let verified = searched && refs.length > 0;
  const missing = new Set();
  const cited = new Set();
  const plain = parsed.text.replace(
    /<kb\s+doc="([^"<>]*)"\s+chunk_id="([\w-]+)"(?:\s+kb_id="([\w-]*)")?\s*\/>/gu,
    (_, file, chunk, kb = '') => {
      if (excel && chunk.startsWith('analysis_')) {
        if (
          !refs.some((r) => r.id === chunk) ||
          (kb && !refs.some((r) => r.knowledge_base_id === kb))
        )
          verified = false;
        return '';
      }
      if (!kb) verified = false;
      // 相邻产品合并召回时，引用仍指向原始段落。只认可本轮同库同手册明确列出的编号。
      const matched = refs.find(
        (r) =>
          r.knowledge_base_id === kb &&
          (r.id === chunk || (Array.isArray(r.sub_chunk_id) && r.sub_chunk_id.includes(chunk))),
      );
      if (matched && matched.knowledge_filename === file) cited.add(matched);
      if (!matched) {
        if (
          !refs.some((r) => r.knowledge_base_id === kb) ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu.test(chunk)
        )
          verified = false;
        else missing.add(chunk);
      }
      return '';
    },
  );
  if (
    /[<>]|chunk_id|kb_id|knowledge_id|\.txt\b|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/iu.test(
      plain,
    )
  )
    verified = false;
  // 手册会提醒用户勿发税号、密码等。只改写明确的否定提醒，实际号码和索取信息的句子仍须拦截。
  const safeText = plain
    .replaceAll('**', '')
    // 模型有时另起一行复述检索条数。这种系统说明不代表产品数量。
    .replace(
      /^当前检索内容仅展示\s*\d+\s*条候选内容中的前\s*\d+\s*条，候选条数不代表[^。\n]{1,20}总数。$/gmu,
      '',
    )
    .replace(
      /(?:请勿|切勿|不要|不应|无需)(?:在咨询中)?(?:发送|提供|提交|上传)(?:完整的?)?(?:税号|验证码|密码|手机号|身份证)(?:(?:、|或|和)(?:密码|验证码|发票照片|完整订单截图|税号))*(?=[。，！\n]|$)/gu,
      '请勿发送个人信息或订单资料',
    );
  // 只核验通过内容检查的回答，限制单次追查次数，并与问答共享超时。
  const trusted = verified && missing.size <= 4;
  const pdfTexts = pdf && trusted
    ? refs.filter((r) => !r.id.startsWith('analysis_') && /\.pdf$/iu.test(r.knowledge_filename)
        && typeof r.content === 'string').map((r) => r.content)
    : [];
  const result = excel
    ? screenExcelAnswer(safeText, trusted, trialUnknown, pdfTexts)
    : screenAnswer(safeText, trusted, trialUnknown);
  if (result.text === trialUnknown) return result;
  for (const id of missing) {
    if (!(await verifyMergedChunk(id, refs, endpoint, headers, signal, excel)))
      return handoff(trialUnknown);
  }
  if (pdf && !result.human && cfg.originals) {
    if (/已过期|失效|撤销|暂停|吊销|注销/u.test(result.text)) return result;
    const day = shanghaiDay();
    const certificate = resolveCertificate(cfg.originals, refs, cited, result.text,
      cfg.question, day, cfg.topic, parsed.intent, cfg.resend);
    if (certificate?.ask) return { text: certificate.ask, human: false, pending: certificate.pending };
    if (certificate?.entries) {
      if (cfg.excluded.includes(certificate.entries[0].model.toUpperCase()) ||
          cfg.excluded.includes(certificate.sku))
        return { text: '这个商品与您排除的型号或编码相符，请重新确认需要哪款。', human: false };
      const summary = screenExcelAnswer(certificate.text, trusted, trialUnknown, pdfTexts);
      if (!summary.human) return {
        ...summary, attachments: certificate.entries.map(cfg.issueLink),
        state: deliveredState(certificate, cfg.excluded),
      };
    }
  }
  return result;
}

const shanghaiDay = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

async function weknora(cfg, session, query, charge) {
  const headers = {
    'Content-Type': 'application/json',
    Origin: cfg.origin,
    Authorization: 'Embed ' + cfg.token,
  };
  const endpoint = cfg.upstream + '/api/v1/embed/' + cfg.channel;
  const signal = AbortSignal.timeout(cfg.timeout);
  const post = async (path, body) => {
    const res = await fetch(endpoint + path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
      redirect: 'error',
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw Error('upstream_' + res.status);
    }
    return res;
  };
  if (!session.id) {
    try {
      const created = await (await post('/sessions', {})).json();
      if (!created.success || !validId(created.data?.id) || !created.data.sig)
        throw Error('no_session');
      session.id = created.data.id;
      session.sig = created.data.sig;
    } catch (error) {
      // 会话未建成，问题还没有发给模型。
      charge?.cancel();
      throw error;
    }
  }
  headers['X-Embed-Session'] = session.sig;
  const stream = await post('/knowledge-chat/' + session.id, {
    query,
    agent_enabled: false,
    web_search_enabled: false,
    disable_title: true,
    reasoning_effort: 'off',
  });
  if (!stream.headers.get('content-type')?.includes('text/event-stream')) throw Error('not_sse');
  // 先把回答收完再检查，避免报价、内部引用或半句话先到达客户手机。
  let pending = '',
    answer = '',
    bytes = 0;
  const refs = [];
  let searched = false;
  for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
    bytes += chunk.length;
    if (bytes > 512000) throw Error('stream_limit');
    pending += chunk;
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const event = JSON.parse(line.slice(5));
      const kind = event.response_type;
      // 完成事件携带的是本轮总量。即使稍后的公开资料校验拦截回答，模型也已产生用量。
      if (kind === 'complete' && charge && !charge.finish(event))
        console.warn(JSON.stringify({ trace: cfg.trace, reason: 'usage_missing' }));
      // 快速问答也会发送工具进度。仅接收本地知识检索，工具输出永不转给访客。
      if (cfg.mode === 'trial' && ['tool_call', 'tool_result'].includes(kind)) {
        const data = event.data;
        if (data?.tool_name !== 'knowledge_search' || data.truncated) throw Error('unfinished');
        if (kind === 'tool_result') {
          if (data.search_source !== 'knowledge' || data.web_count !== 0) throw Error('unfinished');
          searched = data.success === true;
        }
        continue;
      }
      if (
        [
          'error',
          'stop',
          'tool_call',
          'tool_result',
          'memory_recalled',
          'tool_approval_required',
        ].includes(kind) ||
        event.data?.truncated
      )
        throw Error('unfinished');
      if (Array.isArray(event.knowledge_references)) refs.push(...event.knowledge_references);
      if (kind === 'answer' && typeof event.content === 'string') answer += event.content;
      if (kind === 'complete') {
        if (event.done !== true) throw Error('incomplete');
        const grounded = refs.length > 0 && refs.every((r) => cfg.kbs.has(r.knowledge_base_id));
        if (cfg.mode === 'trial')
          return checkTrialAnswer(
            answer,
            refs,
            searched &&
              (cfg.excel
                ? excelReferences(refs, cfg.kbs, cfg.pdf)
                : grounded && refs.every((r) => r.knowledge_id === cfg.document)),
            endpoint,
            headers,
            signal,
            cfg,
          );
        return screenAnswer(answer, grounded);
      }
    }
  }
  throw Error('incomplete');
}

// 仅小程序入口需要微信 JS-SDK 1.6.0 跳转到原生登录、客服和 PDF 页面。策略与资源校验共用同一摘要。
const wechatIntegrity = 'sha384-bhnoAf0QbZ3a4P9JqPJNMlBxDP0bxxqnuRLFdwyTOUOUqCcvFKk6Jv4M+x9r+P+d';

async function readBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 4096) return { status: 413 };
    chunks.push(chunk);
  }
  try {
    return { body: JSON.parse(Buffer.concat(chunks).toString()) };
  } catch {
    return { status: 400 };
  }
}

export function createApp(cfg) {
  const quota = cfg.pdf ? openQuota(cfg.quotaFile || ':memory:', {
    get siteCalls() { return cfg.daily; },
    get userMinute() { return cfg.perMinute; },
  }) : undefined;
  const accounts = cfg.account && createAccounts(cfg.account, quota?.personal);
  const contact = Boolean(cfg.human || cfg.phone);
  function limit(key, max) {
    const now = Date.now();
    let rate = rates.get(key);
    if (!rate || rate.until <= now) {
      rate = { count: 0, until: now + 60000 };
      rates.set(key, rate);
    }
    if (++rate.count > max) return Math.ceil((rate.until - now) / 1000);
  }
  // 每次答复签发独立短链接。只在当前进程保存核准的文件对象，不接受任意文件名或文档编号。
  const links = new Map();
  function issueLink(entry) {
    const id = randomUUID();
    const until = Date.now() + 15 * 60000;
    links.set(id, { entry, until });
    const { model, kind, number, watts } = entry;
    return { id, model, kind, number, watts, expiresAt: until };
  }
  const visitors = new Map(),
    rates = new Map();
  let active = 0,
    today = '',
    calls = 0;
  let excelTurn = Promise.resolve();
  const files = new Map([
    ['/', ['index.html', 'text/html']],
    ['/client.js', ['client.js', 'text/javascript']],
    ['/style.css', ['style.css', 'text/css']],
  ]);
  const server = createServer({ requestTimeout: 10000, headersTimeout: 8000 }, async (req, res) => {
    const trace = randomUUID();
    const mini = req.url.startsWith('/?') &&
      new URLSearchParams(req.url.slice(2)).get('from') === 'miniprogram';
    let saveAnswer;
    const send = (status, body, type = 'application/json') => {
      if (saveAnswer && status === 200 && body.text) {
        try {
          saveAnswer(body.text);
        } catch {
          console.warn(JSON.stringify({ trace, reason: 'history_write' }));
          body.historyFailed = true;
        }
      }
      if (cfg.mode === 'trial' && status >= 400 && body.human && !body.quotaExceeded) {
        const text =
          {
            409: '这次咨询已过期或正在处理中，请稍后重新提问。',
            429: '试用请求较多，请稍后再试。',
            503: '试用服务暂时不可用，请稍后重试或与原销售人员核实。',
          }[status] || '请求无效，请刷新页面后重新提问。';
        body = { text, human: contact, conversation: null };
      }
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'" +
          (mini ? "; script-src 'self' '" + wechatIntegrity + "'" : ''),
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Request-Id': trace,
      });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      // 允许浏览器预检页面状态，也支持带来源参数的分享链接。询问接口仍只收 JSON POST。
      const read = req.method === 'GET' || req.method === 'HEAD';
      const path = req.url.split('?', 1)[0];
      if (read && path === '/health') return send(200, { mode: cfg.mode });
      if (read && path === '/info')
        return send(200, {
          mode: cfg.mode,
          provider: cfg.provider,
          login: cfg.account?.mode,
          nativeContact: cfg.nativeContact || undefined,
          human: cfg.human,
          phone: cfg.phone,
          prices: cfg.excel || cfg.prices ? true : undefined,
          excel: cfg.excel || undefined,
          certificates: (cfg.pdf && !!cfg.originals) || undefined,
        });
      const route = read && cfg.pdf && cfg.originals &&
        req.url.match(/^\/certificates\/([a-f0-9-]{36})\/(preview|download)$/u);
      if (route) {
        const link = links.get(route[1]);
        const gone = () => send(404, '证书链接已失效，请回到小蓝重新查询。', 'text/plain');
        if (!link || Date.now() >= link.until) return gone();
        const { entry } = link;
        const day = shanghaiDay();
        if (day < entry.issued || day > entry.until) return gone();
        let bytes;
        try {
          bytes = await entry.read();
        } catch (error) {
          if (error.code !== 'ENOENT') console.warn(JSON.stringify({ trace, reason: 'pdf_unavailable' }));
          return gone();
        }
        if (!bytes) return gone();
        const action = route[2] === 'preview' ? 'inline' : 'attachment';
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': action + '; filename="certificate-' + entry.number +
            '.pdf"; filename*=UTF-8\'\'' + encodeURIComponent(entry.stem + '.pdf'),
          'Content-Length': bytes.length,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Robots-Tag': 'noindex, noarchive',
          'Referrer-Policy': 'no-referrer',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        return res.end(req.method === 'HEAD' ? undefined : bytes);
      }
      if (read && files.has(path)) {
        const [name, type] = files.get(path);
        const content = readFileSync(new URL('./web/' + name, import.meta.url));
        if (mini) {
          const meta = '<meta name="wechat-sdk-integrity" content="' + wechatIntegrity + '">';
          return send(200, content.toString().replace('</head>', meta + '</head>'), type);
        }
        return send(200, content, type);
      }
      const accountRoute = accounts && ['/wx/login', '/wx/session', '/wx/history'].includes(req.url);
      if (req.method !== 'POST' || (!accountRoute && req.url !== '/ask')) return send(404, {});
      if (!['live', 'preview', 'trial'].includes(cfg.mode)) return send(503, fallback());
      // 原生 wx.request 不携带浏览器 Origin，只有登录换票可以使用此入口。
      if (req.headers.origin !== cfg.origin && !(req.url === '/wx/login' && !req.headers.origin))
        return send(403, fallback());
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
        return send(415, fallback());
      // Nginx 仅代理回环端口并覆盖真实地址。账号频率在切换网络或重新登录后仍共享。
      const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
      if (accountRoute) {
        const wait = limit(req.url + ':' + ip, req.url === '/wx/history' ? 60 : 12);
        if (wait) {
          res.setHeader('Retry-After', wait);
          return send(429, {});
        }
        const { status, body } = await readBody(req);
        if (status) return send(status, {});
        return await accounts.handle(req.url, req, body, send);
      }
      const session = accounts?.identify(req);
      if (!session && (cfg.account?.mode === 'required' || req.headers.authorization))
        return send(401, { text: '请在微信小程序中重新登录后咨询。', conversation: null });
      const seconds = limit('ip:' + ip, cfg.perMinute) ||
        (session && limit('user:' + session.owner, quota.minute(session.owner)));
      if (seconds) {
        if (!cfg.pdf) return send(429, handoff('提问过于频繁，请稍后再试或联系人工。'));
        res.setHeader('Retry-After', seconds);
        return send(429, { text: '提问较频繁，请在 ' + seconds + ' 秒后重试。', human: false });
      }
      const { status, body } = await readBody(req);
      if (status) return send(status, fallback());
      const now = Date.now();
      if (
        !body ||
        typeof body.text !== 'string' ||
        !body.text.trim() ||
        body.text.length > 400 ||
        Object.keys(body).some((k) => !['text', 'conversation'].includes(k))
      )
        return send(400, fallback());
      let query = body.text.trim();
      if (body.conversation != null && typeof body.conversation !== 'string') return send(400, fallback());
      const canContact = contact || (cfg.nativeContact && req.headers['x-xiaolan-view'] === 'mini');
      const owner = session?.owner;
      const existing = visitors.get(body.conversation);
      if (existing && existing.owner !== owner)
        return send(409, handoff('这次咨询已过期，请重新描述需求。'));
      if (session && !privateQuestion(query)) saveAnswer = accounts.writer(session, query);
      const trial = cfg.mode === 'trial';
      const previous = trial ? existing : null;
      const previousTopic = previous?.until > now && !previous.busy ? previous.topic : '';
      const direct = cfg.excel
        ? excelReply(query, canContact)
        : trial
          ? trialReply(query, cfg.prices, previousTopic)
          : directReply(query, cfg.catalog);
      // 试用站只读虚构目录，不创建上游会话。没有实际接待路径时不承诺转接。
      if (cfg.mode === 'preview') {
        if (direct && !direct.human) return send(200, { ...direct, conversation: null });
        const reason = direct
          ? direct.text
              .split(/请点|点「联系人工」|请联系人工|请通过微信/)[0]
              .trim()
              .replace(/[，、]$/u, '。')
          : '试用资料中暂时没有这条信息。';
        return send(200, {
          text:
            (reason || '这类问题需要人工核实。') + '\n请与原销售人员核实。试用页暂不提供在线转接。',
          human: false,
          conversation: null,
        });
      }
      // 本地命中另一机型后，下一次云端问答不应沿用旧型号的上下文。
      if (direct) {
        visitors.delete(body.conversation);
        return send(200, { ...direct, conversation: null });
      }
      const key = body.conversation ?? randomUUID();
      const visitor = existing;
      if (body.conversation != null && (!visitor || visitor.until <= now))
        return send(409, handoff('这次咨询已过期，请重新描述需求。'));
      if (visitor?.busy) return send(409, fallback());
      const day = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
      if (day !== today) {
        today = day;
        calls = 0;
      }
      if (!quota && trial && calls >= cfg.daily)
        return send(429, {
          text: '今日 AI 试用次数已用完，请明天再来。',
          human: false,
          conversation: null,
        });
      if ((!quota && calls >= cfg.daily) || active >= cfg.concurrent || (!visitor && visitors.size >= 2000))
        return send(429, fallback());
      const current = visitor || { owner };
      current.until = now + 1200000;
      current.busy = true;
      visitors.set(key, current);
      active++;
      let release;
      try {
        // 同一工作簿的两个分析请求会争用临时表。只排一位，等待时间计入代理超时。
        let upstream = cfg;
        if (cfg.excel) {
          const previousTurn = excelTurn;
          excelTurn = new Promise((resolve) => {
            release = resolve;
          });
          await previousTurn;
          const remaining = cfg.timeout - (Date.now() - now);
          if (res.destroyed || remaining < 5500 || (!quota && calls >= cfg.daily)) {
            visitors.delete(key);
            return send(429, fallback());
          }
          upstream = { ...cfg, timeout: remaining };
        }
        let selection;
        let search;
        if (cfg.pdf) {
          selection = current.selection ? chooseProduct(current.selection, query)
            : selectedFollowUp(current.selected, query, current.certificate?.sent);
          current.selection = undefined;
          current.selected = selection?.selected;
          if (selection?.reply) {
            const { selection: next, ...data } = selection.reply;
            current.selection = next;
            return send(200, { ...data, conversation: key });
          }
          if (selection?.refine) {
            query = selection.refine;
            search = searchProduct(query, cfg.originals);
          } else if (selection) query = selection.query;
          else {
            const pending = current.certificate?.pending;
            search = searchProduct(pending ? query + ' 的' + pending : query, cfg.originals);
          }
          if (search || selection) {
            current.topic = '';
            current.certificate = undefined;
          }
        }
        const turn = cfg.pdf && cfg.originals
          ? prepareCertificateTurn(cfg.originals, current.certificate, current.topic, query) : {};
        if (turn.ask) {
          if (turn.reset) {
            current.certificate = turn.reset;
            current.topic = '';
          }
          return send(200, { text: turn.ask, human: false, conversation: key });
        }
        query = turn.question || query;
        // 短追问带上最近一次明确提问，仍需本轮重新检索并核验来源。
        const followUp =
          trial &&
          current.topic &&
          !turn.explicit &&
          (/^(那|这|它|哪个|哪款|两款|重的|轻的|高配|低配|还有|能否|可以|支持|能不能)/u.test(
            query,
          ) ||
            turn.previous ||
            (cfg.excel &&
              /^(多少钱|价格|差价|什么价|内存|硬盘|保修|显卡)(多少|多久|呢|是多少|怎么样|多大)?[？?。]?$/u.test(
                query,
              )));
        const topic = turn.previous || current.topic;
        const original = turn.original || query;
        let prompt = followUp
          ? '上次问的是「' + topic + '」。这次请回答「' + original + '」'
          : original;
        // 两段表头中，单售显示器的金额位于代理价列。补充列名便于泛化的统计问题找到原表。
        if (
          cfg.excel &&
          /电脑/u.test(query) &&
          /多少款|几款|一共多少|总数|有多少种/u.test(query) &&
          !/显示器|屏幕|面板|包含|含配件/u.test(query)
        ) {
          prompt += cfg.pdf
            ? '（按商品编码去重，结合商品名称和配置描述排除单售显示器。价格单位为元。）'
            : '（按商品表的编码去重统计电脑，尺寸列非空且价格为数字的行是电脑，不含单独的显示器。价格单位为元。）';
        }
        if (cfg.pdf && cfg.originals) {
          upstream = { ...upstream, question: query, topic: followUp ? topic : '', issueLink,
            resend: turn.resend, excluded: turn.excluded };
          const model = seriesModel(cfg.originals, query, upstream.topic);
          if (model) {
            prompt += '（查询' + model + '系列公开证书原文，逐份引用对应证书编号和规格。仅说明证载范围，无需补充商品编码。）';
          }
        }
        if (search) {
          prompt = query + '（顾客可能只记得简称或读音。请检索公开商品表中可能匹配的商品行，' +
            '检索参考词为“' + search.terms + '”。不要猜测具体配置、价格或证书，等顾客确认。）';
        }
        // 队列出队后再检查预算。问候、转人工、纯本地选项和证书澄清都不会消耗每日额度。
        const charge = quota && quota.reserve(owner);
        if (charge?.reason) {
          visitors.delete(key);
          const message = {
            userCalls: '您今天的 AI 咨询次数已用完。',
            userTokens: '您今天的 AI Token 额度已用完。',
            siteCalls: '今天的 AI 咨询名额已用完。',
            siteTokens: '今天的 AI 服务额度已用完。',
          }[charge.reason];
          return send(429, {
            text: message + '北京时间零点恢复。' + (canContact
              ? '如需继续咨询，请点「联系人工」。' : '如需帮助，请联系销售人员。'),
            quotaExceeded: true, human: Boolean(canContact), conversation: null,
          });
        }
        if (!quota) calls++;
        const { pending, state, selection: choices, ...result } = await weknora(
          { ...upstream, trace, question: query, search, selected: current.selected }, current, prompt, charge);
        current.selection = choices;
        if (trial && !result.human && !followUp) current.topic = query;
        if (cfg.pdf && followUp) current.topic = productTopic(current.topic, query);
        if (cfg.pdf) {
          current.certificate = state || (pending ? { pending } : undefined);
          if (state) current.topic = certificateSubject(state);
          if (search) current.topic = '';
        }
        if (result.human) visitors.delete(key);
        return send(200, {
          ...result,
          human: (!trial || canContact) && result.human,
          conversation: result.human ? null : key,
        });
      } catch (error) {
        visitors.delete(key);
        throw error;
      } finally {
        release?.();
        current.busy = false;
        active--;
      }
    } catch (error) {
      const reason = /^(upstream_\d+|incomplete|no_session|unfinished|stream_limit|not_sse)$/.test(
        error.message,
      )
        ? error.message
        : error.name;
      console.warn(JSON.stringify({ trace, reason }));
      if (!res.headersSent)
        send(error.message === 'upstream_429' ? 429 : 503, { ...fallback(), conversation: null });
    }
  });
  const sweep = setInterval(() => {
    try {
      accounts?.sweep();
      if (quota) quota.sweep();
    } catch {
      console.warn(JSON.stringify({ reason: 'history_cleanup' }));
    }
    for (const map of [visitors, rates, links])
      for (const [k, v] of map) if (v.until <= Date.now() && !v.busy) map.delete(k);
  }, 60000);
  sweep.unref();
  server.on('close', () => {
    clearInterval(sweep);
    accounts?.close();
    if (quota) quota.close();
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const catalog = ['live', 'preview'].includes(env.MODE)
    ? JSON.parse(readFileSync(new URL('./published/catalog.json', import.meta.url), 'utf8'))
    : null;
  const cfg = settings(env, catalog);
  if (cfg.pdf) cfg.quotaFile = quotaFile();
  if (cfg.pdf) cfg.originals = publicOriginals(new URL('./published/approved-pdfs/', import.meta.url));
  if (cfg.mode === 'trial' && !cfg.excel) {
    // 旧试用包不含报价表，继续转销售。文件损坏时阻止新版本启动，避免误报。
    try {
      const raw = readFileSync(new URL('./published/retail.json', import.meta.url), 'utf8');
      cfg.prices = publicPrices(JSON.parse(raw));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  createApp(cfg).listen(8088, env.CONTAINER === 'yes' ? '0.0.0.0' : '127.0.0.1');
}
