#!/usr/bin/env node
'use strict';
/*
 * Zahra voice TEST (free tier only). Reads ONE sentence aloud with Gemini text-to-speech, saves a WAV
 * file and plays it on the Mac. Nothing is posted, nothing is paid: if Google asks for billing or the
 * free quota is used up, this prints it and stops.
 *
 *   node zahra-live/voice-test.cjs                       default test sentence, voice Kore
 *   node zahra-live/voice-test.cjs --voice Puck          pick another voice
 *   node zahra-live/voice-test.cjs --text "Hello"        your own sentence
 *   node zahra-live/voice-test.cjs --list                show voice names to try
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const VOICES = ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Callirrhoe', 'Autonoe', 'Despina', 'Erinome', 'Sulafat', 'Achernar', 'Puck', 'Charon'];
if (args.includes('--list')) { console.log('Voices to try (use --voice NAME):\n  ' + VOICES.join(', ')); process.exit(0); }

const VOICE = opt('--voice', 'Kore');
const TEXT = opt('--text', 'Hello, I am Zahra, the AI representative of GK Legend Studio. Please leave a comment and the team will look at it.');
const MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
const BASE = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com';
const OUT = process.env.ZAHRA_VOICE_FILE || path.join(__dirname, 'zahra-voice-test.wav');

function readKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  try {
    for (const line of fs.readFileSync(path.join(os.homedir(), 'gk-automation', '.env'), 'utf8').split('\n')) {
      const m = line.match(/^\s*GEMINI_API_KEY\s*=\s*(.*)\s*$/);
      if (m) return m[1].replace(/^["']|["']$/g, '').trim();
    }
  } catch { /* no file */ }
  return '';
}

function wav(pcm, rate = 24000) { // Gemini TTS returns raw 16-bit mono PCM at 24 kHz
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

(async () => {
  const key = readKey();
  if (!key) { console.error('No GEMINI_API_KEY found (keep it in ~/gk-automation/.env).'); process.exit(1); }
  console.log(`Voice ${VOICE}, model ${MODEL}. Asking Gemini (free tier)...`);
  const res = await fetch(`${BASE}/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ parts: [{ text: TEXT }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } },
      },
    }),
  });
  const body = await res.text();
  if (!res.ok) {
    console.error(`\nGemini answered ${res.status}. ${body.slice(0, 400)}`);
    if (res.status === 429) console.error('\nFree quota for voice is used up (or voice has no free tier). Do NOT turn billing on. Zahra stays text-only.');
    else if (res.status === 403 || /billing/i.test(body)) console.error('\nGoogle wants billing for this. STOP: your rule is no bills on this account. Zahra stays text-only.');
    else if (res.status === 404) console.error('\nThis voice model name is not available. Tell Claude this message.');
    process.exit(2);
  }
  let b64 = '';
  try { b64 = JSON.parse(body).candidates[0].content.parts.find(p => p.inlineData).inlineData.data; } catch { /* below */ }
  if (!b64) { console.error('Gemini answered but sent no sound:', body.slice(0, 300)); process.exit(3); }
  fs.writeFileSync(OUT, wav(Buffer.from(b64, 'base64')));
  console.log('Saved', OUT, '- playing it now...');
  spawn('afplay', [OUT], { stdio: 'inherit' }).on('error', () => console.log('Could not play it here; open the file by hand.'));
})().catch(e => { console.error('Voice test failed:', e.message); process.exit(1); });
