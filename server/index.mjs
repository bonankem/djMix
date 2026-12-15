// DUMMY BEAT Music Fetcher — a small local helper that wraps yt-dlp + ffmpeg.
// Listens on 127.0.0.1 only. Nothing is uploaded anywhere; files are saved to a folder you choose.
import { spawn, execFile } from 'node:child_process';
import { promises as fs, createReadStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const YTDLP_PREFIX = (process.env.YTDLP_PREFIX || '').split('|').filter(Boolean); // test hook: run a stand-in script
const DEFAULT_FOLDER = path.join(os.homedir(), 'Music', 'AFTERBEAT');
const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.flac']);
const MIME = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac' };
const YT_HOST = /^(www\.|m\.|music\.)?(youtube\.com|youtu\.be)$/i;

const jobs = new Map(); // id -> { status, percent, title, file, error, listeners:Set }

const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(stdout)));
});

async function tool(cmd, args = ['--version']) {
  try { return (await run(cmd, args, { timeout: 8000 })).split('\n')[0].trim(); } catch { return null; }
}

// ── Finding yt-dlp / ffmpeg ──────────────────────────────────────────────────────────────
// A freshly installed tool is often missing from the PATH this server was started with (winget only updates
// PATH for newly opened terminals). So we also read the current PATH from the registry and look in winget's
// install folders directly, so no restart is needed.
const isWin = process.platform === 'win32';
const exe = (n) => (isWin ? `${n}.exe` : n);

async function registryPathDirs() {
  if (!isWin) return [];
  try {
    const out = await run('powershell.exe', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"], { timeout: 8000 });
    return out.trim().split(';').filter(Boolean);
  } catch { return []; }
}

async function walkFor(dir, file, depth) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) if (e.isFile() && e.name.toLowerCase() === file) return path.join(dir, e.name);
  if (depth <= 0) return null;
  for (const e of entries) if (e.isDirectory()) { const f = await walkFor(path.join(dir, e.name), file, depth - 1); if (f) return f; }
  return null;
}

async function exists(f) { try { return (await fs.stat(f)).isFile(); } catch { return false; } }

const toolCache = {};
async function findTool(name, override) {
  if (override) return override;
  if (toolCache[name] && (await exists(toolCache[name]))) return toolCache[name];
  const file = exe(name);
  const dirs = [...(process.env.PATH || process.env.Path || '').split(path.delimiter), ...(await registryPathDirs())].filter(Boolean);
  const local = process.env.LOCALAPPDATA;
  if (local) dirs.push(path.join(local, 'Microsoft', 'WinGet', 'Links'));
  if (isWin) dirs.push('C:\\ffmpeg\\bin', 'C:\\Program Files\\ffmpeg\\bin', path.join(os.homedir(), 'scoop', 'shims'), 'C:\\ProgramData\\chocolatey\\bin');
  if (!isWin) dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', path.join(os.homedir(), '.local', 'bin'));
  for (const d of new Set(dirs)) { const f = path.join(d.replace(/^"|"$/g, ''), file); if (await exists(f)) return (toolCache[name] = f); }
  if (local) { const f = await walkFor(path.join(local, 'Microsoft', 'WinGet', 'Packages'), file.toLowerCase(), 5); if (f) return (toolCache[name] = f); }
  return null;
}

/** Resolve both tools (absolute paths) and their versions. */
async function tools() {
  const ytdlpPath = await findTool('yt-dlp', process.env.YTDLP_PATH);
  const ffmpegPath = await findTool('ffmpeg', process.env.FFMPEG_PATH);
  const [ytdlp, ffmpeg] = await Promise.all([
    ytdlpPath ? tool(ytdlpPath, [...YTDLP_PREFIX, '--version']) : null,
    ffmpegPath ? tool(ffmpegPath, ['-version']) : null,
  ]);
  return { ytdlpPath: ytdlp ? ytdlpPath : null, ffmpegPath: ffmpeg ? ffmpegPath : null, ytdlp, ffmpeg };
}

function isYouTubeUrl(u) {
  try { const x = new URL(u); return (x.protocol === 'https:' || x.protocol === 'http:') && YT_HOST.test(x.hostname); } catch { return false; }
}

