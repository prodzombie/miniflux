// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"strconv"
	"strings"
	"testing"
)

func TestStudioIndex(t *testing.T) {
	article := "<p>" + strings.Repeat("prova ", 20) + "</p>"
	canonical, digest, links, text, count := studioIndex("https://SITE.test/report?id=3&utm_source=rss#b",
		article+"<a href='/ref?id=5&amp;utm_medium=email'>More</a><a href='javascript:void(0)'>Invalid</a>")
	if canonical != "https://site.test/report?id=3" || links != `["https://site.test/ref?id=5"]` {
		t.Fatalf("Unexpected URLs: %q, %q", canonical, links)
	}
	if digest == "" || count != 22 || !strings.HasSuffix(text, " More Invalid") {
		t.Fatalf("Unexpected text metadata: %s %d %q", digest, count, text)
	}
	_, other, _, _, _ := studioIndex("", article+"<strong>More</strong> Invalid")
	if digest != other {
		t.Fatal("Inline markup should not change the duplicate fingerprint")
	}
}

func TestStudioIndexBounds(t *testing.T) {
	_, digest, _, text, _ := studioIndex("", strings.Repeat("è", 5000))
	if len([]rune(text)) != 4096 || digest != "" {
		t.Fatal("Preview must use whole characters and short samples must not be matched")
	}
}

func BenchmarkStudioIndex(b *testing.B) {
	content := "<p>" + strings.Repeat("Reading news from the city. ", 20) + "</p><a href='/next'>Continue</a>"
	for _, size := range []int{1000, 10000, 100000} {
		b.Run(strconv.Itoa(size), func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				for i := range size {
					studioIndex("https://example.org/article/"+strconv.Itoa(i), content)
				}
			}
		})
	}
}
