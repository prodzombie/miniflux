// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package ui

import (
	"bytes"
	"encoding/json"
	"testing"

	"miniflux.app/v2/internal/config"
)

func TestStudioMediaProxiesArchivedImages(t *testing.T) {
	old := config.Opts
	t.Cleanup(func() { config.Opts = old })
	t.Setenv("MEDIA_PROXY_MODE", "all")
	t.Setenv("MEDIA_PROXY_RESOURCE_TYPES", "image")
	t.Setenv("MEDIA_PROXY_PRIVATE_KEY", "test")
	opts, err := config.NewConfigParser().ParseEnvironmentVariables()
	if err != nil {
		t.Fatal(err)
	}
	config.Opts = opts
	const article = `{"id":9007199254740993,"content":"<img src='https://example.org/a.png'>"}`
	for _, raw := range []string{article, "[" + article + "]"} {
		result, err := studioMedia(json.RawMessage(raw))
		if err != nil {
			t.Fatal(err)
		}
		data, err := json.Marshal(result)
		if err != nil || bytes.Contains(data, []byte("example.org")) || !bytes.Contains(data, []byte("/proxy/")) || !bytes.Contains(data, []byte("9007199254740993")) {
			t.Fatalf("unexpected media payload %s: %v", data, err)
		}
	}
}
