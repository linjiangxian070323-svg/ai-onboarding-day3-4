const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = 3001;
const SESSION_TOKEN = crypto.randomBytes(32).toString('hex');

// 模拟数据库
const users = [
  { id: 1, name: 'alice', email: 'alice@example.com', balance: 1200, phone: '13800000001' },
  { id: 2, name: 'bob',   email: 'bob@example.com',   balance: 30,   phone: '13800000002' },
  { id: 3, name: 'carol', email: 'carol@example.com', balance: 88888, phone: '13800000003' },
];

// 模拟一次 SQL 查询:按 name 精确匹配
function queryByName(name) {
  // 真实数据库中这里应使用参数化查询，绝不能拼接 SQL。
  return users.filter((u) => u.name === name);
}

function sendJSON(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, balance: user.balance, phone: user.phone };
}

function currentUser(req) {
  const cookies = Object.fromEntries(
    (req.headers.cookie || '').split(';').filter(Boolean).map((item) => {
      const index = item.indexOf('=');
      return [item.slice(0, index).trim(), item.slice(index + 1).trim()];
    }),
  );
  return cookies.session === SESSION_TOKEN ? users[0] : null;
}

function readJSON(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 10_000) req.destroy();
    });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('invalid json')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const parts = url.pathname.split('/').filter(Boolean);

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Set-Cookie': `session=${SESSION_TOKEN}; HttpOnly; SameSite=Strict; Path=/`,
      'Cache-Control': 'no-store',
    });
    return res.end(fs.readFileSync(path.join(__dirname, 'public/index.html')));
  }


  const me = currentUser(req);
  if (parts[0] === 'api' && !me) return sendJSON(res, 401, { error: 'unauthorized' });

  // GET /api/user/:id  —— 取用户信息
  if (req.method === 'GET' && parts[0] === 'api' && parts[1] === 'user' && parts[2]) {
    if (Number(parts[2]) !== me.id) return sendJSON(res, 403, { error: 'forbidden' });
    return sendJSON(res, 200, publicUser(me));
  }

  // GET /api/search?name=xxx
  if (req.method === 'GET' && parts[0] === 'api' && parts[1] === 'search') {
    const name = url.searchParams.get('name');
    if (typeof name !== 'string' || name.length > 50) return sendJSON(res, 400, { error: 'invalid name' });
    // 普通用户只能检索自己的账户，避免借搜索接口枚举他人资料。
    const result = queryByName(name).filter((user) => user.id === me.id).map(publicUser);
    return sendJSON(res, 200, result);
  }

  // POST /api/pay { "to": 2, "amount": 100 }
  if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'pay') {
    if (req.headers.origin && req.headers.origin !== `http://localhost:${PORT}`) {
      return sendJSON(res, 403, { error: 'invalid origin' });
    }
    let body;
    try { body = await readJSON(req); } catch { return sendJSON(res, 400, { error: 'invalid json' }); }
    const to = Number(body.to);
    const amount = Number(body.amount);
    const recipient = users.find((user) => user.id === to);
    if (!Number.isSafeInteger(to) || !recipient || recipient.id === me.id) {
      return sendJSON(res, 400, { error: 'invalid recipient' });
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      return sendJSON(res, 400, { error: 'amount must be a positive integer' });
    }
    if (amount > me.balance) return sendJSON(res, 409, { error: 'insufficient balance' });
    me.balance -= amount;
    recipient.balance += amount;
    return sendJSON(res, 200, { ok: true, balance: me.balance });
  }

  sendJSON(res, 404, { error: 'route not found' });
});

server.listen(PORT, () => console.log(`用户服务已启动: http://localhost:${PORT}`));
