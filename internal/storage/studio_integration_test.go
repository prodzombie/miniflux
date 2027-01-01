// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"encoding/json"
	"net/url"
	"strconv"
	"testing"
	"time"
)

func TestReaderLibrary(t *testing.T) {
	db := openTestDatabase(t)
	uid, feed := createTestFeed(t, db)
	other := createTestUser(t, db)
	s := NewStorage(db)
	if _, err := db.Exec(`INSERT INTO entries(user_id,feed_id,hash,title,url,published_at,created_at,changed_at,starred)
 SELECT $1,$2,n::text,n::text,'https://example.org/',now()+n*interval '1 minute',now()-interval '10 days',now(),n=1 FROM generate_series(1,54) n`, uid, feed); err != nil {
		t.Fatal(err)
	}
	var id, third int64
	if err := db.QueryRow("SELECT min(id)+1,min(id)+2 FROM entries WHERE user_id=$1", uid).Scan(&id, &third); err != nil {
		t.Fatal(err)
	}
	post := func(c StudioCommand) {
		c.ExpectedUserID = uid
		for range 2 {
			if _, err := s.StudioRequest(t.Context(), uid, "POST", "put", nil, c); err != nil {
				t.Fatal(err)
			}
		}
	}
	doc, _ := json.Marshal(map[string]any{"entry_id": id, "quote": "hello", "updated": time.Now()})
	post(StudioCommand{Kind: "bookmark", Key: "b", Token: "one", Value: doc})
	post(StudioCommand{Kind: "progress", Key: strconv.FormatInt(third, 10), Token: "two", Value: json.RawMessage(`{"percent":12,"updated":"2026-01-02T00:00:00Z"}`)})
	for user, count := range map[int64]int{uid: 53, other: 0} {
		data, err := s.studioRead(t.Context(), user, "library", nil)
		if err != nil {
			t.Fatal(err)
		}
		var entries []struct{ ID int64 }
		if err = json.Unmarshal(data.(json.RawMessage), &entries); err != nil || len(entries) != count {
			t.Fatal(err, len(entries))
		}
	}
	if _, err := s.ArchiveEntries("unread", 24*time.Hour, 100); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM entries WHERE user_id=$1", uid).Scan(&count); err != nil || count != 3 {
		t.Fatal(count, err)
	}
}

func TestPurgeReaderNotes(t *testing.T) {
	db := openTestDatabase(t)
	uid, other := createTestUser(t, db), createTestUser(t, db)
	if _, err := db.Exec(`INSERT INTO studio_docs(user_id,kind,key,data) VALUES ($1,'note','one','{}'),($2,'note','one','{}'),($1,'bookmark','one','{}')`, uid, other); err != nil {
		t.Fatal(err)
	}
	var username string
	if err := db.QueryRow("SELECT username FROM users WHERE id=$1", uid).Scan(&username); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := NewStorage(db).PurgeReaderNotes(username); err != nil {
			t.Fatal(err)
		}
	}
	var ok bool
	if err := db.QueryRow(`SELECT count(*)=3 AND count(*) FILTER(WHERE user_id=$1 AND kind IN ('bookmark','purge_notes'))=2 AND count(*) FILTER(WHERE user_id=$2 AND kind='note')=1 FROM studio_docs WHERE user_id IN ($1,$2)`, uid, other).Scan(&ok); err != nil || !ok {
		t.Fatal(err, ok)
	}
}

func TestReaderStatistics(t *testing.T) {
	db := openTestDatabase(t)
	uid, feed := createTestFeed(t, db)
	other := createTestUser(t, db)
	s := NewStorage(db)
	if _, err := db.Exec("UPDATE users SET timezone='Europe/Rome' WHERE id=$1", uid); err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := db.QueryRow(`INSERT INTO entries(user_id,feed_id,hash,title,url,published_at,created_at,changed_at)
        VALUES($1,$2,'test','Story','https://example.org/',now(),now(),now()) RETURNING id`, uid, feed).Scan(&id); err != nil {
		t.Fatal(err)
	}
	command := StudioCommand{ID: id, ExpectedUserID: uid, Seconds: 10, Words: 345, Completed: true, Token: "offline", At: time.Date(2024, 12, 31, 23, 30, 0, 0, time.UTC)}
	for _, token := range []string{"offline", "offline", "later"} {
		command.Token = token
		if _, err := s.StudioRequest(t.Context(), uid, "POST", "activity", nil, command); err != nil {
			t.Fatal(err)
		}
		command.Completed = false
	}
	for _, tc := range []struct {
		user   int64
		period string
		want   int
	}{{uid, "2025-01", 1}, {uid, "2025", 1}, {uid, "2024", 0}, {other, "2025", 0}} {
		result, err := s.studioRead(t.Context(), tc.user, "stats", url.Values{"period": {tc.period}})
		if err != nil {
			t.Fatal(err)
		}
		var rows []struct {
			Seconds, Words int
			Completed      bool
			Day            string
		}
		if err := json.Unmarshal(result.(json.RawMessage), &rows); err != nil || len(rows) != tc.want {
			t.Fatal(err, rows)
		}
		for _, row := range rows {
			if row.Seconds != 20 || row.Words != 345 || !row.Completed || row.Day != "2025-01-01" {
				t.Fatal(row)
			}
		}
	}
}
