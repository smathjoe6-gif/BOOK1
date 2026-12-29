#!/usr/bin/env node
'use strict';
/*
 * One-click start for a Zahra live (run by "Start Zahra.command"):
 *   1. connects to OBS (WebSocket) and checks the scene "Zahra's voice" is there
 *   2. if OBS is not streaming yet: asks "Go live now? (y/n)"; y presses Start Streaming for you
 *      (if OBS shows its own broadcast window, click it once; this program waits)
 *   3. starts the Zahra helper (clips + YouTube chat + automatic answers)
 *   4. when you stop Zahra (Control + C) it asks "Stop streaming? (y/n)" and can press Stop for you
 * It never changes YouTube's Private/Unlisted/Public setting: that stays in YouTube Studio.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

const SCENE = process.env.ZAHRA_OBS_SCENE || "Zahra's voice";
const sleep = ms => new Promise(r => setTimeout(r, ms));

function readEnv(name) {
  if (process.env[name]) return process.env[name];
  try {
    for (const line of fs.readFileSync(path.join(os.homedir(), 'gk-automation', '.env'), 'utf8').split('\n')) {
      const m = line.match(new RegExp(`^\\s*${name}\\s*=\\s*(.*)\\s*$`));
      if (m) return m[1].replace(/^["']|["']$/g, '').trim();
    }
  } catch { /* none */ }
  return '';
}

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(res => rl.question(question, a => { rl.close(); res((a || '').trim().toLowerCase()); }));
}

async function connectObs(connect, tries = 30) {
  let last = '';
  for (let i = 1; i <= tries; i++) {
    try { return await connect(readEnv('OBS_WEBSOCKET_PASSWORD')); } catch (e) {
      last = e.message;
      if (/password/i.test(last)) throw e; // a wrong password will not fix itself
      if (i === 1) console.log('Waiting for OBS to open...');
      await sleep(2000);
    }
  }
  throw new Error(last || 'OBS did not answer');
}

async function waitStreaming(obs, seconds) {
  for (let t = 0; t < seconds; t += 2) {
    const st = await obs.call('GetStreamStatus');
    if (st.outputActive) return true;
    await sleep(2000);
  }
  return false;
}

async function main(deps = {}) {
  const connect = deps.connect || require('./obs.cjs').connect;
  const askFn = deps.ask || ask;
  const startHelper = deps.startHelper || (() => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, 'zahra.cjs'), '--clips', '--chat', '--auto'], { stdio: 'inherit', env: process.env });
    const forward = () => { /* Control + C reaches the child too (same terminal group) */ };
    process.on('SIGINT', forward);
    child.on('close', () => { process.removeListener('SIGINT', forward); resolve(); });
  }));

  console.log('\n=== ZAHRA LIVE: one-click start ===\n');
  let obs;
  try { obs = await connectObs(connect, deps.tries || 30); } catch (e) {
    console.log(`Could not talk to OBS: ${e.message}\nOpen OBS, check Tools > WebSocket Server Settings is on, then double-click this again.`);
    return 1;
  }
  console.log('OBS: connected.');
  try {
    const { scenes } = await obs.call('GetSceneList');
    if (!scenes.some(s => s.sceneName === SCENE)) console.log(`WARNING: OBS has no scene called "${SCENE}". Zahra's clips will not show.`);
    else await obs.call('SetCurrentProgramScene', { sceneName: SCENE });
  } catch (e) { console.log(`(could not check the scene: ${e.message})`); }

  let startedByMe = false;
  let st = await obs.call('GetStreamStatus');
  if (st.outputActive) console.log('OBS is already streaming (LIVE).');
  else {
    const a = await askFn('OBS is not streaming. Go live now? Type y and press return (or n to start Zahra without going live): ');
    if (a === 'y' || a === 'yes') {
      try { await obs.call('StartStream'); startedByMe = true; } catch (e) { console.log(`(could not press Start Streaming: ${e.message})`); }
      console.log('Starting the stream... if OBS shows a YouTube window, click its button once.');
      if (!(await waitStreaming(obs, deps.waitSeconds || 120))) console.log('OBS is still not streaming. Click Start Streaming in OBS yourself; Zahra starts anyway.');
      else console.log('LIVE. (YouTube shows it to viewers about 15-30 seconds later.)');
    }
  }

  console.log('\nStarting Zahra: she reads the YouTube chat and answers by herself. Press Control + C to stop her.\n');
  await startHelper();

  try {
    st = await obs.call('GetStreamStatus');
    if (st.outputActive) {
      const a = await askFn('\nZahra stopped. OBS is still LIVE. Stop streaming now? Type y and press return (n keeps it live): ');
      if (a === 'y' || a === 'yes') { await obs.call('StopStream'); console.log('Streaming stopped.'); }
      else console.log('Still live. Stop it in OBS when you are done.');
    }
  } catch { /* OBS closed already */ }
  try { obs.close(); } catch { /* ignore */ }
  return 0;
}

if (require.main === module) main().then(code => process.exit(code || 0));
module.exports = { main };
