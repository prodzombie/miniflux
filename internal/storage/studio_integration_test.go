// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"testing"
	"time"
)

// Runs only against the throwaway smoke database created by the Mac runner.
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
	for i := 0; i < 2; i++ {
		if err := studioSchedule(tx, uid, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	var count int
	if err := tx.QueryRow("SELECT count(*) FROM studio_issues WHERE user_id=$1", uid).Scan(&count); err != nil || count != 1 {
		t.Fatal("expected exactly one issue", count, err)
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
