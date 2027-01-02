/**
 * 留言板後端(Cloudflare Workers + D1)。做法與設定見 doc/TECH.md「留言板」。
 *
 * 公開:GET /api/comments?post=…  讀已公開的留言
 *       POST /api/comments       送出留言,一律先待審
 * 審核:GET /admin               審核頁;/admin/api/* 要帶 ADMIN_TOKEN
 * 排程:每 5 分鐘把新留言合併成一則 Discord 通知,順便清掉過期的 IP 雜湊
 *
 * Secrets(只存在 Cloudflare,不進 repo):
 *   ADMIN_TOKEN 審核頁密碼,至少 16 個字。沒設就誰都進不去
 *   TURNSTILE_SECRET、HASH_KEY、DISCORD_WEBHOOK(沒設就不通知)
 */

const DAY = 86400e3;
const POST_RE = /^\/posts\/[a-z0-9-]{1,80}\/$/;
const STATUSES = ['pending', 'approved', 'hidden'];
const enc = new TextEncoder();

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });
const fail = (status, error, headers) => json({ error }, status, headers);

/** 去掉控制字元、零寬字元、會把文字方向倒過來的字元 */
function clean(value, max, multiline) {
  if (typeof value !== 'string') return '';
  let s = value.replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '');
  s = multiline ? s.replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ');
  s = s.trim();
  return [...s].length > max ? null : s;
}

async function readJson(request) {
  const text = await request.text();
  if (text.length > 8000) return null;
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : null;
  } catch { return null; }
}

async function hmac(key, text) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(text));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** ALLOWED_ORIGINS 用逗號分隔,* 代表一段英數和連字號 */
function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  const ok = env.ALLOWED_ORIGINS.split(',').some(p =>
    new RegExp('^' + p.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]+') + '$').test(origin));
  return ok ? origin : null;
}

async function verifyHuman(token, ip, env) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip }),
  });
  return (await res.json()).success === true;
}

async function listPublic(url, env, cors) {
  const post = url.searchParams.get('post') || '';
  if (!POST_RE.test(post)) return fail(400, 'bad_post', cors);
  const { results } = await env.DB.prepare(
    `SELECT id, parent, name, body, author, created_at AS at FROM comments
     WHERE post = ? AND status = 'approved' ORDER BY created_at LIMIT 300`).bind(post).all();
  return json({ comments: results }, 200, { ...cors, 'Cache-Control': 'public, max-age=30' });
}

async function create(request, env, cors) {
  const data = await readJson(request);
  if (!data || !POST_RE.test(data.post)) return fail(400, 'bad_request', cors);
  const name = clean(data.name, 20, false);
  const body = clean(data.body, 800, true);
  if (!name) return fail(400, 'bad_name', cors);
  if (!body) return fail(400, 'bad_body', cors);

  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (!await verifyHuman(data.token, ip, env)) return fail(403, 'not_human', cors);

  const now = Date.now();
  const hash = await hmac(env.HASH_KEY, ip);
  // 同一來源 10 分鐘 3 則、一天 10 則;待審超過 300 則就先不收,避免被灌爆
  const count = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM comments WHERE ip_hash = ?1 AND created_at > ?2) AS recent,
            (SELECT COUNT(*) FROM comments WHERE ip_hash = ?1 AND created_at > ?3) AS day,
            (SELECT COUNT(*) FROM comments WHERE status = 'pending') AS waiting`)
    .bind(hash, now - 600e3, now - DAY).first();
  if (count.recent >= 3 || count.day >= 10) return fail(429, 'too_many', cors);
  if (count.waiting >= 300) return fail(503, 'busy', cors);

  await env.DB.prepare('INSERT INTO comments (post, name, body, ip_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(data.post, name, body, hash, now).run();
  return json({ ok: true }, 201, cors);
}

async function isAdmin(request, env) {
  const real = env.ADMIN_TOKEN || '';
  if (real.length < 16) return false;
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
  // 兩邊各取雜湊再比,比對時間不會洩漏密碼;標頭只能放英數,所以前端先做 URL 編碼
  const [a, b] = await Promise.all([hmac('cmp', encodeURIComponent(real)), hmac('cmp', given)]);
  return crypto.subtle.timingSafeEqual(enc.encode(a), enc.encode(b));
}

async function admin(request, url, env) {
  if (!await isAdmin(request, env)) return fail(401, (env.ADMIN_TOKEN || '').length < 16 ? 'no_password' : 'unauthorized');

  if (request.method === 'GET' && url.pathname === '/admin/api/list') {
    const status = url.searchParams.get('status');
    if (!STATUSES.includes(status)) return fail(400, 'bad_status');
    const { results } = await env.DB.prepare(
      `SELECT id, post, parent, name, body, author, status, created_at AS at FROM comments
       WHERE status = ? ORDER BY created_at DESC LIMIT 300`).bind(status).all();
    return json({ comments: results });
  }
  if (request.method !== 'POST') return fail(405, 'bad_method');
  const data = await readJson(request);
  const id = data && data.id;
  if (!Number.isInteger(id)) return fail(400, 'bad_request');

  if (url.pathname === '/admin/api/status') {
    if (!STATUSES.includes(data.status)) return fail(400, 'bad_status');
    await env.DB.prepare('UPDATE comments SET status = ? WHERE id = ?').bind(data.status, id).run();
    return json({ ok: true });
  }
  if (url.pathname === '/admin/api/delete') {
    await env.DB.prepare('DELETE FROM comments WHERE id = ?1 OR parent = ?1').bind(id).run();
    return json({ ok: true });
  }
  if (url.pathname === '/admin/api/reply') {
    const body = clean(data.body, 800, true);
    if (!body) return fail(400, 'bad_body');
    const target = await env.DB.prepare('SELECT post, parent FROM comments WHERE id = ?').bind(id).first();
    if (!target || target.parent) return fail(404, 'not_found');
    // 回覆等於同意公開原留言,一起處理
    await env.DB.batch([
      env.DB.prepare("UPDATE comments SET status = 'approved' WHERE id = ?").bind(id),
      env.DB.prepare(`INSERT INTO comments (post, parent, name, body, author, status, notified, created_at)
                      VALUES (?, ?, 'NA23.Chiao', ?, 1, 'approved', 1, ?)`).bind(target.post, id, body, Date.now()),
    ]);
    return json({ ok: true });
  }
  return fail(404, 'not_found');
}

/** 訪客寫的字放進程式碼區塊,Discord 就不會把它變成連結或標記 */
const plain = (s, max) => [...s.replace(/`/g, "'")].slice(0, max).join('');

