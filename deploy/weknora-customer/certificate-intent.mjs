// 意图只描述顾客的需求，不允许指定文件、URL、证书编号或知识库。
export function splitCertificateAnswer(answer) {
  const input = answer.trim();
  const marker = /CERT[_ -]?INTENT|["'](?:action|watts|sku|kind|model)["']\s*:/iu;
  if (!marker.test(input)) return { text: answer };
  const invalid = { invalid: true, text: '' };
  const first = input.match(/^CERT_INTENT[ \t]+(\{[^\r\n]{1,400}\})\r?\n/u);
  // 固定的五个标量字段均不含冒号。拒绝重复键，避免 JSON.parse 静默覆盖前面的限制。
  if (!first || first[1].split(':').length !== 6) return invalid;
  const text = input.slice(first[0].length).trim();
  if (!text || marker.test(text)) return invalid;
  let intent;
  try {
    intent = JSON.parse(first[1]);
  } catch {
    return invalid;
  }
  const { action, kind, model, sku, watts } = intent;
  if (Object.keys(intent).sort().join(',') !== 'action,kind,model,sku,watts' ||
      !['attach', 'text', 'clarify'].includes(action) || !['3C', 'SRRC', 'ALL'].includes(kind) ||
      typeof model !== 'string' || !/^[\p{Script=Han}A-Za-z0-9. -]{0,64}$/u.test(model) ||
      typeof sku !== 'string' || !/^(?:[A-Za-z0-9-]{2,40})?$/u.test(sku) ||
      !(watts === null || (Number.isInteger(watts) && watts > 0 && watts <= 5000))) return invalid;
  return { text, intent };
}

// 将中文口述的整数规格转为数字，重复单位、不完整读法留待顾客确认。
function spokenInteger(text) {
  const digits = '零一二三四五六七八九';
  const units = { 十: 10, 百: 100, 千: 1000 };
  let total = 0, last = 10000, digit = null;
  for (const char of text.replaceAll('两', '二')) {
    if (char === '零' && digit === null) continue;
    if (digits.includes(char)) {
      if (digit !== null) return null;
      digit = digits.indexOf(char);
    } else {
      const unit = units[char];
      if (unit >= last || (digit === null && !(unit === 10 && total === 0))) return null;
      total += (digit ?? 1) * unit;
      last = unit;
      digit = null;
    }
  }
  if (digit && last > 10 && total && !text.includes('零')) return null;
  return total + (digit ?? 0) || null;
}

// 仅归一化顾客输入；证书正文和工作簿的型号、规格仍按原文核验。
export function normalizeQuestion(text) {
  return text.normalize('NFKC').toUpperCase()
    .replace(/[\u200B-\u200D\uFEFF]/gu, '')
    .replace(/^[ \t]*[-*]\s+/gmu, '')
    .replace(/\*\*([^*\n]+)\*\*/gu, '$1')
    .replace(/[‐‑–—−]/gu, '-')
    .replace(/([零一二三四五六七八九十百千两]+)(?=杠|瓦|W)/gu,
      (raw) => String(spokenInteger(raw) ?? raw))
    .replace(/(\d)\s*(?:杠|\/)\s*(?=[A-Z]{2})/gu, '$1-')
    .replace(/(?<![.\d])(\d{1,5}(?:\.\d+)?)\s*-?\s*(KW|W(?:ATTS?)?|千瓦|瓦特?)(?![A-Z])/gu,
      (_, value, unit) => {
        const w = Number(value) * (unit === 'KW' || unit === '千瓦' ? 1000 : 1);
        return Number.isInteger(w) && w > 0 && w <= 5000 ? w + 'W' : '功率待确认';
      })
    .replace(/(?<![A-Z0-9])S\s*R\s*R\s*C(?![A-Z0-9])/gu, 'SRRC')
    .replace(/(?:三个?C|三西|3西)(?=\s*(?:认证|证书|核准))/gu, '3C')
    .replace(/(?<=[A-Z])(?=(?:3\s*C|CCC)(?:\s|证书|认证|$))/gu, ' ')
    .replace(/(?<![A-Z0-9])3\s+C(?![A-Z0-9])/gu, '3C')
    .replace(/[ \t]+/gu, ' ').replace(/ ?- ?/gu, '-');
}

// 模型可以消除语义歧义，但不能扩大客户明确指定的证书范围。
export function confirmKind(kind, question, topic) {
  const types = /3C|CCC|强制性?产品认证|SRRC|无线电|型号核准/u;
  const intent = types.test(question) ? question : topic;
  const excluded = new Set();
  const wanted = new Set();
  for (const m of intent.matchAll(/(?<![A-Z0-9])(?:3C|CCC|SRRC)(?![A-Z0-9])|强制性?产品认证|无线电(?:发射设备)?(?:型号核准)?|型号核准/gu)) {
    const category = /3C|CCC|强制/u.test(m[0]) ? '3C' : 'SRRC';
    const before = intent.slice(0, m.index);
    const after = intent.slice(m.index + m[0].length);
    if (/(?:不要|不是|不用|不需要|排除|不含|别发)\s*$/u.test(before) ||
        /^(?:的|证书|认证)*\s*(?:不要|不用|不需要)/u.test(after)) excluded.add(category);
    else wanted.add(category);
  }
  if (kind === 'ALL') return !excluded.size && wanted.size !== 1;
  return !excluded.has(kind) && ((!wanted.size && !excluded.size) || wanted.has(kind));
}
