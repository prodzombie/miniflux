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
	"time"
)

type StudioCommand struct {
	Query                  studioQuery
	ExpectedSessionUpdated *string `json:"expected_session_updated"`
	ExpectedUserID         int64   `json:"expected_user_id"`
	ExpectedNoteUpdated    *string `json:"expected_note_updated"`
	ConflictKey            string  `json:"conflict_key"`
	ID                     int64
	IDs                    []int64
	Kind                   string
	Key                    string
	Value                  json.RawMessage
	Token                  string
	Title                  string
	Status                 string
	Starred                *bool
	Seconds                int
	Completed              bool
	At                     time.Time
}

var errStudio = errors.New("invalid reader operation")

const studioHistory = `WITH versions AS (
 SELECT h.id,h.until_at,h.status,h.starred,
 coalesce((SELECT title FROM studio_history x WHERE x.entry_id=e.id AND x.id>=h.id AND x.title IS NOT NULL ORDER BY x.id LIMIT 1),e.title) AS title,
 coalesce((SELECT content FROM studio_history x WHERE x.entry_id=e.id AND x.id>=h.id AND x.content IS NOT NULL ORDER BY x.id LIMIT 1),e.content) AS content
 FROM entries e JOIN studio_history h ON h.entry_id=e.id WHERE e.user_id=$1 AND e.id=$2
 AND h.until_at>now()-interval '60 days'
 AND NOT EXISTS (SELECT FROM studio_history_bounds b WHERE b.entry_id=e.id AND b.available_from>=h.until_at)
 UNION ALL SELECT NULL,NULL,status,starred,title,content FROM entries WHERE user_id=$1 AND id=$2
) SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.at DESC),'[]') FROM (
 SELECT lag(until_at,1,greatest((SELECT created_at FROM entries WHERE id=$2 AND user_id=$1),(SELECT installed FROM studio_schema WHERE version=1),
 (SELECT available_from FROM studio_history_bounds WHERE entry_id=$2),now()-interval '60 days')) OVER(ORDER BY id NULLS LAST) AS at,
 title,content,status,starred FROM versions) r`

const studioPast = `SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') FROM (
 SELECT e.id,coalesce(v.title,e.title) AS title,coalesce(h.status,e.status) AS status,
 coalesce(h.starred,e.starred) AS starred,f.title AS feed,$2::timestamptz AS at
 FROM entries e JOIN feeds f ON f.id=e.feed_id AND f.user_id=e.user_id
 LEFT JOIN LATERAL (SELECT status,starred FROM studio_history WHERE entry_id=e.id AND until_at>$2 ORDER BY until_at LIMIT 1) h ON true
 LEFT JOIN LATERAL (SELECT title FROM studio_history WHERE entry_id=e.id AND until_at>$2 AND title IS NOT NULL ORDER BY until_at LIMIT 1) v ON true
 WHERE e.user_id=$1 AND e.created_at<=$2
 AND NOT EXISTS (SELECT FROM studio_history_bounds b WHERE b.entry_id=e.id AND b.available_from>$2)
 AND $2>=greatest(now()-interval '60 days',(SELECT installed FROM studio_schema WHERE version=1))
 ORDER BY e.published_at DESC,e.id DESC LIMIT 1000) r`

