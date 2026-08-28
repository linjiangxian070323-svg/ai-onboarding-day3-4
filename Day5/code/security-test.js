const http = require('http');

const BASE = 'http://127.0.0.1:3005';

async function request(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, options);
  const text = await response.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* HTML/CSS response */ }
  return { response, data, text };
}

function requestWithForgedHost() {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: 3005,
      path: '/',
      headers: { Host: 'evil.example:3005' },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

function assert(name, actual, expected) {
  if (actual !== expected) throw new Error(`${name}: 期望 ${expected}，实际 ${actual}`);
  console.log(`PASS  ${name} → ${actual}`);
}

async function main() {
  const noSession = await request('/api/config');
  assert('无会话访问 API', noSession.response.status, 401);

  const page = await request('/');
  assert('首页可用', page.response.status, 200);
  assert('CSP 已启用', Boolean(page.response.headers.get('content-security-policy')), true);
  assert('禁止 iframe', page.response.headers.get('x-frame-options'), 'DENY');
  const cookie = page.response.headers.get('set-cookie');
  assert('会话 Cookie 是 HttpOnly', /HttpOnly/i.test(cookie), true);
  assert('会话 Cookie 是 SameSite=Strict', /SameSite=Strict/i.test(cookie), true);

  const authenticatedHeaders = { Cookie: cookie.split(';')[0] };
  const config = await request('/api/config', { headers: authenticatedHeaders });
  assert('同源会话可读取配置', config.response.status, 200);
  const csrf = config.data.csrfToken;

  const validPayload = JSON.stringify({
    videoUrl: 'https://assets.sync.so/docs/example-video.mp4',
    audioUrl: 'https://assets.sync.so/docs/example-audio.wav',
  });
  const evilOrigin = await request('/api/generations', {
    method: 'POST',
    headers: { ...authenticatedHeaders, Origin: 'https://evil.example', 'x-csrf-token': csrf, 'Content-Type': 'application/json' },
    body: validPayload,
  });
  assert('跨站付费请求', evilOrigin.response.status, 403);

  const missingCsrf = await request('/api/generations', {
    method: 'POST',
    headers: { ...authenticatedHeaders, Origin: BASE, 'Content-Type': 'application/json' },
    body: validPayload,
  });
  assert('缺少 CSRF Token', missingCsrf.response.status, 403);

  const simpleContentType = await request('/api/generations', {
    method: 'POST',
    headers: { ...authenticatedHeaders, Origin: BASE, 'x-csrf-token': csrf, 'Content-Type': 'text/plain' },
    body: validPayload,
  });
  assert('简单请求 Content-Type 绕过', simpleContentType.response.status, 415);

  for (const videoUrl of ['https://[::ffff:127.0.0.1]/secret.mp4', 'https://[::]/secret.mp4', 'https://printer.local/secret.mp4']) {
    const privateTarget = await request('/api/generations', {
      method: 'POST',
      headers: { ...authenticatedHeaders, Origin: BASE, 'x-csrf-token': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoUrl, audioUrl: 'https://assets.sync.so/docs/example-audio.wav' }),
    });
    assert(`私网媒体地址 ${videoUrl}`, privateTarget.response.status, 400);
  }

  const oversized = await request('/api/generations', {
    method: 'POST',
    headers: { ...authenticatedHeaders, Origin: BASE, 'x-csrf-token': csrf, 'Content-Type': 'application/json' },
    body: 'x'.repeat(20_001),
  });
  assert('超大请求体', oversized.response.status, 413);

  const unknownJob = await request('/api/generations/not-my-job', { headers: authenticatedHeaders });
  assert('任务 ID 枚举', unknownJob.response.status, 404);
  assert('伪造 Host', await requestWithForgedHost(), 403);

  console.log('\n安全回归全部通过，测试没有提交真实生成任务。');
}

main().catch((error) => {
  console.error(`FAIL  ${error.message}`);
  process.exitCode = 1;
});
