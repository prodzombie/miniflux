// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package ui

import (
	"bytes"
	"testing"

	"github.com/PuerkitoBio/goquery"

	"miniflux.app/v2/internal/config"
	"miniflux.app/v2/internal/model"
	"miniflux.app/v2/internal/template"
	"miniflux.app/v2/internal/ui/form"
)

func TestGroupFeedsByCategory(t *testing.T) {
	categories := []*model.Category{
		{ID: 8, Title: "News"},
		{ID: 3, Title: "News"},
		{ID: 5, Title: "Arts"},
	}
	feeds := model.Feeds{
		{ID: 1, Title: "News second", Category: categories[0]},
		{ID: 2, Title: "Arts first", Category: categories[2]},
		{ID: 3, Title: "News first", Category: categories[1]},
		{ID: 4, Title: "News last", Category: categories[0]},
	}

	groups := groupFeedsByCategory(feeds)
	if len(groups) != 3 {
		t.Fatalf("expected 3 category groups, got %d", len(groups))
	}
	if groups[0].Category.Title != "Arts" || len(groups[0].Feeds) != 1 {
		t.Fatalf("unexpected first category group: %#v", groups[0])
	}
	if groups[1].Category.ID != 3 || len(groups[1].Feeds) != 1 {
		t.Fatalf("unexpected second category group: %#v", groups[1])
	}
	if groups[2].Category.ID != 8 || len(groups[2].Feeds) != 2 {
		t.Fatalf("unexpected third category group: %#v", groups[2])
	}
	if groups[2].Feeds[0].ID != 1 || groups[2].Feeds[1].ID != 4 {
		t.Fatalf("feed order within category changed: %#v", groups[2].Feeds)
	}
	if feeds[0].ID != 1 {
		t.Fatalf("input feed order changed: %#v", feeds)
	}
}

func TestFeedManagement(t *testing.T) {
	previous := config.Opts
	config.Opts = config.NewConfigOptions()
	t.Cleanup(func() { config.Opts = previous })
	engine := template.NewEngine("/rss")
	engine.ParseTemplates()
	category := &model.Category{ID: 8, Title: "Tech"}
	feeds := model.Feeds{{ID: 42, Category: category, Title: "Example", SiteURL: "https://example.org", UnreadCount: 1}}
	data := map[string]any{
		"user":            &model.User{ID: 1, Timezone: "UTC", DefaultHomePage: "unread"},
		"language":        "it_IT",
		"theme":           "system_sans_serif",
		"csrf":            "form_token",
		"countErrorFeeds": 0,
		"menu":            "feeds",
		"feeds":           feeds,
		"feedGroups":      groupFeedsByCategory(feeds),
		"total":           len(feeds),
		"category":        category,
		"categories":      model.Categories{*category},
		"form":            &form.SubscriptionForm{CategoryID: 8},
	}
	for _, test := range []struct{ view, selector string }{
		{"feeds", ".feed-category-heading a[href='/rss/category/8/feeds']"},
		{"feeds", ".feed-item .actions-menu form[action='/rss/feed/42/refresh'] input[name=csrf][value=form_token]"},
		{"feeds", ".feed-item [data-confirm][data-url='/rss/feed/42/remove']"},
		{"category_feeds", ".feed-item [data-confirm][data-url='/rss/category/8/feed/42/remove']"},
		{"category_feeds", ".feed-item [data-confirm][data-url='/rss/category/8/feed/42/mark-all-as-read']"},
		{"add_subscription", ".management-form select[name=category_id] option[selected][value='8']"},
		{"add_subscription", ".management-form details:not([open]) input[name=crawler]"},
	} {
		doc, err := goquery.NewDocumentFromReader(bytes.NewReader(engine.Render(test.view+".html", data)))
		if err != nil {
			t.Fatal(err)
		}
		if doc.Find(test.selector).Length() != 1 {
			t.Errorf("%s: expected one %s", test.view, test.selector)
		}
	}
}
