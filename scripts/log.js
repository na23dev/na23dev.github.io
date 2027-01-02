/**
 * Log 頁的時間軸
 *
 * 註冊 Hexo 標籤 {% log %},讀 source/_data/log.yml 產生時間軸。
 * 照日期由舊到新排,同一天的合併成一個節點,換年時插入年份。
 * 樣式在 custom.css 的 .na-log。做法與 scripts/portfolio.js 相同。
 */

const TYPES = ['文章', '作品', '功能', '網站'];

function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** YAML 會把 2027-01-02 讀成 UTC 午夜的 Date,取 UTC 的年月日才不會差一天 */
function day(value) {
  const s = value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

hexo.extend.tag.register('log', function () {
  const items = (hexo.locals.get('data') || {}).log;
  if (!Array.isArray(items) || !items.length) {
    hexo.log.warn('[log] source/_data/log.yml 是空的,Log 頁沒有內容。');
    return '';
  }

  const days = new Map();
  items.forEach((item, i) => {
    const d = day(item && item.date);
    if (!d || !item.text || !TYPES.includes(item.type)) {
      hexo.log.warn(`[log] 第 ${i + 1} 筆的 date、type 或 text 不對,已略過。`);
      return;
    }
    if (!days.has(d)) days.set(d, []);
    days.get(d).push(item);
  });

  let year = '';
  const nodes = [...days.keys()].sort().map(d => {
    const [y, m, dd] = d.split('-');
    const head = y === year ? '' : `<li class="na-log-year"><h2>${y}</h2></li>\n`;
    year = y;
    const rows = days.get(d).map(item => {
      const external = /^https?:\/\//i.test(item.url || '');
      const text = item.url
        ? `<a href="${esc(item.url)}"${external ? ' target="_blank" rel="noopener"' : ''}>${esc(item.text)}</a>`
        : esc(item.text);
      return `<li><span class="na-log-type">${item.type}</span><span class="na-log-text">${text}</span></li>`;
    }).join('');
    return `${head}<li class="na-log-day"><time datetime="${d}">${m}.${dd}</time><ul>${rows}</ul></li>`;
  });

  return `<ol class="na-log">\n${nodes.join('\n')}\n</ol>`;
});
