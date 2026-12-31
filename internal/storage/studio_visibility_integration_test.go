// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"slices"
	"testing"
	"time"
)

func TestStudioUnreadVisibility(t *testing.T) {
	db := openTestDatabase(t)
	store := NewStorage(db)
	uid, feed := createTestFeed(t, db)
	var category int64
	if err := db.QueryRow("SELECT category_id FROM feeds WHERE id=$1", feed).Scan(&category); err != nil {
		t.Fatal(err)
	}
	rows, err := db.Query(`INSERT INTO entries(user_id,feed_id,hash,title,url,published_at,changed_at)
		SELECT $1,$2,n::text,n::text,'https://example.org/'||n,now(),now() FROM generate_series(1,3) n
		RETURNING id`, uid, feed)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	slices.Sort(ids)
	if _, err := db.Exec(`INSERT INTO studio_docs(user_id,kind,key,data) VALUES
		($1,'snooze',$2::text,jsonb_build_object('until',now()+interval '1 hour')),
		($1,'snooze',$3::text,'{"until":"invalid"}')`, uid, ids[1], ids[2]); err != nil {
		t.Fatal(err)
	}
	visible, err := store.NewEntryQueryBuilder(uid).WithStudioVisibility().WithSorting("id", "asc").GetEntryIDs()
	if err != nil || !slices.Equal(visible, []int64{ids[0], ids[2]}) {
		t.Fatal("unexpected visible articles", visible, err)
	}
	_, next, err := store.NewEntryPaginationBuilder(uid, ids[0], "created_at", "desc").WithStudioVisibility().Entries()
	if err != nil || next == nil || next.ID != ids[2] {
		t.Fatal("pagination should skip the snooze", next, err)
	}
	if err := store.MarkVisibleCategoryAsRead(uid, category, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	unread, err := store.NewEntryQueryBuilder(uid).WithStatuses("unread").GetEntryIDs()
	if err != nil || !slices.Equal(unread, []int64{ids[1]}) {
		t.Fatal("expected only the snoozed article to remain unread", unread, err)
	}
	if err := store.MarkCategoryAsRead(uid, category, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	unread, err = store.NewEntryQueryBuilder(uid).WithStatuses("unread").GetEntryIDs()
	if err != nil || len(unread) != 0 {
		t.Fatal("the public category action must include all articles", unread, err)
	}
}

func TestStudioArchiveSelections(t *testing.T) {
	db := openTestDatabase(t)
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`
		CREATE TEMP TABLE entries (LIKE entries INCLUDING DEFAULTS);
		CREATE TEMP TABLE entry_tombstones (LIKE entry_tombstones INCLUDING ALL);
		CREATE TEMP TABLE studio_docs (LIKE studio_docs INCLUDING DEFAULTS);
		INSERT INTO entries (id,user_id,feed_id,hash,title,url,published_at,created_at,changed_at)
		SELECT n,1,1,n::text,n::text,'https://example.org/'||n,now(),now()-interval '10 days',now()
		FROM generate_series(1,6) n;
		INSERT INTO studio_docs(user_id,kind,key,data) VALUES
		(1,'session','active','{"queue":[{"id":1,"minutes":2}]}'),
		(1,'session','finished','{"finished":true,"queue":[{"id":2}]}'),
		(1,'series','saved','{"ids":[3]}'),
		(2,'series','other','{"ids":[4]}'),
		(1,'pin','5','true'),
		(1,'snooze','6','{"until":"invalid"}');
	`); err != nil {
		t.Fatal(err)
	}
	count, err := NewStorage(db).ArchiveEntries("unread", 24*time.Hour, 10)
	if err != nil || count != 3 {
		t.Fatal("expected only unprotected entries to expire", count, err)
	}
	var kept string
	if err := db.QueryRow("SELECT string_agg(id::text,',' ORDER BY id) FROM entries").Scan(&kept); err != nil || kept != "1,3,5" {
		t.Fatal("unexpected retained entries", kept, err)
	}
}
