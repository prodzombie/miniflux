// SPDX-License-Identifier: Apache-2.0

package storage

import (
    "slices"
    "testing"
    "time"
)

func TestStudioEditionSchedule(t *testing.T) {
    zone := time.FixedZone("local", 2*60*60)
    monday := time.Date(2026, 6, 1, 7, 0, 0, 0, zone)
    config := studioEditionConfig{Frequency:"weekly", Time:"07:00", Limit:20}
    if config.issueKey(monday.Add(-time.Minute)) != "" || config.issueKey(monday.AddDate(0,0,1)) != "" {
        t.Fatal("weekly issue before scheduled minute or on a different weekday")
    }
    for _, now := range []time.Time{monday, monday.Add(time.Minute), monday.Add(time.Hour)} {
        if key := config.issueKey(now); key != "weekly-2026-06-01" {
            t.Fatalf("unexpected key: %s", key)
        }
    }
    config.Frequency = "daily"
    if key := config.issueKey(monday.AddDate(0,0,1)); key != "daily-2026-06-02" {
        t.Fatalf("unexpected daily key: %s", key)
    }
    config.Frequency = "off"
    if config.issueKey(monday) != "" {
        t.Fatal("disabled schedule")
    }
    config.Frequency = "daily"
    config.Time = "25:00"
    if config.issueKey(monday) != "" {
        t.Fatal("invalid time")
    }
}

func TestStudioEditionFeedOrder(t *testing.T) {
    var queue studioEditionQueue
    queue.add(5, 90)
    queue.add(5, 89)
    queue.add(2, 88)
    queue.add(7, 87)
    queue.add(7, 86)
    queue.add(5, 85)
    if ids := queue.first(4); !slices.Equal(ids, []int64{90,88,87,89}) {
        t.Fatalf("unexpected limited order: %v", ids)
    }
    if ids := queue.first(20); !slices.Equal(ids, []int64{90,88,87,89,86,85}) {
        t.Fatalf("unexpected order: %v", ids)
    }
}
