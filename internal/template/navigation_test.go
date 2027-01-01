// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package template

import (
	"bytes"
	"strings"
	"testing"

	"github.com/PuerkitoBio/goquery"
	"miniflux.app/v2/internal/config"
	"miniflux.app/v2/internal/model"
)

func TestNavigation(t *testing.T) {
	previous := config.Opts
	config.Opts = config.NewConfigOptions()
	t.Cleanup(func() { config.Opts = previous })
	engine := NewEngine("/rss")
	engine.ParseTemplates()
	data := map[string]any{
		"language":        "it_IT",
		"theme":           "system_sans_serif",
		"csrf":            "form_token",
		"user":            &model.User{Username: "Anna", DefaultHomePage: "starred", Timezone: "Europe/Rome"},
		"countUnread":     0,
		"countErrorFeeds": 2,
		"menu":            "unread",
	}
	render := func(name string) *goquery.Document {
		t.Helper()
		output := engine.Render(name+".html", data)
		doc, err := goquery.NewDocumentFromReader(bytes.NewReader(output))
		if err != nil {
			t.Fatal(err)
		}
		return doc
	}
	list := render("unread_entries")
	for _, selector := range []string{
		".primary-nav a[data-page=bookmarks] svg[aria-hidden=true]",
		".brand[href='/rss/starred']",
		".account form[action='/rss/logout'][method=post] input[name=csrf][value=form_token]",
		".primary-nav:not([hidden]) a[aria-current=page][href='/rss/unread']",
		"[data-page=feeds] .feed-errors",
		".unread-hero .unread-counter",
	} {
		if list.Find(selector).Length() != 1 {
			t.Errorf("expected exactly one %s", selector)
		}
	}
	if got := list.Find(".primary-nav a").Length(); got != 4 {
		t.Errorf("expected 4 destinations, got %d", got)
	}
	if list.Find(".unread-categories, [data-action=markPageAsRead]").Length() != 0 {
		t.Error("empty list has actions")
	}
	for _, page := range []string{"unread", "starred", "feeds", "search", "history", "categories", "settings"} {
		if list.Find("[data-page="+page+"]").Length() != 1 {
			t.Errorf("missing or duplicate shortcut for %s", page)
		}
	}
	if !strings.Contains(list.Find(".unread-hero").Text(), "Da leggere") {
		t.Error("missing Italian heading")
	}
	data["countUnread"] = 1
	categories := model.Categories{{ID: 1, Title: "Tutti"}, {ID: 2, Title: "News"}}
	data["categories"] = categories
	data["showOnlyUnreadEntries"] = true
	for _, test := range []struct {
		view, selected string
		category       *model.Category
	}{
		{"unread_entries", "/rss/unread", nil},
		{"category_entries", "/rss/category/1/entries", &categories[0]},
		{"category_entries", "/rss/category/2/entries", &categories[1]},
	} {
		data["category"] = test.category
		filters := render(test.view).Find(".unread-categories")
		if filters.Find("a").Length() != 2 || strings.Count(filters.Text(), "Tutti") != 1 || !strings.Contains(filters.Text(), "News") {
			t.Errorf("unexpected filters on %s: %s", test.selected, filters.Text())
		}
		if got := filters.Find("a[aria-current=page]").AttrOr("href", ""); got != test.selected {
			t.Errorf("selected %q, want %q", got, test.selected)
		}
	}
	delete(data, "category")
	delete(data, "showOnlyUnreadEntries")
	data["menu"] = "feeds"
	feeds := render("feeds")
	if feeds.Find(".feed-list-title a[href='/rss/subscribe']").Length() != 1 ||
		feeds.Find(".feed-subnav details form[action='/rss/feeds/refresh'] input[value=form_token]").Length() != 1 {
		t.Error("adding a feed must be a direct action and refresh must retain its token")
	}
	data["feed"] = &model.Feed{ID: 31, Title: "Demo"}
	data["category"] = &model.Category{ID: 42, Title: "News"}
	data["total"] = 0
	for _, view := range []string{"edit_feed", "category_feeds"} {
		doc := render(view)
		if doc.Find(".feed-subnav details.section-menu [data-confirm]").Length() != 1 {
			t.Errorf("%s must keep its confirmation action in the feed menu", view)
		}
	}
	data["menu"] = "settings"
	data["sessions"] = []model.WebSession{{ID: "this"}, {ID: "other"}}
	data["currentSessionID"] = "this"
	sessions := render("sessions")
	if sessions.Find(".settings-subnav .section-menu > summary").Length() != 1 ||
		sessions.Find(".section-menu > ul a[href='/rss/sessions']").Length() != 1 {
		t.Error("session settings must remain reachable through a native disclosure")
	}
	if sessions.Find(".current-session").Length() != 1 || sessions.Find(".current-session [data-confirm]").Length() != 0 ||
		sessions.Find(".account-record [data-url='/rss/sessions/other/remove']").Length() != 1 {
		t.Error("only other sessions should have a removal action")
	}
	data["apiKeys"] = model.APIKeys{{ID: 9, Description: "Reader", Token: "never-expose"}}
	keys := render("api_keys")
	if strings.Contains(keys.Text(), "never-expose") || keys.Find(".account-record [data-url='/rss/keys/9/delete']").Length() != 1 {
		t.Error("an existing API key should display only its metadata and removal action")
	}
	delete(data, "user")
	login := render("login")
	if login.Find(".account, .bottom-bar").Length() != 0 || login.Find("form[action='/rss/login'] input[name=csrf]").Length() != 1 {
		t.Error("unexpected login navigation or form")
	}
	data["cspNonce"] = "offlineNonce"
	offline := render("offline")
	if offline.Find("link[rel=stylesheet][nonce=offlineNonce]").Length() != 1 || offline.Find("a[href='/rss/unread']").Length() != 1 {
		t.Error("offline page cannot be styled or revisited")
	}
}
