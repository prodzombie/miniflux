// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"database/sql"
	"strings"
	"testing"
	"time"
)

func TestStudioRuleFilters(t *testing.T) {
	entry := []byte(`{"feed_id":4,"category_id":3,"minutes":7,"author":"Caffè","title":"Studio","text":"ARTICLE","status":"unread","starred":false,"tags":["Tech"]}`)
	filters := []string{
		`{"field":"minutes","op":"lte","value":"7"}`,
		`{"field":"feed","op":"eq","value":"4"}`,
		`{"field":"category","op":"neq","value":"2"}`,
		`{"field":"author","op":"contains","value":"CAFFÈ"}`,
		`{"field":"title","op":"excludes","value":"reader"}`,
		`{"field":"text","op":"contains","value":"article"}`,
		`{"field":"starred","op":"eq","value":"false"}`,
		`{"field":"status","op":"eq","value":"unread"}`,
		`{"field":"tag","op":"eq","value":"TECH"}`,
	}
	folder := func(op string) []byte {
		return []byte(`{"op":"` + op + `","filters":[` + strings.Join(filters, ",") + `]}`)
	}
	if !studioMatches(folder("and"), entry) {
		t.Fatal("all filters should match")
	}
	filters = append(filters, `{"field":"tag","op":"eq","value":"tec"}`)
	if studioMatches(folder("and"), entry) || !studioMatches(folder("or"), entry) {
		t.Fatal("AND and OR must differ for partial tags")
	}
	if studioMatches([]byte(`{"op":"and","filters":[]}`), entry) {
		t.Fatal("empty filters should not match")
	}
}

func TestStudioRuleAge(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	rule := studioActiveRule{
		studioRule: studioRule{Op: "and", Filters: []studioFilter{{Field: "age", Op: "gte", Value: "0.5"}}},
		activated:  now.Add(-time.Hour), now: now,
	}
	e := studioRuleEntry{Created: now.Add(-12 * time.Hour)}
	if !rule.matches(e, now) || rule.matches(e, now.Add(-time.Second)) {
		t.Fatal("age comparison should use fractional days")
	}
	query, args := rule.candidates(3)
	if len(args) != 2 || !strings.Contains(query, "(true)") {
		t.Fatal("initial age rule should evaluate existing articles")
	}
	rule.cursor = sql.NullTime{Valid: true, Time: now.Add(-time.Minute)}
	query, args = rule.candidates(3)
	if len(args) != 5 || !strings.Contains(query, "e.created BETWEEN $4 AND $5") ||
		args[4] != e.Created || args[3] != e.Created.Add(-3*time.Minute) {
		t.Fatal("subsequent runs should only check new articles and age boundaries")
	}
}

func TestStudioRulePreviewParity(t *testing.T) {
	now := time.Date(2026, 1, 1, 12, 0, 0, 100, time.UTC)
	entry := studioRuleEntry{Created: now.Add(-12*time.Hour + 500*time.Microsecond), Title: "İSTANBUL", Tags: []string{"ΟΣ"}}
	rule := studioRule{Op: "and", Filters: []studioFilter{
		{Field: "age", Op: "gte", Value: "0.5"},
		{Field: "title", Op: "contains", Value: "i\u0307stan"},
		{Field: "tag", Op: "eq", Value: "ος"},
	}}
	if !rule.matches(entry, now) {
		t.Fatal("preview comparison should use browser millisecond precision and Unicode lowercase")
	}
	rule.Op = "or"
	rule.Filters = append(rule.Filters, studioFilter{Field: "invalid", Op: "eq", Value: "value"})
	if rule.matches(entry, now) {
		t.Fatal("an invalid condition must not run a partially valid rule")
	}
}
