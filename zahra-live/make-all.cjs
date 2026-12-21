#!/usr/bin/env node
'use strict';
/*
 * Makes ALL of Zahra's standard answer clips (from the brain: zahra-live/answers.json), one after another.
 * Each clip = Gemini voice + lip sync (see clip.cjs). Clips that already exist are skipped, so you can stop and run it again.
 *
 *   node zahra-live/make-all.cjs --video "/path/to/zahra-clip.mp4"
 *   several clips, used in turn:  --video "clip1.mp4" --video "clip2.mp4" --video "clip3.mp4"
 *   options: --only prices,who_are_you   make only these     --limit 3   make at most 3 new ones this run
 *            --redo                       make them again even if they exist
 * For the live chat only. NEVER put these in GK_DROP / GK_TERMINAL / GK_JING. Somali lines are never spoken by the voice.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const opt = (n, d = '') => { const i = args.indexOf(n); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
// --video can be given several times (her three clips): answers use them in turn, so the clips do not all look the same.
const SRC_DIR = path.join(__dirname, 'sources'); // her source clips: just drop .mp4 files here, no typing paths
const VIDEOS = args.flatMap((a, i) => (a === '--video' && args[i + 1] && !args[i + 1].startsWith('--') ? [args[i + 1]] : []));
const ONLY = opt('--only').split(',').map(s => s.trim()).filter(Boolean);
const LIMIT = parseInt(opt('--limit', '0'), 10) || 0;
const REDO = args.includes('--redo');
const passthrough = ['--voice', '--style', '--gloss', '--lip-ref'].flatMap(f => (opt(f) ? [f, opt(f)] : []))
  .concat(args.includes('--no-lipref') ? ['--no-lipref'] : [], args.includes('--no-polish') ? ['--no-polish'] : []);

if (!VIDEOS.length && fs.existsSync(SRC_DIR)) VIDEOS.push(...fs.readdirSync(SRC_DIR).filter(f => /\.mp4$/i.test(f)).sort().map(f => path.join(SRC_DIR, f)));
if (!VIDEOS.length || VIDEOS.some(v => !fs.existsSync(v))) { console.error('Missing or wrong --video path. Type --video, a space, then drag a clip FILE (.mp4) into Terminal. You can repeat --video for her other clips.'); process.exit(1); }
const list = JSON.parse(fs.readFileSync(path.join(__dirname, 'answers.json'), 'utf8')).filter(a => !ONLY.length || ONLY.includes(a.name));
if (!list.length) { console.error('No answer matches --only.'); process.exit(1); }

let made = 0, skipped = 0, failed = [];
for (const [i, a] of list.entries()) {
  const out = path.join(__dirname, 'clips', `${a.name}.mp4`);
  if (!REDO && (fs.existsSync(out) || fs.existsSync(path.join(__dirname, 'clips', 'live', `${a.name}.mp4`)))) { skipped++; console.log(`[${i + 1}/${list.length}] ${a.name}: already made, skipping`); continue; }
  if (LIMIT && made >= LIMIT) { console.log(`Limit of ${LIMIT} reached. Run the same command again for the rest.`); break; }
  console.log(`\n[${i + 1}/${list.length}] ${a.name}: "${a.text}"`);
  const r = spawnSync(process.execPath, [path.join(__dirname, 'clip.cjs'), '--name', a.name, '--text', a.text, ...passthrough, '--video', VIDEOS[i % VIDEOS.length]], { stdio: 'inherit' });
  if (r.status === 0 && fs.existsSync(out)) made++;
  else { failed.push(a.name); if (r.status === 2) { console.log('\nGemini quota or billing stop. Not continuing. Try again later (never turn billing on).'); break; } }
}
console.log(`\nFinished: ${made} made, ${skipped} skipped, ${failed.length} failed${failed.length ? ' (' + failed.join(', ') + ')' : ''}.\nClips are in zahra-live/clips/`);
