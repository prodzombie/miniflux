// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package template // import "miniflux.app/v2/internal/template"

import (
	"bytes"
	"html"
	"strings"
	"sync"
	"testing"

	"miniflux.app/v2/internal/model"
)

// TestRenderConcurrency renders the same template concurrently in different
// languages. Because Render binds per-request, language-specific functions
// ("t", "plural", "elapsed") onto the template, doing so on a shared template
// while other requests execute it corrupts the output: a request can be served
// another request's language. Each concurrent render must match the output of
// the equivalent sequential render for its language.
func TestRenderConcurrency(t *testing.T) {
	engine := NewEngine("")
	engine.ParseTemplates()

	languages := []string{"en_US", "fr_FR", "de_DE", "es_ES", "pt_BR", "ru_RU", "zh_CN", "it_IT"}

	newData := func(language string) map[string]any {
		return map[string]any{"language": language, "theme": "system_serif"}
	}

	// Establish the expected output for each language sequentially.
	expected := make(map[string][]byte, len(languages))
	for _, language := range languages {
		expected[language] = engine.Render("offline.html", newData(language))
	}

	const iterations = 300

	var wg sync.WaitGroup
	var mu sync.Mutex
	mismatches := make(map[string]int)

	for i := range iterations {
		language := languages[i%len(languages)]
		wg.Add(1)
		go func(language string) {
			defer wg.Done()
			got := engine.Render("offline.html", newData(language))
			if !bytes.Equal(got, expected[language]) {
				mu.Lock()
				mismatches[language]++
				mu.Unlock()
			}
		}(language)
	}
	wg.Wait()

	if len(mismatches) > 0 {
		total := 0
		for _, n := range mismatches {
			total += n
		}
		t.Fatalf("concurrent Render produced wrong output for %d/%d requests (wrong-language translations); per-language mismatches: %v", total, iterations, mismatches)
	}
}

func TestArticleListLinks(t *testing.T) {
	engine := NewEngine("/reader")
	engine.ParseTemplates()
	entry := model.NewEntry()
	entry.ID = 42
	entry.Feed.ID = 7
	entry.Feed.Category.ID = 5
	entry.Title = "A headline"
	entry.Content = "<p>Example &lt;script&gt;</p>"
	entry.ShareCode = "public"
	data := map[string]any{
		"user":             &model.User{EntrySwipe: true},
		"entries":          model.Entries{entry},
		"tagName":          "two words",
		"searchQuery":      "a & b",
		"searchUnreadOnly": true,
	}
	for _, test := range []struct {
		view, path      string
		unread, starred bool
	}{
		{"unread_entries", "/unread/entry/42", true, false},
		{"starred_entries", "/starred/entry/42", false, true},
		{"feed_entries", "/feed/7/entry/42", false, false},
		{"feed_entries", "/unread/feed/7/entry/42", true, false},
		{"category_entries", "/category/5/entry/42", false, false},
		{"category_entries", "/unread/category/5/entry/42", true, false},
		{"category_entries", "/starred/category/5/entry/42", false, true},
		{"tag_entries", "/tags/two%20words/entry/42", false, false},
		{"history_entries", "/history/entry/42", false, false},
		{"shared_entries", "/history/entry/42", false, false},
		{"search", "/search/entry/42?q=a+%26+b&unread=1", true, false},
	} {
		t.Run(test.path, func(t *testing.T) {
			data["showOnlyUnreadEntries"] = test.unread
			data["showOnlyStarredEntries"] = test.starred
			var output bytes.Buffer
			if err := engine.templates[test.view+".html"].ExecuteTemplate(&output, "entry_list", data); err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(output.String(), "Example &lt;script&gt;") {
				t.Error("Preview must be escaped")
			}
			rendered := html.UnescapeString(output.String())
			for _, want := range []string{
				`href="/reader` + test.path + `"`,
				`href="/reader/share/public"`,
				`data-url="/reader/entry/unshare/42"`,
				`data-toggle-starred="true"`,
				`data-toggle-status="true"`,
				`entry-swipe`,
			} {
				if !strings.Contains(rendered, want) {
					t.Errorf("Missing %q in %s", want, rendered)
				}
			}
		})
	}
}

func TestUnreadCategoryNavigation(t *testing.T) {
	engine := NewEngine("")
	engine.ParseTemplates()
	categories := model.Categories{
		{ID: 1, Title: "News"},
		{ID: 2, Title: "Private", HideGlobally: true},
	}
	data := map[string]any{
		"categories":            categories,
		"countUnread":           37,
		"total":                 4,
		"showOnlyUnreadEntries": true,
	}
	for _, test := range []struct {
		view            string
		category        *model.Category
		selected, count string
	}{
		{"unread_entries", nil, `href="/unread" aria-current="page"`, `class="unread-counter">37`},
		{"category_entries", &categories[0], `href="/category/1/entries" dir="auto" aria-current="page"`, `class="category-unread-counter">4`},
		{"category_entries", &categories[1], `href="/category/2/entries" dir="auto" aria-current="page"`, `class="category-unread-counter">4`},
	} {
		t.Run(test.selected, func(t *testing.T) {
			data["category"] = test.category
			var output bytes.Buffer
			if err := engine.templates[test.view+".html"].ExecuteTemplate(&output, "page_header", data); err != nil {
				t.Fatal(err)
			}
			rendered := output.String()
			if !strings.Contains(rendered, test.selected) || !strings.Contains(rendered, test.count) {
				t.Errorf("Unexpected selection or count in %s", rendered)
			}
			if !strings.Contains(rendered, `href="/category/1/entries"`) {
				t.Error("Missing visible category")
			}
			if strings.Contains(rendered, `href="/category/2/entries"`) != (test.category == &categories[1]) {
				t.Error("Hidden category should only appear when selected")
			}
		})
	}
}

func TestRecentHistoryOnEmptyUnreadPage(t *testing.T) {
	engine := NewEngine("")
	engine.ParseTemplates()
	entry := model.NewEntry()
	entry.ID = 42
	entry.Title = "A headline"
	data := map[string]any{
		"user":          &model.User{},
		"entries":       model.Entries{entry},
		"categories":    model.Categories{{ID: 1, Title: "All"}},
		"countUnread":   0,
		"recentHistory": true,
		"menu":          "unread",
		"language":      "en_US",
	}
	var output bytes.Buffer
	if err := engine.templates["unread_entries.html"].ExecuteTemplate(&output, "page_header", data); err != nil {
		t.Fatal(err)
	}
	if err := engine.templates["unread_entries.html"].ExecuteTemplate(&output, "content", data); err != nil {
		t.Fatal(err)
	}
	rendered := output.String()
	for _, want := range []string{
		`data-recent-history`,
		`href="/history/entry/42"`,
		`href="/history"`,
		`class="unread-counter">0`,
	} {
		if !strings.Contains(rendered, want) {
			t.Errorf("Missing %q in %s", want, rendered)
		}
	}
	for _, unwanted := range []string{"unread-categories", "hide-read-items", "markPageAsRead", "pagination"} {
		if strings.Contains(rendered, unwanted) {
			t.Errorf("Unexpected %q in recent history", unwanted)
		}
	}
}
