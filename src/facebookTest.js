// Facebook Page token test (Graph API). Run on the Mac:
//   npm run facebook-test                       check the token + page, list newest comments (changes nothing)
//   npm run facebook-test -- --post             make ONE small test post on the page, then delete it
//   npm run facebook-test -- --reply "text"     reply to the newest comment on the page's recent posts
// Token comes from FACEBOOK_PAGE_TOKEN in .env (a never-expiring PAGE token). Nothing is printed that is secret.
import 'dotenv/config';

const GRAPH = process.env.FACEBOOK_GRAPH_URL || 'https://graph.facebook.com/v21.0';
const TOKEN = process.env.FACEBOOK_PAGE_TOKEN || '';
const args = process.argv.slice(2);
const doPost = args.includes('--post');
const replyIdx = args.indexOf('--reply');
const replyText = replyIdx >= 0 ? (args[replyIdx + 1] || '').trim() : '';

async function graph(path, { method = 'GET', params = {} } = {}) {
  const url = new URL(`${GRAPH}/${path}`);
  const body = new URLSearchParams({ access_token: TOKEN, ...params });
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

async function main() {
  if (!TOKEN) {
    console.error('FACEBOOK_PAGE_TOKEN is empty in .env. Save it first, then run again.');
    process.exit(1);
  }
  console.log(`Token length: ${TOKEN.length} characters`);

  // 1) Who is this token? (a Page token returns the Page itself)
  const page = await graph('me', { params: { fields: 'id,name' } });
  console.log(`OK 1/3 token works. Page: "${page.name}" (id ${page.id})`);
  if (!/music|studio|gk|legend/i.test(page.name)) {
    console.log('   Note: this does not look like the "Music Production Studio" page. Check you copied the PAGE token, not a user token.');
  }

  // 2) Can we read recent posts + comments?
  const posts = await graph(`${page.id}/posts`, { params: { fields: 'id,message,created_time', limit: '5' } });
  console.log(`OK 2/3 can read posts: ${posts.data?.length || 0} recent post(s)`);
  let newest = null;
  for (const p of posts.data || []) {
    const c = await graph(`${p.id}/comments`, { params: { fields: 'id,message,from,created_time', order: 'reverse_chronological', limit: '5' } });
    for (const cm of c.data || []) {
      if (cm.from && String(cm.from.id) === String(page.id)) continue; // our own reply
      if (!newest || cm.created_time > newest.created_time) newest = { ...cm, postId: p.id };
    }
  }
  if (newest) {
    console.log(`OK 3/3 can read comments. Newest comment (not ours): "${(newest.message || '').slice(0, 80)}" (id ${newest.id})`);
  } else {
    console.log('OK 3/3 comments readable, but no comments from other people found on the 5 newest posts.');
  }

  if (doPost) {
    const msg = `Test post from GK Legend Studio pipe, ${new Date().toISOString()} (will be deleted)`;
    const made = await graph(`${page.id}/feed`, { method: 'POST', params: { message: msg } });
    console.log(`POST test: created post ${made.id}`);
    await graph(made.id, { method: 'DELETE' });
    console.log('POST test: deleted it again. Posting works.');
  }

  if (replyText) {
    if (!newest) { console.log('REPLY test: no comment to reply to.'); return; }
    const r = await graph(`${newest.id}/comments`, { method: 'POST', params: { message: replyText } });
    console.log(`REPLY test: replied (reply id ${r.id}). Delete it by hand on Facebook if it was only a test.`);
  }
  console.log('Done.');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
