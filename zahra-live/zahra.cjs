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
 *   node zahra.cjs --clips    picks the matching made clip (zahra-live/clips/<name>.mp4) and plays it in OBS
 *                             (OBS WebSocket on; see README). Use it INSTEAD of --voice: the clip has her voice.
 *                             (answers with no matching clip are said aloud in Gemini's voice instead, and saved in
 *                             clips/learn-queue.json; `node make-learned.cjs --video <her clip>` makes clips for them later.
 *                             ZAHRA_NO_FALLBACK_VOICE=true turns the spoken fallback off.)
 *   node zahra.cjs --chat     also reads the YouTube live chat of the broadcast that is live now (read only) and answers it
 *                             her answer is also written into the chat as 'Zahra (AI): @name ...' (--no-chat-reply turns that off)
 *   node zahra.cjs --voice    reads it aloud with Gemini's voice (free tier; --voice Puck picks another)
 *                             the sound plays on the Mac; with the Multi-Output Device it reaches OBS
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const AUTO = args.includes('--auto');
const SPEAK = args.includes('--speak') || process.env.ZAHRA_SPEAK === 'true';
const VI = args.indexOf('--voice');
const VOICE_NAME = VI >= 0 ? (args[VI + 1] && !args[VI + 1].startsWith('--') ? args[VI + 1] : (process.env.ZAHRA_VOICE || 'Kore')) : '';
const GEM_VOICE = VOICE_NAME; // voice for --voice answers
const FALLBACK_VOICE_NAME = VOICE_NAME || process.env.ZAHRA_VOICE || 'Kore';
const CLIPS = args.includes('--clips');
const FALLBACK_VOICE = CLIPS && process.env.ZAHRA_NO_FALLBACK_VOICE !== 'true'; // no clip fits -> say it aloud
const CHAT = args.includes('--chat');
const CHAT_REPLY = CHAT && !args.includes('--no-chat-reply'); // answers to chat messages are also written into the chat
const CLIP_DIR = process.env.ZAHRA_CLIP_DIR || path.join(__dirname, 'clips');
// a clip can sit in clips/ (made by make-all) or clips/live/ (finished by hand): find either
const clipPath = n => [CLIP_DIR, path.join(CLIP_DIR, 'live')].map(d => path.join(d, `${n}.mp4`)).find(f => fs.existsSync(f)) || '';
const OBS_SCENE = process.env.ZAHRA_OBS_SCENE || "Zahra's voice";
const OBS_SOURCE = process.env.ZAHRA_OBS_SOURCE || 'Zahra clip';
const TTS_MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
const BRAIN_FILE = process.env.ZAHRA_BRAIN_FILE || path.join(__dirname, 'zahra-brain.txt');
const KNOWLEDGE_DIR = process.env.ZAHRA_KNOWLEDGE_DIR || path.join(__dirname, 'knowledge');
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

// Extra facts for her brain: every *.txt file in zahra-live/knowledge/ (sorted by name) is added after Brain v5.
// Only PUBLIC facts belong there (nothing private, no prices). Her brain rules still win; a fact that is not in the
// brain or in these files stays 'I am not sure'. Capped so the answer stays fast on the free tier.
function loadKnowledge() {
  let files = [];
  try { files = fs.readdirSync(KNOWLEDGE_DIR).filter(f => /\.txt$/i.test(f)).sort(); } catch { return { text: '', files: [] }; }
  let text = ''; const used = [];
  for (const f of files) {
    let t = '';
    try { t = fs.readFileSync(path.join(KNOWLEDGE_DIR, f), 'utf8').trim(); } catch { continue; }
    if (!t) continue;
    if (text.length + t.length > 40000) { console.log(`(knowledge file ${f} skipped: too much text; keep the total under 40,000 characters)`); continue; }
    text += `\n\n--- ${f} ---\n${t}`; used.push(f);
  }
  return { text, files: used };
}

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

