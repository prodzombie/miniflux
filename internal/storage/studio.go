// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type StudioCommand struct {
	Seconds        int
	Completed      bool
	At             time.Time
	Words          int
	ExpectedUserID int64 `json:"expected_user_id"`
	ID             int64
	Kind           string
	Key            string
	Value          json.RawMessage
	Token          string
	Status         string
	Starred        *bool
}

var errStudio = errors.New("invalid reader operation")

const readerLibrary = `
WITH recent AS (
 SELECT e.id FROM entries e JOIN feeds f ON e.feed_id=f.id JOIN categories c ON c.id=f.category_id
 WHERE e.user_id=$1 AND e.status='unread' AND NOT f.hide_globally AND NOT c.hide_globally
 ORDER BY e.published_at DESC,e.id DESC LIMIT 50
), selected AS (
 SELECT id FROM recent
 UNION SELECT id FROM entries WHERE user_id=$1 AND starred
 UNION SELECT e.id FROM entries e JOIN studio_docs d ON d.user_id=e.user_id AND d.key=e.id::text
 WHERE e.user_id=$1 AND d.kind='progress' AND d.data->'percent'>'0'::jsonb AND d.data->'percent'<'100'::jsonb
 UNION SELECT e.id FROM entries e JOIN studio_docs d ON d.user_id=e.user_id AND d.data->>'entry_id'=e.id::text
 WHERE e.user_id=$1 AND d.kind='bookmark'
)
SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id),'[]') FROM (
 SELECT e.id,e.title,e.status,e.starred,e.url,e.reading_time AS minutes,e.feed_id,f.title AS feed,c.title AS category,
 f.hide_globally OR c.hide_globally AS hidden,e.published_at AS published,md5(coalesce(e.content,'')) AS revision,
 EXISTS(SELECT FROM enclosures a WHERE a.entry_id=e.id AND (a.mime_type LIKE 'audio/%' OR a.mime_type LIKE 'video/%')) AS media
 FROM selected s JOIN entries e ON e.id=s.id JOIN feeds f ON f.id=e.feed_id JOIN categories c ON c.id=f.category_id
 WHERE e.user_id=$1 AND e.id>$2 ORDER BY e.id LIMIT 100
) m`

