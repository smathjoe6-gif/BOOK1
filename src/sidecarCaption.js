import fs from 'node:fs';
import path from 'node:path';

// Joe 23 Dec: GK Bot (Grok) saves a text file next to each video in GK_DROP
// (01_Lion_Roar.mp4 + 01_Lion_Roar.txt) holding TITLE / DESCRIPTION / TAGS, so
// the pipe does not need Gemini (often out of free quota) to write them.
// Only those three parts are read; anything else (like a copyright line the Bot
// adds) is ignored, because the pipe adds the footer itself.

export function sidecarPathFor(videoPath) {
  const ext = path.extname(videoPath);
  return videoPath.slice(0, videoPath.length - ext.length) + '.txt';
}

// Returns { title, capture, hashtag } or null when the text is not usable.
export function parseSidecarText(text) {
  if (!text) return null;
  const lines = String(text).replace(/\r/g, '').split('\n');
  const found = { title: [], description: [], tags: [] };
  let current = null;
  for (const raw of lines) {
    const line = raw.trim();
    const m = /^(TITLE|DESCRIPTION|TAGS?)\s*:\s*(.*)$/i.exec(line);
    if (m) {
      const key = m[1].toUpperCase();
      current = key === 'TITLE' ? 'title' : key === 'DESCRIPTION' ? 'description' : 'tags';
      if (m[2]) found[current].push(m[2]);
      continue;
    }
    // Footer / copyright / channel link: stop reading, the pipe adds its own.
    if (/©|copyright|all rights reserved|youtube\.com\/@/i.test(line)) {
      current = null;
      continue;
    }
    if (current && line) found[current].push(line);
  }

  const title = found.title.join(' ').replace(/\s+/g, ' ').trim().slice(0, 100);
  const capture = found.description.join(' ').replace(/\s+/g, ' ').trim();
  const tagWords = (found.tags.join(' ').match(/#[\p{L}\p{N}_]+/gu) || []).slice(0, 12);
  if (!title || !capture) return null;
  return { title, capture, hashtag: tagWords.join(' ') };
}

export function readSidecar(videoPath) {
  try {
    const p = sidecarPathFor(videoPath);
    if (!fs.existsSync(p)) return null;
    return parseSidecarText(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}
