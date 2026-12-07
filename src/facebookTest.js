// Facebook token test (Graph API). Run on the Mac:
//   npm run facebook-test                                   check the token, list every page it can manage, read newest comments (changes nothing)
//   npm run facebook-test -- --page "Music Production" --post   one small test post on that page, then delete it
//   npm run facebook-test -- --page "Music Production" --reply "text"   reply to the newest comment on that page
// FACEBOOK_PAGE_TOKEN in .env can be a never-expiring USER token (then every page you manage is found through
// /me/accounts and each page's own token is used) or a single PAGE token. Nothing secret is printed.
import { listPages } from './metaPages.js';
import 'dotenv/config';

const GRAPH = process.env.FACEBOOK_GRAPH_URL || 'https://graph.facebook.com/v21.0';
const TOKEN = process.env.FACEBOOK_PAGE_TOKEN || '';
const args = process.argv.slice(2);
const doPost = args.includes('--post');
const argAfter = (flag) => { const i = args.indexOf(flag); return i >= 0 ? (args[i + 1] || '').trim() : ''; };
const replyText = argAfter('--reply');
const pageWanted = argAfter('--page').toLowerCase();

async function graph(token, path, { method = 'GET', params = {} } = {}) {
  const url = new URL(`${GRAPH}/${path}`);
  const body = new URLSearchParams({ access_token: token, ...params });
  let res;
  if (method === 'GET') {
    body.forEach((v, k) => url.searchParams.set(k, v));
    res = await fetch(url);
  } else {
    res = await fetch(url, { method, body });
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    const e = json.error || {};
    throw new Error(`Facebook said no (${res.status}): ${e.message || 'unknown'} [code ${e.code || '?'}]`);
  }
  return json;
}

// Pages this token can act as: [{ id, name, token }]
async function findPages() {
  const me = await graph(TOKEN, 'me', { params: { fields: 'id,name' } });
  let pages = [];
  try {
    pages = (await listPages(graph, TOKEN)).map((p) => ({ id: p.id, name: p.name, token: p.access_token }));
  } catch { /* a page token has no accounts list: it IS the page */ }
  if (pages.length) {
    console.log(`Token works for "${me.name}" and manages ${pages.length} page(s): ${pages.map((p) => p.name).join(', ')}`);
    return pages;
  }
  console.log(`Token works. It is a single Page token for "${me.name}" (id ${me.id}).`);
  return [{ id: me.id, name: me.name, token: TOKEN }];
}

async function newestOtherComment(page) {
  const posts = await graph(page.token, `${page.id}/posts`, { params: { fields: 'id,message,created_time', limit: '5' } });
  let newest = null;
  for (const p of posts.data || []) {
    const c = await graph(page.token, `${p.id}/comments`, { params: { fields: 'id,message,from,created_time', order: 'reverse_chronological', limit: '5' } });
    for (const cm of c.data || []) {
      if (cm.from && String(cm.from.id) === String(page.id)) continue; // our own reply
      if (!newest || cm.created_time > newest.created_time) newest = cm;
    }
  }
  return { postCount: (posts.data || []).length, newest };
}

async function main() {
  if (!TOKEN) {
    console.error('FACEBOOK_PAGE_TOKEN is empty in .env. Save it first, then run again.');
    process.exit(1);
  }
  console.log(`Token length: ${TOKEN.length} characters`);
  const pages = await findPages();
  const chosen = pageWanted ? pages.filter((p) => p.name.toLowerCase().includes(pageWanted)) : [];
  if ((doPost || replyText) && chosen.length !== 1) {
    console.error(`--post / --reply need ONE page: add --page "part of the page name". Found ${chosen.length} match(es) for "${pageWanted}".`);
    process.exit(1);
  }

  for (const page of pages) {
    try {
      const { postCount, newest } = await newestOtherComment(page);
      console.log(`READ OK  "${page.name}": ${postCount} recent post(s); newest comment from someone else: ${newest ? `"${(newest.message || '').slice(0, 60)}"` : 'none'}`);
    } catch (e) {
      console.log(`READ FAIL "${page.name}": ${e.message}`);
    }
    try {
      const info = await graph(page.token, page.id, { params: { fields: 'instagram_business_account{id,username}' } });
      const ig = info.instagram_business_account;
      if (!ig) { console.log(`INSTAGRAM "${page.name}": no Instagram account linked.`); continue; }
      console.log(`INSTAGRAM "${page.name}": linked to @${ig.username} (posting possible).`);
      try {
        const media = await graph(page.token, `${ig.id}/media`, { params: { fields: 'id,comments_count', limit: '3' } });
        const m = (media.data || [])[0];
        if (m) { await graph(page.token, `${m.id}/comments`, { params: { fields: 'id', limit: '1' } }); }
        console.log(`INSTAGRAM comments: can read (reply permission looks OK) -- ${(media.data || []).length} recent post(s).`);
      } catch (e) {
        console.log(`INSTAGRAM comments: cannot read yet (${e.message}). Needs instagram_manage_comments.`);
      }
    } catch (e) {
      console.log(`INSTAGRAM "${page.name}": check failed (${e.message}).`);
    }
  }

  const page = chosen[0];
  if (page && doPost) {
    const msg = `Test post from GK Legend Studio pipe, ${new Date().toISOString()} (will be deleted)`;
    const made = await graph(page.token, `${page.id}/feed`, { method: 'POST', params: { message: msg } });
    console.log(`POST test on "${page.name}": created ${made.id}`);
    await graph(page.token, made.id, { method: 'DELETE' });
    console.log('POST test: deleted it again. Posting works.');
  }
  if (page && replyText) {
    const { newest } = await newestOtherComment(page);
    if (!newest) { console.log(`REPLY test on "${page.name}": no comment from someone else to reply to.`); return; }
    const r = await graph(page.token, `${newest.id}/comments`, { method: 'POST', params: { message: replyText } });
    console.log(`REPLY test on "${page.name}": replied (id ${r.id}). Delete it by hand on Facebook if it was only a test.`);
  }
  console.log('Done.');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
