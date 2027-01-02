/**
 * 文章最下方的留言區
 *
 * 分類是「遊戲開發」的文章會有;某一篇不想要,就在 frontmatter 寫 comments: false。
 * 後端網址與 Turnstile 公開金鑰寫在 _config.yml 的 comments,兩組分開:
 *   test  PR 預覽與本機預覽用,連測試資料庫
 *   live  正式網站用。留空就不顯示留言區
 *
 * 這裡只放外框(預設隱藏),內容由 source/js/comments.js 讀到資料後才顯示,
 * 所以後端壞掉時文章照常,只是看不到留言區。後端程式在根目錄的 comments/。
 */

const CATEGORY = '遊戲開發';

hexo.extend.filter.register('theme_inject', injects => {
  const preview = !!process.env.WORKERS_CI || hexo.env.cmd === 'server' || hexo.env.cmd === 's';
  const conf = (hexo.config.comments || {})[preview ? 'test' : 'live'] || {};
  if (!conf.api || !conf.sitekey) {
    hexo.log.info('[comments] _config.yml 沒有填這個環境的後端,不顯示留言區。');
    return;
  }

  injects.postComments.raw('na-comments', `
<% if (page.comments !== false && page.categories && page.categories.toArray().some(c => c.name === '${CATEGORY}')) { %>
<section id="na-comments" class="na-cm" data-api="${conf.api}" data-sitekey="${conf.sitekey}" data-post="<%= url_for(page.path) %>" aria-labelledby="na-cm-title" hidden>
  <h2 id="na-cm-title">留言</h2>
  <ol class="na-cm-list"></ol>
  <form class="na-cm-form">
    <label for="na-cm-name">暱稱</label>
    <input id="na-cm-name" name="name" maxlength="20" autocomplete="nickname" required>
    <label for="na-cm-body">留言</label>
    <textarea id="na-cm-body" name="body" rows="4" maxlength="800" required></textarea>
    <div class="na-cm-check"></div>
    <button type="submit" class="na-cm-send">送出</button>
    <p class="na-cm-msg" role="status"></p>
    <p class="na-cm-note">留言看過才會公開。想刪掉自己的留言,再留一則跟我說就好。</p>
  </form>
</section>
<script src="/js/comments.js" defer></script>
<% } %>`);
});
