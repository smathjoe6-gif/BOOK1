'use strict';
/*
 * Reads the YouTube live chat of the broadcast that is live NOW on the channel of the main login
 * (token.json, the same login the Mac script uses) and hands every new viewer message to a callback.
 * Used by zahra.cjs --chat. Read only: nothing is ever written to the chat.
 *
 * YouTube quota: one poll costs 5 units. Quiet chat = a look every 4 s (about 4,500 units an hour; set ZAHRA_CHAT_POLL_SECONDS=8 for long lives); for a minute after any
 * message a look every 2.5 s (YouTube's own minimum wait still applies). The day allows 10,000 units and uploads share it.
 * ZAHRA_CHAT_POLL_SECONDS (quiet) and ZAHRA_CHAT_FAST_SECONDS (busy) change the two speeds.
 */
const path = require('path');
const { pathToFileURL } = require('url');

// Quiet chat: look every IDLE_MS. Right after a message (ACTIVE_MS window) look every FAST_MS, so a conversation feels quick.
// YouTube also says how soon it may be asked again (pollingIntervalMillis); that is never undercut.
const IDLE_MS = Math.max(4, Number(process.env.ZAHRA_CHAT_POLL_SECONDS) || 4) * 1000;
const FAST_MS = Math.max(2, Number(process.env.ZAHRA_CHAT_FAST_SECONDS) || 2.5) * 1000;
const ACTIVE_MS = 60 * 1000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// every reply Zahra writes into the chat starts with this, so the reader never answers its own replies
const REPLY_PREFIX = 'Zahra (AI): ';

async function connectYouTube() {
  const { google } = require('googleapis');
  const { loadOAuthClient } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'googleAuth.js')).href);
  return google.youtube({ version: 'v3', auth: loadOAuthClient() });
}

async function findLiveChat(yt) {
  const r = await yt.liveBroadcasts.list({ part: ['snippet', 'status'], broadcastStatus: 'active', maxResults: 5 });
  const b = (r.data.items || []).find(x => x.snippet && x.snippet.liveChatId);
  return b ? { chatId: b.snippet.liveChatId, title: b.snippet.title } : null;
}

// Pure helper (tested): turns one API item into { id, author, text } or null when it is not a normal viewer message.
function toMessage(item, sinceMs, skipBacklog) {
  const sn = item.snippet || {};
  if (sn.type !== 'textMessageEvent') return null;
  const text = String((sn.textMessageDetails && sn.textMessageDetails.messageText) || '').replace(/\s+/g, ' ').trim();
  if (text.length < 2 || /https?:\/\/|www\./i.test(text)) return null; // empty or a link: ignored
  if (text.startsWith(REPLY_PREFIX)) return null; // Zahra's own reply
  if (skipBacklog && Date.parse(sn.publishedAt || '') < sinceMs) return null; // said before the helper started
  const author = String((item.authorDetails && item.authorDetails.displayName) || '').replace(/^@/, '').replace(/:/g, ' ').trim();
  return { id: item.id, author, text: text.slice(0, 300), postedAt: Date.parse(sn.publishedAt || '') || 0 };
}

/*
 * Starts the reader. onMessage({author,text}) is called once per new message. Returns { stop() }.
 * `yt` can be given for tests; otherwise the real login is used.
 */
