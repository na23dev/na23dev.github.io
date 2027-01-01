/**
 * 訪客計數(GoatCounter)
 *
 * _config.yml 的 goatcounter 填了代碼,就在每一頁最後面加上 GoatCounter 的計數程式。
 * 沒填就什麼都不加,頁尾的輝光管計數器也不會出現。
 *
 * 頁尾的計數器由 source/js/na23.js 畫:它找這裡加上的 <script data-goatcounter>,
 * 從網址取出代碼,再去讀 GoatCounter 的公開計數。
 *
 * GoatCounter 會自己略過 localhost,本機預覽不會灌水。
 * PR 預覽(Cloudflare)不是 localhost,所以 build 時另外關掉計數(no_onload),只顯示數字。
 */

const code = String(hexo.config.goatcounter || '').trim();

if (!code) {
  hexo.log.info('[goatcounter] _config.yml 沒有填 goatcounter,不加計數程式。');
} else if (!/^[a-z0-9-]+$/.test(code)) {
  hexo.log.warn(`[goatcounter] 代碼「${code}」格式不對,只能有英文小寫、數字、連字號。不加計數程式。`);
} else {
  // WORKERS_CI 是 Cloudflare 建置環境自帶的變數,GitHub Actions 與本機都沒有
  const noCount = process.env.WORKERS_CI ? '<script>window.goatcounter={no_onload:true}</script>' : '';
  hexo.extend.injector.register('body_end',
    `${noCount}<script data-goatcounter="https://${code}.goatcounter.com/count" async src="//gc.zgo.at/count.js"></script>`);
}
