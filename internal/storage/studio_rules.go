// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"golang.org/x/text/cases"
	"golang.org/x/text/language"
)

type studioFilter struct {
	Field string
	Op    string
	Value string
}

type studioRule struct {
	Enabled bool
	Op      string
	Filters []studioFilter
	Action  string
	Value   string
}

type studioRuleEntry struct {
	ID         int64
	FeedID     int64 `json:"feed_id"`
	CategoryID int64 `json:"category_id"`
	Title      string
	Author     string
	Text       string
	Status     string
	Tags       []string
	Starred    bool
	Minutes    int
	Created    time.Time
}

func studioMatches(folder, entry json.RawMessage) bool {
	var rule studioRule
	var e studioRuleEntry
	return json.Unmarshal(folder, &rule) == nil && json.Unmarshal(entry, &e) == nil && rule.matches(e, time.Now())
}

func (r studioRule) matches(e studioRuleEntry, now time.Time) bool {
	if len(r.Filters) == 0 || (r.Op != "and" && r.Op != "or") {
		return false
	}
	result := r.Op == "and"
	for _, filter := range r.Filters {
		matched, valid := filter.matches(e, now)
		if !valid {
			return false
		}
		if matched && r.Op == "or" {
			result = true
		}
		if !matched && r.Op == "and" {
			result = false
		}
	}
	return result
}

func (f studioFilter) matches(e studioRuleEntry, now time.Time) (bool, bool) {
	if f.Value == "" {
		return false, false
	}
	switch f.Field {
	case "age", "minutes":
		limit, err := strconv.ParseFloat(f.Value, 64)
		if err != nil || limit < 0 || math.IsNaN(limit) || math.IsInf(limit, 0) {
			return false, false
		}
		actual := float64(e.Minutes)
		if f.Field == "age" {
			actual = float64(now.UnixMilli()-e.Created.UnixMilli()) / 86400000
		}
		switch f.Op {
		case "gte":
			return actual >= limit, true
		case "lte":
			return actual <= limit, true
		}
	case "author", "text", "title":
		actual := map[string]string{"author": e.Author, "text": e.Text, "title": e.Title}[f.Field]
		lower := cases.Lower(language.Und)
		found := strings.Contains(lower.String(actual), lower.String(f.Value))
		switch f.Op {
		case "contains":
			return found, true
		case "excludes":
			return !found, true
		}
	case "feed", "category", "status", "starred", "tag":
		actual := map[string]string{
			"feed":     strconv.FormatInt(e.FeedID, 10),
			"category": strconv.FormatInt(e.CategoryID, 10),
			"starred":  strconv.FormatBool(e.Starred),
			"status":   e.Status,
		}
		lower := cases.Lower(language.Und)
		value := lower.String(f.Value)
		equal := lower.String(actual[f.Field]) == value
		if f.Field == "tag" {
			for _, tag := range e.Tags {
				if lower.String(tag) == value {
					equal = true
					break
				}
			}
		}
		switch f.Op {
		case "eq":
			return equal, true
		case "neq":
			return !equal, true
		}
	}
	return false, false
}

type studioActiveRule struct {
	studioRule
	key       string
	activated time.Time
	cursor    sql.NullTime
	now       time.Time
}

func (r studioRule) validAction() bool {
	switch r.Action {
	case "read", "star":
		return true
	case "snooze":
		hours, err := strconv.ParseFloat(r.Value, 64)
		return err == nil && hours >= 1 && hours <= 720 && hours == math.Trunc(hours)
	case "notify", "collection":
		return strings.TrimSpace(r.Value) != ""
	}
	return false
}

