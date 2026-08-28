const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 5)) {
  console.error(`无法启动：当前 Node.js 是 ${process.versions.node}，SQLite 持久化需要 Node.js 22.5 或更高版本。`);
  process.exit(1);
}

const { createGenerationStore } = require('./db');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 3005;
const configuredKey = (process.env.SYNC_API_KEY || '').trim();
const SYNC_API_KEY = configuredKey === 'your_sync_api_key_here' ? '' : configuredKey;
const SYNC_API_BASE = 'https://api.sync.so';
const PUBLIC_DIR = path.join(__dirname, 'public');
const generationStore = createGenerationStore();
const activeJobs = new Set();
const SESSION_TOKEN = cryptoToken();
const CSRF_TOKEN = cryptoToken();
const rateLimits = new Map();
let submissionInFlight = false;
let submissionUncertain = false;

function cryptoToken() {
  return crypto.randomBytes(32).toString('hex');
}

function securityHeaders() {
  return {
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' https:; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };
}

function json(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...securityHeaders(),
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let tooLarge = false;
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 20_000) tooLarge = true;
    });
    req.on('end', () => {
      if (tooLarge) return reject(new Error('请求内容过大'));
      try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('JSON 格式不正确')); }
    });
    req.on('error', reject);
  });
}

function validMediaUrl(value) {
  if (typeof value !== 'string' || value.length > 2_000) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    const bareHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
    if (bareHost === 'localhost' || bareHost.endsWith('.localhost')) return false;
    if (['.local', '.internal', '.lan', '.home', '.test', '.invalid', '.example'].some((suffix) => bareHost.endsWith(suffix))) return false;

    const ipv4 = bareHost.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (ipv4) {
      const [, aText, bText, cText] = ipv4;
      const [a, b, c] = [Number(aText), Number(bText), Number(cText)];
      if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) return false;
      if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
      if (a === 203 && b === 0 && c === 113) return false;
    } else if (bareHost.includes(':')) {
      if (bareHost === '::' || bareHost === '::1' || bareHost.startsWith('::ffff:')) return false;
      if (/^(fc|fd|fe8|fe9|fea|feb|ff)/.test(bareHost)) return false;
    } else {
      // 公网媒体地址必须使用完整域名，拒绝 printer、nas 等单标签内网名。
      if (!bareHost.includes('.')) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function safeText(value, maxLength = 500) {
  return typeof value === 'string' ? value.slice(0, maxLength) : '';
}

function safeOutputUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function cookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || '').split(';').filter(Boolean).map((item) => {
      const index = item.indexOf('=');
      return index < 1 ? ['', ''] : [item.slice(0, index).trim(), item.slice(index + 1).trim()];
    }).filter(([key]) => key),
  );
}

function authenticated(req) {
  return cookies(req).sync_session === SESSION_TOKEN;
}

function trustedHost(req) {
  return req.headers.host === `${HOST}:${PORT}`;
}