async function notify(env) {
  if (!env.DISCORD_WEBHOOK) return;
  const { results } = await env.DB.prepare(
    "SELECT id, post, name, body FROM comments WHERE notified = 0 AND status = 'pending' ORDER BY id LIMIT 300").all();
  if (!results.length) return;
  const shown = results.slice(0, 5).map(c =>
    `\`${c.post}\`\n\`\`\`\n${plain(c.name, 20)}:${plain(c.body, 200)}\n\`\`\``);
  const more = results.length > 5 ? `\n還有 ${results.length - 5} 則` : '';
  const res = await fetch(env.DISCORD_WEBHOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content: `**${env.LABEL || ''}有 ${results.length} 則新留言等你審核**\n${shown.join('\n')}${more}\n審核:<${env.PUBLIC_URL}/admin>`,
      allowed_mentions: { parse: [] },
    }),
  });
  // 沒送成功就不標記,下一輪再試
  if (res.ok) await env.DB.prepare('UPDATE comments SET notified = 1 WHERE notified = 0 AND id <= ?').bind(results.at(-1).id).run();
  else console.error('discord', res.status);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let cors = {};
    try {
      if (url.pathname === '/api/comments') {
        const origin = allowedOrigin(request, env);
        cors = { Vary: 'Origin' };
        if (origin) cors['Access-Control-Allow-Origin'] = origin;
        if (request.method === 'OPTIONS') {
          return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
        }
        if (request.method === 'GET') return await listPublic(url, env, cors);
        if (request.method === 'POST') return origin ? await create(request, env, cors) : fail(403, 'bad_origin', cors);
        return fail(405, 'bad_method', cors);
      }
      if (url.pathname === '/admin') return adminPage(env);
      if (url.pathname.startsWith('/admin/api/')) return await admin(request, url, env);
      return fail(404, 'not_found');
    } catch (e) {
      console.error(e);
      return fail(500, 'server_error', cors);
    }
  },

  async scheduled(event, env) {
    await env.DB.prepare('UPDATE comments SET ip_hash = NULL WHERE ip_hash IS NOT NULL AND created_at < ?').bind(Date.now() - DAY).run();
    await notify(env);
  },
};

/* ---------- 審核頁 ----------
   留言內容一律用 textContent 放進畫面,加上 CSP 只准跑這一段程式,留言裡夾帶的程式碼不會執行 */
