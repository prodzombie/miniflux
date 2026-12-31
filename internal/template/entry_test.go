// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package template // import "miniflux.app/v2/internal/template"

import (
	"bytes"
	"testing"

	"miniflux.app/v2/internal/config"
	"miniflux.app/v2/internal/model"

	"github.com/PuerkitoBio/goquery"
)

func TestEntryReader(t *testing.T) {
	previousOptions := config.Opts
	config.Opts = config.NewConfigOptions()
	t.Cleanup(func() { config.Opts = previousOptions })

	engine := NewEngine("/reader")
	engine.ParseTemplates()
	entry := model.NewEntry()
	entry.ID = 42
	entry.Title = "Episode"
	entry.URL = "https://example.org/episode"
	entry.Content = "<p>Episode notes</p>"
	entry.Feed.SiteURL = "https://example.org"
	entry.Enclosures = model.EnclosureList{{ID: 1, URL: "https://example.org/audio.mp3", MimeType: "audio/mpeg"}}
	data := map[string]any{
		"entry":    entry,
		"language": "en_US",
		"theme":    "system_serif",
	}
	render := func(t *testing.T) *goquery.Document {
		t.Helper()
		page, err := goquery.NewDocumentFromReader(bytes.NewReader(engine.Render("entry.html", data)))
		if err != nil {
			t.Fatal(err)
		}
		return page
	}

	t.Run("public share", func(t *testing.T) {
		page := render(t)
		if page.Find(".entry-content audio[controls], .entry-content p, .entry-enclosures a").Length() != 3 {
			t.Fatal("missing article content or attachments")
		}
		if page.Find(".entry nav, [data-save-url], [data-last-position], [data-toggle-status], [data-toggle-starred]").Length() != 0 {
			t.Fatal("public share includes account actions")
		}
	})

	t.Run("authenticated search", func(t *testing.T) {
		data["countUnread"] = 1
		data["countErrorFeeds"] = 0
		data["user"] = &model.User{Timezone: "UTC", GestureNav: "swipe"}
		data["nextEntry"] = &model.Entry{Title: "Next episode"}
		data["nextEntryRoute"] = "/reader/search/entry/43"
		data["searchQuery"] = "two words"
		data["searchUnreadOnly"] = true
		page := render(t)
		for _, selector := range []string{
			".entry-header > h1 > a",
			".entry-content.gesture-nav-swipe audio[data-save-url]",
			".entry .reader-bar > [data-reader-back][href='/reader/unread']",
			".entry .reader-bar > [data-toggle-starred]",
			".entry .reader-bar > .reader-previous[disabled]",
			".entry .reader-bar > [data-page=next][href='/reader/search/entry/43?q=two+words&unread=1']",
			".entry .reader-bar > details.actions-menu > ul [data-toggle-status]",
			".entry .reader-bar > details.actions-menu > ul [data-fetch-content-entry]",
			".entry .reader-bar > details.actions-menu > ul form[action='/reader/entry/share/42']",
		} {
			if page.Find(selector).Length() != 1 {
				t.Errorf("expected one %s", selector)
			}
		}
	})
}
