/* ============================================================
   文章最下方的留言區。外框由 scripts/comments.js 產生,後端在根目錄的 comments/。
   - 讀不到後端就維持隱藏,不影響文章
   - 留言一律用 textContent 放進畫面,裡面的程式碼不會執行
   - 防機器人的 Turnstile 是外部程式,訪客點進表單才載入
   ============================================================ */
(function () {
  'use strict';
  var box = document.getElementById('na-comments');
  if (!box || !window.fetch) return;

  var api = box.dataset.api + '/api/comments';
  var post = box.dataset.post;
  var list = box.querySelector('.na-cm-list');
  var form = box.querySelector('.na-cm-form');
  var send = box.querySelector('.na-cm-send');
  var msg = box.querySelector('.na-cm-msg');
  var check = box.querySelector('.na-cm-check');
  var widget = null;
  var token = '';
  var loading = false;

  var ERRORS = {
    bad_name: '暱稱要 1 到 20 個字。',
    bad_body: '留言要 1 到 800 個字。',
    not_human: '真人驗證沒有通過，請再驗證一次。',
    too_many: '留言太頻繁了，晚一點再來。',
    busy: '待看的留言太多了，過幾天再來。'
  };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function item(c) {
    var li = el('li', 'na-cm-item' + (c.author ? ' is-author' : ''));
    var head = el('div', 'na-cm-head');
    head.appendChild(el('strong', '', c.name));
    if (c.author) head.appendChild(el('span', 'na-cm-badge', '作者'));
    var d = new Date(c.at);
    var time = el('time', '', d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate());
    time.dateTime = d.toISOString();
    head.appendChild(time);
    li.appendChild(head);
    li.appendChild(el('p', 'na-cm-text', c.body));
    return li;
  }

  function render(comments) {
    var byId = {};
    comments.forEach(function (c) {
      if (!c.parent) list.appendChild(byId[c.id] = item(c));
    });
    comments.forEach(function (c) {
      var parent = c.parent && byId[c.parent];
      if (!parent) return;
      var sub = parent.querySelector('ol') || parent.appendChild(el('ol', 'na-cm-replies'));
      sub.appendChild(item(c));
    });
    if (!comments.length) list.replaceWith(el('p', 'na-cm-empty', '玩過或看完有什麼想法，都可以留在這裡。'));
  }

  /* Turnstile 的深淺色跟網站走,不是跟系統走 */
  function mountCheck() {
    if (loading) return;
    loading = true;
    window.naTurnstileReady = function () {
      widget = window.turnstile.render(check, {
        sitekey: box.dataset.sitekey,
        size: 'flexible',
        theme: document.documentElement.getAttribute('data-user-color-scheme') === 'dark' ? 'dark' : 'light',
        callback: function (t) { token = t; if (msg.dataset.wait) say(''); },
        'expired-callback': function () { token = ''; },
        'error-callback': function () { token = ''; say('真人驗證載入失敗，重新整理再試一次。'); return true; }
      });
    };
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=naTurnstileReady&render=explicit';
    s.async = true;
    s.onerror = function () { loading = false; s.remove(); say('真人驗證載入失敗，可能被瀏覽器的擋廣告功能擋住了。'); };
    document.head.appendChild(s);
  }

  function say(text, ok) {
    msg.textContent = text;
    msg.classList.toggle('is-ok', !!ok);
    delete msg.dataset.wait;
  }

  form.addEventListener('focusin', mountCheck);
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!token) {
      mountCheck();
      say('請先完成上面的真人驗證。');
      msg.dataset.wait = '1';
      return;
    }
    send.disabled = true;
    say('送出中…');
    fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ post: post, name: form.elements.name.value, body: form.elements.body.value, token: token })
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw { known: ERRORS[j.error] };
        form.elements.body.value = '';
        say('收到了，謝謝！我看過就會公開。', true);
      });
    }).catch(function (err) {
      say((err && err.known) || '沒有送出成功，你寫的內容還在，等一下再試。');
    }).then(function () {
      /* 驗證碼只能用一次,不管成不成功都換一個新的 */
      send.disabled = false;
      token = '';
      if (widget !== null) window.turnstile.reset(widget);
    });
  });

  fetch(api + '?post=' + encodeURIComponent(post)).then(function (r) {
    if (!r.ok) throw new Error(r.status);
    return r.json();
  }).then(function (j) {
    render(j.comments);
    box.hidden = false;
  }).catch(function () { /* 後端沒回應:維持隱藏 */ });
})();