function allowRequest(req, bucket, limit, windowMs = 60_000) {
  const key = `${req.socket.remoteAddress}:${bucket}`;
  const now = Date.now();
  const current = rateLimits.get(key);
  if (!current || now - current.startedAt >= windowMs) {
    rateLimits.set(key, { startedAt: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= limit;
}

function safeGeneration(job) {
  return {
    id: safeText(job.id, 100),
    status: safeText(job.status, 30),
    progress: Number.isFinite(job.progress_percent) ? Math.min(100, Math.max(0, job.progress_percent)) : null,
    outputUrl: safeOutputUrl(job.outputUrl),
    outputDuration: Number.isFinite(job.outputDuration) ? Math.max(0, job.outputDuration) : null,
    error: safeText(job.error),
    errorCode: safeText(job.errorCode, 100),
  };
}

async function syncRequest(route, options = {}) {
  if (!SYNC_API_KEY) {
    const error = new Error('服务端尚未配置 SYNC_API_KEY');
    error.status = 503;
    throw error;
  }

  const response = await fetch(`${SYNC_API_BASE}${route}`, {
    ...options,
    headers: {
      'x-api-key': SYNC_API_KEY,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.message || data.error || `Sync API 请求失败 (${response.status})`;
    const error = new Error(typeof message === 'string' ? message : JSON.stringify(message));
    error.status = response.status;
    error.code = data.errorCode || '';
    throw error;
  }
  return data;
}

async function recoverGeneration(outputFileName) {
  try {
    const jobs = await syncRequest('/v2/generations');
    return Array.isArray(jobs) ? jobs.find((job) => job.outputFileName === outputFileName) || null : null;
  } catch {
    return null;
  }
}

async function handleApi(req, res, url) {
  if (!trustedHost(req)) return json(res, 403, { error: '请求主机不可信' });
  if (!authenticated(req)) return json(res, 401, { error: '未授权：请先打开应用首页' });

  if (req.method === 'GET' && url.pathname === '/api/config') {
    if (!allowRequest(req, 'config', 30)) return json(res, 429, { error: '请求过于频繁' });
    return json(res, 200, { configured: Boolean(SYNC_API_KEY), csrfToken: CSRF_TOKEN });
  }

  if (req.method === 'POST' && url.pathname === '/api/generations') {
    if (req.headers.origin !== `http://${HOST}:${PORT}`) return json(res, 403, { error: '请求来源不可信' });
    if (req.headers['x-csrf-token'] !== CSRF_TOKEN) return json(res, 403, { error: 'CSRF 校验失败' });
    if (!(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
      return json(res, 415, { error: '仅接受 application/json' });
    }
    if (!allowRequest(req, 'create', 5)) return json(res, 429, { error: '提交过于频繁，请稍后再试' });
    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > 20_000) return json(res, 413, { error: '请求内容过大' });
    let body;
    try { body = await readBody(req); } catch (error) { return json(res, 400, { error: error.message }); }

    if (!validMediaUrl(body.videoUrl) || !validMediaUrl(body.audioUrl)) {
      return json(res, 400, { error: '请输入可公开访问的 HTTPS 视频和音频 URL（不支持私网地址）' });
    }
    if (!SYNC_API_KEY) return json(res, 503, { error: '服务端尚未配置 SYNC_API_KEY' });

    // 必须在第一个网络 await 前加锁，避免两个并发请求同时产生付费任务。
    if (submissionUncertain) {
      return json(res, 409, { error: '上一次提交结果不确定。为避免重复扣费，请先到 Sync 控制台确认，不要直接重试' });
    }
    if (activeJobs.size > 0 || submissionInFlight) return json(res, 429, { error: '已有任务正在生成，请等待它结束' });
    submissionInFlight = true;
    const outputFileName = `lipsync_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    try {
      const job = await syncRequest('/v2/generate', {
        method: 'POST',
        body: JSON.stringify({
          model: 'lipsync-2',
          input: [
            { type: 'video', url: body.videoUrl },
            { type: 'audio', url: body.audioUrl },
          ],
          outputFileName,
        }),
      });
      if (typeof job.id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(job.id)) {
        submissionUncertain = true;
        return json(res, 502, { error: 'Sync 已响应但没有返回有效任务 ID。为避免重复扣费，请到 Sync 控制台确认' });
      }
      activeJobs.add(job.id);
      generationStore.save(job, { videoUrl: body.videoUrl, audioUrl: body.audioUrl, outputFileName });
      return json(res, 201, safeGeneration(job));
    } catch (error) {
      // 网络超时或上游 5xx 时，任务可能已经创建；先按唯一文件名尝试找回。
      if (!error.status || error.status >= 500) {
        const recovered = await recoverGeneration(outputFileName);
        if (recovered?.id && /^[a-zA-Z0-9-]{1,100}$/.test(recovered.id)) {
          activeJobs.add(recovered.id);
          generationStore.save(recovered, { videoUrl: body.videoUrl, audioUrl: body.audioUrl, outputFileName });
          return json(res, 202, safeGeneration(recovered));
        }
        submissionUncertain = true;
        return json(res, 503, { error: '提交结果不确定，已禁止自动重试。请到 Sync 控制台确认是否已创建任务' });
      }
      return json(res, error.status || 502, { error: error.message, errorCode: error.code || '' });
    } finally {
      submissionInFlight = false;
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/generations/latest') {
    if (!allowRequest(req, 'latest', 15)) return json(res, 429, { error: '恢复任务过于频繁' });
    try {
      let latest = generationStore.getLatest();
      if (!latest) {
        const jobs = await syncRequest('/v2/generations');
        latest = (Array.isArray(jobs) ? jobs : [])
          .filter((job) => typeof job.outputFileName === 'string' && job.outputFileName.startsWith('lipsync_'))
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
        if (latest) latest = generationStore.save(latest);
      }
      if (!latest) return json(res, 404, { error: '没有可恢复的任务' });
      if (['PENDING', 'PROCESSING'].includes(latest.status) && typeof latest.id === 'string') {
        activeJobs.add(latest.id);
        const refreshed = await syncRequest(`/v2/generate/${encodeURIComponent(latest.id)}?include=progress`);
        latest = generationStore.save(refreshed);
      }
      return json(res, 200, safeGeneration(latest));
    } catch (error) {
      return json(res, error.status || 502, { error: '暂时无法恢复最近任务', errorCode: safeText(error.code, 100) });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/generations/history') {
    if (!allowRequest(req, 'history', 20)) return json(res, 429, { error: '历史记录查询过于频繁' });
    return json(res, 200, generationStore.getRecent(20).map(safeGeneration));
  }

  const match = url.pathname.match(/^\/api\/generations\/([a-zA-Z0-9-]+)$/);
  if (req.method === 'GET' && match) {
    if (!allowRequest(req, 'status', 30)) return json(res, 429, { error: '状态查询过于频繁' });
    const id = match[1];
    if (!activeJobs.has(id)) return json(res, 404, { error: '当前会话中没有这个任务' });
    try {
      const job = await syncRequest(`/v2/generate/${encodeURIComponent(id)}?include=progress`);
      generationStore.save(job);
      if (['COMPLETED', 'FAILED', 'REJECTED'].includes(job.status)) activeJobs.delete(id);
      return json(res, 200, safeGeneration(job));
    } catch (error) {
      return json(res, error.status || 502, { error: error.message, errorCode: error.code || '' });
    }
  }

  return json(res, 404, { error: '接口不存在' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  if (!trustedHost(req)) return json(res, 403, { error: '请求主机不可信' });
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);

  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (!['index.html', 'styles.css', 'app.js'].includes(file)) {
    res.writeHead(404, securityHeaders());
    return res.end('Not found');
  }
  const contentTypes = { 'index.html': 'text/html; charset=utf-8', 'styles.css': 'text/css; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8' };
  const headers = { 'Content-Type': contentTypes[file], 'Cache-Control': 'no-store', ...securityHeaders() };
  if (file === 'index.html') {
    headers['Set-Cookie'] = `sync_session=${SESSION_TOKEN}; HttpOnly; SameSite=Strict; Path=/; Max-Age=7200`;
  }
  res.writeHead(200, headers);
  return res.end(fs.readFileSync(path.join(PUBLIC_DIR, file)));
});

server.listen(PORT, HOST, () => {
  console.log(`Sync Studio 已启动: http://${HOST}:${PORT}`);
  console.log(SYNC_API_KEY ? 'SYNC_API_KEY 已安全加载到服务端进程' : '尚未配置 SYNC_API_KEY（界面可预览，生成不可用）');
});

server.headersTimeout = 10_000;
server.requestTimeout = 45_000;
server.keepAliveTimeout = 5_000;
server.maxHeadersCount = 50;
server.maxRequestsPerSocket = 100;
server.maxConnections = 25;

function shutdown() {
  server.close(() => {
    generationStore.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