function resolveFolder(p) {
  const f = (p && String(p).trim()) || DEFAULT_FOLDER;
  if (!path.isAbsolute(f)) throw httpError(400, 'Folder must be an absolute path.');
  return path.normalize(f);
}
const httpError = (status, message) => Object.assign(new Error(message), { status });

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 64 * 1024) throw httpError(413, 'Body too large'); chunks.push(c); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

function pickFolderDialog() {
  return new Promise((resolve, reject) => {
    if (process.platform === 'win32') {
      const script = "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='Choose where DUMMY BEAT saves music'; $d.ShowNewFolderButton=$true; if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath }";
      execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: false, timeout: 120000 }, (e, out) => (e ? reject(e) : resolve(out.trim() || null)));
    } else if (process.platform === 'darwin') {
      execFile('osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose where DUMMY BEAT saves music")'], { timeout: 120000 }, (e, out) => resolve(e ? null : out.trim().replace(/\/$/, '')));
    } else {
      execFile('zenity', ['--file-selection', '--directory'], { timeout: 120000 }, (e, out) => resolve(e ? null : out.trim()));
    }
  });
}

async function search(query) {
  const t = await tools();
  if (!t.ytdlpPath) throw httpError(503, 'yt-dlp was not found. Install it and press “Check again”.');
  const q = String(query || '').trim().slice(0, 200);
  if (!q) throw httpError(400, 'Type something to search for.');
  const out = await run(t.ytdlpPath, [...YTDLP_PREFIX, '--flat-playlist', '--no-warnings', '-J', `ytsearch10:${q}`], { timeout: 45000 });
  const data = JSON.parse(out);
  return (data.entries ?? []).filter((e) => e?.id).map((e) => ({
    id: e.id,
    url: `https://www.youtube.com/watch?v=${e.id}`,
    title: e.title ?? 'Untitled',
    channel: e.channel ?? e.uploader ?? '',
    duration: e.duration ?? 0,
    thumbnail: e.thumbnails?.length ? e.thumbnails[e.thumbnails.length - 1].url : `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg`,
  }));
}

function emit(job) {
  const payload = `data: ${JSON.stringify({ id: job.id, status: job.status, percent: job.percent, title: job.title, file: job.file ? path.basename(job.file) : null, error: job.error })}\n\n`;
  for (const l of job.listeners) l.write(payload);
}

async function startDownload(url, folderIn) {
  if (!isYouTubeUrl(url)) throw httpError(400, 'Only YouTube links are supported.');
  const t = await tools();
  if (!t.ytdlpPath || !t.ffmpegPath) throw httpError(503, 'yt-dlp and ffmpeg are both required.');
  const folder = resolveFolder(folderIn);
  await fs.mkdir(folder, { recursive: true });
  const job = { id: randomUUID(), status: 'starting', percent: 0, title: '', file: null, error: null, listeners: new Set() };
  jobs.set(job.id, job);
  const args = [
    ...YTDLP_PREFIX,
    '--no-playlist', '--no-warnings', '--newline', '--ignore-config',
    '--ffmpeg-location', t.ffmpegPath,
    '-x', '--audio-format', 'mp3', '--audio-quality', '0',
    '--embed-metadata', '--embed-thumbnail', '--convert-thumbnails', 'jpg',
    '--restrict-filenames', '--windows-filenames',
    '--progress-template', 'download:AB_PROGRESS %(progress._percent_str)s',
    '--print', 'before_dl:AB_TITLE %(title)s', '--print', 'after_move:AB_FILE %(filepath)s',
    '-o', path.join(folder, '%(title).120B [%(id)s].%(ext)s'),
    '--', url,
  ];
  const child = spawn(t.ytdlpPath, args, { windowsHide: true });
  let buf = '', errBuf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line.startsWith('AB_PROGRESS')) { job.status = 'downloading'; job.percent = Math.min(99, parseFloat(line.slice(11)) || job.percent); emit(job); }
      else if (line.startsWith('AB_TITLE ')) { job.title = line.slice(9); emit(job); }
      else if (line.startsWith('AB_FILE ')) { job.file = line.slice(8); }
      else if (/\[ExtractAudio\]|\[Metadata\]|\[EmbedThumbnail\]/.test(line)) { job.status = 'converting'; job.percent = 99; emit(job); }
    }
  });
  child.stderr.on('data', (d) => { errBuf += d.toString(); });
  child.on('error', (e) => { job.status = 'error'; job.error = e.code === 'ENOENT' ? 'yt-dlp is not installed.' : e.message; emit(job); });
  child.on('close', (code) => {
    if (job.status === 'error') return;
    if (code === 0 && job.file) { job.status = 'done'; job.percent = 100; }
    else { job.status = 'error'; job.error = (errBuf.split('\n').filter(Boolean).pop() || `yt-dlp exited with code ${code}`).replace(/^ERROR:\s*/, ''); }
    emit(job);
    for (const l of job.listeners) l.end();
    job.listeners.clear();
  });
  return job;
}