func (s *Storage) studioRead(ctx context.Context, uid int64, action string, query url.Values) (any, error) {
	var row *sql.Row
	switch action {
	case "periods":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(DISTINCT to_char(day,'YYYY-MM')),'[]') FROM studio_activity WHERE user_id=$1`, uid)
	case "stats":
		period := query.Get("period")
		layout := "2006-01"
		months := 1
		if len(period) == 4 {
			layout = "2006"
			months = 12
		}
		from, err := time.Parse(layout, period)
		if err != nil {
			return nil, errStudio
		}
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(details || (to_jsonb(a)-'user_id'-'details')),'[]')
          FROM studio_activity a WHERE user_id=$1 AND day>=$2 AND day<$3`, uid, from.Format(time.DateOnly), from.AddDate(0, months, 0).Format(time.DateOnly))
	case "identity":
		var purged bool
		err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT FROM studio_docs WHERE user_id=$1 AND kind='purge_notes')", uid).Scan(&purged)
		return map[string]any{"id": uid, "purged": purged}, err
	case "library":
		after, _ := strconv.ParseInt(query.Get("after"), 10, 64)
		row = s.db.QueryRowContext(ctx, readerLibrary, uid, after)
	case "content":
		id, _ := strconv.ParseInt(query.Get("id"), 10, 64)
		row = s.db.QueryRowContext(ctx, `SELECT jsonb_build_object('content',coalesce(content,''),'id',id,'title',title,'url',url,'status',status,'starred',starred,'revision',md5(coalesce(content,''))) FROM entries WHERE user_id=$1 AND id=$2`, uid, id)
	case "docs":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_object_agg(kind,items),'{}') FROM (
    SELECT kind,jsonb_object_agg(key,data) items FROM studio_docs
    WHERE user_id=$1 AND kind IN ('progress','bookmark') GROUP BY kind) d`, uid)
	default:
		return nil, errStudio
	}
	var data json.RawMessage
	if err := row.Scan(&data); err != nil {
		return nil, err
	}
	return data, nil
}

func (s *Storage) StudioRequest(ctx context.Context, uid int64, method, action string, query url.Values, c StudioCommand) (any, error) {
	if uid < 1 {
		return nil, errStudio
	}
	if method == "GET" {
		return s.studioRead(ctx, uid, action, query)
	}
	if method != "POST" || c.ExpectedUserID != uid || c.Token == "" || len(c.Token) > 160 || len(c.Key) > 180 {
		return nil, errStudio
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	result := map[string]any{"ok": true}
	receipt, err := tx.Exec("INSERT INTO studio_receipts(user_id,token) VALUES ($1,$2) ON CONFLICT DO NOTHING", uid, c.Token)
	if err != nil {
		return nil, err
	}
	if n, _ := receipt.RowsAffected(); n == 0 {
		return result, nil
	}
	switch action {
	case "activity":
		if c.Seconds < 1 || c.Seconds > 60 || c.Words < 0 || c.At.IsZero() {
			return nil, errStudio
		}
		if c.At.After(time.Now()) {
			c.At = time.Now()
		}
		_, err = tx.Exec(`INSERT INTO studio_activity(user_id,entry_id,day,hour,seconds,completed,details)
            SELECT u.id,e.id,dt::date,extract(hour FROM dt)::int,$3,$4,
            jsonb_build_object('title',e.title,'feed_id',f.id,'feed',f.title,'category',c.title,'author',e.author,
                               'tags',e.tags,'minutes',e.reading_time,'words',$6::int)
            FROM entries e JOIN users u ON u.id=e.user_id JOIN feeds f ON e.feed_id=f.id
            JOIN categories c ON c.id=f.category_id
            CROSS JOIN LATERAL (SELECT $5::timestamptz AT TIME ZONE u.timezone AS dt) t
            WHERE u.id=$1 AND e.id=$2 ON CONFLICT(user_id,day,entry_id,hour)
            DO UPDATE SET seconds=least(3600,studio_activity.seconds+excluded.seconds),completed=studio_activity.completed OR excluded.completed`, uid, c.ID, c.Seconds, c.Completed, c.At, c.Words)
	case "state":
		if c.Status != "" && c.Status != "read" && c.Status != "unread" || c.Status == "" && c.Starred == nil {
			return nil, errStudio
		}
		var id int64
		err = tx.QueryRow(`UPDATE entries SET status=coalesce(nullif($3,'')::entry_status,status),
   starred=coalesce($4,starred),changed_at=now() WHERE user_id=$1 AND id=$2 RETURNING id`, uid, c.ID, c.Status, c.Starred).Scan(&id)
		if err == sql.ErrNoRows {
			result["missing"] = true
			err = nil
		}
	case "remove":
		if c.Kind != "bookmark" || c.Key == "" {
			return nil, errStudio
		}
		_, err = tx.Exec("DELETE FROM studio_docs WHERE user_id=$1 AND kind='bookmark' AND key=$2", uid, c.Key)
	case "put":
		var doc struct {
			EntryID int64 `json:"entry_id"`
			Quote   string
			Updated time.Time
			Percent int
		}
		if json.Unmarshal(c.Value, &doc) != nil || doc.Updated.IsZero() || c.Key == "" || c.Key == "__proto__" {
			return nil, errStudio
		}
		switch c.Kind {
		case "progress":
			id, e := strconv.ParseInt(c.Key, 10, 64)
			if e != nil || id < 1 || doc.Percent < 0 || doc.Percent > 100 {
				return nil, errStudio
			}
		case "bookmark":
			if doc.EntryID < 1 || strings.TrimSpace(doc.Quote) == "" {
				return nil, errStudio
			}
		default:
			return nil, errStudio
		}
		_, err = tx.Exec(`INSERT INTO studio_docs(user_id,kind,key,data) VALUES($1,$2,$3,$4)
   ON CONFLICT(user_id,kind,key) DO UPDATE SET data=excluded.data,changed=clock_timestamp()
   WHERE coalesce(studio_docs.data->>'updated','')<excluded.data->>'updated'`, uid, c.Kind, c.Key, string(c.Value))
	default:
		return nil, errStudio
	}
	if err != nil {
		return nil, err
	}
	return result, tx.Commit()
}

func (s *Storage) PurgeReaderNotes(username string) error {
	var id int64
	return s.db.QueryRow(`WITH owner AS (SELECT id FROM users WHERE username=lower($1)),
 deleted AS (DELETE FROM studio_docs WHERE user_id=(SELECT id FROM owner) AND kind='note')
 INSERT INTO studio_docs(user_id,kind,key,data) SELECT id,'purge_notes','legacy','true' FROM owner
 ON CONFLICT(user_id,kind,key) DO UPDATE SET changed=clock_timestamp() RETURNING user_id`, username).Scan(&id)
}

func (s *Storage) CleanStudio() error {
	_, err := s.db.Exec(`DELETE FROM studio_receipts WHERE created<now()-interval '90 days';
 DELETE FROM studio_docs d WHERE kind='progress' AND NOT EXISTS
 (SELECT FROM entries e WHERE e.user_id=d.user_id AND e.id::text=d.key)`)
	return err
}