let ttsOff = false; // set after a quota/billing answer: text only from then on, never a bill
let playing = Promise.resolve();
function wavOf(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
const VOICE_VIA_OBS = process.env.ZAHRA_VOICE_VIA_OBS !== 'false';
let obsVoiceFailed = false;
async function speakGemini(key, text, voice = GEM_VOICE || FALLBACK_VOICE_NAME, onPlay = null) {
  if (ttsOff) return false;
  if (process.platform !== 'darwin') { console.log('(voice playback needs a Mac)'); return false; }
  const t = speakable(text);
  if (!t) return false;
  try {
    const res = await fetch(`${BASE}/v1beta/models/${TTS_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: t }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
      }),
    });
    const body = await res.text();
    if (!res.ok) {
      if (res.status === 429 || res.status === 403 || /billing/i.test(body)) {
        ttsOff = true;
        console.log(`(voice stopped: Gemini answered ${res.status}. Text only from now on. Do NOT turn billing on.)`);
      } else console.log(`(voice failed: ${res.status})`);
      return false;
    }
    const b64 = JSON.parse(body).candidates[0].content.parts.find(p => p.inlineData).inlineData.data;
    const file = path.join(os.tmpdir(), `zahra-voice-${Date.now()}.wav`);
    fs.writeFileSync(file, wavOf(Buffer.from(b64, 'base64')));
    playing = playing.then(async () => {
      if (onPlay) { try { onPlay(); } catch {} } // e.g. start her lips moving at the same moment the voice starts
      // Preferred: OBS plays the voice itself (stream hears only her voice; Joe hears it through OBS monitoring).
      if (VOICE_VIA_OBS && !obsVoiceFailed) {
        try {
          const obs = await obsConnect();
          await obs.playVoice(obsConn, { scene: OBS_SCENE, file });
          try { fs.unlinkSync(file); } catch {}
          return true;
        } catch (e) { obsConn = null; obsVoiceFailed = true; console.log(`(voice through OBS failed: ${e.message}. Using the Mac speakers instead.)`); }
      }
      return new Promise(r => {
        spawn('afplay', [file], { stdio: 'ignore' }).on('close', () => { try { fs.unlinkSync(file); } catch {} r(true); }).on('error', () => r(true));
      });
    });
    return playing; // resolves when she has finished speaking
  } catch (e) { console.log(`(voice failed: ${e.message})`); return false; }
}

// Answers no clip fits are saved here so the clip maker can turn them into real lip-synced clips later
// (`node make-learned.cjs --video <her clip>`), which then show up in pickClip() by themselves.
const QUEUE_FILE = path.join(CLIP_DIR, 'learn-queue.json');
const LEARNED_FILE = path.join(CLIP_DIR, 'learned.json');
function readJson(f, d) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } }
function queueForClip(text) {
  if (!text || text === NOT_SURE || text === NO_PRICE) return false;
  try {
    const q = readJson(QUEUE_FILE, []);
    if (q.some(x => x.text === text) || readJson(LEARNED_FILE, []).some(x => x.text === text)) return false;
    q.push({ text, at: new Date().toISOString() });
    fs.mkdirSync(CLIP_DIR, { recursive: true });
    fs.writeFileSync(QUEUE_FILE, JSON.stringify(q.slice(-200), null, 2));
    return true;
  } catch { return false; }
}

// --clips: pick the made clip whose text fits the answer best (Gemini picks, free), play it in OBS.
async function pickClip(key, answer) {
  const list = [...JSON.parse(fs.readFileSync(path.join(__dirname, 'answers.json'), 'utf8')), ...readJson(LEARNED_FILE, [])]
    .filter(a => clipPath(a.name));
  if (!list.length) return null;
  const prompt = `A viewer was answered with this text:\n"${answer}"\n\nPick a prepared clip ONLY if its spoken text says essentially the same thing as that answer (same topic and same meaning; a greeting or an introduction of herself may use the welcome or who_are_you clip). If the answer says something different or gives new advice, reply NONE. Reply with only the clip name, or NONE.\n\n` + list.map(a => `${a.name}: ${a.text}`).join('\n');
  try {
    const res = await fetch(`${BASE}/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0, maxOutputTokens: 20, thinkingConfig: { thinkingBudget: 0 } } }),
    });
    if (!res.ok) return null;
    const t = ((await res.json()).candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
    const hit = list.find(a => t.includes(a.name));
    return hit ? clipPath(hit.name) : null;
  } catch { return null; }
}
let obsConn = null;
// Step 1: choose the clip for the answer (one quick Gemini call). Step 2: play it. They are split so the
// answer text and the clip can start at the same moment instead of the clip starting seconds after the text.
async function chooseClip(key, answer) {
  return await pickClip(key, answer); // null = no recorded clip says this: the caller speaks it instead
}
// No recorded clip says this answer. Say it aloud in her voice (text is already on screen), remember it for the
// clip maker, and only if the voice is not available (quota) fall back to the old 'not sure' clip.
async function noClipFits(key, text) {
  const queued = queueForClip(text);
  if (FALLBACK_VOICE && !ttsOff) {
    console.log(`(no clip fits: she says it aloud in her voice${queued ? '; saved to make a real clip later' : ''})`);
    const loopFile = TALK_LOOP ? (clipPath('talking') || clipPath('who_are_you') || clipPath('welcome')) : '';
    let loopStarted = null;
    const done = await speakGemini(key, text, FALLBACK_VOICE_NAME, loopFile ? () => { loopStarted = startTalkLoop(loopFile); } : null); // resolves when she has finished speaking
    if (done) {
      if (loopStarted && await loopStarted) await stopTalkLoop();
      return;
    }
  } else if (queued) console.log('(no clip fits: saved to make a real clip later)');
  // Only the 'not sure' clip may play for an answer that IS the not-sure answer; any other answer must never be
  // paired with a clip that says something else (it said 'Try warm, soft lighting' to a Hadraawi question).
  const fb = text === NOT_SURE ? clipPath('not_sure') : '';
  if (!fb) { console.log('(no clip fits and no voice right now: the answer stays as text on screen)'); return; }
  console.log('(no clip fits and no voice: playing the "not sure" clip)');
  await playFileInObs(fb);
}
const TALK_LOOP = CLIPS && process.env.ZAHRA_NO_TALK_LOOP !== 'true';
async function obsConnect() {
  const obs = require('./obs.cjs');
  if (!obsConn) obsConn = await obs.connect(process.env.OBS_WEBSOCKET_PASSWORD || readEnv('OBS_WEBSOCKET_PASSWORD'));
  return obs;
}
async function startTalkLoop(file) {
  try { const obs = await obsConnect(); console.log(`(her lips move: looping ${path.basename(file)} with the sound off)`); await obs.startTalkLoop(obsConn, { scene: OBS_SCENE, source: OBS_SOURCE, file }); return true; }
  catch (e) { obsConn = null; console.log(`(talking loop not started: ${e.message})`); return false; }
}
async function stopTalkLoop() {
  try { const obs = await obsConnect(); await obs.stopTalkLoop(obsConn, { scene: OBS_SCENE, source: OBS_SOURCE }); }
  catch (e) { obsConn = null; console.log(`(talking loop not stopped: ${e.message})`); }
}
async function playFileInObs(file) {
  if (!file) return;
  try {
    const obs = require('./obs.cjs');
    if (!obsConn) obsConn = await obs.connect(process.env.OBS_WEBSOCKET_PASSWORD || readEnv('OBS_WEBSOCKET_PASSWORD'));
    console.log(`Playing ${path.basename(file)} in OBS...`);
    await obs.playClip(obsConn, { scene: OBS_SCENE, source: OBS_SOURCE, file });
  } catch (e) { obsConn = null; console.log(`(clip not played: ${e.message})`); }
}
function readEnv(name) {
  try {
    for (const line of fs.readFileSync(path.join(os.homedir(), 'gk-automation', '.env'), 'utf8').split('\n')) {
      const m = line.match(new RegExp(`^\\s*${name}\\s*=\\s*(.*)\\s*$`));
      if (m) return m[1].replace(/^["']|["']$/g, '').trim();
    }
  } catch { /* none */ }
  return '';
}

// Lines come from two places: the keyboard ('tty') and the YouTube live chat ('chat').
// The "Show it?" question only ever takes keyboard lines, so a chat message can never be mistaken for Joe's answer.
function makeLineReader() {
  const rl = readline.createInterface({ input: process.stdin });
  const items = []; let waiter = null; let closed = false;
  const any = () => true;
  const tryDeliver = () => {
    if (!waiter) return;
    const i = items.findIndex(waiter.pred);
    if (i >= 0) { const w = waiter; waiter = null; w.resolve(items.splice(i, 1)[0]); }
    else if (closed && !items.length) { const w = waiter; waiter = null; w.resolve(null); }
  };
  rl.on('line', l => { items.push({ src: 'tty', text: l }); tryDeliver(); });
  rl.on('close', () => { closed = true; tryDeliver(); if (waiter && !items.some(waiter.pred)) { const w = waiter; waiter = null; w.resolve(null); } });
  return {
    // returns { src, text } or null at the end of input; pred picks which lines may answer
    next(prompt, pred = any) {
      if (prompt) process.stdout.write(prompt);
      return new Promise(resolve => { waiter = { pred, resolve }; tryDeliver(); });
    },
    pushChat(author, text) { items.push({ src: 'chat', author, text }); tryDeliver(); },
    waitingChat: () => items.filter(i => i.src === 'chat').length,
    dropOldChat(keep) { let n = this.waitingChat(); while (n > keep) { items.splice(items.findIndex(i => i.src === 'chat'), 1); n--; } },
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
  const know = loadKnowledge();
  if (know.text) {
    brain += `\n\n=== KNOWLEDGE (facts you may use in answers; the rules above still win; if a question needs a fact that is in neither the brain nor this knowledge, say you are not sure; never invent) ===${know.text}`;
    console.log(`(knowledge loaded: ${know.files.join(', ')})`);
  }
  const key = readKey();
  if (!key) { console.error('No GEMINI_API_KEY found (set it, or keep it in ~/gk-automation/.env).'); process.exit(1); }

  console.log(`Zahra is ready (${AUTO ? 'AUTO: every answer is shown at once' : 'SAFE: you press Enter before each answer is shown'}${SPEAK ? ', Mac voice on' : ''}${GEM_VOICE ? `, Gemini voice ${GEM_VOICE} on` : ''}).`);
  console.log('Type or paste a viewer comment as   name: comment   (or just the comment). Type /quit to stop.\n');

  const reader = makeLineReader();
  let chatReader = null;
  if (CHAT) {
    chatReader = require('./ytchat.cjs').startChatReader(m => reader.pushChat(m.author, m.text), msg => console.log(`\n${msg}\n`), process.env.ZAHRA_FAKE_YT ? require(process.env.ZAHRA_FAKE_YT) : undefined);
  }
  const history = [];
  for (;;) {
    reader.dropOldChat(5); // a flood of chat: answer the newest 5, skip the rest
    const got = await reader.next('Comment> ');
    if (got === null || got.text.trim() === '/quit') break;
    let name = ''; let comment = '';
    if (got.src === 'chat') {
      name = got.author || ''; comment = got.text;
      console.log(`\n[YouTube chat] ${name ? name + ': ' : ''}${comment}`);
    } else {
      const line = got.text.trim();
      if (!line) continue;
      const m = line.match(/^([^:]{1,40}):\s*(.+)$/);
      name = m ? m[1].trim() : '';
      comment = m ? m[2].trim() : line;
    }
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
      const ok = await reader.next('Show it? Enter = yes, n = no, or type your own text instead: ', i => i.src === 'tty');
      if (ok === null) break;
      const c = ok.text.trim();
      if (c.toLowerCase() === 'n') { history.pop(); console.log('Skipped.\n'); continue; }
      if (c) finalText = c;
    }
    history.push({ role: 'model', parts: [{ text: finalText }] });
    while (history.length > 12) history.splice(0, 2);
    const clipFile = CLIPS ? await chooseClip(key, finalText) : null; // chosen BEFORE the text is shown, so text and clip start together
    fs.writeFileSync(OUT_FILE, (name ? `@${name} ` : '') + finalText + '\n', 'utf8');
    console.log(`Shown -> ${OUT_FILE}\n`);
    if (CHAT_REPLY && got.src === 'chat' && chatReader) chatReader.say(name, finalText).then(ok => { if (ok) console.log('(answer also written in the YouTube chat)'); });
    if (SPEAK) say(finalText);
    if (GEM_VOICE) speakGemini(key, finalText);
    if (CLIPS) { if (clipFile) await playFileInObs(clipFile); else await noClipFits(key, finalText); }
  }
  reader.close();
  if (CHAT) process.exit(0); // the chat reader's timers would keep the program alive
}

if (require.main === module) main();
module.exports = { cleanAnswer, speakable };
