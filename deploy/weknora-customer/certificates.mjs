import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { confirmKind, normalizeQuestion as queryText } from './certificate-intent.mjs';

const normalize = (text) => text.normalize('NFKC').toUpperCase().replace(/[‐‑–—]/gu, '-')
  .replace(/[ \t]+/gu, ' ').replace(/ ?- ?/gu, '-');
const compact = (text) => normalize(text).replace(/\s+/gu, '');
const ccc = /(?<![A-Z0-9])(?:3C|CCC)(?![A-Z0-9])|强制性?产品认证/u;
const radio = /无线电|SRRC|型号核准/u;
export function certificateKinds(q) {
  return [ccc.test(q) && '3C', radio.test(q) && '无线电型号核准'].filter(Boolean);
}
export const asksCertificate = (text) => {
  const q = queryText(text);
  return ccc.test(q) || radio.test(q) || /认证|证书|资质|核准|节能证/u.test(q);
};

const fileRequest = /PDF|原件|附件|下载|预览|发我|发给我|链接|再发|重新发|再传|文件/u;
const certificateType = (q) => ccc.test(q) || radio.test(q);
const unsupported = /节能|低蓝光|环保|能效|噪声|无频闪|MTBF|其他认证|ISO|质量体系|CE认证|FCC/u;
const otherDocument = /发票|说明书|报价单|合同|保修卡|检测报告/u;
const declined = /不发附件|(?:不要|不需要|不用|无需|别|不想|禁止)[^，。！？,\n]{0,48}(?:发|给|传|下载|附件|原件|PDF|证书)|(?:只|仅)(?:要|看|需(?:要)?|给|告诉我|告知|说)(?:文字|编号)|(?:PDF|文件|附件)别发/u;
export function declinesFile(q) {
  // 只排除一个证种时，保留另一种的请求，交给 confirmKind 核实。
  const request = q.replace(/(?:不要|不用|不需要)\s*(?:3C|CCC|无线电(?:型号核准)?|SRRC)(?:认证|证书)*\s*[,，、]\s*(?=只要|要的是)/gu, '');
  return declined.test(request);
}
// 类别未指定时只接受泛指证书的提问，不能把“防爆证书”等未知类别兜底成所有证书。
const genericCertificate = /(?:^|[^\p{L}]|\d{2}[-_]?[A-Z]{2,}|[把的有些么种份]|全部|所有|相关|下载|查看|提供|发我)(?:认证|证书|资质)/u;
const recognizedCertificate = (q) => certificateType(q) || genericCertificate.test(q);
function requestsDocument(question, topic) {
  const q = queryText(question);
  if (unsupported.test(q) || otherDocument.test(q) || declinesFile(q)) return false;
  // PDF 是文件格式，单独出现时不能据此猜测用户需要哪种资料。
  if (asksCertificate(q)) return recognizedCertificate(q);
  return fileRequest.test(q) && recognizedCertificate(queryText(topic));
}

// 只剔除用途明确的数字。未识别的数字可能代表型号、编码、配置或电源功率。
function productDetails(text) {
  return text
    .replace(/(?<![A-Z0-9])3C(?![A-Z0-9])/gu, ' ')
    .replace(/^\s*\d{1,2}[.)、]\s*|(?<![A-Z0-9])(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}:\d{2}|\d+\s*(?:份|台|点))|第\d+条/gu, ' ');
}

const otherProduct = /另一款|另外一款|上一款|其他型号/u;
const writtenPower = /功率待确认|[零一二三四五六七八九十百千两](?:瓦|W)/u;
export const hasPower = (text) => writtenPower.test(queryText(text)) || powers(queryText(text)).length > 0;

// 只有省略商品的追问才继承上轮对象。单说“发我 PDF”还需沿用上轮证书类别。
export function certificateFollowUp(text, topic) {
  const q = queryText(text);
  if (!topic || !requestsDocument(q, topic)) return false;
  return !otherProduct.test(q) && !/\d|小新|拯救者|来酷|斗战者|\bYOGA\b/u.test(productDetails(q));
}

