import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

const normalize = (text) => text.normalize('NFKC').toUpperCase().replace(/[‑–—]/gu, '-');
const compact = (text) => normalize(text).replace(/\s+/gu, '');
const ccc = /(?<![A-Z0-9])(?:3C|CCC)(?![A-Z0-9])|强制性?产品认证/u;
const radio = /无线电|SRRC|型号核准/u;
export const asksCertificate = (text) => {
  const q = normalize(text);
  return ccc.test(q) || radio.test(q) || /认证|证书|资质|核准|节能证/u.test(q);
};

export function certificateFollowUp(text) {
  const q = normalize(text).replace(/SRRC|CCC|3C/gu, '');
  return !/[A-Z0-9]|小新|拯救者|来酷|斗战者|另一款|上一款/u.test(q);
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
      !watts.every((w) => Number.isInteger(w) && w > 0 && w <= 5000) ||
      seen.has(compact(model) + kind)
    ) throw Error('证书清单字段无效或存在同型号同类别冲突');
    seen.add(compact(model) + kind);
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
  return new RegExp('(?<![A-Z0-9-])' + pattern + '(?![A-Z0-9-])', 'u').test(text);
}

function powers(text) {
  return [...text.matchAll(/(?<![\d.])(\d{1,4})\s*(?:W(?![A-Z])|瓦)/gu)].map((m) => Number(m[1]));
}

function matches(entries, refs, question, day, topic, forDownload) {
  const intent = normalize(question);
  const q = normalize(topic + ' ' + question);
  const want3c = ccc.test(intent);
  const wantRadio = radio.test(intent);
  if (/节能|低蓝光|环保|能效|噪声|无频闪|MTBF|其他认证|ISO|质量体系|CE认证|FCC/u.test(intent))
    return null;
  const knownModels = new Set(entries.map((e) => compact(e.model)));
  const rows = refs.filter((r) => !r.id?.startsWith('analysis_') && typeof r.content === 'string')
    .flatMap((r) => r.content.split(/\r?\n/u)).map((line) => parseRow(line, knownModels)).filter(Boolean);
  const models = new Set([...knownModels].filter((m) => hasModel(q, m)));
  const codes = new Set(q.match(/(?<![A-Z0-9-])[A-Z0-9]{10}(?![A-Z0-9-])/gu) || []);
  for (const row of rows) {
    if (new RegExp('(?<![A-Z0-9-])' + row.sku + '(?![A-Z0-9-])', 'u').test(q)) codes.add(row.sku);
  }
  if (codes.size > 1 || models.size > 1 || (!codes.size && !models.size)) return null;
  const [sku] = codes;
  const [requested] = models;
  if (forDownload && !sku && powers(q).length !== 1) return null;
  const selected = rows.filter((r) => sku ? r.sku === sku : r.model === requested);
  const model = selected[0]?.model;
  if (!model || (requested && model !== requested) || selected.some((r) => r.model !== model))
    return null;
  const variants = q.match(/\d{2}\s*-\s*[A-Z][A-Z0-9]{2,}/gu) || [];
  if (variants.some((variant) => !model.endsWith(compact(variant)))) return null;
  if (/小新\s*PRO/u.test(q) && !model.includes('小新PRO')) return null;
  // 用户指定配置尾码时，只允许命中对应商品，防止同系列不同适配器互用证书。
  const suffixes = q.match(/(?<![A-Z0-9-])[A-Z0-9-]{11,}(?![A-Z0-9-])/gu) || [];
  for (const code of suffixes) {
    if (code === model || code === sku) continue;
    if (selected.some((r) => !r.name.split(/\s+/u).includes(code))) return null;
  }
  const power = powers(q);
  if (power.length > 1) return null;
  const applicable = entries.filter((e) => {
    if (compact(e.model) !== model || day < e.issued || day > e.until) return false;
    if ((want3c || wantRadio) && !(e.kind === '3C认证' ? want3c : wantRadio)) return false;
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

export function certificateReply(entries, refs, question, day, topic = '') {
  const matched = matches(entries, refs, question, day, topic, false);
  if (!matched) return null;
  const { applicable, sku } = matched;
  const lines = applicable.map((e) => e.kind + '编号 ' + e.number +
    (e.kind === '3C认证' ? '，证书列明 ' + e.watts.join('W、') + 'W，有效期至 ' + e.until
      : '，签发日期 ' + e.issued) + '。');
  return (sku ? sku + ' 对应的 ' : '') + applicable[0].model + ' 系列资料中收录了以下证书。\n' +
    lines.join('\n') + '\n具体设备适用性和证书状态请以铭牌及发证机构核验结果为准。';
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
  if (!entries || !(asksCertificate(question) || /PDF|原件/iu.test(question)) ||
      /无法|不能|未能|未查|不足|不符|不匹配|不适用|不覆盖|不在|不支持|不确定|待核实|过期|失效|撤销|暂停/u.test(answer))
    return [];
  const sheets = refs.filter((r) => /\.xlsx$/iu.test(r.knowledge_filename));
  const match = matches(entries, sheets, question, day, topic, true);
  if (!match) return [];
  const code = match.sku;
  const mentioned = normalize(answer).match(/(?<![A-Z0-9-])[A-Z0-9]{10}(?![A-Z0-9-])/gu) || [];
  if (code && (!normalize(answer).includes(code) || mentioned.some((sku) => sku !== code))) return [];
  return match.applicable.filter((entry) => {
    const numbered = new RegExp('编号\\s*(?:为|是|:)?\\s*' + entry.number + '(?![\\d-])', 'u');
    if (!numbered.test(normalize(answer))) return false;
    return [...cited].some((ref) =>
      [entry.stem + '.pdf', entry.stem + '_OCR.pdf'].includes(ref.knowledge_filename) &&
      typeof ref.content === 'string' && numbered.test(normalize(ref.content)) &&
      hasModel(normalize(ref.content), compact(entry.model)));
  });
}
