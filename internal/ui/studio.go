// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package ui

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"

	"miniflux.app/v2/internal/http/request"
	"miniflux.app/v2/internal/mediaproxy"
	"miniflux.app/v2/internal/storage"
)

func (h *handler) readingStudio(w http.ResponseWriter, r *http.Request) {
	uid := request.UserID(r)
	w.Header().Set("Cache-Control", "private, no-store")
	if uid < 1 || r.Header.Get("X-Studio-User") != strconv.FormatInt(uid, 10) {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	var cmd storage.StudioCommand
	if r.Method == http.MethodPost {
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20))
		if dec.Decode(&cmd) != nil || !errors.Is(dec.Decode(new(any)), io.EOF) {
			http.Error(w, "Bad request", http.StatusBadRequest)
			return
		}
	}
	data, err := h.store.StudioRequest(r.Context(), uid, r.Method, r.PathValue("action"), r.URL.Query(), cmd)
	if err != nil {
		slog.Warn("Reader request rejected", "action", r.PathValue("action"), "error", err)
		http.Error(w, "Cannot complete reader request", http.StatusBadRequest)
		return
	}
	if book, ok := data.([]byte); ok {
		w.Header().Set("Content-Type", "application/epub+zip")
		w.Header().Set("Content-Disposition", "attachment; filename=Miniflux.epub")
		w.Write(book)
		return
	}
	switch r.PathValue("action") {
	case "content", "edition", "history":
		if raw, ok := data.(json.RawMessage); ok {
			data, err = studioMedia(raw)
			if err != nil {
				http.Error(w, "Invalid article content", http.StatusInternalServerError)
				return
			}
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(data)
}

func studioMedia(raw json.RawMessage) (any, error) {
	type article map[string]json.RawMessage
	var items []article
	single := len(raw) > 0 && raw[0] == '{'
	if single {
		items = make([]article, 1)
		if err := json.Unmarshal(raw, &items[0]); err != nil {
			return nil, err
		}
	} else if err := json.Unmarshal(raw, &items); err != nil {
		return nil, err
	}
	for _, item := range items {
		var content string
		if err := json.Unmarshal(item["content"], &content); err != nil {
			return nil, err
		}
		item["content"], _ = json.Marshal(mediaproxy.RewriteDocumentWithRelativeProxyURL(content))
	}
	if single {
		return items[0], nil
	}
	return items, nil
}