function startChatReader(onMessage, log = console.log, yt0) {
  let stopped = false;
  let ytc = null; let chatIdNow = ''; let replyOff = false;
  const seen = new Set();
  const timing = new Map(); // author -> { postedAt, seenAt } of the newest message, for the [timing] lines
  const secs = ms => (ms / 1000).toFixed(1) + 's';
  // YouTube's daily quota resets at midnight Pacific (about 08:00 London). Instead of giving up for the day, wait and
  // look again every QUOTA_RETRY_MS, so a live left running overnight starts reading the chat by itself.
  const QUOTA_RETRY_MS = Number(process.env.ZAHRA_QUOTA_RETRY_SECONDS || 600) * 1000;
  let quotaLogged = false;
  const quotaWait = async () => {
    if (!quotaLogged) { log('(chat reader: YouTube quota used up for now. Waiting, and trying again every 10 minutes; it resets about 08:00 London. Type comments by hand meanwhile.)'); quotaLogged = true; }
    await sleep(QUOTA_RETRY_MS);
  };
  (async () => {
    let yt = yt0;
    try { if (!yt) yt = await connectYouTube(); } catch (e) { log(`(chat reader off: could not log in to YouTube: ${e.message})`); return; }
    ytc = yt;
    const startedAt = Date.now();
    let waitingLogged = false;
    while (!stopped) {
      let live;
      try { live = await findLiveChat(yt); } catch (e) {
        if (/quota/i.test(e.message)) { await quotaWait(); continue; }
        log(`(chat reader: could not look for the live: ${e.message}; trying again)`); await sleep(30000); continue;
      }
      if (!live) {
        if (!waitingLogged) { log('(chat reader: no live broadcast found yet; waiting for you to press Start Streaming in OBS)'); waitingLogged = true; }
        await sleep(30000); continue;
      }
      chatIdNow = live.chatId;
      if (quotaLogged) { log('(chat reader: quota is back, reading the chat again)'); quotaLogged = false; }
      log(`(chat reader on: "${live.title}". Viewer messages will appear here.)`);
      let pageToken; let first = true; let errors = 0; let lastMsgAt = 0;
      while (!stopped) {
        let r;
        try {
          r = await yt.liveChatMessages.list({ liveChatId: live.chatId, part: ['snippet', 'authorDetails'], pageToken, maxResults: 200 });
          errors = 0;
        } catch (e) {
          const msg = (e && e.message) || String(e);
          if (/quota/i.test(msg)) { await quotaWait(); break; } // back to looking for the live after the wait
          if (/liveChatEnded|live chat is no longer live|not found/i.test(msg)) { log('(chat reader: that live ended; looking for a new one)'); break; }
          if (++errors >= 5) { log(`(chat reader stopped after 5 errors: ${msg})`); return; }
          await sleep(20000); continue;
        }
        pageToken = r.data.nextPageToken;
        for (const item of r.data.items || []) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          const m = toMessage(item, startedAt - 5000, first);
          if (m) { lastMsgAt = Date.now(); timing.set(m.author, { postedAt: m.postedAt, seenAt: lastMsgAt }); if (m.postedAt) log(`[timing] ${m.author}: message reached this Mac ${secs(lastMsgAt - m.postedAt)} after the viewer posted it`); try { onMessage(m); } catch { /* never stop the reader */ } }
        }
        first = false;
        const mine = Date.now() - lastMsgAt < ACTIVE_MS ? FAST_MS : IDLE_MS;
        await sleep(Math.max(Number(r.data.pollingIntervalMillis) || 0, mine));
      }
      await sleep(10000);
    }
  })();
  // Writes Zahra's answer into the live chat (as the channel account, marked with REPLY_PREFIX). 50 quota units each.
  async function say(author, text) {
    if (replyOff || !ytc || !chatIdNow) return false;
    let t = String(text || '').replace(/\s+/g, ' ').trim();
    const head = REPLY_PREFIX + (author ? `@${author} ` : '');
    if (head.length + t.length > 200) t = t.slice(0, 200 - head.length - 1).replace(/\s\S*$/, '') + '…';
    const t0 = Date.now(); const tm = timing.get(author);
    try {
      const r = await ytc.liveChatMessages.insert({ part: ['snippet'], requestBody: { snippet: { liveChatId: chatIdNow, type: 'textMessageEvent', textMessageDetails: { messageText: head + t } } } });
      if (r && r.data && r.data.id) seen.add(r.data.id);
      const t1 = Date.now(); const pub = Date.parse((r && r.data && r.data.snippet && r.data.snippet.publishedAt) || '') || 0;
      log(`[timing] ${author}: answer thought for ${tm ? secs(t0 - tm.seenAt) : '?'}; writing it into the chat took ${secs(t1 - t0)}${pub && tm && tm.postedAt ? `; YouTube stamped the answer ${secs(pub - tm.postedAt)} after the viewer's message` : ''}${tm && tm.postedAt ? `; total until the answer was in the chat: ${secs(t1 - tm.postedAt)}` : ''}`);
      return true;
    } catch (e) {
      const msg = (e && e.message) || String(e);
      if (/quota|forbidden|insufficient|scope/i.test(msg)) { replyOff = true; log(`(could not write into the chat, so answers stay on screen only: ${msg})`); }
      else log(`(could not write that answer into the chat: ${msg})`);
      return false;
    }
  }
  return { stop() { stopped = true; }, say };
}

module.exports = { startChatReader, toMessage, REPLY_PREFIX };
