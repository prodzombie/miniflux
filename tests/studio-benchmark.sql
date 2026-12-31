-- Only called by the macOS runner against its own disposable container.
BEGIN;
SET LOCAL statement_timeout = '2min';
INSERT INTO entries(user_id,feed_id,hash,title,url,published_at,changed_at,content,author,tags,reading_time,language,comments_url)
SELECT user_id,id,md5('benchmark-'||n),'Benchmark '||n,'https://example.invalid/bench/'||n,
 now() - n*interval '1 minute',now(),repeat('article ',100),'Test',ARRAY['bench'],1,'en',''
FROM feeds CROSS JOIN generate_series(1,:volume) AS n WHERE title='Studio feed';
ANALYZE entries;
SELECT id AS uid FROM users WHERE username='studio' \gset
-- Compare the original list query with visibility checks disabled and enabled.
EXPLAIN (ANALYZE, BUFFERS) SELECT e.id, count(*) OVER () FROM entries e
 JOIN feeds f ON f.id=e.feed_id JOIN categories c ON c.id=f.category_id
 WHERE e.user_id=:uid AND e.status='unread' AND NOT f.hide_globally AND NOT c.hide_globally
 ORDER BY e.published_at DESC,e.id DESC LIMIT 50;
EXPLAIN (ANALYZE, BUFFERS) SELECT e.id, count(*) OVER () FROM entries e
 JOIN feeds f ON f.id=e.feed_id JOIN categories c ON c.id=f.category_id
 WHERE e.user_id=:uid AND e.status='unread' AND NOT f.hide_globally AND NOT c.hide_globally
 AND (NOT EXISTS (SELECT FROM studio_docs WHERE user_id=:uid AND kind IN ('snooze','quiet'))
      OR studio_visible(e.user_id,e.id,e.feed_id))
 ORDER BY e.published_at DESC,e.id DESC LIMIT 50;
ROLLBACK;
