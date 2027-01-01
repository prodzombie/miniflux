// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package database

import (
	"database/sql"
	_ "embed"
	"fmt"
)

//go:embed studio.sql
var studioSQL string

//go:embed studio_v2.sql
var studioV2SQL string

//go:embed studio_v3.sql
var studioV3SQL string

var studioMigrations = [...]string{studioSQL, studioV2SQL, studioV3SQL}

func migrateStudio(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec("SELECT pg_advisory_xact_lock(0, 1)"); err != nil {
		return err
	}
	if _, err := tx.Exec("CREATE TABLE IF NOT EXISTS studio_schema(version integer PRIMARY KEY, installed timestamptz DEFAULT now())"); err != nil {
		return err
	}
	var version int
	if err := tx.QueryRow("SELECT coalesce(max(version),0) FROM studio_schema").Scan(&version); err != nil {
		return err
	}
	if version > len(studioMigrations) {
		return fmt.Errorf("reading studio schema v%d is newer than supported v%d", version, len(studioMigrations))
	}
	for ; version < len(studioMigrations); version++ {
		if _, err := tx.Exec(studioMigrations[version]); err != nil {
			return fmt.Errorf("reading studio migration v%d: %w", version+1, err)
		}
	}
	return tx.Commit()
}
