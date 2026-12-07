// Direct posting of finished videos to Facebook Pages and Instagram through Meta's Graph API,
// without Buffer. First used for the person-story videos (`<Name>_story_<id>.mp4`).
//
// Needs FACEBOOK_PAGE_TOKEN in .env (a user token that manages the pages; permissions
// pages_manage_posts, pages_show_list, instagram_basic, instagram_content_publish).
// Settings (all in .env):
//   META_DIRECT_SERVICES=facebook,instagram   blank = off (everything keeps going through Buffer)
//   META_POST_PAGES="GK Legend Studio"        comma list of page-name parts; blank = post nowhere
//   META_DIRECT_STORIES_ONLY=true             default true: only `_story_` videos go direct
// A service that posts direct is removed from the Buffer list for that video; one that fails
// stays on Buffer as the fallback.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { stripLinksForFacebook } from './bufferPost.js';
import { listPages } from './metaPages.js';

const GRAPH = process.env.FACEBOOK_GRAPH_URL || 'https://graph.facebook.com/v21.0';
const STATE_PATH = path.join(process.cwd(), 'meta-posted.json');

export function metaDirectServices() {
  return String(config.metaDirectServices || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s === 'facebook' || s === 'instagram');
}

export function metaDirectApplies(name) {
  if (!config.facebookPageToken || !metaDirectServices().length) return false;
  if (config.metaDirectStoriesOnly && !/_story_/i.test(name || '')) return false;
  return true;
}

async function graphAt(base, token, p, { method = 'GET', params = {} } = {}) {
  const url = new URL(`${base}/${p}`);
  const body = new URLSearchParams({ access_token: token, ...params });
  let res;
  if (method === 'GET') {
    body.forEach((v, k) => url.searchParams.set(k, v));
    res = await fetch(url);
  } else {
    res = await fetch(url, { method, body });
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(`Meta ${res.status}: ${json.error?.message || 'unknown'}`);
  return json;
}

function graph(token, p, opts) { return graphAt(GRAPH, token, p, opts); }

// Instagram-login tokens (start with "IG") talk to graph.instagram.com, other tokens to graph.facebook.com.
const IG_GRAPH = process.env.INSTAGRAM_GRAPH_URL || 'https://graph.instagram.com/v21.0';
function igGraph(token, p, opts) { return graphAt(String(token).startsWith('IG') ? IG_GRAPH : GRAPH, token, p, opts); }

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch { return {}; }
}
function saveState(s) {
  const cutoff = Date.now() - 60 * 86400000;
  for (const [k, t] of Object.entries(s)) if (t < cutoff) delete s[k];
  fs.writeFileSync(STATE_PATH, JSON.stringify(s));
}

async function managedPages(token) {
  const wanted = String(config.metaPostPages || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!wanted.length) return [];
  const all = await listPages(graph, token);
  return all.filter((p) => wanted.some((w) => String(p.name).toLowerCase().includes(w)));
}

async function postFacebook(page, { videoUrl, title, caption }) {
  const made = await graph(page.access_token, `${page.id}/videos`, {
    method: 'POST',
    params: { file_url: videoUrl, description: stripLinksForFacebook(caption), title: (title || '').slice(0, 100) },
  });
  return made.id;
}

async function postInstagram(page, { videoUrl, caption }) {
  const info = await graph(page.access_token, page.id, { params: { fields: 'instagram_business_account' } });
  const igId = info.instagram_business_account?.id;
  if (!igId) throw new Error(`"${page.name}" has no Instagram account linked`);
  const container = await graph(page.access_token, `${igId}/media`, {
    method: 'POST',
    params: { media_type: 'REELS', video_url: videoUrl, caption: caption.slice(0, 2200) },
  });
  const waitMs = Number(process.env.META_IG_POLL_MS || 10000);
  for (let i = 0; i < 30; i++) {
    const st = await graph(page.access_token, container.id, { params: { fields: 'status_code' } });
    if (st.status_code === 'FINISHED') {
      const pub = await graph(page.access_token, `${igId}/media_publish`, { method: 'POST', params: { creation_id: container.id } });
      return pub.id;
    }
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new Error(`Instagram could not process the video (${st.status_code})`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
  throw new Error('Instagram took too long to process the video');
}

// Instagram posting with its own token (INSTAGRAM_TOKEN, optional META_IG_USER_ID), no Facebook page needed.
async function postInstagramWithToken({ videoUrl, caption }) {
  const token = config.instagramToken;
  const igId = config.instagramUserId || (await igGraph(token, 'me', { params: { fields: 'id' } })).id;
  if (!igId) throw new Error('could not find the Instagram user id -- set META_IG_USER_ID in .env');
  const container = await igGraph(token, `${igId}/media`, {
    method: 'POST',
    params: { media_type: 'REELS', video_url: videoUrl, caption: caption.slice(0, 2200) },
  });
  const waitMs = Number(process.env.META_IG_POLL_MS || 10000);
  for (let i = 0; i < 30; i++) {
    const st = await igGraph(token, container.id, { params: { fields: 'status_code' } });
    if (st.status_code === 'FINISHED') {
      const pub = await igGraph(token, `${igId}/media_publish`, { method: 'POST', params: { creation_id: container.id } });
      return pub.id;
    }
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new Error(`Instagram could not process the video (${st.status_code})`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
  throw new Error('Instagram took too long to process the video');
}

// Returns the list of services that posted successfully on every wanted page, e.g. ['facebook'].
// Never throws: problems are logged and the service simply stays on the Buffer list.
let lastDirectPostAt = 0;
async function waitForGap() {
  const gapMs = Math.max(0, Number(config.metaGapSeconds) || 0) * 1000;
  const wait = lastDirectPostAt + gapMs - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

export async function postVideoDirect({ name, videoUrl, title, caption }) {
  const token = config.facebookPageToken;
  const done = [];
  let pages;
  try {
    pages = await managedPages(token);
  } catch (e) {
    console.error('Direct Meta posting: could not read the pages:', e.message);
    return done;
  }
  if (!pages.length) {
    console.log('Direct Meta posting: no page matches META_POST_PAGES -- nothing posted direct.');
    return done;
  }
  const state = loadState();
  for (const service of metaDirectServices()) {
    let ok = true;
    const targets = service === 'instagram' && config.instagramToken
      ? [{ id: 'ig-token', name: 'Instagram account', viaToken: true }]
      : pages;
    for (const page of targets) {
      const key = `${name}|${service}|${page.id}`;
      if (state[key]) continue; // already posted (restart safety)
      try {
        await waitForGap();
        const id = page.viaToken
          ? await postInstagramWithToken({ videoUrl, caption })
          : service === 'facebook'
            ? await postFacebook(page, { videoUrl, title, caption })
            : await postInstagram(page, { videoUrl, caption });
        lastDirectPostAt = Date.now();
        state[key] = Date.now();
        saveState(state);
        console.log(`Direct ${service} "${page.name}": posted "${name}" (${id}).`);
      } catch (e) {
        ok = false;
        console.error(`Direct ${service} "${page.name}": failed for "${name}" (stays on Buffer if it is set up there): ${e.message}`);
      }
    }
    if (ok) done.push(service);
  }
  return done;
}