// 用上一轮实际发放的资料解析指代。只有模型也判断要附件，才会重新核验同一批编号。
export function refersToLastFile(text) {
  const q = queryText(text);
  return /那(?:一)?份|上(?:一)?份|刚才的|没收到|没保存/u.test(q) &&
    !asksCertificate(q) && !otherProduct.test(q) && !declinesFile(q) && !otherDocument.test(q) &&
    !asksOtherTask(q) && !unsupported.test(q) && !certificateStatus.test(q) &&
    !/\d|小新|拯救者|来酷|斗战者|\bYOGA\b|不用|不要|不需要|别发/u.test(productDetails(q));
}

// 客户补充功率或切换到具体配置后，不让下一次“下载”重新退回之前的整系列。
export function productTopic(topic, question) {
  const q = queryText(question);
  if (/[A-Z0-9-]{10,}|\d{2}-[A-Z]{2,}/u.test(q)) return question;
  if (writtenPower.test(q)) return topic + ' 功率待确认';
  const power = powers(q);
  if (!power.length) return topic;
  return queryText(topic).replace(/\d{1,4}\s*(?:W(?![A-Z])|瓦)/gu, '') + ' ' + power.join('W ') + 'W';
}

// 连续追问“那无线电呢”“发我 PDF”时，保留原商品限定，只更新最近核实的证书类别。
export function certificateTopic(topic, attachments) {
  const subject = queryText(topic).replace(/(?<![A-Z0-9])(?:3C|CCC|SRRC)(?![A-Z0-9])|强制性?产品认证|无线电(?:发射设备)?(?:型号核准)?|型号核准/gu, '');
  const kinds = [...new Set(attachments.map((a) => a.kind))];
  return subject + ' ' + kinds.map((kind) => kind === '3C认证' ? '3C' : '无线电').join(' ');
}

function requestedKind(question, topic) {
  const q = queryText(question);
  const intent = certificateType(q) || !fileRequest.test(q) ? q : queryText(topic);
  const want3c = ccc.test(intent);
  const wantRadio = radio.test(intent);
  return (entry) => !(want3c || wantRadio) || (entry.kind === '3C认证' ? want3c : wantRadio);
}

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}

