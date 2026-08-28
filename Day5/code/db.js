const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function createGenerationStore(filename = path.join(__dirname, 'data', 'sync-studio.db')) {
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(fs.readFileSync(path.join(__dirname, 'migrations', '001_create_generations.sql'), 'utf8'));
  db.exec('PRAGMA optimize');

  const upsert = db.prepare(`
    INSERT INTO generations (
      id, output_file_name, model, video_url, audio_url, status, progress,
      output_url, output_duration, error, error_code, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      output_file_name = excluded.output_file_name,
      model = excluded.model,
      video_url = excluded.video_url,
      audio_url = excluded.audio_url,
      status = excluded.status,
      progress = excluded.progress,
      output_url = excluded.output_url,
      output_duration = excluded.output_duration,
      error = excluded.error,
      error_code = excluded.error_code,
      updated_at = excluded.updated_at
  `);
  const latest = db.prepare('SELECT * FROM generations ORDER BY created_at DESC LIMIT 1');
  const recent = db.prepare('SELECT * FROM generations ORDER BY created_at DESC LIMIT ?');
  const byId = db.prepare('SELECT * FROM generations WHERE id = ?');

  function fromRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      outputFileName: row.output_file_name,
      model: row.model,
      input: [
        { type: 'video', url: row.video_url },
        { type: 'audio', url: row.audio_url },
      ],
      status: row.status,
      progress_percent: row.progress,
      outputUrl: row.output_url,
      outputDuration: row.output_duration,
      error: row.error,
      errorCode: row.error_code,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function save(job, fallback = {}) {
    if (!job || typeof job.id !== 'string' || !job.id) throw new Error('无法保存缺少 id 的任务');
    const existing = fromRow(byId.get(job.id));
    const inputs = Array.isArray(job.input) ? job.input : [];
    const videoUrl = inputs.find((item) => item.type === 'video')?.url || fallback.videoUrl || existing?.input[0].url || '';
    const audioUrl = inputs.find((item) => item.type === 'audio')?.url || fallback.audioUrl || existing?.input[1].url || '';
    const createdAt = job.createdAt || existing?.createdAt || new Date().toISOString();
    const updatedAt = new Date().toISOString();
    upsert.run(
      job.id,
      job.outputFileName || fallback.outputFileName || existing?.outputFileName || `lipsync_${job.id}`,
      job.model || existing?.model || 'lipsync-2',
      videoUrl,
      audioUrl,
      job.status || existing?.status || 'PENDING',
      Number.isFinite(job.progress_percent) ? job.progress_percent : existing?.progress_percent ?? null,
      job.outputUrl || existing?.outputUrl || '',
      Number.isFinite(job.outputDuration) ? job.outputDuration : existing?.outputDuration ?? null,
      typeof job.error === 'string' ? job.error : existing?.error || '',
      typeof job.errorCode === 'string' ? job.errorCode : existing?.errorCode || '',
      createdAt,
      updatedAt,
    );
    return fromRow(byId.get(job.id));
  }

  return {
    save,
    getLatest: () => fromRow(latest.get()),
    getRecent: (limit = 20) => recent.all(Math.min(100, Math.max(1, limit))).map(fromRow),
    getById: (id) => fromRow(byId.get(id)),
    explainLatest: () => db.prepare('EXPLAIN QUERY PLAN SELECT * FROM generations ORDER BY created_at DESC LIMIT 1').all(),
    close: () => db.close(),
  };
}

module.exports = { createGenerationStore };
