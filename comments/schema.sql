-- 留言板的資料表(Cloudflare D1)
-- status:pending 待審 / approved 已公開 / hidden 不公開
CREATE TABLE IF NOT EXISTS comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  post       TEXT    NOT NULL,            -- 文章路徑,例如 /posts/do-you-know-dev-notes/
  parent     INTEGER,                     -- 作者回覆哪一則;訪客留言是 NULL
  name       TEXT    NOT NULL,
  body       TEXT    NOT NULL,
  author     INTEGER NOT NULL DEFAULT 0,  -- 1 = 從審核頁發的作者回覆
  status     TEXT    NOT NULL DEFAULT 'pending',
  ip_hash    TEXT,                        -- 加密雜湊,只用來限制頻率,24 小時後清掉
  notified   INTEGER NOT NULL DEFAULT 0,  -- 1 = 已送過 Discord 通知
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_post ON comments (post, status, created_at);
CREATE INDEX IF NOT EXISTS idx_status ON comments (status, created_at);
CREATE INDEX IF NOT EXISTS idx_ip ON comments (ip_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_notified ON comments (notified, created_at);
