// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package ui

import "testing"

func TestExpandOnlyMatchingExcerpts(t *testing.T) {
	for body, expected := range map[string]bool{
		"<p>Una storia</p> di mare e di montagna.": true,
		"": false, "Una storia": false,
		"Sign up for a free account to read the full article": false,
	} {
		if improvesExcerpt("<p>Una storia…</p>", body) != expected {
			t.Error(body)
		}
	}
}
