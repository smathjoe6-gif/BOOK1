// Finds the Facebook pages a token can post to, for any kind of token:
//  1) a user token: /me/accounts lists the pages with their own page tokens;
//  2) a System User token (Meta Business): /me/accounts is empty, the pages are
//     "assigned", so try /me/assigned_pages;
//  3) last resort: META_PAGE_IDS=id,id in .env, each page's own token fetched by id.
// `graph(token, path, {params})` is the caller's Graph API helper.
export async function listPages(graph, token) {
  const fields = 'id,name,access_token';
  for (const edge of ['me/accounts', 'me/assigned_pages']) {
    try {
      const r = await graph(token, edge, { params: { fields, limit: '50' } });
      const pages = (r.data || []).filter((p) => p.access_token);
      if (pages.length) return pages;
    } catch { /* edge not available for this token type */ }
  }
  const ids = String(process.env.META_PAGE_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const id of ids) {
    try {
      const p = await graph(token, id, { params: { fields } });
      if (p.access_token) out.push(p);
    } catch { /* skip a page this token cannot reach */ }
  }
  return out;
}
