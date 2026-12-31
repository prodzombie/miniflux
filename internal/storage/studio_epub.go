// SPDX-License-Identifier: Apache-2.0

package storage

import (
    "archive/zip"
    "bytes"
    "encoding/base64"
    "encoding/xml"
    "errors"
    "fmt"
    "image"
    _ "image/gif"
    _ "image/jpeg"
    _ "image/png"
    "net/url"
    "strings"
    "time"

    "github.com/google/uuid"
    "golang.org/x/net/html"
    "golang.org/x/net/html/atom"
)

type studioItem struct {
    ID int64 `json:"id"`
    Title string `json:"title"`
    Content string `json:"content"`
    URL string `json:"url"`
    Feed string `json:"feed"`
}

const epubMime = "application/epub+zip"

type epubWriter struct {
    archive *zip.Writer
    manifest strings.Builder
    images int
}

func epubText(value string) string {
    var buf bytes.Buffer
    xml.EscapeText(&buf, []byte(value))
    return buf.String()
}

func (book *epubWriter) write(name string, data []byte) error {
    method := uint16(zip.Deflate)
    if name == "mimetype" {
        method = zip.Store
    }
    file, err := book.archive.CreateHeader(&zip.FileHeader{Name:name, Method: method})
    if err != nil {
        return err
    }
    _, err = file.Write(data)
    return err
}

func (book *epubWriter) resource(id, filename, media, props string, data []byte) error {
    fmt.Fprintf(&book.manifest, `<item id="%s" href="%s" media-type="%s"%s/>`, id, filename, media, props)
    return book.write("EPUB/"+filename, data)
}

func (book *epubWriter) embedImage(src string) (string, error) {
    prefix, data, ok := strings.Cut(src, ",")
    if !ok || len(data) > 8<<20 || !strings.HasPrefix(prefix, "data:image/") {
        return "", nil
    }
    raw, err := base64.StdEncoding.DecodeString(data)
    if err != nil {
        return "", nil
    }
    config, format, err := image.DecodeConfig(bytes.NewReader(raw))
    if err != nil || config.Width < 1 || config.Height < 1 || config.Width > 8192 || config.Height > 8192 {
        return "", nil
    }
    if format != "jpeg" && format != "gif" && format != "png" {
        return "", nil
    }
    media := "image/"+format
    if prefix != "data:"+media+";base64" {
        return "", nil
    }
    book.images++
    id := fmt.Sprintf("image%d", book.images)
    name := id+"."+format
    return name, book.resource(id, name, media, "", raw)
}

func epubURL(base *url.URL, raw string) string {
    if raw == "" {
        return ""
    }
    link, err := url.Parse(raw)
    if err != nil {
        return ""
    }
    if base != nil {
        link = base.ResolveReference(link)
    }
    if (link.Scheme == "http" || link.Scheme == "https") && link.Host != "" {
        return epubText(link.String())
    }
    return ""
}

// Emit a limited XHTML vocabulary. Feed HTML can contain arbitrary attributes,
// interactive elements and external resources that have no place in an ebook.
func (book *epubWriter) html(out *strings.Builder, base *url.URL, node *html.Node) error {
    if node.Type == html.TextNode {
        out.WriteString(epubText(node.Data))
        return nil
    }
    if node.Type != html.ElementNode || node.Namespace != "" {
        return nil
    }
    attr := func(key string) string {
        for _, item := range node.Attr {
            if item.Key == key && item.Namespace == "" {
                return item.Val
            }
        }
        return ""
    }
    tag := ""
    switch node.Data {
    case "script", "style", "template", "iframe", "object", "svg", "math", "form":
        return nil
    case "img":
        name, err := book.embedImage(attr("src"))
        if err != nil {
            return err
        }
        alt := epubText(attr("alt"))
        if name != "" {
            fmt.Fprintf(out, `<img src="%s" alt="%s"/>`, name, alt)
        } else {
            out.WriteString(alt)
        }
        return nil
    case "br", "hr":
        fmt.Fprintf(out, "<%s/>", node.Data)
        return nil
    case "a":
        if href := epubURL(base, attr("href")); href != "" {
            tag = "a"
            fmt.Fprintf(out, `<a href="%s">`, href)
        }
    case "p", "div", "span", "em", "strong", "b", "i", "s", "del", "ins", "u", "sup", "sub",
        "h1", "h2", "h3", "h4", "h5", "h6", "ol", "ul", "li", "pre", "code", "blockquote", "q",
        "figure", "figcaption", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption",
        "dl", "dt", "dd", "small", "mark", "cite", "kbd", "samp", "var", "abbr", "time":
        tag = node.Data
        fmt.Fprintf(out, "<%s>", tag)
    }
    for child := node.FirstChild; child != nil; child = child.NextSibling {
        if err := book.html(out, base, child); err != nil {
            return err
        }
    }
    if tag != "" {
        fmt.Fprintf(out, "</%s>", tag)
    }
    return nil
}

