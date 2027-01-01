'use strict';
/*
 * Tiny OBS WebSocket (v5) client: plays one of Zahra's clips in OBS.
 * OBS: Tools > WebSocket Server Settings > Enable, port 4455, set a password.
 * Put the password in ~/gk-automation/.env as OBS_WEBSOCKET_PASSWORD=... (never in chat).
 * Needs Node 22+ (built-in WebSocket); check with: node -v
 */
const crypto = require('crypto');
const URL_ = process.env.OBS_WEBSOCKET_URL || 'ws://127.0.0.1:4455';
const sha = s => crypto.createHash('sha256').update(s).digest('base64');

function connect(password) {
  if (typeof WebSocket === 'undefined') return Promise.reject(new Error('Node 22 or newer is needed for OBS (node -v).'));
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL_);
    const pending = new Map(); let n = 0;
    const fail = e => reject(new Error(`OBS: ${e}`));
    ws.onerror = () => fail('could not connect. Is OBS open and WebSocket on (Tools > WebSocket Server Settings)?');
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.op === 0) {
        const id = { op: 1, d: { rpcVersion: 1 } };
        if (m.d.authentication) {
          const { challenge, salt } = m.d.authentication;
          id.d.authentication = sha(sha((password || '') + salt) + challenge);
        }
        ws.send(JSON.stringify(id));
      } else if (m.op === 2) {
        resolve({
          call(type, data) {
            return new Promise((res, rej) => {
              const requestId = String(++n); pending.set(requestId, { res, rej });
              ws.send(JSON.stringify({ op: 6, d: { requestType: type, requestId, requestData: data || {} } }));
            });
          },
          close: () => ws.close(),
        });
      } else if (m.op === 7) {
        const p = pending.get(m.d.requestId); if (!p) return; pending.delete(m.d.requestId);
        m.d.requestStatus.result ? p.res(m.d.responseData || {}) : p.rej(new Error(`OBS ${m.d.requestStatus.comment || m.d.requestStatus.code}`));
      }
    };
    ws.onclose = ev => { if (ev.code === 4009) fail('wrong WebSocket password'); };
  });
}

