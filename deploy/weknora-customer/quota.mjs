import { chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const defaults = {
  userMinute: 20, userCalls: 50, userTokens: 100000,
  siteCalls: 100, siteTokens: 2000000, hold: 20000,
};
const dayMs = 86400000;
const dayOf = (time = Date.now()) => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
const accountOf = owner => owner ? owner.slice(0, 24) : 'guest';
const userKey = /^[a-f0-9]{24}$/;
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 1000000000;
export const quotaFile = () => join(homedir(), 'xiaolan-quota.sqlite');

// 快速问答 complete 的两个 usage 是同一份统计，缓存命中已经包含在输入内。
export function readUsage(event) {
  for (const value of [event?.usage, event?.data?.usage]) {
    if (!value) continue;
    const { prompt_tokens: input = 0, completion_tokens: output = 0, total_tokens: total } = value;
    if (!count(input) || !count(output)) continue;
    const sum = input + output;
    if (total != null && (!count(total) || (total && total < sum))) continue;
    if (total || (sum && value.prompt_tokens != null && value.completion_tokens != null))
      return { input, output, total: total || sum };
  }
  return null;
}

const totals = `COUNT(*) AS calls, COALESCE(SUM(input),0) AS input,
  COALESCE(SUM(output),0) AS output, COALESCE(SUM(total),0) AS total,
  COALESCE(SUM(held),0) AS held, COUNT(*) - COUNT(total) AS unknown`;

export function openQuota(file, baseline = {}) {
  const db = new DatabaseSync(file);
  if (file !== ':memory:') chmodSync(file, 0o600);
  db.exec(`
    PRAGMA busy_timeout=1500;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS ai_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, account TEXT NOT NULL,
      held INTEGER NOT NULL, input INTEGER, output INTEGER, total INTEGER
    );
    CREATE INDEX IF NOT EXISTS ai_day ON ai_calls(day, account);
    CREATE TABLE IF NOT EXISTS quota_rules (
      scope TEXT NOT NULL, name TEXT NOT NULL, value INTEGER NOT NULL,
      PRIMARY KEY (scope, name)
    );
  `);
  const bySite = db.prepare('SELECT ' + totals + ' FROM ai_calls WHERE day = ?');
  const byUser = db.prepare('SELECT ' + totals + ' FROM ai_calls WHERE day = ? AND account = ?');
  const users = db.prepare('SELECT account, ' + totals + ' FROM ai_calls WHERE day = ? GROUP BY account ORDER BY calls DESC');
  const insert = db.prepare('INSERT INTO ai_calls(day, account, held) VALUES (?, ?, ?)');
  const settle = db.prepare('UPDATE ai_calls SET input=?, output=?, total=?, held=0 WHERE id=? AND total IS NULL');
  const cancel = db.prepare('DELETE FROM ai_calls WHERE id=? AND total IS NULL');
  const remove = db.prepare('DELETE FROM ai_calls WHERE day < ?');
  const rules = db.prepare('SELECT name, value FROM quota_rules WHERE scope=?');
  const change = db.prepare('INSERT OR REPLACE INTO quota_rules(scope, name, value) VALUES (?,?,?)');
  const clear = db.prepare('DELETE FROM quota_rules WHERE scope=?');
  const overrides = scope => Object.fromEntries(rules.all(scope).map(r => [r.name, r.value]));
  const limits = account => ({
    ...defaults, ...baseline, ...overrides('site'), ...(account ? overrides(account) : {}),
  });
  const sweep = () => remove.run(dayOf(Date.now() - 29 * dayMs));
  sweep();

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = action();
      db.exec('COMMIT');
      return value;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  function checkScope(scope) {
    if (scope !== 'site' && !userKey.test(scope)) throw Error('请使用用量报表内的账号编号');
  }
  function personal(owner) {
    const day = dayOf(), account = accountOf(owner);
    const { userCalls, userTokens } = limits(account);
    const row = byUser.get(day, account);
    return {
      account, day, ...row, userCalls, userTokens,
      remainingCalls: Math.max(0, userCalls - row.calls),
      remainingTokens: Math.max(0, userTokens - row.total - row.held),
    };
  }

  return {
    personal, sweep, close: () => db.close(),
    minute: owner => limits(accountOf(owner)).userMinute,
    report(day = dayOf()) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
          dayOf(Date.parse(day)) !== day) throw Error('日期格式应为 YYYY-MM-DD');
      return {
        day, limits: limits(), site: bySite.get(day), accounts: users.all(day),
        overrides: db.prepare("SELECT scope, name, value FROM quota_rules WHERE scope != 'site'").all(),
      };
    },
    set(values, scope = 'site') {
      checkScope(scope);
      if (!Object.keys(values).length) throw Error('请提供至少一个额度');
      transaction(() => {
        for (const [key, value] of Object.entries(values)) {
          if (!Object.hasOwn(defaults, key) || !count(value) || !value ||
              (scope !== 'site' && !key.startsWith('user')) ||
              (key.endsWith('Calls') && value > 1000000) || (key === 'userMinute' && value > 10000))
            throw Error('不支持的额度名称或数值');
          change.run(scope, key, value);
        }
      });
      return limits(scope);
    },
    reset(scope = 'site') {
      checkScope(scope);
      clear.run(scope);
      return limits(scope);
    },
    reserve(owner) {
      // 校验和占位处于同一写事务。网关重启、超时、上游未上报时保留占位，不虚构实际消耗。
      return transaction(() => {
        const day = dayOf(), account = accountOf(owner);
        const rule = limits(account);
        if (owner) {
          const user = byUser.get(day, account);
          if (user.calls >= rule.userCalls) return { reason: 'userCalls' };
          if (user.total + user.held >= rule.userTokens) return { reason: 'userTokens' };
        }
        const site = bySite.get(day);
        if (site.calls >= rule.siteCalls) return { reason: 'siteCalls' };
        if (site.total + site.held >= rule.siteTokens) return { reason: 'siteTokens' };
        const { lastInsertRowid: id } = insert.run(day, account, rule.hold);
        return {
          cancel: () => cancel.run(id),
          finish(event) {
            const usage = readUsage(event);
            if (usage) settle.run(usage.input, usage.output, usage.total, id);
            return Boolean(usage);
          },
        };
      });
    },
  };
}

// 只有拥有容器执行权限的运维人员可配置，不在公网开放管理接口。
function runAdmin(args) {
  const [command, ...params] = args;
  const quota = openQuota(quotaFile());
  try {
    if (command === 'report' && params.length <= 1) return quota.report(params[0]);
    if (command === 'reset' && params.length === 1) return quota.reset(params[0]);
    if (command === 'set' && params.length > 1) {
      const [scope, ...changes] = params;
      const values = Object.create(null);
      for (const field of changes) {
        const match = /^([a-zA-Z]+)=([1-9]\d*)$/.exec(field);
        if (!match || Object.hasOwn(values, match[1])) throw Error('请核对参数格式及重复项');
        values[match[1]] = Number(match[2]);
      }
      return quota.set(values, scope);
    }
    throw Error('用法 node quota.mjs report [YYYY-MM-DD] | set site或账号编号 名称=数值 ... | reset site或账号编号');
  } finally {
    quota.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(runAdmin(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