func studioRunRules(tx *sql.Tx, uid int64) error {
	rows, err := tx.Query(`SELECT d.key,d.data,d.changed,c.changed,statement_timestamp()
        FROM studio_docs d LEFT JOIN studio_docs c ON c.user_id=d.user_id
         AND c.kind='rule_cursor' AND c.key=d.key AND c.changed>=d.changed
        WHERE d.user_id=$1 AND d.kind='rule' AND d.data->'enabled'='true'::jsonb
        ORDER BY d.changed,d.key`, uid)
	if err != nil {
		return err
	}
	defer rows.Close()
	var rules []studioActiveRule
	for rows.Next() {
		var rule studioActiveRule
		var data json.RawMessage
		if err := rows.Scan(&rule.key, &data, &rule.activated, &rule.cursor, &rule.now); err != nil {
			return err
		}
		if json.Unmarshal(data, &rule.studioRule) == nil && rule.Enabled && rule.validAction() {
			rules = append(rules, rule)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, rule := range rules {
		if err := rule.run(tx, uid); err != nil {
			return err
		}
	}
	return nil
}

func (r studioActiveRule) candidates(uid int64) (string, []any) {
	const overlap = 2 * time.Minute
	since := r.activated
	if r.cursor.Valid {
		since = r.cursor.Time.Add(-overlap)
	}
	args := []any{uid, r.key, since, r.activated}
	ranges := []string{"(m.fetched_at >= $3 AND e.created >= $4)"}
	for _, filter := range r.Filters {
		if filter.Field != "age" {
			continue
		}
		if !r.cursor.Valid {
			ranges = []string{"true"}
			args = args[:2]
			break
		}
		ranges[0] = "m.fetched_at >= $3"
		args = args[:3]
		break
	}
	for _, filter := range r.Filters {
		if filter.Field != "age" || !r.cursor.Valid {
			continue
		}
		days, err := strconv.ParseFloat(filter.Value, 64)
		if err != nil || days < 0 || days > 100000 || math.IsNaN(days) {
			continue
		}
		age := time.Duration(days * float64(24*time.Hour))
		args = append(args, since.Add(-age), r.now.Add(-age))
		ranges = append(ranges, fmt.Sprintf("e.created BETWEEN $%d AND $%d", len(args)-1, len(args)))
	}
	return `SELECT to_jsonb(e) FROM studio_entries e
        JOIN studio_metadata m ON m.entry_id=e.id
        WHERE e.user_id=$1 AND (` + strings.Join(ranges, " OR ") + `)
        AND NOT EXISTS (SELECT FROM studio_seen s WHERE s.user_id=$1 AND s.rule_id=$2 AND s.entry_id=e.id)
        ORDER BY e.id`, args
}

func (r studioActiveRule) run(tx *sql.Tx, uid int64) error {
	query, args := r.candidates(uid)
	rows, err := tx.Query(query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	var matches []int64
	for rows.Next() {
		var e studioRuleEntry
		var data json.RawMessage
		if err := rows.Scan(&data); err != nil {
			return err
		}
		if err := json.Unmarshal(data, &e); err != nil {
			return err
		}
		if r.matches(e, r.now) {
			matches = append(matches, e.ID)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range matches {
		if err := r.apply(tx, uid, id); err != nil {
			return err
		}
	}
	_, err = tx.Exec(`INSERT INTO studio_docs(user_id,kind,key,data,changed) VALUES($1,'rule_cursor',$2,'{}',$3)
        ON CONFLICT(user_id,kind,key) DO UPDATE SET changed=excluded.changed`, uid, r.key, r.now)
	return err
}

func (r studioActiveRule) apply(tx *sql.Tx, uid, id int64) error {
	var locked int64
	err := tx.QueryRow(`SELECT id FROM entries WHERE user_id=$1 AND id=$2 FOR UPDATE`, uid, id).Scan(&locked)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	var current json.RawMessage
	err = tx.QueryRow(`SELECT to_jsonb(e) FROM studio_entries e JOIN studio_metadata m ON m.entry_id=e.id
        WHERE e.user_id=$1 AND e.id=$2`, uid, locked).Scan(&current)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	var e studioRuleEntry
	if err := json.Unmarshal(current, &e); err != nil {
		return err
	}
	if !r.matches(e, r.now) {
		return nil
	}
	seen, err := tx.Exec(`INSERT INTO studio_seen(user_id,rule_id,entry_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, uid, r.key, e.ID)
	if err != nil {
		return err
	}
	if count, err := seen.RowsAffected(); err != nil || count == 0 {
		return err
	}
	var before, after, message string
	switch r.Action {
	case "read", "star":
		if r.Action == "read" && e.Status != "unread" || r.Action == "star" && e.Starred {
			return nil
		}
		_, err = tx.Exec(`UPDATE entries SET
            status=CASE WHEN $3='read' THEN 'read'::entry_status ELSE status END,
            starred=coalesce(starred,false) OR $3='star',changed_at=clock_timestamp()
            WHERE user_id=$1 AND id=$2`, uid, e.ID, r.Action)
		if err != nil {
			return err
		}
		err = tx.QueryRow(`SELECT jsonb_build_object('status',status,'starred',starred,'revision',
            (SELECT max(id) FROM studio_history WHERE entry_id=$2))
            FROM entries WHERE user_id=$1 AND id=$2`, uid, e.ID).Scan(&after)
		before = string(studioRuleJSON(map[string]any{"status": e.Status, "starred": e.Starred}))
	case "snooze", "collection":
		var data json.RawMessage
		if r.Action == "snooze" {
			hours, _ := strconv.ParseFloat(r.Value, 64)
			data = studioRuleJSON(map[string]any{"until": r.now.Add(time.Duration(hours) * time.Hour)})
		} else {
			data = studioRuleJSON(map[string]any{"name": r.Value})
		}
		key := strconv.FormatInt(e.ID, 10)
		before = "null"
		var same bool
		err = tx.QueryRow(`SELECT data,data=$4::jsonb FROM studio_docs WHERE user_id=$1 AND kind=$2 AND key=$3 FOR UPDATE`, uid, r.Action, key, string(data)).Scan(&before, &same)
		if err != nil && err != sql.ErrNoRows {
			return err
		}
		if same {
			return nil
		}
		err = tx.QueryRow(`INSERT INTO studio_docs(user_id,kind,key,data) VALUES($1,$2,$3,$4)
            ON CONFLICT(user_id,kind,key) DO UPDATE SET data=excluded.data,changed=clock_timestamp()
            RETURNING jsonb_build_object('data',data,'changed',changed)`, uid, r.Action, key, string(data)).Scan(&after)
	case "notify":
		message = r.Value
		before, after = "null", "null"
	default:
		return nil
	}
	if err != nil {
		return err
	}
	_, err = tx.Exec(`INSERT INTO studio_log(user_id,rule_id,entry_id,title,action,message,before_value,after_value)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, uid, r.key, e.ID, e.Title, r.Action, message, before, after)
	return err
}

func studioRuleJSON(data map[string]any) json.RawMessage {
	raw, _ := json.Marshal(data)
	return raw
}

func studioUndo(tx *sql.Tx, uid, id int64) error {
	var entryID int64
	var action, before, after string
	err := tx.QueryRow(`SELECT entry_id,action,before_value,after_value FROM studio_log
        WHERE user_id=$1 AND id=$2 AND NOT undone FOR UPDATE`, uid, id).Scan(&entryID, &action, &before, &after)
	if err != nil {
		return err
	}
	var result sql.Result
	switch action {
	case "read", "star":
		var locked int64
		if err := tx.QueryRow(`SELECT id FROM entries WHERE user_id=$1 AND id=$2 FOR UPDATE`, uid, entryID).Scan(&locked); err != nil {
			return err
		}
		result, err = tx.Exec(`UPDATE entries SET
            status=CASE WHEN $5='read' THEN ($3::jsonb->>'status')::entry_status ELSE status END,
            starred=CASE WHEN $5='star' THEN ($3::jsonb->>'starred')::boolean ELSE starred END,
            changed_at=clock_timestamp()
            WHERE user_id=$1 AND id=$2
            AND CASE WHEN $4::jsonb ? 'revision' THEN
                CASE WHEN $5='read' THEN status=($4::jsonb->>'status')::entry_status
                    ELSE starred=($4::jsonb->>'starred')::boolean END
                AND NOT EXISTS (SELECT FROM studio_history WHERE entry_id=$2 AND id>($4::jsonb->>'revision')::bigint
                    AND CASE WHEN $5='read' THEN status_changed ELSE starred_changed END)
            ELSE jsonb_build_object('status',status,'starred',starred,'changed',changed_at)=$4::jsonb END`,
			uid, locked, before, after, action)
	case "collection", "snooze":
		key := strconv.FormatInt(entryID, 10)
		if before == "null" {
			result, err = tx.Exec(`DELETE FROM studio_docs WHERE user_id=$1 AND key=$2 AND kind=$3
                AND jsonb_build_object('data',data,'changed',changed)=$4::jsonb`, uid, key, action, after)
		} else {
			result, err = tx.Exec(`UPDATE studio_docs SET data=$5,changed=clock_timestamp()
                WHERE user_id=$1 AND key=$2 AND kind=$3
                AND jsonb_build_object('data',data,'changed',changed)=$4::jsonb`, uid, key, action, after, before)
		}
	case "notify":
	default:
		return errStudio
	}
	if err != nil {
		return err
	}
	if result != nil {
		count, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if count != 1 {
			return errStudio
		}
	}
	_, err = tx.Exec(`UPDATE studio_log SET undone=true WHERE user_id=$1 AND id=$2`, uid, id)
	return err
}