// Make the clip fill the whole canvas (no still picture showing at the bottom).
async function fillCanvas(obs, scene, sceneItemId) {
  try {
    const v = await obs.call('GetVideoSettings');
    const w = v.baseWidth, h = v.baseHeight;
    await obs.call('SetSceneItemTransform', { sceneName: scene, sceneItemId, sceneItemTransform: {
      positionX: w / 2, positionY: h / 2, alignment: 0, rotation: 0,
      boundsType: 'OBS_BOUNDS_SCALE_OUTER', boundsAlignment: 0, boundsWidth: w, boundsHeight: h,
      cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0 } });
  } catch {}
}
let savedDb = null; // the clip source's normal volume, put back after a muted talking loop
// Show the clip source, play the file, wait until it ends, hide the source again.
async function playClip(obs, { scene, source, file }) {
  const { sceneItemId } = await obs.call('GetSceneItemId', { sceneName: scene, sourceName: source });
  await obs.call('SetInputMute', { inputName: source, inputMuted: false }).catch(() => {});
  if (savedDb !== null) await obs.call('SetInputVolume', { inputName: source, inputVolumeDb: savedDb }).catch(() => {});
  await obs.call('SetInputSettings', { inputName: source, inputSettings: { local_file: file, is_local_file: true, looping: false, close_when_inactive: true, restart_on_activate: true }, overlay: true });
  await fillCanvas(obs, scene, sceneItemId);
  await obs.call('SetSceneItemEnabled', { sceneName: scene, sceneItemId, sceneItemEnabled: true });
  await obs.call('TriggerMediaInputAction', { inputName: source, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' });
  const t0 = Date.now();
  await new Promise(r => setTimeout(r, 1500));
  for (;;) {
    const st = await obs.call('GetMediaInputStatus', { inputName: source });
    const running = ['OBS_MEDIA_INPUT_STATE_PLAYING', 'OBS_MEDIA_INPUT_STATE_OPENING', 'OBS_MEDIA_INPUT_STATE_BUFFERING', 'OBS_MEDIA_INPUT_STATE_PAUSED'].includes(st.mediaState);
    const dur = Number(st.mediaDuration) || 0; // ms; -1/0 when unknown
    // Stop waiting when the clip is no longer playing (ended, stopped, closed, none, error),
    // or when its own length plus 3 s has passed (OBS can keep reporting PLAYING with a closed file), or after 60 s.
    if (!running || (dur > 0 && Date.now() - t0 > dur + 3000) || Date.now() - t0 > 60000) break;
    await new Promise(r => setTimeout(r, 400));
  }
  await obs.call('SetSceneItemEnabled', { sceneName: scene, sceneItemId, sceneItemEnabled: false });
}
// Loop a clip with its sound OFF while her voice speaks (lips move, voice comes from the Gemini voice).
async function startTalkLoop(obs, { scene, source, file }) {
  const { sceneItemId } = await obs.call('GetSceneItemId', { sceneName: scene, sourceName: source });
  await obs.call('SetInputSettings', { inputName: source, inputSettings: { local_file: file, is_local_file: true, looping: true, close_when_inactive: true, restart_on_activate: true }, overlay: true });
  if (savedDb === null) { try { savedDb = (await obs.call('GetInputVolume', { inputName: source })).inputVolumeDb; } catch { savedDb = 0; } }
  await obs.call('SetInputVolume', { inputName: source, inputVolumeDb: -100 }).catch(() => {});
  await obs.call('SetInputMute', { inputName: source, inputMuted: true });
  await fillCanvas(obs, scene, sceneItemId);
  await obs.call('SetSceneItemEnabled', { sceneName: scene, sceneItemId, sceneItemEnabled: true });
  await obs.call('TriggerMediaInputAction', { inputName: source, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' });
}
async function stopTalkLoop(obs, { scene, source }) {
  const { sceneItemId } = await obs.call('GetSceneItemId', { sceneName: scene, sourceName: source });
  await obs.call('SetSceneItemEnabled', { sceneName: scene, sceneItemId, sceneItemEnabled: false });
  await obs.call('TriggerMediaInputAction', { inputName: source, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_STOP' }).catch(() => {});
  await obs.call('SetInputSettings', { inputName: source, inputSettings: { looping: false }, overlay: true });
  await obs.call('SetInputMute', { inputName: source, inputMuted: false }); // real clips must have sound again
  if (savedDb !== null) await obs.call('SetInputVolume', { inputName: source, inputVolumeDb: savedDb }).catch(() => {});
}
// Play her spoken answer (a wav file) as its own OBS sound source, so the stream hears ONLY Zahra's voice
// (no BlackHole, nothing else from the Mac) and Joe hears it on whatever OBS monitoring device is set.
const VOICE_INPUT = 'Zahra voice';
async function playVoice(obs, { scene, file }) {
  const settings = { local_file: file, is_local_file: true, looping: false, close_when_inactive: true, restart_on_activate: true };
  let exists = true;
  try { await obs.call('GetInputSettings', { inputName: VOICE_INPUT }); } catch { exists = false; }
  if (!exists) await obs.call('CreateInput', { sceneName: scene, inputName: VOICE_INPUT, inputKind: 'ffmpeg_source', inputSettings: settings, sceneItemEnabled: true });
  else await obs.call('SetInputSettings', { inputName: VOICE_INPUT, inputSettings: settings, overlay: true });
  await obs.call('SetInputAudioMonitorType', { inputName: VOICE_INPUT, monitorType: 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT' }).catch(() => {});
  await obs.call('SetInputMute', { inputName: VOICE_INPUT, inputMuted: false }).catch(() => {});
  await obs.call('SetInputVolume', { inputName: VOICE_INPUT, inputVolumeDb: 0 }).catch(() => {});
  await obs.call('TriggerMediaInputAction', { inputName: VOICE_INPUT, mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' });
  const t0 = Date.now();
  await new Promise(r => setTimeout(r, 1200));
  for (;;) {
    const st = await obs.call('GetMediaInputStatus', { inputName: VOICE_INPUT });
    const running = ['OBS_MEDIA_INPUT_STATE_PLAYING', 'OBS_MEDIA_INPUT_STATE_OPENING', 'OBS_MEDIA_INPUT_STATE_BUFFERING'].includes(st.mediaState);
    const dur = Number(st.mediaDuration) || 0;
    if (!running || (dur > 0 && Date.now() - t0 > dur + 3000) || Date.now() - t0 > 90000) break;
    await new Promise(r => setTimeout(r, 300));
  }
}
module.exports = { connect, playClip, startTalkLoop, stopTalkLoop, playVoice };
