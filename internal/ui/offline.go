// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package ui // import "miniflux.app/v2/internal/ui"

import (
	"net/http"

	"miniflux.app/v2/internal/http/request"
	"miniflux.app/v2/internal/ui/static"
	"miniflux.app/v2/internal/ui/view"
)

func (h *handler) showOfflinePage(w http.ResponseWriter, r *http.Request) {
	view := view.NewPublic(h.tpl, r)
	if r.Header.Get("X-Offline-Shell") != "1" {
		view.Set("offline_user", request.UserID(r))
	}
	view.Set("offline_js_checksum", static.JavascriptBundles["offline-reader.js"].Checksum)
	view.HTML(w, r, "offline")
}
