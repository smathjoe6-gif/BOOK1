#!/usr/bin/env node
'use strict';
/*
 * Lip check: sends ONE short video to Gemini (free tier, the key in ~/gk-automation/.env) and asks it to describe
 * exactly what is wrong at the lips. The report is printed, saved next to the video (<name>_lips_report.txt)
 * and copied to the Mac clipboard so Joe can paste it into the chat. Nothing is posted anywhere.
 *
 *   node zahra-live/lips-check.cjs zahra-live/clips/hello.mp4
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const file = process.argv[2];
const MODEL = process.env.GEMINI_VIDEO_MODEL || 'gemini-2.5-flash';
const BASE = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com';
const MAX = 18 * 1024 * 1024; // inline video limit with headroom

const QUESTION = `This is an AI lip-sync video: a woman's mouth was redrawn to match speech and pasted back onto her face. Everything looks perfect except the lips. Watch it frame by frame and tell me exactly what is wrong at the lips: at which seconds, which part (upper lip, lower lip, corners of the mouth, teeth), and what it looks like. For example: a visible line or seam where the mouth was pasted on, the lips look split or doubled, a colour or blur difference between the mouth and the skin, flickering between frames, or the upper lip not moving with the lower lip. Give a short numbered list, and end with one line saying which of these is the most likely cause.`;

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
function die(msg, code = 1) { console.error('\n' + msg); process.exit(code); }

(async () => {
  if (!file || !fs.existsSync(file)) die('Give the video path, for example:\n  node zahra-live/lips-check.cjs zahra-live/clips/hello.mp4');
  const size = fs.statSync(file).size;
  if (size > MAX) die(`The video is ${(size / 1048576).toFixed(1)} MB; this check takes up to 18 MB. Use a shorter clip.`);
  const key = readKey();
  if (!key) die('No GEMINI_API_KEY found (keep it in ~/gk-automation/.env).');

  console.log(`Sending ${path.basename(file)} (${(size / 1048576).toFixed(1)} MB) to Gemini (free tier)...`);
  const res = await fetch(`${BASE}/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ parts: [{ inlineData: { mimeType: 'video/mp4', data: fs.readFileSync(file).toString('base64') } }, { text: QUESTION }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 1200 },
    }),
  });
  const body = await res.text();
  if (!res.ok) {
    if (res.status === 429) die('Gemini says the free quota is used up for now (429). Try again later. Do NOT turn billing on.', 2);
    if (res.status === 403 || /billing/i.test(body)) die('Google wants billing for this. STOP. Do not turn billing on.', 2);
    die(`Gemini answered ${res.status}. ${body.slice(0, 300)}`, 2);
  }
  let text = '';
  try { text = JSON.parse(body).candidates[0].content.parts.map(p => p.text || '').join('').trim(); } catch { /* below */ }
  if (!text) die('Gemini answered but gave no text: ' + body.slice(0, 300), 3);

  const out = file.replace(/\.[^.]+$/, '') + '_lips_report.txt';
  fs.writeFileSync(out, text + '\n');
  console.log('\n===== GEMINI LIP REPORT =====\n' + text + '\n=============================');
  console.log(`Saved: ${out}`);
  if (process.platform === 'darwin') {
    const r = spawnSync('pbcopy', { input: text });
    if (!r.error) console.log('The report is copied. Paste it into the chat with Command + V.');
  }
})().catch(e => die('Failed: ' + e.message));