func epubPage(title, content string) []byte {
    return []byte(`<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>`+title+`</title></head><body>`+content+`</body></html>`)
}

func (book *epubWriter) chapter(item studioItem, id string) error {
    var content strings.Builder
    title := epubText(item.Title)
    fmt.Fprintf(&content, "<h1>%s</h1>", title)
    feed := epubText(item.Feed)
    if href := epubURL(nil, item.URL); href != "" {
        fmt.Fprintf(&content, `<p><a href="%s">%s</a></p>`, href, feed)
    } else if feed != "" {
        fmt.Fprintf(&content, "<p>%s</p>", feed)
    }
    base, _ := url.Parse(item.URL)
    nodes, err := html.ParseFragment(strings.NewReader(item.Content), &html.Node{Type:html.ElementNode, Data:"body", DataAtom: atom.Body})
    if err != nil {
        return err
    }
    for _, node := range nodes {
        if err := book.html(&content, base, node); err != nil {
            return err
        }
    }
    return book.resource(id, id+".xhtml", "application/xhtml+xml", "", epubPage(title, content.String()))
}

func studioEPUB(title string, items []studioItem) ([]byte, error) {
    if len(items) == 0 || strings.TrimSpace(title) == "" {
        return nil, errors.New("empty EPUB")
    }
    var buf bytes.Buffer
    book := epubWriter{archive:zip.NewWriter(&buf)}
    if err := book.write("mimetype", []byte(epubMime)); err != nil {
        return nil, err
    }
    const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`
    if err := book.write("META-INF/container.xml", []byte(container)); err != nil {
        return nil, err
    }
    var nav, spine strings.Builder
    title = epubText(title)
    fmt.Fprintf(&nav, `<nav epub:type="toc"><h1>%s</h1><ol>`, title)
    for i, item := range items {
        id := fmt.Sprintf("chapter%d", i+1)
        if err := book.chapter(item, id); err != nil {
            return nil, err
        }
        fmt.Fprintf(&nav, `<li><a href="%s.xhtml">%s</a></li>`, id, epubText(item.Title))
        fmt.Fprintf(&spine, `<itemref idref="%s"/>`, id)
    }
    nav.WriteString("</ol></nav>")
    if err := book.resource("nav", "nav.xhtml", "application/xhtml+xml", ` properties="nav"`, epubPage(title, nav.String())); err != nil {
        return nil, err
    }
    opf := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">urn:uuid:%s</dc:identifier>
<dc:title>%s</dc:title><dc:language>und</dc:language>
<meta property="dcterms:modified">%s</meta>
</metadata><manifest>%s</manifest><spine>%s</spine></package>`,
        uuid.NewString(), title, time.Now().UTC().Format("2006-01-02T15:04:05Z"), book.manifest.String(), spine.String())
    if err := book.write("EPUB/package.opf", []byte(opf)); err != nil {
        return nil, err
    }
    if err := book.archive.Close(); err != nil {
        return nil, err
    }
    return buf.Bytes(), nil
}