async function listFolder(folderIn) {
  const folder = resolveFolder(folderIn);
  let names = [];
  try { names = await fs.readdir(folder); } catch { return { folder, files: [] }; }
  const files = [];
  for (const n of names) {
    const ext = path.extname(n).toLowerCase();
    if (!AUDIO_EXT.has(ext)) continue;
    const st = await fs.stat(path.join(folder, n)).catch(() => null);
    if (st?.isFile()) files.push({ name: n, size: st.size, modified: st.mtimeMs });
  }
  files.sort((a, b) => b.modified - a.modified);
  return { folder, files };
}

async function serveFile(req, res, folderIn, name) {
  const folder = resolveFolder(folderIn);
  const base = path.basename(String(name || ''));         // no path components allowed
  const ext = path.extname(base).toLowerCase();
  if (!base || base !== name || !AUDIO_EXT.has(ext)) throw httpError(400, 'Invalid file.');
  const full = path.join(folder, base);
  const st = await fs.stat(full).catch(() => null);
  if (!st?.isFile()) throw httpError(404, 'File not found.');
  res.writeHead(200, { 'Content-Type': MIME[ext], 'Content-Length': st.size, ...cors(req) });
  createReadStream(full).pipe(res);
}

const cors = () => ({}); // same origin as the app: no CORS needed

/** Connect-style middleware: handles /api/* on the same server as the app. */
export function musicFetcher() {
  return async (req, res, next) => {
  if (!req.url?.startsWith('/api/')) return next();
  try {
    // DNS-rebinding / cross-site protection: only our own app origins may talk to this helper.
    const host = (req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') return json(res, 403, { error: 'Forbidden host' });
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return json(res, 403, { error: 'Forbidden origin' });
    const headers = { ...cors(req), 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
    if (req.method === 'OPTIONS') { res.writeHead(204, headers); return res.end(); }
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };

    if (url.pathname === '/api/status' && req.method === 'GET') {
      const { ytdlp, ffmpeg } = await tools();
      return send(200, { ok: true, ytdlp, ffmpeg, defaultFolder: DEFAULT_FOLDER, platform: process.platform });
    }
    if (url.pathname === '/api/pick-folder' && req.method === 'POST') return send(200, { folder: await pickFolderDialog() });
    if (url.pathname === '/api/search' && req.method === 'POST') return send(200, { results: await search((await readBody(req)).query) });
    if (url.pathname === '/api/download' && req.method === 'POST') {
      const b = await readBody(req);
      const job = await startDownload(b.url, b.folder);
      return send(200, { id: job.id });
    }
    if (url.pathname === '/api/progress' && req.method === 'GET') {
      const job = jobs.get(url.searchParams.get('id'));
      if (!job) return send(404, { error: 'Unknown job' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', ...headers });
      emit({ ...job, listeners: new Set([res]) });
      if (job.status === 'done' || job.status === 'error') return res.end();
      job.listeners.add(res);
      req.on('close', () => job.listeners.delete(res));
      return;
    }
    if (url.pathname === '/api/library' && req.method === 'GET') return send(200, await listFolder(url.searchParams.get('folder')));
    if (url.pathname === '/api/file' && req.method === 'GET') return await serveFile(req, res, url.searchParams.get('folder'), url.searchParams.get('name'));
    send(404, { error: 'Not found' });
  } catch (e) {
    const status = e.status || 500;
    const msg = e.stderr ? String(e.stderr).trim().split('\n').pop() : e.message;
    try { res.writeHead(status, { 'Content-Type': 'application/json', ...cors(req) }); res.end(JSON.stringify({ error: msg })); } catch { /* response already started */ }
  }
  };
}