function adminPage(env) {
  const nonce = crypto.randomUUID();
  return new Response(ADMIN_HTML.replaceAll('{{nonce}}', nonce).replaceAll('{{label}}', env.LABEL || '').replaceAll('{{site}}', env.SITE_URL), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}

const ADMIN_HTML = `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{label}}留言審核</title>
<style nonce="{{nonce}}">
:root{--bg:#f4f1de;--card:#fffdf5;--fg:#3d4059;--mute:#666982;--line:#4a4e69;--acc:#c93a3a;--on:#fffdf5;color-scheme:light dark}
@media(prefers-color-scheme:dark){:root{--bg:#0d0b08;--card:#191816;--fg:#c9c5bc;--mute:#9d968a;--line:#3a2c14;--acc:#3fe0b5;--on:#0d0b08}}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0 auto;padding:24px 16px 64px;max-width:720px;background:var(--bg);color:var(--fg);font:16px/1.7 "PingFang TC","Microsoft JhengHei",sans-serif}
h1{font-size:1.4rem;margin:0 0 16px}
button,input,textarea{font:inherit;color:inherit;border:2px solid var(--line);background:var(--card);border-radius:0;padding:8px 14px;min-height:44px}
button{cursor:pointer}button:disabled{opacity:.5}
button.go,button[aria-pressed=true]{background:var(--acc);color:var(--on)}
:focus-visible{outline:3px solid var(--acc);outline-offset:2px}
input,textarea{width:100%;display:block}
.row{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
article{background:var(--card);border:2px solid var(--line);padding:16px;margin-top:16px}
.meta{color:var(--mute);font-size:.875rem;overflow-wrap:anywhere}.meta a{color:inherit}
.body{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0 0}
#msg{min-height:1.7em;margin:12px 0 0;color:var(--acc)}
</style></head><body>
<h1>{{label}}留言審核</h1>
<form id="login"><label for="pw">審核密碼</label><input id="pw" type="password" autocomplete="current-password" required>
<div class="row"><button class="go">進入</button></div></form>
<div id="app" hidden><div class="row" id="tabs">
<button data-s="pending">待審</button><button data-s="approved">已公開</button><button data-s="hidden">不公開</button><button id="out">登出</button></div></div>
<p id="msg" role="status"></p><main id="list"></main>
<script nonce="{{nonce}}">
(function(){
var $=function(i){return document.getElementById(i)},token='',tab='pending';
try{token=sessionStorage.getItem('na-admin')||''}catch(e){}
var ERR={unauthorized:'密碼不對',no_password:'還沒設定審核密碼(ADMIN_TOKEN,至少 16 個字)',bad_body:'內容是空的或超過 800 字'};
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
function api(path,data){
  return fetch('/admin/api/'+path,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+encodeURIComponent(token),'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined})
  .then(function(r){return r.json().then(function(j){if(!r.ok){if(r.status===401)logout();throw new Error(ERR[j.error]||'操作失敗,請再試一次')}return j})})}
function say(t){$('msg').textContent=t||''}
function logout(){token='';try{sessionStorage.removeItem('na-admin')}catch(e){}$('app').hidden=true;$('login').hidden=false;$('list').textContent=''}
function act(path,data,done){return api(path,data).then(function(){return load()}).then(function(){say(done)}).catch(function(e){say(e.message)})}
function btn(text,fn,go){var b=el('button',go?'go':'',text);b.type='button';b.onclick=function(){fn(b)};return b}
function card(c){
  var a=el('article'),m=el('div','meta'),link=el('a','',c.post);link.href='{{site}}'+c.post;link.target='_blank';link.rel='noopener noreferrer';
  m.append(el('strong','',c.name+(c.author?'(作者回覆)':'')),' · '+new Date(c.at).toLocaleString('zh-TW',{hour12:false})+' · ',link);
  a.append(m,el('p','body',c.body));
  var row=el('div','row');
  if(c.status!=='approved')row.append(btn('公開',function(){act('status',{id:c.id,status:'approved'},'已公開')},true));
  if(c.status!=='hidden')row.append(btn('不公開',function(){act('status',{id:c.id,status:'hidden'},'已改成不公開')}));
  if(!c.author)row.append(btn(c.status==='approved'?'回覆':'公開並回覆',function(b){
    b.disabled=true;var t=el('textarea');t.rows=3;t.maxLength=800;t.setAttribute('aria-label','回覆內容');
    var r=el('div','row');r.append(btn('送出回覆',function(){act('reply',{id:c.id,body:t.value},'已回覆')},true),btn('取消',function(){t.remove();r.remove();b.disabled=false}));
    a.append(t,r);t.focus()}));
  row.append(btn('刪除',function(b){if(b.dataset.sure)act('delete',{id:c.id},'已刪除');else{b.dataset.sure=1;b.textContent='確定刪除?無法復原'}}));
  a.append(row);return a}
function load(){return api('list?status='+tab).then(function(j){
  $('login').hidden=true;$('app').hidden=false;say(j.comments.length?'':'這裡沒有留言');
  document.querySelectorAll('[data-s]').forEach(function(b){b.setAttribute('aria-pressed',b.dataset.s===tab)});
  $('list').replaceChildren.apply($('list'),j.comments.map(card))})}
function enter(){load().then(function(){try{sessionStorage.setItem('na-admin',token)}catch(e){}}).catch(function(e){say(e.message)})}
$('login').onsubmit=function(e){e.preventDefault();token=$('pw').value;$('pw').value='';enter()};
$('tabs').onclick=function(e){if(e.target.id==='out'){logout();say('')}else if(e.target.dataset.s){tab=e.target.dataset.s;load().catch(function(x){say(x.message)})}};
if(token)enter();
})();
</script></body></html>`;