func (s *Storage) studioRead(ctx context.Context, uid int64, action string, query url.Values) (any, error) {
	id, _ := strconv.ParseInt(query.Get("id"), 10, 64)
	var row *sql.Row
	switch action {
	case "health":
		row = s.db.QueryRowContext(ctx, studioHealth, uid)
	case "latest":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.published DESC,m.id DESC),'[]') FROM
		(SELECT e.id,e.title,e.status,e.starred,e.feed,e.feed_id,e.published,metadata.fetched_at AS revision
         FROM studio_entries e LEFT JOIN studio_metadata metadata ON metadata.entry_id=e.id
         WHERE e.user_id=$1 AND e.status='unread' AND NOT e.hidden
         AND (NOT EXISTS (SELECT FROM studio_docs WHERE user_id=$1 AND kind IN ('snooze','quiet')) OR studio_visible(e.user_id,e.id,e.feed_id))
         ORDER BY e.published DESC,e.id DESC LIMIT 50) m`, uid)
	case "related":
		row = s.db.QueryRowContext(ctx, `WITH terms AS (
		 SELECT DISTINCT word FROM entries e CROSS JOIN LATERAL
		 unnest(tsvector_to_array(to_tsvector(left(e.title,500)))) word
		 WHERE e.user_id=$1 AND e.id=$2 AND length(word)>3 LIMIT 8
		), q AS (SELECT websearch_to_tsquery(string_agg(word,' OR ')) AS query FROM terms)
		SELECT coalesce(jsonb_agg(id),'[]') FROM (SELECT e.id FROM entries e CROSS JOIN q
		 WHERE e.user_id=$1 AND e.id<>$2 AND e.document_vectors @@ q.query
		 ORDER BY ts_rank(e.document_vectors,q.query) DESC,e.id DESC LIMIT 10) related`, uid, id)
	case "feeds":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') FROM (
		 SELECT f.id,f.title,c.id AS category_id,c.title AS category,f.parsing_error_count AS errors,f.parsing_error_msg AS error,
		 f.checked_at AS checked,f.disabled FROM feeds f JOIN categories c ON c.id=f.category_id AND c.user_id=f.user_id WHERE f.user_id=$1 ORDER BY f.title,f.id) r`, uid)
	case "identity":
		return map[string]int64{"id": uid}, nil
	case "docs":
		if query.Has("entries") {
			ids := query.Get("entries")
			if len(ids) == 0 || len(ids) > 2048 {
				return nil, errStudio
			}
			row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_object_agg(kind,items),'{}') FROM (
				SELECT kind,jsonb_object_agg(key,data) items FROM studio_docs
				WHERE user_id=$1 AND ((kind='note' AND data->>'entry_id'=ANY(string_to_array($2,',')))
					OR (kind='progress' AND key=ANY(string_to_array($2,','))))
				GROUP BY kind) d`, uid, ids)
			break
		}
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_object_agg(kind,items),'{}') FROM (
            SELECT kind,jsonb_object_agg(key,data) items FROM studio_docs
            WHERE user_id=$1 AND kind NOT IN ('rule_cursor','edition_cursor')
            AND ($2='' OR kind=$2)
            AND ($3::bigint=0 OR (kind='note' AND data->>'entry_id'=$3::bigint::text) OR (kind='progress' AND key=$3::bigint::text))
            GROUP BY kind) d`, uid, query.Get("kind"), id)
	case "content":
		row = s.db.QueryRowContext(ctx, `SELECT jsonb_build_object('content',coalesce(content,''),'id',id,'title',title,'url',url,'status',status,'starred',starred) FROM entries WHERE user_id=$1 AND id=$2`, uid, id)
	case "alerts":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') FROM (
		 SELECT l.id,l.title,l.message,l.entry_id FROM studio_log l JOIN entries e ON e.id=l.entry_id AND e.user_id=l.user_id
		 WHERE l.user_id=$1 AND l.action='notify' AND NOT l.undone AND studio_visible(e.user_id,e.id,e.feed_id)
		 ORDER BY l.id DESC LIMIT 50) r`, uid)
	case "log":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') FROM (SELECT id,title,action,message,created,undone,entry_id FROM studio_log WHERE user_id=$1 ORDER BY id DESC LIMIT 500) r`, uid)
	case "periods":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(DISTINCT to_char(day,'YYYY-MM')),'[]') FROM studio_activity WHERE user_id=$1`, uid)
	case "stats":
		if query.Get("days") == "90" {
			row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(jsonb_build_object('day',day,'entry_id',entry_id,
            'seconds',seconds,'completed',completed,'feed_id',details->'feed_id')),'[]') FROM studio_activity
            WHERE user_id=$1 AND day>=current_date-91`, uid)
			break
		}
		period := query.Get("period")
		layout := "2006-01"
		if len(period) == 4 {
			layout = "2006"
		}
		from, err := time.Parse(layout, period)
		if err != nil {
			return nil, errStudio
		}
		end := from.AddDate(0, 1, 0)
		if layout == "2006" {
			end = from.AddDate(1, 0, 0)
		}
		row = s.db.QueryRowContext(ctx, `WITH previous AS (SELECT DISTINCT details->'feed_id' AS feed_id FROM studio_activity
            WHERE user_id=$1 AND day<$2)
            SELECT coalesce(jsonb_agg((to_jsonb(a)-'user_id'-'details')||a.details||jsonb_build_object('known',previous.feed_id IS NOT NULL)),'[]')
            FROM studio_activity a LEFT JOIN previous ON previous.feed_id=a.details->'feed_id'
            WHERE a.user_id=$1 AND a.day>=$2 AND a.day<$3`, uid, from.Format(time.DateOnly), end.Format(time.DateOnly))
	case "history":
		row = s.db.QueryRowContext(ctx, studioHistory, uid, id)
	case "past":
		at, err := time.Parse(time.RFC3339, query.Get("at"))
		if err != nil || at.After(time.Now()) {
			return nil, errStudio
		}
		row = s.db.QueryRowContext(ctx, studioPast, uid, at)
	case "edition":
		row = s.db.QueryRowContext(ctx, "SELECT items FROM studio_issues WHERE user_id=$1 AND key=$2", uid, query.Get("key"))
	default:
		return nil, errStudio
	}
	var result json.RawMessage
	if err := row.Scan(&result); err != nil {
		return nil, err
	}
	return result, nil
}