// 仅加载管理员核对过的原件。清单缺失时兼容旧版，清单与原件不一致时禁止带错资料启动。
export function loadCertificates(folder) {
  let raw;
  try {
    raw = readFileSync(new URL('index.json', folder), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const entries = JSON.parse(raw);
  if (!Array.isArray(entries) || !entries.length) throw Error('证书清单为空或格式错误');
  const seen = new Set();
  for (const { model, kind, number, issued, until, watts, sha256 } of entries) {
    if (
      typeof model !== 'string' || !/^[\p{Script=Han}A-Za-z0-9.-]{2,64}$/u.test(model) ||
      !['3C认证', '无线电型号核准'].includes(kind) ||
      typeof number !== 'string' || !(kind === '3C认证' ? /^\d{16}$/u : /^\d{4}-\d{1,8}$/u).test(number) ||
      !validDate(issued) || !validDate(until) || issued > until ||
      !Array.isArray(watts) || (kind === '3C认证' && !watts.length) ||
      !watts.every((w) => Number.isInteger(w) && w > 0 && w <= 5000)
    ) throw Error('证书清单字段无效');
    const key = [compact(model), kind, number].join('_');
    if (seen.has(key)) throw Error('同一证书重复登记');
    seen.add(key);
    const file = new URL([model, kind, number].join('_') + '.pdf', folder);
    const pdf = readFileSync(file);
    if (pdf.toString('ascii', 0, 5) !== '%PDF-' ||
        createHash('sha256').update(pdf).digest('hex') !== sha256)
      throw Error('证书原件与已核对清单不一致');
  }
  return entries;
}

// 对应 docreader 按行生成的两种表头。禁止跨行拼接型号、功率或用分析结果补字段。
function parseRow(line, knownModels) {
  // 云端的表格解析器也会用 Markdown 行表示六列表，空备注必须保留占位。
  if (line.trim().startsWith('|')) {
    const cells = line.trim().split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== 6 || !line.trim().endsWith('|')) return null;
    // 旧版一体机表没有认证型号列，限用名称开头的完整型号和明确标为电源适配器的配置项。
    const [category, sku, name, description] = cells.map(normalize);
    if (category === 'AIO' && /^[A-Z0-9]{10}$/u.test(sku)) {
      const models = [...knownModels].filter((model) => hasModel(name, model));
      if (models.length !== 1 || !compact(name).startsWith(models[0])) return { sku };
      const power = description.split('/').filter((part) =>
        /^\s*\d{1,4}\s*W(?:_\d+_?)?\s*电源适配器\s*$/u.test(part)).flatMap(powers);
      return { sku, model: models[0], power, name };
    }
    line = cells.map((cell, i) => 'ABCDEF'[i] + ': ' + cell).join(',');
  }
  const fields = normalize(line.trim()).split(/,\s*(?=(?:商品名称|配置描述|价格\(元\)|备注|认证型号|[B-F])\s*:)/u);
  const match = fields[0].match(/^(商品编码|A):\s*([A-Z0-9-]{2,40})$/u);
  if (!match) return null;
  const keys = match[1] === 'A' ? [...'ABCDEF'] : ['商品编码', '商品名称', '配置描述', '价格(元)', '备注', '认证型号'];
  const row = { sku: match[2] };
  const values = [];
  let last = 0;
  for (const field of fields.slice(1)) {
    const sep = field.indexOf(':');
    const index = keys.indexOf(field.slice(0, sep).trim());
    if (index <= last) return row;
    last = index;
    values[index] = field.slice(sep + 1).trim();
  }
  if (!values[1] || !values[2] || !values[5]) return row;
  const model = compact(values[5]);
  if (!/^[\p{Script=Han}A-Z0-9.-]{2,64}$/u.test(model) || !hasModel(values[1], model)) return row;
  return { ...row, model, power: powers(values[2]), name: values[1] };
}

function hasModel(text, model) {
  const pattern = model.replace(/[.*+?^$(){}|[\]\\]/gu, '\\$&').replace(/(?=\d)/u, '\\s*');
  return new RegExp('(?<![A-Z0-9-])' + pattern + '(?![A-Z0-9*-])', 'u').test(text);
}

function powers(text) {
  return [...text.matchAll(/(?<![\d.])(\d{1,4})\s*(?:W(?![A-Z])|瓦)/gu)].map((m) => Number(m[1]));
}

function matches(entries, refs, question, day, topic, forDownload) {
  const q = queryText(topic + ' ' + question);
  const accepts = requestedKind(question, topic);
  if (unsupported.test(q) || otherProduct.test(q) || writtenPower.test(q)) return null;
  const knownModels = new Set(entries.map((e) => compact(e.model)));
  const rows = refs.filter((r) => !r.id?.startsWith('analysis_') && typeof r.content === 'string')
    .flatMap((r) => r.content.split(/\r?\n/u)).map((line) => parseRow(line, knownModels)).filter(Boolean);
  const models = queryModels(entries, q);
  if (models.length > 1) return null;
  const requested = models[0]?.model;
  const details = requested ? q.replace(models[0].token, ' ') : q;
  const codes = new Set(details.match(/(?<![A-Z0-9-])[A-Z0-9]{10}(?![A-Z0-9-])/gu) || []);
  for (const row of rows) {
    if (new RegExp('(?<![A-Z0-9-])' + row.sku + '(?![A-Z0-9-])', 'u').test(q)) codes.add(row.sku);
  }
  if (codes.size > 1 || (!codes.size && !requested)) return null;
  let [sku] = codes;
  const power = powers(q);
  // 同一系列可能有多个配置，完整尾码能唯一定位商品时，按该编码重新核对所有同码行。
  const suffixes = (details.match(/(?<![A-Z0-9-])[A-Z0-9-]{11,}(?![A-Z0-9-])/gu) || [])
    .filter((code) => code !== sku);
  if (suffixes.length && !sku) {
    const paired = rows.filter((row) => row.model === requested &&
      suffixes.every((code) => row.name.split(/\s+/u).includes(code)));
    if (new Set(paired.map((row) => row.sku)).size !== 1) return null;
    sku = paired[0].sku;
  }
  if (power.length > 1 || (forDownload && !sku && !power.length)) return null;
  const selected = rows.filter((r) => sku ? r.sku === sku : r.model === requested);
  const model = selected[0]?.model;
  if (!model || (requested && model !== requested) || selected.some((r) => r.model !== model))
    return null;
  const variants = q.match(/\d{2}\s*-\s*[A-Z][A-Z0-9]{2,}/gu) || [];
  if (variants.some((variant) => !model.endsWith(compact(variant)))) return null;
  if (/小新\s*PRO/u.test(q) && !model.includes('小新PRO')) return null;
  // 用户指定配置尾码时，只允许命中对应商品，防止同系列不同适配器互用证书。
  for (const code of suffixes) {
    if (selected.some((r) => !r.name.split(/\s+/u).includes(code))) return null;
  }
  const applicable = entries.filter((e) => {
    if (compact(e.model) !== model || day < e.issued || day > e.until) return false;
    if (!accepts(e)) return false;
    if (power.length && !selected.some((r) => r.power.length === 1 && r.power[0] === power[0])) return false;
    // 系列查询仅列证书注明的范围，不根据局部检索结果推断整系列均适用。
    if (!e.watts.length) return true;
    if (power.length && !e.watts.includes(power[0])) return false;
    const supported = (r) => r.power.length === 1 && e.watts.includes(r.power[0]);
    return sku ? selected.every(supported) && new Set(selected.map((r) => r.power[0])).size === 1
      : selected.some(supported);
  });
  if (!applicable.length) return null;
  return { applicable, sku };
}

function describeCertificates(applicable, sku) {
  // 日期采用中文单位，防止去掉连字符后被当成连续的个人号码。
  const date = (value) => value.replace('-', '年').replace('-', '月') + '日';
  const lines = applicable.map((e) => (e.kind === '3C认证'
    ? '3C 证书编号 ' + e.number + '，证书列明 ' + e.watts.join('W、') + 'W，有效期至 ' + date(e.until)
    : '无线电型号核准证编号 ' + e.number + '，签发日期 ' + date(e.issued)) + '。');
  return (sku ? sku + ' 对应的 ' : '') + applicable[0].model + ' 系列资料中收录了以下证书。\n' +
    lines.join('\n') + '\n请按设备铭牌核对具体配置，证书当前状态以发证机构核验结果为准。';
}

export function certificateReply(entries, refs, question, day, topic = '') {
  const matched = matches(entries, refs, question, day, topic, false);
  return matched ? describeCertificates(matched.applicable, matched.sku) : null;
}

function verifiesOriginal(entry, ref) {
  return !ref.id?.startsWith('analysis_') &&
    [entry.stem + '.pdf', entry.stem + '_OCR.pdf'].includes(ref.knowledge_filename) &&
    typeof ref.content === 'string' &&
    new RegExp('编号\\s*:?\\s*' + entry.number + '(?![\\d-])', 'u').test(normalize(ref.content)) &&
    hasModel(normalize(ref.content), compact(entry.model));
}

// 型号只来自已审核的清单。允许用户把连接符输成空格或省略，不做相似度猜测。
// 与正文核对分开，不能因为提问允许省略连接符就放宽对 PDF 的核验。
export function queryModels(entries, text) {
  const models = new Set(entries.map((entry) => compact(entry.model)));
  const found = [];
  for (const model of models) {
    const pattern = model.replaceAll('.', '\\.').replace(/(?=\d)/u, '\\s*').replaceAll('-', '[-_\\s]?');
    const token = new RegExp('(?<![A-Z0-9-])' + pattern + '(?![A-Z0-9*-])', 'gu');
    if (text.search(token) >= 0) found.push({ model, token });
  }
  return found;
}

function namesProduct(entries, q) {
  return /[A-Z0-9-]{10,}|\d{2}-[A-Z]{2,}/u.test(q) || queryModels(entries, q).length > 0;
}

// 当前问题明确指定了其他商品时，“可以”“那”等语气词不应引入上一个商品。
export function namesCertificateProduct(entries, question) {
  const q = queryText(question);
  return (asksCertificate(q) || fileRequest.test(q)) && namesProduct(entries, q);
}

const otherTask = /价格|多少钱|报价|售价|预算|对比|比较|推荐|保修|质保|售后|退换|参数|配置|库存|开票/u;
const certificateStatus = /撤销|失效|吊销|暂停|注销|过期|真伪/u;
function asksOtherTask(q) {
  return otherTask.test(q.replace(/(?:报价|价格)(?:先)?(?:不用|不要|不需要)/gu, ''));
}

export function conflictsWithCertificate(q) {
  return unsupported.test(q) || otherDocument.test(q) || certificateStatus.test(q) ||
    asksOtherTask(q) || otherProduct.test(q);
}

export function isProductSupplement(entries, question) {
  const q = queryText(question);
  return !asksCertificate(q) && !asksOtherTask(q) && !otherDocument.test(q) && !declinesFile(q) &&
    !unsupported.test(q) && namesProduct(entries, q);
}

// 识别一个明确的系列和查证意图。只判断会改变匹配结论的线索，外围话术不参与授权。
// 附件还必须由本轮公开库中型号、编号与有效清单完全一致的 PDF 佐证。
export function seriesModel(entries, question, topic = '') {
  if (!requestsDocument(question, topic)) return null;
  const intent = queryText(question);
  const q = queryText(topic) + ' ' + intent;
  if (asksOtherTask(intent) || certificateStatus.test(q) || unsupported.test(q)) return null;
  const models = queryModels(entries, q);
  if (models.length !== 1) return null;
  const [{ model, token }] = models;
  const details = productDetails(q.replace(token, ' '));
  if (otherProduct.test(details) || writtenPower.test(details) || /\d|\b(?:PRO|PLUS|MAX)\b/u.test(details))
    return null;
  return model;
}

export function seriesReply(entries, refs, question, day, topic = '') {
  const model = seriesModel(entries, question, topic);
  if (!model) return null;
  const accepts = requestedKind(question, topic);
  const applicable = entries.filter((e) => compact(e.model) === model && accepts(e) &&
    day >= e.issued && day <= e.until && refs.some((ref) => verifiesOriginal(e, ref)));
  return applicable.length ? { entries: applicable, text: describeCertificates(applicable) } : null;
}

const askModel = '请提供一款电脑的完整型号或商品编码，我再核对对应的证书。';
const askPower = '请核对设备铭牌上的电源功率，并提供完整型号或商品编码，例如“型号 + 135W + 3C 证书”。';
const askKind = '请确认需要哪类证书，3C 认证、无线电型号核准，还是两种都要？';
const askEvidence = '本轮资料无法确认对应的有效原件，请核对商品编码和电源功率，或联系原销售人员。';

// 没有商品信息时可能召回零条资料。只返回固定追问，不能转发未经核验的模型正文。
export function certificateClarification(question, topic, intent) {
  const q = queryText(question);
  const previous = queryText(topic || '');
  if (hasPower(q)) return { ask: askPower };
  if (!intent.model && !intent.sku && requestsDocument(q, previous) && !/\d/u.test(productDetails(q)) &&
      confirmKind(intent.kind, q, previous)) {
    return { ask: askModel, pending: kindNames[intent.kind] };
  }
  if (!intent.model && !intent.sku) return { ask: askModel };
  return { ask: certificateType(q) ? askEvidence : askKind };
}

const kindNames = { '3C': '3C证书', SRRC: '无线电核准证书', ALL: '证书' };

// 意图只用来选择候选，不接受模型凭空补出的型号、编码、功率或类别。
// 同一商品的两种证书可能同时被检索到，先缩小范围，绝不回退到全部原件。
export function resolveCertificate(entries, refs, cited, answer, question, day, topic, intent, resend) {
  const q = queryText(question);
  const previous = queryText(topic || '');
  if (declinesFile(q) || intent?.action === 'text') return null;
  if (conflictsWithCertificate(q))
    return intent?.action === 'attach' ? { ask: '请确认要查询的商品和资料类型，我会分开核对。' } : null;
  if (!intent) {
    if (hasPower(q) && asksCertificate(previous)) return { ask: askPower };
    return requestsDocument(q, previous) ? { ask: askModel } : null;
  }
  if (intent.action === 'clarify') return certificateClarification(q, previous, intent);
  if (!resend && !requestsDocument(q, previous) && !(hasPower(q) && asksCertificate(previous)))
    return { ask: askKind };
  if (!confirmKind(intent.kind, q, previous)) return { ask: askKind };
  if (/不适用|不匹配|不覆盖|相互矛盾/u.test(answer)) return { ask: askEvidence };

  let source = previous + ' ' + q;
  const sku = compact(intent.sku);
  if (sku) {
    // 只把顾客确实输入、且随后能在同一表格行验证的分隔编码还原为整码。
    const token = new RegExp('(?<![A-Z0-9-])' + [...sku].join('\\s*') + '(?![A-Z0-9-])', 'gu');
    if (source.search(token) < 0) return { ask: askModel };
    source = source.replace(token, sku);
  }
  const models = queryModels(entries, source);
  const model = compact(intent.model);
  // 追问里只给编码时，模型可能带出上轮系列。只有同码商品行与 PDF 都支持才接受。
  const modelFromRow = model && sku && !models.length && !/\d{2}\s*[-_]?\s*[A-Z]{2,}/u.test(source.replaceAll(sku, ''));
  if (models.length > 1 || (!model && !sku) || (model && model !== models[0]?.model && !modelFromRow))
    return { ask: askModel };
  const watts = [...new Set(powers(source))];
  if (writtenPower.test(source) || watts.length > 1 || (watts[0] ?? null) !== intent.watts)
    return { ask: askPower };
  const chosen = entries.filter(e => (!model || compact(e.model) === model) && (!resend || resend.includes(e.number)) &&
    (intent.kind === 'ALL' || (e.kind === '3C认证' ? intent.kind === '3C' : intent.kind === 'SRRC')));
  const type = kindNames[intent.kind];
  const series = !sku && !watts.length && seriesModel(entries, type, source);
  if (series) {
    const result = seriesReply(chosen, refs, type, day, series);
    return result ?? { ask: askEvidence };
  }
  // 具体配置还必须在 Excel 行、模型答复和所引用的 PDF 之间交叉核对。
  const match = verifiedAnswer(entries, refs, cited, answer, type, day, source, sku);
  const originals = match.entries.filter(e => chosen.includes(e));
  if (!originals.length) return { ask: watts.length ? askPower : askEvidence };
  return { entries: originals, text: describeCertificates(originals, match.sku),
    sku: match.sku, watts: watts[0] };
}

// 原生问答仍由 WeKnora 生成。下载范围仅取自已核准原件目录，浏览器不提供文件路径。
export function publicOriginals(folder) {
  const entries = loadCertificates(folder);
  if (!entries) return null;
  return entries.map((entry) => {
    const stem = [entry.model, entry.kind, entry.number].join('_');
    const file = new URL(stem + '.pdf', folder);
    return {
      ...entry, stem,
      async read() {
        const bytes = await readFile(file);
        return createHash('sha256').update(bytes).digest('hex') === entry.sha256 ? bytes : null;
      },
    };
  });
}

// 检索候选可能来自多个系列，只有答复实际引用且编号可核对的原件才能返回。
export function answerOriginals(entries, refs, cited, answer, question, day, topic = '') {
  return verifiedAnswer(entries, refs, cited, answer, question, day, topic).entries;
}

function verifiedAnswer(entries, refs, cited, answer, question, day, topic, expectedSku = '') {
  const absent = { entries: [] };
  if (!entries || !requestsDocument(question, topic) ||
      /无法|不能|未能|未查|不足|不符|不匹配|不适用|不覆盖|不在|不支持|不确定|待核实|过期|失效|撤销|暂停/u.test(answer))
    return absent;
  const sheets = refs.filter((r) => /\.xlsx$/iu.test(r.knowledge_filename));
  const series = !expectedSku && seriesReply(entries, [...cited], question, day, topic);
  const match = series ? { applicable: series.entries } : matches(entries, sheets, question, day, topic, true);
  if (!match || (expectedSku && expectedSku !== match.sku)) return absent;
  const code = match.sku;
  const mentioned = normalize(answer).match(/(?<![A-Z0-9-])[A-Z0-9]{10}(?![A-Z0-9-])/gu) || [];
  if (code && (!normalize(answer).includes(code) || mentioned.some((sku) => sku !== code))) return absent;
  const originals = match.applicable.filter((entry) => {
    const numbered = new RegExp('编号\\s*(?:为|是|:)?\\s*' + entry.number + '(?![\\d-])', 'u');
    if (!numbered.test(normalize(answer))) return false;
    return [...cited].some((ref) => verifiesOriginal(entry, ref));
  });
  return { entries: originals, sku: code };
}
