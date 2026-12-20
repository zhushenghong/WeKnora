import { createHash } from 'node:crypto';
import { normalizeQuestion } from './certificate-intent.mjs';
import { asksCertificate, declinesFile, hasPower, queryModels } from './certificates.mjs';
import { screenExcelAnswer } from './rules.mjs';

const compact = s => normalizeQuestion(s).replace(/\s+/gu, '');
const family = /小新AIR|小新|小心|晓新|小芯|小欣|小鑫|YOGA|瑜伽|天逸|天翼|拯救者|来酷|斗战者|GEEKPRO|刃7000/u;
const price = /价格|多少钱|什么价|啥价|报价|售价|卖多少|怎么卖|几块|多少元/u;
const config = /参数|配置|处理器|CPU|显卡|内存|硬盘|屏幕|颜色|电源|分辨率|多大|几G/u;
const another = /推荐|预算|以内|以下|选购|适合|对比|比较|区别|差价|哪款|哪些|有几|一共|最低|最便宜|几种|有没有|有.+吗|售后|保修|质保|服务|退换|发票/u;
const unambiguousCode = /[A-Z0-9]{10,}|[A-Z0-9]{5,}-11[A-Z0-9]+/u;
const help = '请再说一个线索，比如屏幕尺寸、处理器或机身颜色，也可以告诉我铭牌上的型号。';
const retry = () => ({ text: '暂时没能核对到这款商品。' + help, human: false });
const safe = s => !screenExcelAnswer(s, true, '').human;

// 同音词和易混字符只帮助召回。绝不据此改写编码、认证型号或证书正文。
function hints(raw) {
  return compact(raw).replace(/小[心芯欣鑫]|晓新/gu, '小新').replace(/瑜伽/gu, 'YOGA')
    .replace(/天翼/gu, '天逸').replace(/二十([一二三四五六七八九])(?=英?寸|的|一体机|$)/gu,
      (_, n) => String(20 + '零一二三四五六七八九'.indexOf(n)))
    .replace(/(\d{2})[-_]?([1IL]{3})(?=3C|CCC|[^A-Z0-9]|$)/gu, '$1-ILL');
}

export function searchProduct(raw, originals = []) {
  const q = compact(raw);
  const cert = asksCertificate(raw);
  // 未登记的名称也可以按表中机型匹配，例如将 Yogo 与 Yoga 作为近似候选。
  const typed = q.replace(/^(?:请问|帮我查下|联想)+/u, '').match(/^([A-Z]{3,12}|\p{Script=Han}{2,4})(?=\d{2}(?!\d))/u)?.[1];
  const name = family.exec(q)?.[0] || (/上次|看的|那个|一体机|电脑|联想|给我|帮我/u.test(typed) ? '' : typed);
  const size = /\d{2}英?寸/u.test(q);
  if ((!name && !size) || unambiguousCode.test(q.replace(/RTX\d{4}/gu, ' ')) || /作废|改要|说错|不是.+是/u.test(q) ||
      (!cert && another.test(q))) return null;
  // 完整证载型号走已有核验路径。不能把有冲突的编码或后缀降级成相似系列。
  if (cert && (queryModels(originals || [], normalizeQuestion(raw)).length ||
      /\d{2}[-_]?[A-Z]{2,}\d*[-*]/u.test(q))) return null;
  const terms = hints(raw);
  const key = name ? hints(name) : '';
  const detail = characteristics(terms);
  const series = cert && !detail.length && !hasPower(q);
  return { raw, terms, key, series };
}

// 只解读公开商品表的完整单行，不把分析摘要、备注、跨行内容或文件名当成商品选项。
function cellsOf(line) {
  const text = line.normalize('NFKC').trim();
  if (text.startsWith('|') && text.endsWith('|')) {
    const cells = text.slice(1, -1).split('|').map(s => s.trim());
    if (cells.length !== 6) return null;
    if (/^(?:AIO|DT|台式机|一体机)$/iu.test(cells[0]) && /^[A-Z0-9]{10}$/iu.test(cells[1]))
      return [...cells.slice(1, 5), '', ''];
    return cells;
  }
  const fields = text.split(/,\s*(?=(?:商品名称|配置描述|价格\(元\)|备注|认证型号|[B-F])\s*:)/u);
  const keys = /^A\s*:/u.test(text) ? [...'ABCDEF'] : ['商品编码', '商品名称', '配置描述', '价格(元)', '备注', '认证型号'];
  const cells = Array(6).fill('');
  let last = -1;
  for (const field of fields) {
    const i = field.indexOf(':');
    const index = keys.indexOf(field.slice(0, i).trim());
    if (i < 0 || index <= last) return null;
    cells[index] = field.slice(i + 1).trim();
    last = index;
  }
  return cells;
}

