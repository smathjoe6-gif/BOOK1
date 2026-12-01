// Automatic replies to new comments on the Facebook pages the FACEBOOK_PAGE_TOKEN can manage
// (Buffer has no comment endpoints). Runs every cycle; replies once per comment.
// FACEBOOK_REPLIES=false turns it off. Max FACEBOOK_REPLY_MAX (default 8) per cycle, newest comments only.
import fs from 'fs';
import { writeReplyWithAI } from './omniroute.js';

const GRAPH = process.env.FACEBOOK_GRAPH_URL || 'https://graph.facebook.com/v21.0';
const STATE_FILE = 'facebook-replied.json';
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
  if (!res.ok || json.error) throw new Error(`Facebook ${res.status}: ${json.error?.message || 'unknown'}`);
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

export async function replyToFacebookComments() {
  const token = process.env.FACEBOOK_PAGE_TOKEN;
  if (!token || process.env.FACEBOOK_REPLIES === 'false') return;
  const max = Number(process.env.FACEBOOK_REPLY_MAX || 8);
  const state = loadState();
  let done = 0;

  const me = await graph(token, 'me', { params: { fields: 'id' } });
  let pages = [];
  try {
    const acc = await graph(token, 'me/accounts', { params: { fields: 'id,name,access_token', limit: '50' } });
    pages = (acc.data || []).filter((p) => p.access_token);
  } catch { /* single page token */ }
  if (!pages.length) pages = [{ id: me.id, name: 'page', access_token: token }];

  for (const page of pages) {
    if (done >= max) break;
    let posts;
    try {
      posts = await graph(page.access_token, `${page.id}/posts`, { params: { fields: 'id', limit: '10' } });
    } catch (e) { console.error(`Facebook comments: could not read "${page.name}": ${e.message}`); continue; }
    for (const p of posts.data || []) {
      if (done >= max) break;
      let cs;
      try {
        cs = await graph(page.access_token, `${p.id}/comments`, {
          params: { fields: 'id,message,from,created_time,comment_count', order: 'reverse_chronological', limit: '15' },
        });
      } catch (e) { console.error(`Facebook comments: could not read comments of a "${page.name}" post: ${e.message}`); continue; }
      for (const c of cs.data || []) {
        if (done >= max) break;
        if (state.replied[c.id]) continue;
        if (c.comment_count > 0) continue; // already answered (by us or by hand)
        if (c.from && String(c.from.id) === String(page.id)) continue;
        if (Date.now() - new Date(c.created_time).getTime() > MAX_AGE_DAYS * 86400000) continue;
        const text = (c.message || '').trim();
        if (!text || /https?:\/\//i.test(text)) continue; // photo/sticker-only or link spam: leave for a person
        let reply;
        try { reply = await writeReplyWithAI(text, { facebook: true }); }
        catch { reply = BANK[Math.floor(Math.random() * BANK.length)]; }
        try {
          await graph(page.access_token, `${c.id}/comments`, { method: 'POST', params: { message: reply } });
          state.replied[c.id] = Date.now();
          done++;
          console.log(`Facebook "${page.name}": replied to ${c.from?.name || 'someone'}: "${reply}"`);
        } catch (e) {
          console.error(`Facebook "${page.name}": could not reply: ${e.message}`);
          state.replied[c.id] = Date.now(); // do not retry a refused comment every cycle
        }
      }
    }
  }
  saveState(state);
  if (!done) console.log('Facebook comments: nothing new to answer.');
}
