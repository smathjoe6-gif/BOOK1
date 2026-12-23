import { google } from 'googleapis';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from './config.js';
import { readSidecar, sidecarPathFor } from './sidecarCaption.js';
import { appendGeneratedRow, findRowForFile } from './sheets.js';

// Local drop folder: Joe's Grok Bot (or anything else on the same Mac) saves
// finished videos into LOCAL_DROP_FOLDER (e.g. ~/GK_DROP). Each cycle this
// uploads every new, finished video from that folder into GK_TERMINAL
// (DRIVE_FOLDER_ID) and then moves the local file into a "done" subfolder, so
// nothing is uploaded twice. From GK_TERMINAL on, the normal pipeline takes
// over (YouTube, TikTok, Buffer...). Off until LOCAL_DROP_FOLDER is set.

const STATE_PATH = path.join(process.cwd(), 'local-drop.json');
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm']);
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_UPLOADS_PER_CYCLE = 5;
const MAX_REMEMBERED = 1000;

export function expandHome(p) {
  if (!p) return '';
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function loadState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    return {
      uploaded: Array.isArray(parsed.uploaded) ? parsed.uploaded : [],
      names: Array.isArray(parsed.names) ? parsed.names : [],
    };
  } catch {
    return { uploaded: [], names: [] };
  }
}

// Joe 23 Dec: GK Bot puts its own intro/end cards on the videos it makes (they arrive through
// GK_DROP), the pipe adds cards only to Joe's own videos. So brandCards.js asks this whether a
// Drive file name was uploaded from the drop folder.
export function isLocalDropName(name) {
  return loadState().names.includes(name);
}

function saveState(state) {
  state.uploaded = state.uploaded.slice(-MAX_REMEMBERED);
  state.names = (state.names || []).slice(-MAX_REMEMBERED);
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function md5Of(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    fs.createReadStream(filePath)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

function uniqueDestination(dir, name) {
  let candidate = path.join(dir, name);
  if (!fs.existsSync(candidate)) return candidate;
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

// The caption text file travels to done/ with its video.
function moveSidecar(videoPath, doneDir) {
  try {
    const side = sidecarPathFor(videoPath);
    if (fs.existsSync(side)) fs.renameSync(side, uniqueDestination(doneDir, path.basename(side)));
  } catch {
    // harmless
  }
}

// A file counts as finished only when it hasn't changed for a while, so a
// download that is still being written is never uploaded half-done.
export function listFinishedVideos(dir, minAgeSeconds, now = Date.now()) {
  const finished = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    if (!VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    const full = path.join(dir, entry.name);
    const stat = fs.statSync(full);
    if (stat.size === 0) continue;
    if (now - stat.mtimeMs < minAgeSeconds * 1000) continue;
    finished.push({ name: entry.name, full, mtimeMs: stat.mtimeMs });
  }
  return finished.sort((a, b) => a.mtimeMs - b.mtimeMs);
}

export async function uploadLocalDrops(auth) {
  const dir = expandHome(config.localDropFolder);
  if (!dir) return;

  const doneDir = path.join(dir, 'done');
  fs.mkdirSync(doneDir, { recursive: true });

  const files = listFinishedVideos(dir, config.localDropMinAgeSeconds).slice(0, MAX_UPLOADS_PER_CYCLE);
  if (files.length === 0) return;

  const drive = google.drive({ version: 'v3', auth });
  const state = loadState();

  for (const file of files) {
    try {
      const md5 = await md5Of(file.full);
      if (state.uploaded.includes(md5)) {
        fs.renameSync(file.full, uniqueDestination(doneDir, `duplicate-${file.name}`));
        moveSidecar(file.full, doneDir);
        console.log(`Local drop: "${file.name}" was already uploaded before -- not sending it again (moved to done).`);
        continue;
      }
      // Drive needs a file extension or Make/Facebook reject the video.
      const driveName = path.extname(file.name) ? file.name : `${file.name}.mp4`;
      // GK Bot's own TITLE/DESCRIPTION/TAGS text file: write the caption row BEFORE the
      // upload, so the pipeline finds it and never asks Gemini for this video.
      const side = readSidecar(file.full);
      if (side) {
        try {
          if (!(await findRowForFile(auth, driveName))) {
            await appendGeneratedRow(auth, driveName, side);
            console.log(`Local drop: caption for "${driveName}" taken from its text file ("${side.title}").`);
          }
        } catch (err) {
          console.error(`Local drop: could not save the text-file caption for "${driveName}" (Gemini will be used):`, err.message);
        }
      }
      await drive.files.create(
        {
          requestBody: { name: driveName, parents: [config.driveFolderId] },
          media: { mimeType: 'video/mp4', body: fs.createReadStream(file.full) },
          fields: 'id',
        },
        { timeout: UPLOAD_TIMEOUT_MS }
      );
      // Remember it BEFORE moving the file, so a crash in between can never
      // cause a second upload.
      state.uploaded.push(md5);
      state.names.push(driveName);
      saveState(state);
      fs.renameSync(file.full, uniqueDestination(doneDir, file.name));
      moveSidecar(file.full, doneDir);
      console.log(`Local drop: uploaded "${file.name}" to GK_TERMINAL (moved to done).`);
    } catch (err) {
      console.error(`Local drop: "${file.name}" failed (will retry next cycle):`, err.message);
    }
  }
}