function characteristics(q) {
  // 旧表同时出现 CORE U7 256V 和 CORE_U5_226V，按同一种规格比较和展示。
  const normalized = q.replace(/(?<![A-Z])(?:CORE_?)?U_?([3579])_?(?=\d{3}[A-Z]|[^A-Z0-9]|$)/gu, 'ULTRA$1');
  const parts = normalized.match(/RTX\d{4}|(?:CORE)?ULTRA[3579](?:\d{3}[A-Z])?|I[3579](?:-?\d{5})?|(?:8|16|24|32|64|128|256|512)GB?|[12]TB?|深空灰?|云影|海盐|黑色|白色|银色|灰色|独立显卡|独显|集成显卡|集显|核显|\d{2,3}W/gu) || [];
  return [...new Set(parts.map(s => s.replace(/^CORE/u, '').replace(/^独立显卡$/u, '独显')
    .replace(/^(集成显卡|核显)$/u, '集显').replace(/(\d[GT])$/u, '$1B')))];
}

function productRows(refs) {
  const rows = new Map();
  for (const r of refs) {
    if (r.id.startsWith('analysis_') || !/\.xlsx$/iu.test(r.knowledge_filename) || typeof r.content !== 'string') continue;
    for (const line of r.content.split(/\r?\n/u)) {
      const cells = cellsOf(line);
      if (!cells) continue;
      const [code, name, desc, amount, note] = cells;
      const sku = code.toUpperCase();
      if ((sku && !/^[A-Z0-9-]{2,40}$/u.test(sku)) || !name || name.length > 128 || !desc || desc.length > 500 ||
          !safe([name, sku, desc].join(' '))) continue;
      const title = name.replace(/^联想\s*/u, '').replace(/\s+(?:[A-Z0-9-]{9,}|ULTRA\s*\d.*)$/iu, '');
      const model = title.replace(/\s+(20\d\d)$/u, '-$1').replace(/\s+/gu, '');
      if (!/^[\p{Script=Han}A-Za-z0-9.-]{2,48}$/u.test(model)) continue;
      const specs = characteristics(compact(desc));
      const id = createHash('sha256').update(JSON.stringify([r.knowledge_id, sku, name, desc])).digest('hex');
      const fullName = sku ? '' : name;
      const key = sku || compact(name);
      const row = { id, sku, fullName, model, specs, desc, amount, note };
      const prior = rows.get(key);
      if (!rows.has(key)) rows.set(key, row);
      else if (prior && (prior.id !== id || prior.amount !== amount || prior.note !== note)) rows.set(key, null);
    }
  }
  return [...rows.values()].filter(Boolean);
}

// 仅在没有准确名称时允许相差一个字母。还须满足原问题给出的尺寸、版本和配置。
function similarName(model, key) {
  if (key.length < 3) return false;
  const prefix = model.match(/^[A-Z]+|^\p{Script=Han}+/u)?.[0] || '';
  if (Math.abs(prefix.length - key.length) > 1) return false;
  let i = 0;
  while (i < prefix.length && prefix[i] === key[i]) i++;
  return prefix.slice(i + Number(prefix.length >= key.length)) === key.slice(i + Number(key.length >= prefix.length));
}

function filterRows(rows, terms, key) {
  const exact = key && rows.some(r => r.model.toUpperCase().includes(key));
  const size = terms.match(/(?<!\d)(\d{2})(?=英?寸|[-_]|的|RTX|U(?:LTRA)?[3579]|一体机|$|[，,。]|多少钱|价格|3C|证书)/u)?.[1];
  const suffix = terms.replace(/(?:3C|CCC)(?=[^A-Z0-9]|$)/gu, '').match(/\d{2}[-_]([A-Z0-9]{2,8})/u)?.[1];
  const features = characteristics(terms);
  return rows.filter(row => {
    const model = row.model.toUpperCase();
    if (key && !(exact ? model.includes(key) : similarName(model, key))) return false;
    if (size && !model.match(/(?<!\d)\d{2}(?!\d)/gu)?.includes(size)) return false;
    if (suffix && !model.endsWith('-' + suffix)) return false;
    if ((terms.includes('PRO') && !model.includes('PRO')) ||
        (terms.includes('普通') && model.includes('PRO'))) return false;
    if (terms.includes('一体机') && /AIR|MINI|显示器/u.test(model)) return false;
    return features.every(f => row.specs.some(s => s.startsWith(f) || (f === '独显' && /^RTX/u.test(s))));
  });
}

