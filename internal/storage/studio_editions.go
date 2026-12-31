// SPDX-License-Identifier: Apache-2.0

package storage

import (
    "database/sql"
    "encoding/json"
    "errors"
    "strings"
    "time"

    "github.com/lib/pq"
)

// A published edition is a snapshot. Later changes to the feed, article or
// reading state do not affect its contents or the exported book.
func studioItems(tx *sql.Tx, uid int64, ids []int64, key string) ([]studioItem, error) {
    var items []studioItem
    if key != "" {
        var raw []byte
        err := tx.QueryRow("SELECT items FROM studio_issues WHERE user_id=$1 AND key=$2", uid, key).Scan(&raw)
        if err != nil {
            return nil, err
        }
        err = json.Unmarshal(raw, &items)
        return items, err
    }
    if len(ids) == 0 || len(ids) > 1000 {
        return nil, errStudio
    }
    rows, err := tx.Query(`SELECT e.id,e.title,coalesce(e.content,''),e.url,f.title
        FROM unnest($2::bigint[]) WITH ORDINALITY AS requested(id,position)
        JOIN entries e ON e.id=requested.id AND e.user_id=$1
        JOIN feeds f ON f.id=e.feed_id AND f.user_id=$1
        ORDER BY requested.position`, uid, pq.Array(ids))
    if err != nil {
        return nil, err
    }
    defer rows.Close()
    for rows.Next() {
        var item studioItem
        if err := rows.Scan(&item.ID, &item.Title, &item.Content, &item.URL, &item.Feed); err != nil {
            return nil, err
        }
        items = append(items, item)
    }
    if err := rows.Err(); err != nil {
        return nil, err
    }
    if len(items) != len(ids) {
        return nil, errStudio
    }
    return items, nil
}

func studioPublish(tx *sql.Tx, uid int64, key, title string, ids []int64) error {
    if len(ids) > 100 || strings.TrimSpace(title) == "" || key == "" {
        return errStudio
    }
    items, err := studioItems(tx, uid, ids, "")
    if err != nil {
        return err
    }
    raw, err := json.Marshal(items)
    if err != nil {
        return err
    }
    result, err := tx.Exec(`INSERT INTO studio_issues(user_id,key,items) VALUES($1,$2,$3)
        ON CONFLICT DO NOTHING`, uid, key, string(raw))
    if err != nil {
        return err
    }
    n, err := result.RowsAffected()
    if err != nil || n == 0 {
        return err
    }
    doc, err := json.Marshal(map[string]any{"title":title, "created":time.Now().UTC(), "ids":ids})
    if err != nil {
        return err
    }
    return studioPut(tx, uid, "edition", key, doc)
}

type studioEditionConfig struct {
    Frequency string `json:"frequency"`
    Time string `json:"time"`
    CategoryID int64 `json:"category_id"`
    Folder string `json:"folder"`
    Mode string `json:"mode"`
    Limit int `json:"limit"`
}

func (config studioEditionConfig) issueKey(now time.Time) string {
    if config.Frequency != "daily" && (config.Frequency != "weekly" || now.Weekday() != time.Monday) {
        return ""
    }
    clock, err := time.Parse("15:04", config.Time)
    if err != nil || clock.Format("15:04") != config.Time || now.Format("15:04") < config.Time {
        return ""
    }
    if config.Limit < 1 || config.Limit > 100 || config.CategoryID < 0 {
        return ""
    }
    return config.Frequency+"-"+now.Format(time.DateOnly)
}

func studioSchedule(tx *sql.Tx, uid int64, now time.Time) error {
    var raw []byte
    err := tx.QueryRow("SELECT data FROM studio_docs WHERE user_id=$1 AND kind='schedule' AND key='edition'", uid).Scan(&raw)
    if errors.Is(err, sql.ErrNoRows) {
        return nil
    }
    if err != nil {
        return err
    }
    var config studioEditionConfig
    if json.Unmarshal(raw, &config) != nil {
        return nil
    }
    key := config.issueKey(now)
    if key == "" {
        return nil
    }
    var exists bool
    if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM studio_issues WHERE user_id=$1 AND key=$2)", uid, key).Scan(&exists); err != nil || exists {
        return err
    }
    var folder json.RawMessage
    if config.Folder != "" {
        err := tx.QueryRow("SELECT data FROM studio_docs WHERE user_id=$1 AND kind='folder' AND key=$2", uid, config.Folder).Scan(&folder)
        if errors.Is(err, sql.ErrNoRows) {
            return nil
        }
        if err != nil {
            return err
        }
    }
    ids, err := studioEditionIDs(tx, uid, config, folder)
    if err != nil || len(ids) == 0 {
        return err
    }
    return studioPublish(tx, uid, key, now.Format(time.DateOnly), ids)
}

// Keep the same feed rotation as the interactive edition builder, with feeds
// ordered by their newest matching article.
type studioEditionQueue struct {
    feeds []int64
    articles map[int64][]int64
}

func (queue *studioEditionQueue) add(feed, id int64) {
    if queue.articles == nil {
        queue.articles = make(map[int64][]int64)
    }
    if len(queue.articles[feed]) == 0 {
        queue.feeds = append(queue.feeds, feed)
    }
    queue.articles[feed] = append(queue.articles[feed], id)
}

func (queue *studioEditionQueue) first(limit int) []int64 {
    ids := make([]int64, 0, limit)
    for round := 0; len(ids) < limit; round++ {
        count := len(ids)
        for _, feed := range queue.feeds {
            if group := queue.articles[feed]; round < len(group) {
                ids = append(ids, group[round])
                if len(ids) == limit {
                    break
                }
            }
        }
        if len(ids) == count {
            break
        }
    }
    return ids
}

func studioEditionIDs(tx *sql.Tx, uid int64, config studioEditionConfig, folder json.RawMessage) ([]int64, error) {
    order := "m.published DESC,m.id DESC"
    join := ""
    switch config.Mode {
    case "rare":
        join = ` LEFT JOIN (SELECT feed_id,count(*) AS reads FROM entries
            WHERE user_id=$1 AND status='read' GROUP BY feed_id) r ON r.feed_id=m.feed_id `
        order = "coalesce(r.reads,0),"+order
    case "short":
        order = "m.minutes,"+order
    case "random":
        order = "random()"
    case "chronological", "balanced":
    default:
        return nil, nil
    }
    query := `SELECT m.id,m.feed_id,CASE WHEN $3::boolean THEN to_jsonb(m) END
        FROM studio_entries m`+join+`
        WHERE m.user_id=$1 AND m.status='unread' AND NOT m.hidden
        AND ($2::bigint=0 OR m.category_id=$2)
        AND studio_visible(m.user_id,m.id,m.feed_id)
        ORDER BY `+order
    rows, err := tx.Query(query, uid, config.CategoryID, folder != nil)
    if err != nil {
        return nil, err
    }
    defer rows.Close()
    var ids []int64
    var queue studioEditionQueue
    for rows.Next() {
        var id, feed int64
        var entry []byte
        if err := rows.Scan(&id, &feed, &entry); err != nil {
            return nil, err
        }
        if folder != nil && !studioMatches(folder, entry) {
            continue
        }
        if config.Mode == "balanced" {
            if len(queue.articles[feed]) < config.Limit {
                queue.add(feed, id)
            }
            if len(queue.feeds) == config.Limit {
                break
            }
        } else {
            ids = append(ids, id)
            if len(ids) == config.Limit {
                break
            }
        }
    }
    if err := rows.Err(); err != nil {
        return nil, err
    }
    if config.Mode == "balanced" {
        return queue.first(config.Limit), nil
    }
    return ids, nil
}
