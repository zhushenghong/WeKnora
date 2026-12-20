import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { cases } from './business-cases.mjs';

// 公开样例的原件指纹。资料换版后先核实新原件，再人工更新基准。
const originals = {
  '2023010901588227': '6063ae0494fb8967e541ed3d60845a08e40cbb59b4915f1f39d419f7f898f536',
  '2023010901588223': '15034c9259d3c6d26be7379f4bab9c13c28317b9bb1b118cd33dba5cd65de2ca',
  '2025010901746769': 'a1ff3fc70f76266a142257e972f45793fef91d52f4851f745d841ddf47bc5a43',
  '2024-22425': 'e3a4442aa0789618db23b5ad90d5f57aba63d20c93c951a8da0d064a587169b9',
};

export async function evaluate(scenario, origin, request = fetch, hashes = originals, pause = 11000) {
  let conversation;
  const failures = [];
  for (const [index, step] of scenario.turns.entries()) {
    const fail = message => failures.push('第' + (index + 1) + '轮 ' + message);
    if (index) await delay(pause);
    const res = await request(origin + '/ask', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: step.text, conversation }),
    });
    if (!res.ok) throw Error('问答 HTTP ' + res.status);
    const data = await res.json();
    const files = data.attachments || [];
    if (!data.text?.trim() || /CERT_INTENT|knowledge_id|chunk_id|kb_id|em_[\w-]{10}/u.test(JSON.stringify(data)) ||
        !step.contains.every(pattern => pattern.test(data.text)) ||
        !step.numbers.every(n => data.text.includes(n))) fail('正文缺失、包含内部字段或未满足预期');
    if (files.map(a => a.number).sort().join() !== step.numbers.join()) {
      fail('附件与预期不符');
    } else {
      for (const file of files) {
        if (!/^[a-f0-9-]{36}$/u.test(file.id)) {
          fail('附件标识格式错误');
          continue;
        }
        const pdf = await request(origin + '/certificates/' + file.id + '/download',
          { redirect: 'error', signal: AbortSignal.timeout(45000) });
        if (!pdf.ok) throw Error('下载 HTTP ' + pdf.status);
        const hash = createHash('sha256').update(Buffer.from(await pdf.arrayBuffer())).digest('hex');
        if (hash !== hashes[file.number] || !pdf.headers.get('content-type')?.startsWith('application/pdf') ||
            !pdf.headers.get('content-disposition')?.startsWith('attachment')) fail('下载结果与原件不一致');
      }
    }
    conversation = data.conversation;
    if (index + 1 < scenario.turns.length && !conversation) {
      fail('会话提前结束');
      break;
    }
  }
  return failures;
}

// 默认只列题。联网需明确指定站点和题号，按顺序运行，碰到限流或连接失败即停止。
async function main([origin, ...ids]) {
  if (!origin || origin === '--list') {
    cases.forEach((c, i) => console.log(i + 1, c.topic, c.turns.map(t => t.text.replace(/\s+/gu, ' ')).join(' → ')));
    return;
  }
  if (!['https://kf.booksee.top', 'http://127.0.0.1:18681'].includes(origin) ||
      !ids.length || ids.some(id => !/^[1-9]\d*$/u.test(id) || !cases[id - 1]))
    throw Error('请提供客服站点和有效题号，用 --list 查看题库');
  for (const [index, id] of ids.entries()) {
    if (index) await delay(11000);
    const scenario = cases[id - 1];
    const errors = await evaluate(scenario, origin);
    if (errors.length) process.exitCode = 1;
    console.log(id, scenario.topic, errors.length ? errors.join('，') : '通过');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch(error => {
    console.error(/^(问答|下载) HTTP \d+$|^请提供客服站点/u.test(error.message) ? error.message : '请求失败，已停止评测');
    process.exitCode = 1;
  });