const groupBy = (rows, key) => [...Map.groupBy(rows, key)].map(([label, items]) => ({ label, items }));
const displaySpec = s => s.replace(/^ULTRA([3579])(.+)$/u, 'Ultra $1 $2').replace(/^RTX(\d+)$/u, 'RTX $1');
const describe = row => [row.model, ...row.specs.map(displaySpec)].join(' · ');

// 先区分系列，再按真正有差异的配置分组。一次最多展示四项，避免截断后误称唯一。
function menu(search, rows) {
  if (!rows.length) return retry();
  let options = groupBy(rows, r => r.model);
  let dimension = '型号', shared = '', grouped = false;
  if (options.length === 1 && !search.series) {
    // 手机屏幕只需显示一次共同规格，按钮突出客户实际需要选择的差异。
    const common = rows[0].specs.filter(spec => rows.every(r => r.specs.includes(spec)));
    const variants = rows.map(r => r.specs.filter(s => !common.includes(s)).map(displaySpec).join(' · '));
    const concise = rows.length > 1 && variants.every(Boolean) && new Set(variants).size === rows.length;
    if (concise) shared = describe({ model: rows[0].model, specs: common }) + '\n';
    options = rows.map((r, i) => ({ label: concise ? variants[i] : describe(r), items: [r] }));
    dimension = '配置';
    const labels = options.map(o => o.label);
    for (const o of options) {
      if (labels.indexOf(o.label) === labels.lastIndexOf(o.label)) continue;
      const [row] = o.items;
      o.label = row.sku ? o.label + ' · ' + row.sku : row.fullName;
    }
  }
  if (options.length > 4) {
    for (const [name, get] of [
      ['屏幕尺寸', r => r.model.match(/(?<!\d)\d{2}(?=-)/u)?.[0]?.concat(' 英寸')],
      ['版本', r => /PRO/iu.test(r.model) ? 'Pro 版' : '普通版'],
      ['硬盘容量', r => r.specs.find(s => /^(?:256GB|512GB|[12]TB)$/u.test(s))],
      ['处理器', r => r.specs.find(s => /^(?:ULTRA|I[3579])/u.test(s))],
      ['颜色', r => r.specs.find(s => /[\u4e00-\u9fff]/u.test(s) && !s.includes('显'))],
    ]) {
      const groups = groupBy(rows, get);
      if (groups.length > 1 && groups.length <= 4 && groups.every(o => o.label)) {
        dimension = name;
        grouped = true;
        options = groups;
        break;
      }
    }
  }
  if (options.length > 4) return { text: '有好几款符合条件。' + help, human: false };
  const prompt = options.length === 1 ? '您说的是这款吗？' : '请选一下' + dimension + '，也可以直接回复。';
  return { text: shared + prompt, human: false, choices: options.map(o => o.label),
    selection: { search, options, grouped } };
}

export function productSuggestions(search, refs) {
  const rows = filterRows(productRows(refs), search.terms, search.key);
  if (rows.length > 100) return { text: '有好几款符合条件。' + help, human: false };
  // 会话只保留用于选择的标识和规格，不缓存价格、整行或模型答复。
  return menu(search, rows.map(({ id, sku, fullName, model, specs }) => ({ id, sku, fullName, model, specs })));
}

const reject = /^(?:都不是|不对|不是|不是这款|重新选[择]?|换一[个款]|取消)[。!！]?$/u;
const affirmative = /^(?:对的?|是的?|没错|好的?|确认|就(?:是)?这[个款]|嗯|YES|OK)(?:[,，]?就是这[个款])?[，,。!！]?/u;

