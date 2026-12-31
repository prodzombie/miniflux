// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package static

import (
	"bytes"
	"testing"

	"miniflux.app/v2/internal/model"
)

func TestReaderAssets(t *testing.T) {
	if err := GenerateStylesheetsBundles(); err != nil {
		t.Fatal(err)
	}
	for theme := range model.Themes() {
		bundle := StylesheetBundles[theme+".css"]
		for _, selector := range []string{".primary-nav", ".unread-hero", ".item-preview", ".reader-bar", ".login-form", ".feed-management-list", ".management-form"} {
			if !bytes.Contains(bundle.Data, []byte(selector)) {
				t.Errorf("missing %s from %s", selector, theme)
			}
		}
	}

	for _, enabled := range []bool{false, true} {
		if err := GenerateJavascriptBundles(enabled); err != nil {
			t.Fatal(err)
		}
		if len(JavascriptBundles["app.js"].Data) == 0 || len(JavascriptBundles["service-worker.js"].Data) == 0 {
			t.Fatal("empty JavaScript bundle")
		}
	}
}