func (s *Storage) StudioRequest(ctx context.Context, uid int64, method, action string, query url.Values, c StudioCommand) (any, error) {
	if method == "GET" {
		return s.studioRead(ctx, uid, action, query)
	}
	if method != "POST" || c.ExpectedUserID != uid || uid < 1 {
		return nil, errStudio
	}
	if action == "query" {
		return s.studioList(ctx, uid, c.Query)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if action == "epub" {
		if len(c.IDs) > 1000 || len(c.Key) > 180 || len(c.Title) > 2048 {
			return nil, errStudio
		}
		items, err := studioItems(tx, uid, c.IDs, c.Key)
		if err != nil {
			return nil, err
		}
		if err := tx.Commit(); err != nil {
			return nil, err
		}
		book, err := studioEPUB(c.Title, items)
		if err != nil {
			return nil, err
		}
		return book, nil
	}
	if len(c.Token) > 160 || len(c.Key) > 180 || len(c.Kind) > 40 {
		return nil, errStudio
	}
	result := map[string]any{"ok": true}
	if c.Token != "" {
		res, err := tx.Exec("INSERT INTO studio_receipts(user_id,token) VALUES ($1,$2) ON CONFLICT DO NOTHING", uid, c.Token)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			var conflict bool
			err := tx.QueryRow("SELECT conflict FROM studio_receipts WHERE user_id=$1 AND token=$2", uid, c.Token).Scan(&conflict)
			result["conflict"] = conflict
			return result, err
		}
	}
	switch action {
	case "put", "remove":
		switch c.Kind {
		case "snooze", "quiet", "progress", "session", "pin", "folder", "rule", "collection",
			"note", "series", "schedule", "duplicate", "edition", "keep_edition":
		default:
			return nil, errStudio
		}
		if c.Key == "" || c.Key == "__proto__" || (c.Kind == "edition" && action == "put") {
			return nil, errStudio
		}
		if c.Kind != "progress" {
			if _, err := tx.Exec("SELECT pg_advisory_xact_lock($1::bigint)", -uid); err != nil {
				return nil, err
			}
		}
		if c.Kind == "session" {
			if c.ExpectedSessionUpdated == nil || c.Key != "active" || (action == "put" && !validStudioSession(c.Value)) {
				return nil, errStudio
			}
			var updated string
			err := tx.QueryRow("SELECT coalesce(data->>'updated','') FROM studio_docs WHERE user_id=$1 AND kind='session' AND key=$2", uid, c.Key).Scan(&updated)
			if err != nil && err != sql.ErrNoRows {
				return nil, err
			}
			if updated != *c.ExpectedSessionUpdated {
				result["conflict"] = true
				return result, nil
			}
		}
		if c.Kind == "note" && (c.ExpectedNoteUpdated == nil || c.Token == "") {
			return nil, errStudio
		}
		if c.Kind == "note" {
			var current string
			err := tx.QueryRow("SELECT coalesce(data->>'updated','') FROM studio_docs WHERE user_id=$1 AND kind='note' AND key=$2", uid, c.Key).Scan(&current)
			if err != nil && err != sql.ErrNoRows {
				return nil, err
			}
			if current != *c.ExpectedNoteUpdated {
				if c.ConflictKey == "" || c.ConflictKey == "__proto__" || c.ConflictKey == c.Key || len(c.ConflictKey) > 180 {
					return nil, errStudio
				}
				if action == "put" {
					if _, err := tx.Exec("INSERT INTO studio_docs(user_id,kind,key,data) VALUES($1,'note',$2,$3)", uid, c.ConflictKey, string(c.Value)); err != nil {
						return nil, err
					}
				}
				if _, err := tx.Exec("UPDATE studio_receipts SET conflict=true WHERE user_id=$1 AND token=$2", uid, c.Token); err != nil {
					return nil, err
				}
				result["conflict"] = true
				return result, tx.Commit()
			}
		}
		if c.Kind == "rule" {
			if _, err := tx.Exec("DELETE FROM studio_docs WHERE user_id=$1 AND kind='rule_cursor' AND key=$2", uid, c.Key); err != nil {
				return nil, err
			}
		}
		if action == "remove" {
			_, err = tx.Exec("DELETE FROM studio_docs WHERE user_id=$1 AND kind=$2 AND key=$3", uid, c.Kind, c.Key)
			if err == nil && c.Kind == "edition" {
				_, err = tx.Exec("DELETE FROM studio_docs WHERE user_id=$1 AND kind='keep_edition' AND key=$2", uid, c.Key)
			}
			if err == nil && c.Kind == "edition" {
				_, err = tx.Exec("DELETE FROM studio_issues WHERE user_id=$1 AND key=$2", uid, c.Key)
			}
		} else {
			if c.Kind == "snooze" {
				var d struct{ Until time.Time }
				if json.Unmarshal(c.Value, &d) != nil || d.Until.IsZero() {
					return nil, errStudio
				}
			}
			if c.Kind == "progress" {
				var progress struct {
					Percent int
					Updated time.Time
				}
				if json.Unmarshal(c.Value, &progress) != nil || progress.Percent < 0 || progress.Percent > 100 || progress.Updated.IsZero() {
					return nil, errStudio
				}
				res, e := tx.Exec(`INSERT INTO studio_docs(user_id,kind,key,data) VALUES($1,'progress',$2,$3)
                    ON CONFLICT(user_id,kind,key) DO UPDATE SET data=excluded.data,changed=clock_timestamp()
                    WHERE coalesce(studio_docs.data->>'updated','')<excluded.data->>'updated'`, uid, c.Key, string(c.Value))
				if e != nil {
					return nil, e
				}
				n, e := res.RowsAffected()
				if e != nil {
					return nil, e
				}
				result["stale"] = n == 0
			} else {
				err = studioPut(tx, uid, c.Kind, c.Key, c.Value)
			}
		}
	case "state":
		if c.Status != "" && c.Status != "read" && c.Status != "unread" {
			return nil, errStudio
		}
		var id int64
		err = tx.QueryRow(`UPDATE entries SET status=coalesce(nullif($3,'')::entry_status,status),
		 starred=coalesce($4,starred),changed_at=now() WHERE user_id=$1 AND id=$2 RETURNING id`, uid, c.ID, c.Status, c.Starred).Scan(&id)
		if err == sql.ErrNoRows {
			result["missing"] = true
			err = nil
		}
	case "activity":
		if c.Seconds < 0 || c.Seconds > 300 {
			return nil, errStudio
		}
		if c.At.IsZero() || c.At.After(time.Now()) || time.Since(c.At) > 90*24*time.Hour {
			c.At = time.Now()
		}
		_, err = tx.Exec(`INSERT INTO studio_activity SELECT u.id,m.id,dt::date,extract(hour FROM dt)::int,$3,$4,
		 to_jsonb(m)-'text'-'links'-'url'-'canonical'-'digest'-'user_id'-'status'-'starred'
		 FROM studio_entries m JOIN users u ON u.id=m.user_id
		 CROSS JOIN LATERAL (SELECT $5::timestamptz AT TIME ZONE u.timezone AS dt) t
		 WHERE u.id=$1 AND m.id=$2 ON CONFLICT(user_id,day,entry_id,hour)
		 DO UPDATE SET seconds=least(3600,studio_activity.seconds+excluded.seconds),completed=studio_activity.completed OR excluded.completed`, uid, c.ID, c.Seconds, c.Completed, c.At)
	case "undo":
		if _, err := tx.Exec("SELECT pg_advisory_xact_lock($1::bigint)", -uid); err != nil {
			return nil, err
		}
		err = studioUndo(tx, uid, c.ID)
	case "publish":
		if _, err := tx.Exec("SELECT pg_advisory_xact_lock($1::bigint)", -uid); err != nil {
			return nil, err
		}
		key := strconv.FormatInt(time.Now().UnixNano(), 10)
		err = studioPublish(tx, uid, key, c.Title, c.IDs)
		result["key"] = key
	default:
		return nil, errStudio
	}
	if err != nil {
		return nil, err
	}
	return result, tx.Commit()
}

func studioPut(tx *sql.Tx, uid int64, kind, key string, value json.RawMessage) error {
	_, err := tx.Exec(`INSERT INTO studio_docs(user_id,kind,key,data,changed) VALUES($1,$2,$3,$4,clock_timestamp())
	 ON CONFLICT(user_id,kind,key) DO UPDATE SET data=excluded.data,changed=clock_timestamp()`, uid, kind, key, string(value))
	return err
}

func validStudioSession(value json.RawMessage) bool {
	var session struct {
		Budget  int
		Updated time.Time
		Queue   []struct {
			ID      int64
			Minutes int
		}
		Done []int64
	}
	if json.Unmarshal(value, &session) != nil || session.Budget < 1 || session.Budget > 480 || len(session.Queue) == 0 || session.Updated.IsZero() {
		return false
	}
	remaining := session.Budget
	seen := make(map[int64]bool)
	for _, entry := range session.Queue {
		if entry.ID <= 0 || seen[entry.ID] || entry.Minutes < 1 || entry.Minutes > remaining {
			return false
		}
		seen[entry.ID] = true
		remaining -= entry.Minutes
	}
	for _, id := range session.Done {
		if !seen[id] {
			return false
		}
		delete(seen, id)
	}
	return true
}
