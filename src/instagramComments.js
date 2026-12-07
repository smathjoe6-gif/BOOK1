// Automatic replies to new comments on the Instagram accounts linked to the pages that
// FACEBOOK_PAGE_TOKEN manages. Runs every cycle; replies once per comment.
// Needs the instagram_manage_comments permission on the token. INSTAGRAM_REPLIES=false turns it off.
// Max INSTAGRAM_REPLY_MAX (default 8) per cycle, newest comments only, nothing older than 7 days.
import fs from 'fs';
import { listPages } from './metaPages.js';
import { writeReplyWithAI } from './omniroute.js';

const GRAPH = process.env.FACEBOOK_GRAPH_URL || 'https://graph.facebook.com/v21.0';
const STATE_FILE = 'instagram-replied.json';
const MAX_AGE_DAYS = 7;
const BANK = [
  'Thank you for the love 🙏 Welcome to the GK Legend family ✨',
  'So glad this landed with you ❤️ More from GK Legend Studio soon!',
  'Appreciate you stopping by 🙌 What would you like to see next?',
];

async function graph(token, path, { method = 'GET', params = {} } = {}) {
  const url = new URL(`${GRAPH}/${path}`);
  const body = new URLSearchParams({ access_token: token, ...params });
  let res;
  if (method === 'GET') { body.forEach((v, k) => url.searchParams.set(k, v)); res = await fetch(url); }
  else res = await fetch(url, { method, body });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(`Instagram ${res.status}: ${json.error?.message || 'unknown'}`);
  return json;
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return { replied: {} }; }
}
function saveState(s) {
  const cutoff = Date.now() - 30 * 86400000;
  for (const [id, t] of Object.entries(s.replied)) if (t < cutoff) delete s.replied[id];
  fs.writeFileSync(STATE_FILE, JSON.stringify(s));
}

export async function replyToInstagramComments() {
  const token = process.env.FACEBOOK_PAGE_TOKEN;
  if (!token || process.env.INSTAGRAM_REPLIES === 'false') return;
  const max = Number(process.env.INSTAGRAM_REPLY_MAX || 8);
  const state = loadState();
  let done = 0;

  let pages = [];
  try { pages = await listPages(graph, token); } catch { /* single page token */ }
  if (!pages.length) return;

  for (const page of pages) {
    if (done >= max) break;
    let acct;
    try {
      const info = await graph(page.access_token, page.id, { params: { fields: 'instagram_business_account{id,username}' } });
      acct = info.instagram_business_account;
    } catch (e) { console.error(`Instagram comments: could not look up "${page.name}": ${e.message}`); continue; }
    if (!acct?.id) continue; // page has no Instagram account
    let media;
    try {
      media = await graph(page.access_token, `${acct.id}/media`, { params: { fields: 'id,timestamp', limit: '10' } });
    } catch (e) { console.error(`Instagram comments: could not read posts of @${acct.username}: ${e.message}`); continue; }
    for (const m of media.data || []) {
      if (done >= max) break;
      let cs;
      try {
        cs = await graph(page.access_token, `${m.id}/comments`, {
          params: { fields: 'id,text,username,timestamp,replies{id,username}', limit: '15' },
        });
      } catch (e) { console.error(`Instagram comments: could not read comments of a @${acct.username} post: ${e.message}`); continue; }
      for (const c of cs.data || []) {
        if (done >= max) break;
        if (state.replied[c.id]) continue;
        if ((c.replies?.data || []).length) continue; // already answered (by us or by hand)
        if (c.username && c.username.toLowerCase() === String(acct.username || '').toLowerCase()) continue; // our own comment (first comment)
        if (Date.now() - new Date(c.timestamp).getTime() > MAX_AGE_DAYS * 86400000) continue;
        const text = (c.text || '').trim();
        if (!text || /https?:\/\//i.test(text)) continue; // link spam: leave for a person
        let reply;
        try { reply = await writeReplyWithAI(text, { facebook: true }); }
        catch { reply = BANK[Math.floor(Math.random() * BANK.length)]; }
        try {
          await graph(page.access_token, `${c.id}/replies`, { method: 'POST', params: { message: reply } });
          state.replied[c.id] = Date.now();
          done++;
          console.log(`Instagram @${acct.username}: replied to @${c.username || 'someone'}: "${reply}"`);
        } catch (e) {
          console.error(`Instagram @${acct.username}: could not reply: ${e.message}`);
          state.replied[c.id] = Date.now(); // do not retry a refused comment every cycle
        }
      }
    }
  }
  saveState(state);
  if (!done) console.log('Instagram comments: nothing new to answer.');
}
