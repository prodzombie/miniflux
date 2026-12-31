// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestStudioQueryBindsInputAndBoundsPages(t *testing.T) {
	const term = "each user's 50%_share"
	q := studioQuery{Source: "unread", Mode: "balanced", Search: term, Filter: &studioRule{Op: "and", Filters: []studioFilter{{Field: "title", Op: "contains", Value: term}}}}
	stmt, args, err := q.statement(19)
	if err != nil || strings.Contains(stmt, term) || !slices.Contains(args, any(term)) || args[0] != int64(19) || args[len(args)-2] != 500 || !strings.Contains(stmt, "PARTITION BY m.feed_id") {
		t.Fatalf("unbounded or unbound query: %s %v %v", stmt, args, err)
	}
	for _, q := range []studioQuery{
		{Source: "ids", IDs: make([]int64, 501)}, {Source: "all", Limit: 501}, {Source: "all", Offset: -1}, {Source: "rule"},
		{Source: "all", Mode: "unknown"}, {Source: "all", Filter: &studioRule{Op: "and", Filters: []studioFilter{{Field: "not_a_column", Op: "eq", Value: "x"}}}},
	} {
		if _, _, err := q.statement(19); err == nil {
			t.Errorf("accepted invalid query %+v", q)
		}
	}
}

func TestStudioSessionValidatesEveryEstimate(t *testing.T) {
	for _, tc := range []struct {
		queue, done string
		valid       bool
	}{
		{`[{"id":1,"minutes":2},{"id":2,"minutes":3}]`, "[1]", true},
		{`[{"id":1,"minutes":6}]`, "[]", false},
		{`[{"id":1,"minutes":0}]`, "[]", false},
		{`[{"id":1,"minutes":2},{"id":1,"minutes":1}]`, "[]", false},
		{`[{"id":1,"minutes":1}]`, "[2]", false},
		{`[{"id":1,"minutes":1}]`, "[1,1]", false},
	} {
		raw := json.RawMessage(`{"budget":5,"updated":"2026-03-29T01:00:00Z","queue":` + tc.queue + `,"done":` + tc.done + `}`)
		if validStudioSession(raw) != tc.valid {
			t.Errorf("invalid session decision: %s", raw)
		}
	}
}

func TestStudioListsIsolateAccountsAndApplyFiltersBeforePaging(t *testing.T) {
	db := openTestDatabase(t)
	uid, feed := createTestFeed(t, db)
	other, _ := createTestFeed(t, db)
	if _, err := db.Exec(`INSERT INTO entries(user_id,feed_id,hash,title,url,published_at,changed_at,reading_time,tags)
        SELECT $1,$2,n::text,'Example part '||n,'https://example.test/'||n,now()-n*interval '1 minute',now(),1,ARRAY['Books']
        FROM generate_series(1,501) n`, uid, feed); err != nil {
		t.Fatal(err)
	}
	store := NewStorage(db)
	run := func(user int64, q studioQuery) []studioRuleEntry {
		t.Helper()
		data, err := store.studioList(t.Context(), user, q)
		if err != nil {
			t.Fatal(err)
		}
		var rows []studioRuleEntry
		if err := json.Unmarshal(data, &rows); err != nil {
			t.Fatal(err)
		}
		return rows
	}
	q := studioQuery{Source: "unread", Mode: "balanced"}
	rows := run(uid, q)
	if len(rows) != 500 || rows[0].Title != "Example part 1" {
		t.Fatal("unexpected page", len(rows))
	}
	id := rows[0].ID
	if rows := run(other, studioQuery{Source: "ids", IDs: []int64{id}}); len(rows) != 0 {
		t.Fatal("another user's entry was returned")
	}
	q.Filter = &studioRule{Op: "and", Filters: []studioFilter{{Field: "title", Op: "contains", Value: "501"}, {Field: "tag", Op: "eq", Value: "books"}}}
	if rows := run(uid, q); len(rows) != 1 || rows[0].Title != "Example part 501" {
		t.Fatal("filter ran after pagination")
	}
	for _, source := range []string{"series", "duplicates", "nodes", "related", "snooze", "progress", "collection", "all", "read", "starred"} {
		run(uid, studioQuery{Source: source, IDs: []int64{id}, Limit: 1})
	}
}
