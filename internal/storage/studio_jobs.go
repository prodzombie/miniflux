// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/html"

	"miniflux.app/v2/internal/reader/readingtime"
)

func studioURL(base *url.URL, raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || raw == "" {
		return ""
	}
	if base != nil {
		u = base.ResolveReference(u)
	}
	if u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil {
		return ""
	}
	u.Host = strings.ToLower(u.Host)
	u.Fragment = ""
	q := u.Query()
	for k := range q {
		name := strings.ToLower(k)
		if strings.HasPrefix(name, "utm_") || name == "fbclid" || name == "gclid" {
			q.Del(k)
		}
	}
	u.RawQuery = q.Encode()
	return u.String()
}

func studioIndex(raw, content string) (string, string, string, string, int) {
	base, _ := url.Parse(raw)
	links := []string{}
	found := map[string]bool{}
	text := strings.Builder{}
	z := html.NewTokenizer(strings.NewReader(content))
	for kind := z.Next(); kind != html.ErrorToken; kind = z.Next() {
		if kind == html.TextToken {
			text.Write(z.Text())
			text.WriteByte(' ')
		} else if kind == html.StartTagToken && len(links) < 500 {
			token := z.Token()
			if token.Data != "a" {
				continue
			}
			for _, attr := range token.Attr {
				if attr.Key == "href" {
					link := studioURL(base, attr.Val)
					if link != "" && !found[link] {
						found[link] = true
						links = append(links, link)
					}
				}
			}
		}
	}
	var normalized strings.Builder
	normalized.Grow(text.Len())
	words := 0
	for word := range strings.FieldsSeq(text.String()) {
		if words > 0 {
			normalized.WriteByte(' ')
		}
		normalized.WriteString(word)
		words++
	}
	plain := normalized.String()
	digest := ""
	if words >= 20 {
		sum := sha256.Sum256([]byte(plain))
		digest = hex.EncodeToString(sum[:])
	}
	preview := plain
	if len(plain) > 4096 {
		count := 0
		for offset := range plain {
			if count == 4096 {
				preview = strings.Clone(plain[:offset])
				break
			}
			count++
		}
	}
	encoded, _ := json.Marshal(links)
	return studioURL(nil, raw), digest, string(encoded), preview, words
}

