// SPDX-FileCopyrightText: Copyright The Miniflux Authors. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

package storage

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/lib/pq"
)

const studioHealth = `SELECT coalesce(jsonb_agg(to_jsonb(r)),'[]') FROM (
 SELECT feed_id,max(created_at) AS latest,count(*) FILTER (WHERE status='unread') AS unread,
 count(*) FILTER (WHERE created_at>=now()-interval '30 days') AS received30,
 count(*) FILTER (WHERE created_at>=now()-interval '90 days') AS received90,
 count(*) FILTER (WHERE starred AND created_at>=now()-interval '30 days') AS starred30,
 count(*) FILTER (WHERE starred AND created_at>=now()-interval '90 days') AS starred90
 FROM entries WHERE user_id=$1 GROUP BY feed_id) r`

type studioQuery struct {
	Source, Mode, Search   string
	Category               int64
	Minutes, Limit, Offset int
	IDs                    []int64
	Filter                 *studioRule
}

func (q studioQuery) statement(uid int64) (string, []any, error) {
	if q.Limit < 0 || q.Limit > 500 || q.Offset < 0 || q.Category < 0 || q.Minutes < 0 || len(q.Search) > 500 || len(q.IDs) > 500 {
		return "", nil, errStudio
	}
	if q.Limit == 0 {
		q.Limit = 500
	}
	args := []any{uid}
	bind := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	where := []string{"m.user_id=$1"}
	join := ""
	order := "m.published DESC,m.id DESC"
	fields := "m.id,m.feed_id,m.feed,m.category_id,m.category,m.title,m.published,m.created,m.status,m.starred,greatest(1,m.minutes) AS minutes"
	switch q.Source {
	case "all", "unread", "read", "starred":
		where = append(where, "NOT m.hidden", `(NOT EXISTS (SELECT FROM studio_docs WHERE user_id=$1 AND kind IN ('snooze','quiet')) OR studio_visible(m.user_id,m.id,m.feed_id))`)
		if q.Source == "starred" {
			where = append(where, "m.starred")
		} else if q.Source != "all" {
			where = append(where, "m.status="+bind(q.Source))
		}
	case "ids":
		where = append(where, "m.id=ANY("+bind(pq.Array(q.IDs))+"::bigint[])")
	case "progress", "snooze", "collection":
		fields += ",d.data AS doc"
		join = " JOIN studio_docs d ON d.user_id=m.user_id AND d.key=m.id::text AND d.kind=" + bind(q.Source)
		if q.Source == "progress" {
			where = append(where, "d.data->'percent'>'0'::jsonb AND d.data->'percent'<'100'::jsonb")
			order = "d.data->>'updated' DESC,m.id DESC"
		}
		if q.Source == "snooze" {
			where = append(where, "studio_snooze_until(d.data)>now()")
			order = "studio_snooze_until(d.data),m.id DESC"
		}
	case "rule":
		if q.Filter == nil {
			return "", nil, errStudio
		}
	case "series":
		where = append(where, `NOT m.hidden AND m.title ~* '(part(e)?|ep(isod[ei])?|chapter|cap(itolo)?|puntata|#|\[|\()\.?[[:space:]]*([0-9]+|[ivxlcdm]+)'`)
	case "duplicates":
		fields += ",m.canonical,m.digest"
		join = ` JOIN (SELECT id FROM (
          SELECT id,canonical,digest,normalized,
            count(*) OVER (PARTITION BY canonical) AS urls,
            count(*) OVER (PARTITION BY digest) AS bodies,
            count(*) OVER (PARTITION BY normalized) AS titles
          FROM (SELECT id,canonical,digest,trim(regexp_replace(lower(title),'[^[:alnum:]]+',' ','g')) AS normalized
                FROM studio_entries WHERE user_id=$1 AND NOT hidden) keys
        ) counts WHERE (canonical<>'' AND urls>1) OR (digest<>'' AND bodies>1) OR (length(normalized)>=16 AND titles>1)) dup ON dup.id=m.id`
	case "related":
		if len(q.IDs) != 1 {
			return "", nil, errStudio
		}
		fields += ",m.url,m.author,m.tags,m.canonical,m.links"
		join = " JOIN studio_entries c ON c.user_id=m.user_id AND c.id=" + bind(q.IDs[0])
		where = append(where, `NOT m.hidden AND m.id<>c.id AND (c.links ? m.canonical OR m.links ? c.canonical OR
          (c.author<>'' AND lower(m.author)=lower(c.author)) OR m.tags && c.tags)`)
		order = "(c.links ? m.canonical OR m.links ? c.canonical) DESC," + order
	case "nodes":
		fields += ",m.url,m.author,m.tags,m.canonical,m.links"
		where = append(where, "m.id=ANY("+bind(pq.Array(q.IDs))+"::bigint[]) AND NOT m.hidden")
	default:
		return "", nil, errStudio
	}
	if q.Category > 0 {
		where = append(where, "m.category_id="+bind(q.Category))
	}
	if q.Minutes > 0 {
		where = append(where, "m.minutes<="+bind(q.Minutes))
	}
	if q.Search != "" {
		where = append(where, "strpos(lower(m.title||' '||m.feed),lower("+bind(q.Search)+"))>0")
	}
	if q.Filter != nil {
		if q.Filter.Op != "or" && q.Filter.Op != "and" || len(q.Filter.Filters) == 0 || len(q.Filter.Filters) > 32 {
			return "", nil, errStudio
		}
		var filters []string
		for _, f := range q.Filter.Filters {
			if len(f.Value) > 4096 {
				return "", nil, errStudio
			}
			expr, err := studioCondition(f, bind)
			if err != nil {
				return "", nil, err
			}
			filters = append(filters, expr)
		}
		where = append(where, "("+strings.Join(filters, " "+q.Filter.Op+" ")+")")
	}
	switch q.Mode {
	case "", "chronological":
	case "short":
		order = "m.minutes," + order
	case "random":
		fields += ",left(m.text,320) AS text"
		order = "random()"
	case "rare":
		join += " LEFT JOIN (SELECT feed_id,count(*) AS reads FROM entries WHERE user_id=$1 AND status='read' GROUP BY feed_id) r ON r.feed_id=m.feed_id"
		order = "coalesce(r.reads,0)," + order
	case "balanced":
		window := "PARTITION BY m.feed_id ORDER BY " + order
		order = "row_number() OVER (" + window + "),first_value(m.published) OVER (" + window + ") DESC,first_value(m.id) OVER (" + window + ") DESC"
	default:
		return "", nil, errStudio
	}
	stmt := "SELECT coalesce(jsonb_agg(to_jsonb(results)),'[]') FROM (SELECT " + fields +
		" FROM studio_entries m" + join + " WHERE " + strings.Join(where, " AND ") + " ORDER BY " + order +
		" LIMIT " + bind(q.Limit) + " OFFSET " + bind(q.Offset) + ") results"
	return stmt, args, nil
}

