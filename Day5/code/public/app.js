const form = document.getElementById('generateForm');
const submitButton = document.getElementById('submitButton');
const keyBadge = document.getElementById('keyBadge');
const videoInput = document.getElementById('videoUrl');
const audioInput = document.getElementById('audioUrl');
const videoPreview = document.getElementById('videoPreview');
const audioPreview = document.getElementById('audioPreview');
const statusPill = document.getElementById('statusPill');
const emptyState = document.getElementById('emptyState');
const progressState = document.getElementById('progressState');
const errorState = document.getElementById('errorState');
const resultVideo = document.getElementById('resultVideo');
const progressTitle = document.getElementById('progressTitle');
const progressText = document.getElementById('progressText');
const progressBar = document.getElementById('progressBar');
const jobId = document.getElementById('jobId');
const errorText = document.getElementById('errorText');

let configured = false;
let polling = false;
let csrfToken = '';

function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function api(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.errorCode ? `${data.error} (${data.errorCode})` : data.error || `请求失败 (${response.status})`);
  return data;
}

async function checkConfig() {
  try {
    const data = await api('/api/config');
    configured = data.configured;
    csrfToken = data.csrfToken;
    keyBadge.className = `key-badge ${configured ? 'ready' : 'missing'}`;
    keyBadge.innerHTML = `<span></span>${configured ? 'API 已安全连接' : '需要配置 API key'}`;
    submitButton.disabled = !configured;
    submitButton.querySelector('span').textContent = configured ? '开始生成' : '先配置 API key';
    if (configured) await restoreLatest();
  } catch {
    keyBadge.className = 'key-badge missing';
    keyBadge.innerHTML = '<span></span>服务连接失败';
    submitButton.disabled = true;
  }
}

async function restoreLatest() {
  try {
    const job = await api('/api/generations/latest');
    if (job.status === 'COMPLETED' && job.outputUrl) return showResult(job);
    if (job.status === 'FAILED' || job.status === 'REJECTED') {
      return showError(job.error || `最近任务状态：${job.status}`);
    }
    if (job.id && (job.status === 'PENDING' || job.status === 'PROCESSING')) {
      showProgress(job, '已恢复最近任务');
      return poll(job.id);
    }
  } catch (error) {
    // 首次使用时没有历史任务是正常状态，保留空白结果区。
    if (!error.message.includes('没有可恢复的任务')) console.warn(error.message);
  }
}

function previewVideo() {
  videoPreview.replaceChildren();
  if (!videoInput.validity.valid) {
    const hint = document.createElement('span');
    hint.textContent = '视频预览';
    videoPreview.append(hint);
    return;
  }
  const video = document.createElement('video');
  video.src = videoInput.value;
  video.defaultMuted = false;
  video.muted = false;
  video.volume = 1;
  video.loop = true;
  video.playsInline = true;
  video.controls = true;
  videoPreview.append(video);
}

function previewAudio() {
  audioPreview.src = audioInput.validity.valid ? audioInput.value : '';
}

function showProgress(job, statusText) {
  emptyState.hidden = true;
  errorState.hidden = true;
  resultVideo.hidden = true;
  progressState.hidden = false;
  statusPill.className = 'status-pill active';
  statusPill.textContent = job.status || 'SUBMITTING';
  progressTitle.textContent = statusText || (job.status === 'PENDING' ? '任务正在排队' : '正在同步口型');
  progressText.textContent = job.status === 'PENDING' ? 'Sync Labs 已收到素材，等待计算资源…' : 'AI 正在分析声音与人物面部动作…';
  progressBar.style.width = `${job.progress ?? (job.status === 'PENDING' ? 12 : 48)}%`;
  jobId.textContent = job.id ? `JOB · ${job.id}` : '';
}

function showError(message) {
  polling = false;
  progressState.hidden = true;
  emptyState.hidden = true;
  resultVideo.hidden = true;
  errorState.hidden = false;
  errorText.textContent = message;
  statusPill.className = 'status-pill failed';
  statusPill.textContent = 'FAILED';
  submitButton.disabled = !configured;
  submitButton.querySelector('span').textContent = '重新生成';
}

function showResult(job) {
  polling = false;
  progressState.hidden = true;
  emptyState.hidden = true;
  errorState.hidden = true;
  resultVideo.src = job.outputUrl;
  resultVideo.defaultMuted = false;
  resultVideo.muted = false;
  resultVideo.volume = 1;
  resultVideo.hidden = false;
  statusPill.className = 'status-pill done';
  statusPill.textContent = 'COMPLETED';
  submitButton.disabled = false;
  submitButton.querySelector('span').textContent = '再生成一次';
}

async function poll(id) {
  polling = true;
  while (polling) {
    await wait(3000);
    try {
      const job = await api(`/api/generations/${encodeURIComponent(id)}`);
      if (job.status === 'COMPLETED') {
        if (!job.outputUrl) throw new Error('任务已完成，但响应里没有 outputUrl');
        return showResult(job);
      }
      if (job.status === 'FAILED' || job.status === 'REJECTED') return showError(job.error || `任务状态：${job.status}`);
      showProgress(job);
    } catch (error) {
      return showError(error.message);
    }
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!configured || polling || !form.reportValidity()) return;
  submitButton.disabled = true;
  submitButton.querySelector('span').textContent = '正在提交';
  showProgress({ status: 'SUBMITTING' }, '正在提交任务');
  try {
    const job = await api('/api/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ videoUrl: videoInput.value.trim(), audioUrl: audioInput.value.trim() }),
    });
    showProgress(job);
    poll(job.id);
  } catch (error) {
    showError(error.message);
  }
});

videoInput.addEventListener('change', previewVideo);
audioInput.addEventListener('change', previewAudio);
previewVideo();
previewAudio();
checkConfig();
