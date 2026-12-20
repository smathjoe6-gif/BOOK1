#!/usr/bin/env node
'use strict';
/*
 * Zahra answer CLIP maker (lip-sync test). One sentence in, one video out:
 *   1. Gemini's voice (free tier) says the sentence  -> WAV
 *   2. your clip of Zahra is looped to fit the sound
 *   3. MuseTalk (`lipsync`, already installed in ~/gk-lipsync) moves her mouth to that sound
 * Result: zahra-live/clips/<name>.mp4  -- for the LIVE CHAT only. NEVER put these in GK_DROP / GK_TERMINAL / GK_JING.
 * Nothing is posted and nothing is paid; a 429 / billing answer from Google stops it.
 *
 *   node zahra-live/clip.cjs --video "/path/to/zahra-clip.mp4" --text "I cannot talk about prices. Please leave a comment." --name prices
 *   options: --voice Kore (default)   --wav-only (make only the voice file, skip the lip sync)
 *            --style "Say clearly and warmly" (reading style)   --no-polish (skip the voice clean-up)
 *            --lip-ref <json> / --gloss 0.35 / --no-lipref  (her real-lips colour reference; on by default when the file exists)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { speakable } = require('./zahra.cjs');

const args = process.argv.slice(2);
const opt = (n, d = '') => { const i = args.indexOf(n); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const VIDEO = opt('--video');
const TEXT = opt('--text');
const NAME = (opt('--name') || TEXT.slice(0, 30)).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'clip';
const VOICE = opt('--voice', 'Kore');
const WAV_ONLY = args.includes('--wav-only');
// Her real-lips colour reference made by the lip-sync session (20 Dec). Used automatically when the file exists,
// so every clip gets her real lip colour and less gloss. `--no-lipref` turns it off.
const LIPREF = opt('--lip-ref', path.join(os.homedir(), 'gk-lipsync', 'work', 'zahra_live_test', 'zahra_real_lips_ref.json'));
const GLOSS = opt('--gloss', '0.35');
const STYLE = opt('--style');            // optional reading style, e.g. --style "Say clearly and warmly"
const POLISH = !args.includes('--no-polish'); // voice clean-up (volume, clarity, 48 kHz); on by default
const USE_LIPREF = !args.includes('--no-lipref');
const MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
const BASE = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com';
const OUT_DIR = path.join(__dirname, 'clips');
const PATHS = ['/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), 'gk-lipsync', 'bin')];
const ENV = { ...process.env, PATH: PATHS.join(':') + ':' + (process.env.PATH || '') };

function readKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  try {
    for (const l of fs.readFileSync(path.join(os.homedir(), 'gk-automation', '.env'), 'utf8').split('\n')) {
      const m = l.match(/^\s*GEMINI_API_KEY\s*=\s*(.*)\s*$/);
      if (m) return m[1].replace(/^["']|["']$/g, '').trim();
    }
  } catch { /* none */ }
  return '';
}
function wavOf(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
function run(cmd, a, o = {}) { return spawnSync(cmd, a, { env: ENV, encoding: 'utf8', ...o }); }
function duration(file) {
  const r = run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  const d = parseFloat(String(r.stdout).trim());
  return Number.isFinite(d) ? d : 0;
}
function die(msg, code = 1) { console.error('\n' + msg); process.exit(code); }

(async () => {
  if (!TEXT) die('Missing --text "the sentence Zahra says".');
  if (!WAV_ONLY && (!VIDEO || !fs.existsSync(VIDEO))) die('Missing or wrong --video path (your Zahra clip). Drag the file into Terminal to paste its path.');
  const key = readKey();
  if (!key) die('No GEMINI_API_KEY found (keep it in ~/gk-automation/.env).');
  const say = speakable(TEXT);
  if (!say) die('Nothing left to say after removing the Somali lines.');
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log(`1/3 Voice ${VOICE} says: "${say}"`);
  const res = await fetch(`${BASE}/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts: [{ text: STYLE ? `${STYLE}: ${say}` : say }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } } } }),
  });
  const body = await res.text();
  if (!res.ok) die(`Gemini answered ${res.status}. ${/429|billing/i.test(String(res.status) + body) ? 'Free quota used up or billing wanted: STOP, do not turn billing on.' : body.slice(0, 300)}`, 2);
  let b64 = '';
  try { b64 = JSON.parse(body).candidates[0].content.parts.find(p => p.inlineData).inlineData.data; } catch { /* below */ }
  if (!b64) die('Gemini sent no sound.', 3);
  const wav = path.join(OUT_DIR, `${NAME}.wav`);
  fs.writeFileSync(wav, wavOf(Buffer.from(b64, 'base64')));
  console.log(`   voice saved: ${wav}`);
  if (POLISH) {
    const raw = path.join(OUT_DIR, `${NAME}_raw.wav`);
    fs.copyFileSync(wav, raw);
    const af = 'highpass=f=90,acompressor=threshold=-20dB:ratio=3:attack=5:release=80,equalizer=f=3200:t=q:w=1:g=3,loudnorm=I=-16:TP=-1.5:LRA=7';
    const pol = run('ffmpeg', ['-y', '-i', raw, '-af', af, '-ar', '48000', '-ac', '1', wav], { stdio: 'ignore' });
    console.log(pol.status === 0 ? '   voice cleaned up (louder, clearer, 48 kHz)' : '   (voice clean-up failed; using the plain voice)');
    if (pol.status !== 0) fs.copyFileSync(raw, wav);
  }
  if (WAV_ONLY) return;

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zahra-clip-'));
  const need = duration(wav) + 0.3;
  const have = duration(VIDEO);
  let src = path.join(work, `${NAME}.mp4`);
  console.log(`2/3 Sound is ${need.toFixed(1)} s, your clip is ${have.toFixed(1)} s${have && have < need ? ': looping the clip to fit' : ''}.`);
  const loop = run('ffmpeg', ['-y', '-stream_loop', '-1', '-i', VIDEO, '-t', need.toFixed(2), '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src], { stdio: 'ignore' });
  if (loop.status !== 0) { fs.copyFileSync(VIDEO, src); console.log('   (ffmpeg could not trim the clip; using it as it is)'); }

  console.log('3/3 Moving her mouth with MuseTalk (a few minutes, leave the Mac alone)...');
  const extra = USE_LIPREF && fs.existsSync(LIPREF) ? ['--lip-ref', LIPREF, '--gloss', GLOSS] : [];
  console.log(extra.length ? `   using her real-lips colour reference (gloss ${GLOSS})` : '   WARNING: her real-lips reference was not found, so the lip colour may be pale. Tell Claude.');
  const lip = run('lipsync', [src, wav, ...extra], { stdio: 'inherit' });
  if (lip.error) die('The `lipsync` command was not found. It should be in ~/gk-lipsync/bin. Tell Claude.', 4);
  const made = fs.readdirSync(work).filter(f => /LIPSYNC.*\.mp4$/i.test(f));
  const found = made[0] ? path.join(work, made[0]) : fs.readdirSync(path.dirname(src)).map(f => path.join(path.dirname(src), f)).find(f => /LIPSYNC/i.test(f));
  if (!found || !fs.existsSync(found)) die('lipsync ran but I could not find its video. Send Claude a photo of the lines above.', 5);
  const out = path.join(OUT_DIR, `${NAME}.mp4`);
  fs.copyFileSync(found, out);
  console.log(`\nDone: ${out}\nWatch it. Mouth good? Then we make the other answers the same way.`);
})().catch(e => die('Failed: ' + e.message));
