// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"strconv"
	"testing"
	"time"
)

func TestStudioWorkflow(t *testing.T) {
	dsn := os.Getenv("STUDIO_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no isolated Studio database")
	}
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var database string
	if err := db.QueryRow("SELECT current_database()").Scan(&database); err != nil || database != "studio_smoke" {
		t.Fatal("expected isolated studio_smoke database")
	}
	store := NewStorage(db)
	var uid, id int64
	if err := db.QueryRow("SELECT user_id,id FROM entries WHERE title='Field notes part 3'").Scan(&uid, &id); err != nil {
		t.Fatal(err)
	}
	if _, err := store.indexStudioBatch(); err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := studioItems(tx, uid+1, []int64{id}, ""); err == nil {
		t.Fatal("an edition included another account's entry")
	}
	rule := json.RawMessage(`{"enabled":true,"op":"and","filters":[{"field":"age","op":"gte","value":"0"},{"field":"title","op":"contains","value":"part 3"}],"action":"star"}`)
	if err := studioPut(tx, uid, "rule", "auto", rule); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := studioRunRules(tx, uid); err != nil {
			t.Fatal(err)
		}
	}
	var logID int64
	if err := tx.QueryRow("SELECT id FROM studio_log WHERE user_id=$1 AND entry_id=$2", uid, id).Scan(&logID); err != nil {
		t.Fatal(err)
	}
	if err := studioUndo(tx, uid, logID); err != nil {
		t.Fatal(err)
	}
	var starred bool
	if err := tx.QueryRow("SELECT starred FROM entries WHERE user_id=$1 AND id=$2", uid, id).Scan(&starred); err != nil || starred {
		t.Fatal("undo did not restore the previous star state", err)
	}
	if err := studioPut(tx, uid, "schedule", "edition", json.RawMessage(`{"frequency":"daily","time":"00:00","mode":"balanced","limit":3}`)); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	for i := 0; i < 2; i++ {
		if err := studioSchedule(tx, uid, now); err != nil {
			t.Fatal(err)
		}
	}
	var count int
	if err := tx.QueryRow("SELECT count(*) FROM studio_issues WHERE user_id=$1", uid).Scan(&count); err != nil || count != 1 {
		t.Fatal("expected exactly one issue", count, err)
	}
	key := "daily-" + now.Format(time.DateOnly)
	if _, err := tx.Exec("DELETE FROM studio_docs WHERE user_id=$1 AND kind='edition' AND key=$2", uid, key); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec("DELETE FROM studio_issues WHERE user_id=$1 AND key=$2", uid, key); err != nil {
		t.Fatal(err)
	}
	if err := studioSchedule(tx, uid, now); err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow("SELECT count(*) FROM studio_issues WHERE user_id=$1", uid).Scan(&count); err != nil || count != 0 {
		t.Fatal("a deleted issue must not be published again", count, err)
	}
	if err := studioSchedule(tx, uid, now.AddDate(0, 0, 1)); err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow("SELECT count(*) FROM studio_issues WHERE user_id=$1", uid).Scan(&count); err != nil || count != 1 {
		t.Fatal("deleting an issue must not prevent the next publication", count, err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if _, err := store.StudioRequest(context.Background(), uid, "POST", "state", nil,
		StudioCommand{ID: id, ExpectedUserID: uid + 1, Status: "read"}); err == nil {
		t.Fatal("accepted replay from the wrong account")
	}
	if err := store.CleanStudio(); err != nil {
		t.Fatal(err)
	}
}

func TestStudioUndoTracksOnlyTheAffectedValue(t *testing.T) {
	db := openTestDatabase(t)
	uid, feed := createTestFeed(t, db)
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	var id int64
	if err := tx.QueryRow(`INSERT INTO entries(user_id,feed_id,hash,title,url,published_at,changed_at)
		VALUES($1,$2,'test','test','https://example.org/',now(),now()) RETURNING id`, uid, feed).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO studio_metadata(entry_id,canonical,digest,links,preview,minutes,words)
		VALUES($1,'','','[]','',1,0)`, id); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"read", "star"} {
		rule := json.RawMessage(`{"enabled":true,"op":"and","filters":[{"field":"age","op":"gte","value":"0"}],"action":"` + action + `"}`)
		if err := studioPut(tx, uid, "rule", action, rule); err != nil {
			t.Fatal(err)
		}
	}
	if err := studioRunRules(tx, uid); err != nil {
		t.Fatal(err)
	}
	var readLog, starLog int64
	if err := tx.QueryRow(`SELECT max(id) FILTER (WHERE action='read'),max(id) FILTER (WHERE action='star')
		FROM studio_log WHERE user_id=$1 AND entry_id=$2`, uid, id).Scan(&readLog, &starLog); err != nil {
		t.Fatal(err)
	}
	if err := studioUndo(tx, uid, readLog); err != nil {
		t.Fatal(err)
	}
	var status string
	var starred bool
	if err := tx.QueryRow("SELECT status,starred FROM entries WHERE id=$1", id).Scan(&status, &starred); err != nil || status != "unread" || !starred {
		t.Fatal("undo should preserve the star", status, starred, err)
	}
	for _, value := range []bool{false, true} {
		if _, err := tx.Exec("UPDATE entries SET starred=$1 WHERE id=$2", value, id); err != nil {
			t.Fatal(err)
		}
	}
	if err := studioUndo(tx, uid, starLog); err != errStudio {
		t.Fatal("undo must reject a star changed away and back", err)
	}
}

func TestStudioHistoryStopsAtLastDiscardedRevision(t *testing.T) {
	db := openTestDatabase(t)
	uid, feed := createTestFeed(t, db)
	var id int64
	if err := db.QueryRow(`INSERT INTO entries(user_id,feed_id,hash,title,url,published_at,changed_at,content)
        VALUES($1,$2,'rev','test','https://example.test/',now(),now(),'initial') RETURNING id`, uid, feed).Scan(&id); err != nil {
		t.Fatal(err)
	}
	for i := range 12 {
		if _, err := db.Exec("UPDATE entries SET content=$1 WHERE id=$2", strconv.Itoa(i), id); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`UPDATE studio_history SET until_at=now()-interval '61 days'
		WHERE id=(SELECT min(id) FROM studio_history WHERE entry_id=$1)`, id); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRow("SELECT jsonb_array_length(("+studioHistory+"))", uid, id).Scan(&count); err != nil || count != 12 {
		t.Fatal("expired revisions must be excluded before cleanup", count, err)
	}
	var cutoff time.Time
	if err := db.QueryRow("SELECT until_at FROM studio_history WHERE entry_id=$1 ORDER BY id OFFSET 1 LIMIT 1", id).Scan(&cutoff); err != nil {
		t.Fatal(err)
	}
	if err := NewStorage(db).CleanStudio(); err != nil {
		t.Fatal(err)
	}
	var data json.RawMessage
	if err := db.QueryRow(studioHistory, uid, id).Scan(&data); err != nil {
		t.Fatal(err)
	}
	var versions []struct {
		At      time.Time
		Content string
	}
	if err := json.Unmarshal(data, &versions); err != nil || len(versions) != 11 || !versions[10].At.Equal(cutoff) || versions[10].Content != "1" {
		t.Fatal("incorrect history after pruning", versions, err)
	}
}
