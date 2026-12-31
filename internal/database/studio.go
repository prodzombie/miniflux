// SPDX-License-Identifier: Apache-2.0

package database

import (
	"database/sql"
	_ "embed"
	"fmt"
)

//go:embed studio.sql
var studioSQL string

func migrateStudio(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("CREATE TABLE IF NOT EXISTS studio_schema(version integer PRIMARY KEY, installed timestamptz DEFAULT now()); LOCK TABLE studio_schema IN ACCESS EXCLUSIVE MODE"); err != nil {
		return err
	}
	var version int
	if err := tx.QueryRow("SELECT coalesce(max(version),0) FROM studio_schema").Scan(&version); err != nil {
		return err
	}
	if version == 0 {
		if _, err := tx.Exec(studioSQL); err != nil {
			return fmt.Errorf("reading studio migration: %w", err)
		}
	}
	return tx.Commit()
}