func (s *Storage) indexStudioBatch() (int, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	rows, err := tx.Query(`SELECT e.id,e.url,coalesce(e.content,''),e.reading_time,coalesce(u.default_reading_speed,265),coalesce(u.cjk_reading_speed,500)
	 FROM entries e JOIN users u ON e.user_id=u.id WHERE NOT EXISTS (SELECT FROM studio_metadata m WHERE m.entry_id=e.id)
	 ORDER BY e.id DESC LIMIT 50 FOR UPDATE OF e SKIP LOCKED`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	type work struct {
		id                  int64
		raw, content        string
		minutes, speed, cjk int
	}
	var batch []work
	for rows.Next() {
		var item work
		if err := rows.Scan(&item.id, &item.raw, &item.content, &item.minutes, &item.speed, &item.cjk); err != nil {
			return 0, err
		}
		batch = append(batch, item)
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, item := range batch {
		canonical, digest, links, preview, words := studioIndex(item.raw, item.content)
		if item.minutes <= 0 {
			item.minutes = readingtime.EstimateReadingTime(item.content, max(1, item.speed), max(1, item.cjk))
		}
		if _, err := tx.Exec(`INSERT INTO studio_metadata(entry_id,canonical,digest,links,preview,minutes,words)
		 VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
			item.id, canonical, digest, links, preview, max(1, item.minutes), words); err != nil {
			return 0, err
		}
	}
	return len(batch), tx.Commit()
}

func (s *Storage) runStudioUser(uid int64, loc *time.Location) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var locked bool
	if err := tx.QueryRow("SELECT pg_try_advisory_xact_lock($1::bigint)", -uid).Scan(&locked); err != nil || !locked {
		return err
	}
	if err := studioRunRules(tx, uid); err != nil {
		return err
	}
	if err := studioSchedule(tx, uid, time.Now().In(loc)); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Storage) runStudioJobs() error {
	rows, err := s.db.Query(`SELECT id,coalesce(timezone,'UTC') FROM users u WHERE EXISTS (
	 SELECT FROM studio_docs WHERE user_id=u.id AND kind IN ('rule','schedule'))`)
	if err != nil {
		return err
	}
	defer rows.Close()
	users := map[int64]*time.Location{}
	for rows.Next() {
		var uid int64
		var zone string
		if err := rows.Scan(&uid, &zone); err != nil {
			return err
		}
		loc, err := time.LoadLocation(zone)
		if err != nil {
			loc = time.UTC
		}
		users[uid] = loc
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for uid, loc := range users {
		if err := s.runStudioUser(uid, loc); err != nil {
			slog.Error("Reading Studio job failed", "user_id", uid, "error", err)
		}
	}
	return nil
}

// RunStudioScheduler runs in the same process as the existing feed scheduler.
func (s *Storage) RunStudioScheduler() {
	var next time.Time
	for {
		n, err := s.indexStudioBatch()
		if err != nil {
			slog.Error("Reading Studio index failed", "error", err)
		}
		if time.Now().After(next) {
			if err := s.runStudioJobs(); err != nil {
				slog.Error("Reading Studio scheduler failed", "error", err)
			}
			next = time.Now().Add(time.Minute)
		}
		if n < 50 || err != nil {
			time.Sleep(15 * time.Second)
		} else {
			time.Sleep(150 * time.Millisecond)
		}
	}
}

// CleanStudio removes expired snapshots independently of upstream cleanup.
func (s *Storage) CleanStudio() error {
	_, err := s.db.Exec(`
	 DELETE FROM studio_history WHERE until_at<now()-interval '60 days';
	 WITH ranked AS (
	   SELECT id,entry_id,until_at,row_number() OVER (PARTITION BY entry_id ORDER BY id DESC) AS seq
	   FROM studio_history WHERE content IS NOT NULL
	 ), bounds AS (
	   INSERT INTO studio_history_bounds(entry_id,available_from)
	   SELECT entry_id,max(until_at) FROM ranked WHERE seq>10 GROUP BY entry_id
	   ON CONFLICT(entry_id) DO UPDATE SET available_from=greatest(studio_history_bounds.available_from,excluded.available_from)
	 ), states AS (
	   UPDATE studio_history h SET content=NULL,title=NULL FROM ranked r
	   WHERE h.id=r.id AND r.seq>10 AND (h.status_changed OR h.starred_changed)
	 )
	 DELETE FROM studio_history h USING ranked r WHERE h.id=r.id AND r.seq>10
	   AND NOT h.status_changed AND NOT h.starred_changed;
	 DELETE FROM studio_history_bounds WHERE available_from<now()-interval '60 days';
	 DELETE FROM studio_receipts WHERE created<now()-interval '90 days';
	 DELETE FROM studio_log WHERE created<now()-interval '30 days';
	 DELETE FROM studio_activity WHERE day<current_date-interval '36 months';
	 DELETE FROM studio_docs WHERE kind='session' AND data->>'finished'='true' AND changed<now()-interval '90 days';
	 DELETE FROM studio_docs WHERE kind='snooze' AND (studio_snooze_until(data)<=now() OR studio_snooze_until(data) IS NULL);
	 DELETE FROM studio_docs d WHERE kind IN ('snooze','progress','collection','pin','duplicate') AND NOT EXISTS
	   (SELECT FROM entries e WHERE e.user_id=d.user_id AND e.id::text=d.key);
	 DELETE FROM studio_docs d WHERE kind='quiet' AND NOT EXISTS
	   (SELECT FROM feeds f WHERE f.user_id=d.user_id AND f.id::text=d.key)`)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`SELECT pg_advisory_xact_lock(-user_id) FROM (
		SELECT DISTINCT user_id FROM studio_docs WHERE kind='edition' AND key ~ '^(daily|weekly)-'
		AND changed<now()-interval '30 days' ORDER BY user_id) expired`); err != nil {
		return err
	}
	_, err = tx.Exec(`WITH expired AS (DELETE FROM studio_docs d WHERE kind='edition' AND key ~ '^(daily|weekly)-'
	   AND changed<now()-interval '30 days' AND NOT EXISTS
	   (SELECT FROM studio_docs p WHERE p.user_id=d.user_id AND p.kind='keep_edition' AND p.key=d.key)
	   RETURNING user_id,key)
	 DELETE FROM studio_issues i USING expired e WHERE i.user_id=e.user_id AND i.key=e.key`)
	if err != nil {
		return err
	}
	return tx.Commit()
}
