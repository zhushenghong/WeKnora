import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { createRequire } from 'node:module';

const minute = 60000;
const retention = 30 * 86400000;
const token = () => randomBytes(32).toString('hex');
const tokenPattern = /^[a-f0-9]{64}$/;
const expired = { text: '微信登录已过期，请重新登录。' };

export function accountSettings(env, pdf) {
  const mode = env.WX_LOGIN || 'off';
  const { WX_APP_ID: appid, WX_APP_SECRET: secret, WX_HISTORY_KEY: key } = env;
  if (mode === 'off' && !appid && !secret && !key) return;
  if (!pdf || !['optional', 'required'].includes(mode) ||
      !/^wx[a-f0-9]{16}$/.test(appid || '') || !/^[\w-]{32,128}$/.test(secret || '') ||
      !/^[a-f0-9]{64}$/i.test(key || ''))
    throw Error('请核对商品证书模式、微信登录方式、应用凭据和独立历史记录密钥');
  return { mode, appid, secret, key, file: '/home/node/consultations.sqlite' };
}

async function exchange({ appid, secret }, code) {
  const params = new URLSearchParams({ appid, secret, js_code: code, grant_type: 'authorization_code' });
  const response = await fetch('https://api.weixin.qq.com/sns/jscode2session?' + params, {
    signal: AbortSignal.timeout(5000), redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('wechat_unavailable');
  }
  const data = await response.json();
  if (data.errcode && data.errcode !== 0) return;
  return data.openid;
}

// 仅单实例网关使用。历史与知识库分开，微信原始标识、临时链接和模型会话签名不落库。
function openHistory(file) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(file);
  // 卷内会保存客户问答，首次建库和重新挂载旧库时都只允许网关用户读写。
  if (file !== ':memory:') chmodSync(file, 0o600);
  db.exec(`
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS turns (
      id INTEGER PRIMARY KEY, owner TEXT NOT NULL, asked INTEGER NOT NULL,
      question TEXT NOT NULL, answer TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS by_owner ON turns(owner, id);
    CREATE INDEX IF NOT EXISTS by_time ON turns(asked);
  `);
  const purge = db.prepare('DELETE FROM turns WHERE asked <= ?');
  const remove = db.prepare('DELETE FROM turns WHERE owner = ?');
  const list = db.prepare('SELECT asked, question, answer FROM turns WHERE owner = ? AND asked > ? ORDER BY id DESC LIMIT 50');
  const add = db.prepare('INSERT INTO turns(owner, asked, question, answer) VALUES (?, ?, ?, ?)');
  const trim = db.prepare('DELETE FROM turns WHERE owner = ? AND id <= (SELECT id FROM turns WHERE owner = ? ORDER BY id DESC LIMIT 1 OFFSET 50)');
  purge.run(Date.now() - retention);
  return {
    sweep: () => purge.run(Date.now() - retention),
    close: () => db.close(),
    clear: owner => remove.run(owner),
    list: owner => list.all(owner, Date.now() - retention),
    save(owner, question, answer) {
      db.exec('BEGIN');
      try {
        add.run(owner, Date.now(), question, answer.slice(0, 4000));
        trim.run(owner, owner);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

export function createAccounts(cfg, readQuota) {
  const tickets = new Map(), sessions = new Map();
  const history = openHistory(cfg.file);
  let exchanges = 0;
  function identify(req) {
    const id = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
    const session = sessions.get(id);
    if (session && session.until > Date.now()) return session;
  }
  function stop(owner) {
    for (const session of sessions.values()) if (session.owner === owner) session.record = null;
  }
  return {
    identify, close: history.close,
    sweep() {
      for (const map of [tickets, sessions])
        for (const [id, value] of map) if (value.until <= Date.now()) map.delete(id);
      history.sweep();
    },
    async handle(path, req, body, send) {
      if (!body || Object.keys(body).length !== 1) return send(400, {});
      if (path === '/wx/login') {
        if (typeof body.code !== 'string' || !/^[\w-]{6,128}$/.test(body.code)) return send(400, {});
        if (tickets.size >= 1000 || exchanges >= 8) return send(429, {});
        exchanges++;
        let openid;
        try {
          openid = await (cfg.exchange || exchange)(cfg, body.code);
        } catch {
          return send(503, { text: '微信登录暂不可用，请稍后重试。' });
        } finally {
          exchanges--;
        }
        if (typeof openid !== 'string' || !/^[\w-]{10,128}$/.test(openid)) return send(401, {});
        const owner = createHmac('sha256', cfg.key).update(cfg.appid + '/' + openid).digest('hex');
        const ticket = token();
        tickets.set(ticket, { owner, until: Date.now() + minute });
        return send(200, { ticket });
      }
      if (path === '/wx/session') {
        if (typeof body.ticket !== 'string' || !tokenPattern.test(body.ticket)) return send(400, {});
        const entry = tickets.get(body.ticket);
        if (!entry || entry.until <= Date.now()) return send(401, expired);
        tickets.delete(body.ticket);
        if (sessions.size >= 5000) return send(429, {});
        const id = token();
        sessions.set(id, { id, owner: entry.owner, until: Date.now() + 120 * minute, record: null });
        return send(200, { token: id });
      }
      const session = identify(req);
      if (!session) return send(401, expired);
      const { owner, id } = session;
      switch (body.action) {
        case 'logout':
          sessions.delete(id);
          return send(200, { signedOut: true });
        case 'clear':
          stop(owner);
          history.clear(owner);
          break;
        case 'pause': stop(owner); break;
        case 'enable': session.record = token(); break;
        case 'list': break;
        default: return send(400, {});
      }
      return send(200, { recording: !!session.record, entries: history.list(owner), quota: readQuota?.(owner) });
    },
    // 清空或暂停后，即使先前的上游请求晚到，也不能再写回已撤回的记录。
    writer(session, question) {
      const record = session?.record;
      if (!record) return;
      return answer => {
        if (session.record === record && session.until > Date.now() && sessions.has(session.id))
          history.save(session.owner, question, answer);
      };
    },
  };
}
