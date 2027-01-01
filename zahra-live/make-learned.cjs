#!/usr/bin/env node
'use strict';
/*
 * Makes real lip-synced clips for the answers Zahra said aloud during a live (the ones no clip fitted).
 * zahra.cjs writes them to zahra-live/clips/learn-queue.json; this runs clip.cjs (her voice + MuseTalk lip sync)
 * for each one and records the finished clip in clips/learned.json, so the next live picks it by itself.
 *
 *   node zahra-live/make-learned.cjs --video "/path/to/her-clip.mp4"            makes up to 3 clips (about a minute each)
 *   options: --limit 10   (how many this run)   --dry   (only list what is waiting)
 *
 * Run it AFTER a live, not during one: the lip sync uses the Mac heavily and could make the stream stutter.
 * For the LIVE CHAT only, never GK_DROP / GK_TERMINAL / GK_JING. A Gemini 429 / billing answer stops the run
 * (free quota only, never turn billing on).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const opt = (n, d = '') => { const i = args.indexOf(n); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const VIDEO = opt('--video');
const LIMIT = Math.max(1, Number(opt('--limit', '3')) || 3);
const DRY = args.includes('--dry');
const CLIP_DIR = process.env.ZAHRA_CLIP_DIR || path.join(__dirname, 'clips');
const QUEUE_FILE = path.join(CLIP_DIR, 'learn-queue.json');
const LEARNED_FILE = path.join(CLIP_DIR, 'learned.json');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const nameOf = text => 'learned_' + crypto.createHash('sha1').update(text).digest('hex').slice(0, 8);

const queue = readJson(QUEUE_FILE, []);
console.log(`${queue.length} answer(s) waiting for a clip.`);
queue.slice(0, 20).forEach((q, i) => console.log(`  ${i + 1}. ${q.text}`));
if (DRY || !queue.length) process.exit(0);
if (!VIDEO || !fs.existsSync(VIDEO)) { console.error('\nMissing or wrong --video path (her clip, the file must end in .mp4).'); process.exit(1); }

let made = 0;
for (const item of [...queue]) {
  if (made >= LIMIT) break;
  const name = nameOf(item.text);
  console.log(`\n=== ${made + 1}/${Math.min(LIMIT, queue.length)}: ${name} ===`);
  const r = spawnSync(process.execPath, [path.join(__dirname, 'clip.cjs'), '--video', VIDEO, '--text', item.text, '--name', name], { stdio: 'inherit' });
  if (r.status === 2) { console.log('\nGemini quota used up: stopping. Try again after about 08:00 London. Do NOT turn billing on.'); break; }
  if (r.status !== 0 || !fs.existsSync(path.join(CLIP_DIR, `${name}.mp4`))) { console.log(`\n(${name} failed: left in the waiting list)`); continue; }
  const learned = readJson(LEARNED_FILE, []);
  if (!learned.some(l => l.name === name)) learned.push({ name, text: item.text });
  fs.writeFileSync(LEARNED_FILE, JSON.stringify(learned, null, 2));
  fs.writeFileSync(QUEUE_FILE, JSON.stringify(readJson(QUEUE_FILE, []).filter(q => q.text !== item.text), null, 2));
  made++;
}
console.log(`\nDone: ${made} clip(s) made. They are used automatically in the next live.`);
