import { normalizeQuestion } from './certificate-intent.mjs';
import {
  certificateFollowUp, certificateKinds, conflictsWithCertificate, declinesFile, hasPower,
  isProductSupplement, namesCertificateProduct, queryModels, refersToLastFile,
} from './certificates.mjs';

const codePattern = /(?<![A-Z0-9-])[A-Z0-9]{10}(?![A-Z0-9-])/gu;
const replacement = /改要|换成|改成|更正为|实际要的是|要的是/u;
const kindName = kind => kind === '3C认证' ? '3C' : '无线电型号核准';

// 只保留本次核实的同一件商品。补发保留编号和类别，不保存旧链接、正文或检索结果。
export function deliveredState(match, excluded) {
  const sent = match.entries.map(({ kind, number }) => ({ kind: kindName(kind), number }));
  return {
    model: match.entries[0].model, sku: match.sku || '', watts: match.watts ?? null,
    kinds: [...new Set(sent.map(item => item.kind))], excluded, sent,
  };
}

export function certificateSubject(state) {
  return [state.model, state.sku, state.watts && state.watts + 'W', ...state.kinds].filter(Boolean).join(' ');
}

// 仅允许丢弃明确撤回且与新目标不同的完整商品。功率、编码和禁止发附件等限制不能被截掉。
function correctedProduct(entries, text) {
  const split = replacement.exec(text);
  if (!split) return null;
  const before = text.slice(0, split.index);
  const after = text.slice(split.index);
  if (!/作废|说错|记错|记反|不要|不是|弄错|写错/u.test(before) ||
      declinesFile(before) || conflictsWithCertificate(before) || hasPower(before)) return null;
  const discarded = queryModels(entries, before).map(item => item.model);
  const codes = before.match(codePattern) || [];
  const selected = queryModels(entries, after).map(item => item.model);
  const replacements = after.match(codePattern) || [];
  if (discarded.length + codes.length !== 1 || selected.length + replacements.length !== 1) return null;
  const excluded = [...discarded, ...codes];
  if (excluded.some(id => selected.includes(id) || replacements.includes(id))) return null;
  let question = after;
  // “别发24寸的”仅在旧、新尺寸都能对应且不相同时修饰旧商品。
  const size = discarded[0]?.match(/\d{2}(?=-)/u)?.[0];
  if (size && selected.length && !selected[0].includes(size)) {
    question = question.replace(/(?:别发|不要)\s*(\d{2})\s*寸的?(?=[,。！!？?\s]|$)/gu,
      (phrase, n) => n === size ? '' : phrase);
  }
  if (!namesCertificateProduct(entries, question)) return null;
  return { question, excluded };
}

// 只从该访客上次真正收到的附件求差集，且缺项必须唯一。新一轮仍须模型确认和原件核验。
function remainingDocument(state, text) {
  if (!state?.sent?.length || !/缺的|剩下|另(?:外)?一份|其余/u.test(text) ||
      !/发|补|给|传|下载|要/u.test(text) || declinesFile(text) ||
      conflictsWithCertificate(text) || /别|不要|不用|不需要|功率/u.test(text) ||
      /\d/u.test(text.replace(/3C/gu, '')) || hasPower(text)) return null;
  // “缺的那份是3C”直接指定类别。“3C已收到，缺的那份再发”才排除已收到的类别。
  const named = text.match(/(?:缺的|剩下的?|另(?:外)?一份)(?:那份)?(?:就)?是\s*([^,。!?]+)/u);
  const kinds = certificateKinds(named ? named[1] : text);
  const received = !named && !/没|未|不/u.test(text) && /有了|已有|拿到|收到|存了|下载了|保存了/u.test(text);
  const missing = state.sent.filter(item => named ? kinds.includes(item.kind) : received && !kinds.includes(item.kind));
  if (kinds.length !== 1 || state.kinds.length !== 2 || missing.length !== 1)
    return { ask: '请确认还缺哪一份，需要 3C 认证还是无线电型号核准证书？' };
  const [item] = missing;
  return { question: '请补发' + item.kind + '证书', resend: [item.number] };
}

export function prepareCertificateTurn(entries, state, topic, raw) {
  const text = normalizeQuestion(raw);
  const correction = correctedProduct(entries, text);
  let question = correction?.question || raw;
  const supplement = isProductSupplement(entries, question);
  const lastKind = state?.kinds?.join('和');
  if (lastKind && !supplement && /换(?:成)?另(?:外)?一款[吧呢了。!?\s]*$/u.test(text) && !declinesFile(text)) {
    return { ask: '请提供新商品的完整型号或商品编码，我会重新核对证书。',
      reset: { pending: lastKind + '证书', excluded: [state.sku || state.model.toUpperCase()] } };
  }
  // 只换商品时沿用上次的证种，商品本身必须在新一轮重查，不能沿用旧配置。
  if (supplement && state?.pending) question += ' 的' + state.pending;
  else if (supplement && lastKind && replacement.test(text)) question += ' 的' + lastKind + '证书';
  const explicit = namesCertificateProduct(entries, question);
  const active = state?.sent?.length && !explicit && !supplement;
  const missing = active && remainingDocument(state, text);
  if (missing?.ask) return missing;
  if (missing?.question) question = missing.question;
  const resend = missing?.resend || (active && refersToLastFile(question)
    ? state.sent.map(file => file.number) : undefined);
  const previous = active ? certificateSubject(state) : topic;
  const follow = !explicit && (resend || certificateFollowUp(question, previous) || (active && hasPower(question)));
  const inherit = (active && follow) || (supplement && state?.pending);
  return {
    question, explicit, resend, original: missing?.question || correction ? raw : undefined,
    previous: follow ? previous : '', excluded: correction?.excluded || (inherit && state.excluded) || [],
  };
}
