// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package ui // import "miniflux.app/v2/internal/ui"

import (
	"net/http"
	"strconv"
	"strings"

	"miniflux.app/v2/internal/http/request"
	"miniflux.app/v2/internal/http/response"
	"miniflux.app/v2/internal/locale"
	"miniflux.app/v2/internal/mediaproxy"
	"miniflux.app/v2/internal/reader/processor"
	"miniflux.app/v2/internal/reader/sanitizer"
)

func improvesExcerpt(original, extracted string) bool {
	before := strings.Fields(sanitizer.StripTags(original))
	after := strings.Join(strings.Fields(sanitizer.StripTags(extracted)), " ")
	if len(after) <= len(strings.Join(before, " ")) {
		return false
	}
	prefix := strings.TrimRight(strings.Join(before[:min(8, len(before))], " "), "… .")
	return strings.Contains(strings.ToLower(after), strings.ToLower(prefix))
}

func (h *handler) fetchContent(w http.ResponseWriter, r *http.Request) {
	loggedUserID := request.UserID(r)
	entryID := request.RouteInt64Param(r, "entryID")

	entry, err := h.store.NewEntryQueryBuilder(loggedUserID).
		WithEntryIDs(entryID).
		GetEntry()
	if err != nil {
		response.JSONServerError(w, r, err)
		return
	}

	if entry == nil {
		response.JSONNotFound(w, r)
		return
	}

	user, err := h.store.UserByID(loggedUserID)
	if err != nil {
		response.JSONServerError(w, r, err)
		return
	}

	feed, err := h.store.NewFeedQueryBuilder(loggedUserID).
		WithFeedID(entry.FeedID).
		GetFeed()
	if err != nil {
		response.JSONServerError(w, r, err)
		return
	}

	if feed == nil {
		response.JSONNotFound(w, r)
		return
	}

	original := entry.Content
	automatic := r.URL.Query().Has("saved")
	if automatic && (!entry.Starred || feed.Crawler || r.Header.Get("X-Studio-User") != strconv.FormatInt(loggedUserID, 10)) {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if err := processor.ProcessEntryWebPage(feed, entry, user); err != nil {
		if automatic {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		response.JSONServerError(w, r, err)
		return
	}

	if automatic {
		if !improvesExcerpt(original, entry.Content) {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		err = h.store.ExpandSavedEntry(entry, original)
	} else {
		err = h.store.UpdateEntryTitleAndContent(entry)
	}
	if err != nil {
		response.JSONServerError(w, r, err)
		return
	}

	readingTime := locale.NewPrinter(user.Language).Plural("entry.estimated_reading_time", entry.ReadingTime, entry.ReadingTime)

	response.JSON(w, r, map[string]string{"content": mediaproxy.RewriteDocumentWithRelativeProxyURL(entry.Content), "reading_time": readingTime})
}
