// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package ui // import "miniflux.app/v2/internal/ui"

import (
	"net/http"
	"sort"

	"miniflux.app/v2/internal/http/request"
	"miniflux.app/v2/internal/http/response"
	"miniflux.app/v2/internal/model"
	"miniflux.app/v2/internal/ui/view"
)

type feedGroup struct {
	Category *model.Category
	Feeds    model.Feeds
}

func groupFeedsByCategory(feeds model.Feeds) []feedGroup {
	sortedFeeds := append(model.Feeds(nil), feeds...)
	sort.SliceStable(sortedFeeds, func(i, j int) bool {
		left, right := sortedFeeds[i].Category, sortedFeeds[j].Category
		if left == nil || right == nil {
			return left == nil && right != nil
		}
		if left.Title != right.Title {
			return left.Title < right.Title
		}
		return left.ID < right.ID
	})

	groups := make([]feedGroup, 0)
	for _, feed := range sortedFeeds {
		if len(groups) == 0 || categoryID(groups[len(groups)-1].Category) != categoryID(feed.Category) {
			groups = append(groups, feedGroup{Category: feed.Category})
		}
		last := len(groups) - 1
		groups[last].Feeds = append(groups[last].Feeds, feed)
	}

	return groups
}

func categoryID(category *model.Category) int64 {
	if category == nil {
		return 0
	}
	return category.ID
}

func (h *handler) showFeedsPage(w http.ResponseWriter, r *http.Request) {
	user, err := h.store.UserByID(request.UserID(r))
	if err != nil {
		response.HTMLServerError(w, r, err)
		return
	}

	feeds, err := h.store.FeedsWithCounters(user.ID)
	if err != nil {
		response.HTMLServerError(w, r, err)
		return
	}

	view := view.New(h.tpl, r)
	view.Set("feeds", feeds)
	view.Set("feedGroups", groupFeedsByCategory(feeds))
	view.Set("total", len(feeds))
	view.Set("menu", "feeds")
	view.Set("user", user)
	navMetadata, _ := h.store.GetNavMetadata(user.ID)
	view.Set("countUnread", navMetadata.CountUnread)
	view.Set("countErrorFeeds", navMetadata.CountErrorFeeds)

	view.HTML(w, r, "feeds")
}
