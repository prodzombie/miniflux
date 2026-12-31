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
	ExpectedUserID      int64   `json:"expected_user_id"`
	ExpectedNoteUpdated *string `json:"expected_note_updated"`
	ConflictKey         string  `json:"conflict_key"`
	ID        int64
	IDs       []int64
	Kind      string
	Key       string
	Value     json.RawMessage
	Token     string
	Title     string
	Status    string
	Starred   *bool
	Seconds   int
	Completed bool
	At        time.Time
}

var errStudio = errors.New("invalid reader operation")

const studioHistory = `WITH versions AS (
 SELECT h.id,h.until_at,h.status,h.starred,
 coalesce((SELECT title FROM studio_history x WHERE x.entry_id=e.id AND x.id>=h.id AND x.title IS NOT NULL ORDER BY x.id LIMIT 1),e.title) AS title,
 coalesce((SELECT content FROM studio_history x WHERE x.entry_id=e.id AND x.id>=h.id AND x.content IS NOT NULL ORDER BY x.id LIMIT 1),e.content) AS content
 FROM entries e JOIN studio_history h ON h.entry_id=e.id WHERE e.user_id=$1 AND e.id=$2
 UNION ALL SELECT NULL,NULL,status,starred,title,content FROM entries WHERE user_id=$1 AND id=$2
) SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.at DESC),'[]') FROM (
 SELECT lag(until_at,1,greatest((SELECT created_at FROM entries WHERE id=$2 AND user_id=$1),(SELECT installed FROM studio_schema WHERE version=1))) OVER(ORDER BY id NULLS LAST) AS at,
 title,content,status,starred FROM versions) r`

const studioPast = `SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') FROM (
 SELECT e.id,coalesce(v.title,e.title) AS title,coalesce(h.status,e.status) AS status,
 coalesce(h.starred,e.starred) AS starred,f.title AS feed,$2::timestamptz AS at
 FROM entries e JOIN feeds f ON f.id=e.feed_id
 LEFT JOIN LATERAL (SELECT status,starred FROM studio_history WHERE entry_id=e.id AND until_at>$2 ORDER BY until_at LIMIT 1) h ON true
 LEFT JOIN LATERAL (SELECT title FROM studio_history WHERE entry_id=e.id AND until_at>$2 AND title IS NOT NULL ORDER BY until_at LIMIT 1) v ON true
 WHERE e.user_id=$1 AND e.created_at<=$2 AND $2>=greatest(now()-interval '60 days',(SELECT installed FROM studio_schema WHERE version=1))
 ORDER BY e.published_at DESC,e.id DESC LIMIT 1000) r`

func (s *Storage) studioRead(ctx context.Context, uid int64, action string, query url.Values) (any, error) {
	id, _ := strconv.ParseInt(query.Get("id"), 10, 64)
	var row *sql.Row
	switch action {
	case "entries":
		cursor, _ := strconv.ParseInt(query.Get("before"), 10, 64)
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(m)-'user_id' ORDER BY m.id DESC),'[]') FROM
		 (SELECT * FROM studio_entries WHERE user_id=$1 AND ($2::bigint=0 OR id<$2) ORDER BY id DESC LIMIT 500) m`, uid, cursor)
	case "latest":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(m)-'user_id'),'[]') FROM
		(SELECT * FROM studio_entries WHERE user_id=$1 AND status='unread' AND NOT hidden AND studio_visible(user_id,id,feed_id)
		ORDER BY published DESC,id DESC LIMIT 50) m`, uid)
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
		 SELECT f.id,f.title,c.title AS category,f.parsing_error_count AS errors,f.parsing_error_msg AS error,
		 f.checked_at AS checked,f.disabled FROM feeds f JOIN categories c ON c.id=f.category_id WHERE f.user_id=$1) r`, uid)
	case "docs":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_object_agg(kind,items),'{}') FROM (
		 SELECT kind,jsonb_object_agg(key,data) items FROM studio_docs WHERE user_id=$1 AND kind!='rule_cursor' GROUP BY kind) d`, uid)
	case "content":
		row = s.db.QueryRowContext(ctx, `SELECT jsonb_build_object('content',content,'id',id,'title',title,'url',url,'status',status,'starred',starred) FROM entries WHERE user_id=$1 AND id=$2`, uid, id)
	case "alerts":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') FROM (
		 SELECT l.id,l.title,l.message,l.entry_id FROM studio_log l JOIN entries e ON e.id=l.entry_id AND e.user_id=l.user_id
		 WHERE l.user_id=$1 AND l.action='notify' AND NOT l.undone AND studio_visible(e.user_id,e.id,e.feed_id)
		 ORDER BY l.id DESC LIMIT 50) r`, uid)
	case "log":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') FROM (SELECT id,title,action,message,created,undone,entry_id FROM studio_log WHERE user_id=$1 ORDER BY id DESC LIMIT 500) r`, uid)
	case "stats":
		row = s.db.QueryRowContext(ctx, `SELECT coalesce(jsonb_agg((to_jsonb(a)-'user_id'-'details')||a.details),'[]') FROM studio_activity a WHERE user_id=$1`, uid)
	case "history":
		row = s.db.QueryRowContext(ctx, studioHistory, uid, id)
	case "past":
		at, err := time.Parse(time.RFC3339, query.Get("at"))
		if err != nil {
			return nil, err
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
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if c.ExpectedUserID != uid {
		return nil, errStudio
	}
	if action == "epub" {
		items, err := studioItems(tx, uid, c.IDs, c.Key)
		if err != nil {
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
		if c.Kind == "note" || c.Kind == "rule" {
			if _, err := tx.Exec("SELECT pg_advisory_xact_lock($1::bigint)", -uid); err != nil {
				return nil, err
			}
		}
		if c.Kind == "note" && c.ExpectedNoteUpdated != nil {
			var current string
			err := tx.QueryRow("SELECT coalesce(data->>'updated','') FROM studio_docs WHERE user_id=$1 AND kind='note' AND key=$2", uid, c.Key).Scan(&current)
			if err != nil && err != sql.ErrNoRows {
				return nil, err
			}
			if current != *c.ExpectedNoteUpdated {
				if c.ConflictKey == "" || len(c.ConflictKey) > 180 {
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
		if action == "remove" {
			_, err = tx.Exec("DELETE FROM studio_docs WHERE user_id=$1 AND kind=$2 AND key=$3", uid, c.Kind, c.Key)
			if err == nil && c.Kind == "rule" {
				_, err = tx.Exec("DELETE FROM studio_docs WHERE user_id=$1 AND kind='rule_cursor' AND key=$2", uid, c.Key)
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
			err = studioPut(tx, uid, c.Kind, c.Key, c.Value)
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
		err = studioUndo(tx, uid, c.ID)
	case "publish":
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
	_, err := tx.Exec(`INSERT INTO studio_docs(user_id,kind,key,data) VALUES($1,$2,$3,$4)
	 ON CONFLICT(user_id,kind,key) DO UPDATE SET data=excluded.data,changed=now()`, uid, kind, key, string(value))
	return err
}