export function chooseProduct(selection, raw) {
  const { options, search } = selection;
  const q = compact(raw).replace(/[。?！!]+$/u, '');
  if (/^(?:不确定,?)?(?:帮我)?推荐(?:一下)?$/u.test(q))
    return { reply: { text: '您的预算和主要用途是什么？比如“6000 元以内，办公和剪视频”。', human: false } };
  if (reject.test(q)) return { reply: { text: help, human: false } };
  if (declinesFile(q)) {
    if (options.length === 1 && affirmative.test(q)) {
      const updated = { ...search, raw: search.raw + '，' + raw };
      return chooseProduct({ options, search: updated }, '第1款');
    }
    return { reply: { text: '好的，不发附件。您可以继续问型号、参数或证书编号。', human: false } };
  }
  if (unambiguousCode.test(q)) return null;
  if (hasPower(q)) return { reply: { text: '请一起提供型号和电源功率，我会重新核对。', human: false } };
  const index = q.match(/^第?([1-4一二三四])(?:款|个|项)?$/u)?.[1];
  const yes = q.match(affirmative)?.[0];
  const rest = yes ? q.slice(yes.length) : '';
  let items;
  if (index || yes) {
    const pos = index ? (Number(index) || '一二三四'.indexOf(index) + 1) - 1 : 0;
    if ((yes && options.length > 1) || !options[pos] || (rest && !/^(?:多少钱|价格呢|什么价|看配置|配置呢)$/u.test(rest)))
      return { reply: { ...menu(search, options.flatMap(o => o.items)), text: '请点选一款，或直接告诉我新的型号。' } };
    items = options[pos].items;
  } else {
    const label = options.find(o => compact(o.label) === q);
    if (label) items = label.items;
    else if (/^(?:我要|要|选)?(?:\d{2}(?:英?寸)?|[12]TB?|(?:256|512)(?:GB?)?|\d{1,2}GB?|普通版?|PRO版?|集显|独显|深空灰?|云影|海盐|U(?:LTRA)?[3579]|I[3579]){1,3}的?$/u.test(q)) {
      const terms = q.replace(/^(256|512)(?=的|$)/u, '$1GB');
      items = filterRows(options.flatMap(o => o.items), terms, '');
      if (!items.length) return { reply: { ...menu(search, options.flatMap(o => o.items)), text: '没找到这个配置，请再选一下。' } };
    } else return null;
  }
  const next = rest ? { ...search, raw: rest, series: false } : search;
  if (selection.grouped || (items.length > 1 && !(next.series && items.every(i => i.model === items[0].model))))
    return { reply: menu(next, items) };
  const selected = next.series ? { model: items[0].model } : items[0];
  // 去掉已由顾客确认的模糊称呼，保留证书类别、拒收附件、功率等原始要求。
  const task = hints(next.raw).replace(next.key, '').replace(/(?<=\d)(?=3C|CCC)/gu, ' ')
    .replace(/(?<!\d)(?:PRO)?(?:1[3-7]|2[1-9]|3[0-4])(?:[-_][A-Z1]{2,6})?(?:英?寸)?(?!\d|W|GB?)/u, '')
    .replace(/^(?:联想)?(?:一体机)?/u, '');
  if (asksCertificate(next.raw) && selected.fullName)
    return { reply: { text: '这款商品缺少编码，请按铭牌上的完整认证型号核对证书。', human: false } };
  return { selected, query: (selected.sku || selected.fullName || selected.model) + ' ' + (task || '请介绍配置') };
}

export function selectedFollowUp(selected, raw, delivered) {
  // 已发原件的追问交给证书会话，保留已发类别、补发范围及功率更正。
  if (delivered && asksCertificate(raw)) return null;
  const q = compact(raw);
  if (!selected || family.test(q) || another.test(q) || unambiguousCode.test(q) ||
      /换|其他|另一|改成|\d{2}英?寸/u.test(q) || hasPower(q)) return null;
  if (!price.test(q) && !config.test(q) && !asksCertificate(raw)) return null;
  if (!selected.id && !asksCertificate(raw)) return { refine: selected.model + ' ' + raw };
  if (selected.fullName && asksCertificate(raw))
    return { reply: { text: '请提供铭牌上的完整认证型号，我再核对证书。', human: false } };
  return { selected, query: (selected.sku || selected.fullName || selected.model) + ' ' + raw };
}

// 客户确定配置后重新从当前工作簿读取。只返回同一行的标价和参数，不使用上一轮快照。
export function selectedAnswer(selected, query, refs) {
  if (!selected?.id) return null;
  const row = productRows(refs).find(r => r.id === selected.id && r.sku === selected.sku);
  if (!row) return retry();
  if (asksCertificate(query) || declinesFile(query)) return null;
  const lines = [row.fullName || row.model + '（' + row.sku + '）'];
  if (price.test(query)) {
    if (!/^\d{1,7}(?:\.\d{1,2})?$/u.test(row.amount)) return retry();
    const label = /代理/u.test(row.note) ? '代理参考价' : /零售/u.test(row.note) ? '零售参考价' : '参考价';
    lines.push(label + ' ' + row.amount + ' 元，实际成交请与原销售人员核实。');
  }
  if (config.test(query) || lines.length === 1) {
    const memory = row.desc.split('/').map(s => s.trim()).filter(s => /内存|DDR[3456]/iu.test(s));
    // 单独问内存时只摘出同一行明确标注的内存项，不把硬盘或显存容量当成内存。
    const onlyMemory = /内存/u.test(query) && !/显卡|硬盘|处理器|CPU|参数|配置|电源|屏幕/iu.test(query);
    lines.push(onlyMemory && memory.length === 1 ? '内存规格为 ' + memory[0] + '。' : row.desc);
  }
  return screenExcelAnswer(lines.join('\n'), true, '请补充商品型号或与原销售人员核实。');
}
