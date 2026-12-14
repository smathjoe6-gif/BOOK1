#!/usr/bin/env node
'use strict';
/*
 * Zahra live helper (step 2): you paste a viewer comment, Zahra's brain (Gemini) writes the answer,
 * you press Enter to show it. The answer goes into a text file that OBS can read on screen, and
 * (optional) the Mac can say it aloud. No TikTok connection, nothing is posted anywhere.
 *
 *   node zahra.cjs            asks you before every answer (safe, default)
 *   node zahra.cjs --auto     shows every answer without asking
 *   node zahra.cjs --speak    also reads the English part aloud with the Mac voice
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const AUTO = args.includes('--auto');
const SPEAK = args.includes('--speak') || process.env.ZAHRA_SPEAK === 'true';
const BRAIN_FILE = process.env.ZAHRA_BRAIN_FILE || path.join(__dirname, 'zahra-brain.txt');
const OUT_FILE = process.env.ZAHRA_OUT_FILE || path.join(__dirname, 'zahra-answer.txt');
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const BASE = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com';
const NOT_SURE = 'I am not sure about that. Please leave a comment and the team will look at it.';
const NO_PRICE = 'I cannot talk about prices. Please leave a comment and the team will look at it.';

// The only Somali Zahra may use (PART 4 of her brain). Stripped before the Mac voice reads an answer,
// because the Mac's English voice would mispronounce Somali. Joe says these lines himself or plays his clips.
const APPROVED_SOMALI = [
  'Soodhowow, magacaygu waa Zahra', 'Soodhowow', 'Asalaamu calaykum asxaabta',
  'Waad ku mahadsan tahay daawashada', 'Na soo raac',
  'Maxaad jeceshahay inaan kuu samayno marka xigta', 'Fikradaada hoos ku reeb',
];

function readKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  const envFile = path.join(os.homedir(), 'gk-automation', '.env');
  try {
    for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
      const m = line.match(/^\s*GEMINI_API_KEY\s*=\s*(.*)\s*$/);
      if (m) return m[1].replace(/^["']|["']$/g, '').trim();
    }
  } catch { /* no file */ }
  return '';
}

function cleanAnswer(text) {
  let t = String(text || '').replace(/https?:\/\/\S+/g, '').replace(/©[^\n]*/g, '');
  t = t.split('\n').filter(l => !/^\s*copyright/i.test(l)).join(' ').replace(/\s+/g, ' ').trim();
  if (/[£$€]\s?\d|\d\s?(gbp|usd|eur|pounds|dollars)/i.test(t)) return NO_PRICE; // never a price on air
  if (!t) return NOT_SURE;
  if (t.length > 500) t = t.slice(0, 500).replace(/\s\S*$/, '') + '.';
  return t;
}

function speakable(text) {
  let t = text;
  for (const s of APPROVED_SOMALI) t = t.split(s).join(' ');
  return t.replace(/\bThat means\b[^.?!]*[.?!]?/gi, ' ').replace(/\s+/g, ' ').trim();
}

async function askGemini(key, brain, history) {
  const url = `${BASE}/v1beta/models/${MODEL}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: brain }] },
    contents: history,
    generationConfig: { temperature: 0.4, maxOutputTokens: 300, thinkingConfig: { thinkingBudget: 0 } },
  };
  let lastErr = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const data = await res.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        return parts.map(p => p.text || '').join('').trim();
      }
      lastErr = `Gemini answered ${res.status}`;
      if (res.status !== 429 && res.status < 500) break;
    } catch (e) { lastErr = e.message; }
    await new Promise(r => setTimeout(r, attempt * 3000));
  }
  throw new Error(lastErr);
}

function say(text) {
  if (process.platform !== 'darwin') { console.log('(speaking needs a Mac)'); return; }
  const t = speakable(text);
  if (!t) return;
  spawn('say', [t], { stdio: 'ignore' }).on('error', () => {});
}

function makeLineReader() {
  const rl = readline.createInterface({ input: process.stdin });
  const queue = []; let waiter = null; let closed = false;
  rl.on('line', l => { if (waiter) { const w = waiter; waiter = null; w(l); } else queue.push(l); });
  rl.on('close', () => { closed = true; if (waiter) { const w = waiter; waiter = null; w(null); } });
  return {
    next(prompt) {
      if (prompt) process.stdout.write(prompt);
      if (queue.length) return Promise.resolve(queue.shift());
      if (closed) return Promise.resolve(null);
      return new Promise(r => { waiter = r; });
    },
    close: () => rl.close(),
  };
}

async function main() {
  let brain = '';
  try { brain = fs.readFileSync(BRAIN_FILE, 'utf8').trim(); } catch { /* handled below */ }
  if (!brain) {
    console.error(`Zahra's brain file is missing or empty: ${BRAIN_FILE}\nSave the text of Brain v5 from Google Drive into that file first.`);
    process.exit(1);
  }
  const key = readKey();
  if (!key) { console.error('No GEMINI_API_KEY found (set it, or keep it in ~/gk-automation/.env).'); process.exit(1); }

  console.log(`Zahra is ready (${AUTO ? 'AUTO: every answer is shown at once' : 'SAFE: you press Enter before each answer is shown'}${SPEAK ? ', speaking on' : ''}).`);
  console.log('Type or paste a viewer comment as   name: comment   (or just the comment). Type /quit to stop.\n');

  const reader = makeLineReader();
  const history = [];
  for (;;) {
    const raw = await reader.next('Comment> ');
    if (raw === null || raw.trim() === '/quit') break;
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^([^:]{1,40}):\s*(.+)$/);
    const name = m ? m[1].trim() : '';
    const comment = m ? m[2].trim() : line;
    history.push({ role: 'user', parts: [{ text: `${name ? `Viewer ${name} writes` : 'A viewer writes'}: "${comment}"\nAnswer as Zahra, following every rule, in 1 to 3 short sentences.` }] });
    let answer;
    try {
      answer = cleanAnswer(await askGemini(key, brain, history));
    } catch (e) {
      console.log(`Could not get an answer (${e.message}). Nothing shown.\n`);
      history.pop();
      continue;
    }
    console.log(`\nZahra: ${answer}\n`);
    let finalText = answer;
    if (!AUTO) {
      const ok = await reader.next('Show it? Enter = yes, n = no, or type your own text instead: ');
      if (ok === null) break;
      const c = ok.trim();
      if (c.toLowerCase() === 'n') { history.pop(); console.log('Skipped.\n'); continue; }
      if (c) finalText = c;
    }
    history.push({ role: 'model', parts: [{ text: finalText }] });
    while (history.length > 12) history.splice(0, 2);
    fs.writeFileSync(OUT_FILE, (name ? `@${name} ` : '') + finalText + '\n', 'utf8');
    console.log(`Shown -> ${OUT_FILE}\n`);
    if (SPEAK) say(finalText);
  }
  reader.close();
}

if (require.main === module) main();
module.exports = { cleanAnswer, speakable };
