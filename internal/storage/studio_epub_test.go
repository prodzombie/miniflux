// SPDX-License-Identifier: Apache-2.0

package storage

import (
    "archive/zip"
    "bytes"
    "encoding/xml"
    "io"
    "strings"
    "testing"
)

func TestStudioEPUB(t *testing.T) {
    items := []studioItem{
        {ID:1, Title:"L'arte & la città", URL:"https://example.com/articles/1", Feed:"Daily", Content:
            `<p onclick="alert(1)">A &amp; B<br><a href="/news">News</a></p>
            <script>bad()</script><a href="javascript:bad()">Click</a>
            <img src="https://example.org/i.png" alt="Cover">
            <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" alt="Dot">`},
        {ID:2, Title:"<Next>", Content:"<em>Chapter two</em>"},
    }
    raw, err := studioEPUB("Paper & ink", items)
    if err != nil {
        t.Fatal(err)
    }
    archive, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
    if err != nil {
        t.Fatal(err)
    }
    if archive.File[0].Name != "mimetype" || archive.File[0].Method != zip.Store {
        t.Fatal("mimetype should be first and uncompressed")
    }
    files := map[string]string{}
    for _, file := range archive.File {
        reader, err := file.Open()
        if err != nil {
            t.Fatal(err)
        }
        data, err := io.ReadAll(reader)
        reader.Close()
        if err != nil {
            t.Fatal(err)
        }
        files[file.Name] = string(data)
        if file.Name != "mimetype" && !strings.HasSuffix(file.Name, ".gif") {
            if err := xml.Unmarshal(data, new(struct{})); err != nil {
                t.Fatalf("%s: %v", file.Name, err)
            }
        }
    }
    if files["mimetype"] != "application/epub+zip" || !strings.Contains(files["META-INF/container.xml"], "EPUB/package.opf") {
        t.Fatal("invalid container")
    }
    opf := files["EPUB/package.opf"]
    nav := files["EPUB/nav.xhtml"]
    if !strings.Contains(opf, "Paper &amp; ink") || !strings.Contains(opf, `properties="nav"`) ||
        !strings.Contains(opf, "image1.gif") || !strings.HasPrefix(files["EPUB/image1.gif"], "GIF89a") {
        t.Fatal("invalid package metadata or resources")
    }
    if !strings.Contains(nav, "&lt;Next&gt;") || !strings.Contains(nav, "chapter2.xhtml") ||
        strings.Index(opf, `idref="chapter1"`) >= strings.Index(opf, `idref="chapter2"`) {
        t.Fatal("invalid navigation or chapter order")
    }
    first := files["EPUB/chapter1.xhtml"]
    for _, marker := range []string{"onclick", "bad()", "javascript:", "example.org"} {
        if strings.Contains(first, marker) {
            t.Fatalf("unexpected %s in %s", marker, first)
        }
    }
    for _, marker := range []string{"A &amp; B<br/>", "https://example.com/news", "Cover", "image1.gif"} {
        if !strings.Contains(first, marker) {
            t.Fatalf("missing %s in %s", marker, first)
        }
    }
    if _, err := studioEPUB("empty", nil); err == nil {
        t.Fatal("empty book should fail")
    }
}