func studioCondition(f studioFilter, bind func(any) string) (string, error) {
	if _, valid := f.matches(studioRuleEntry{}, time.Time{}); !valid {
		return "", errStudio
	}
	param := bind(f.Value)
	column := map[string]string{"feed": "feed_id", "category": "category_id", "age": "created"}[f.Field]
	if column == "" {
		column = f.Field
	}
	actual := "m." + column
	switch f.Op {
	case "lte", "gte":
		if f.Field == "age" {
			actual = "extract(epoch FROM (now()-m.created))/86400"
		}
		return actual + map[string]string{"lte": "<=", "gte": ">="}[f.Op] + param + "::double precision", nil
	case "contains", "excludes":
		expr := "strpos(lower(" + actual + "),lower(" + param + "))"
		return expr + map[string]string{"contains": ">0", "excludes": "=0"}[f.Op], nil
	case "eq", "neq":
		expr := actual + "::text=" + param
		if f.Field == "tag" {
			expr = "EXISTS (SELECT FROM unnest(m.tags) tag WHERE lower(tag)=lower(" + param + "))"
		}
		if f.Op == "neq" {
			expr = "NOT (" + expr + ")"
		}
		return expr, nil
	}
	return "", errStudio
}

func (s *Storage) studioList(ctx context.Context, uid int64, q studioQuery) (json.RawMessage, error) {
	stmt, args, err := q.statement(uid)
	if err != nil {
		return nil, err
	}
	var data json.RawMessage
	err = s.db.QueryRowContext(ctx, stmt, args...).Scan(&data)
	return data, err
}
