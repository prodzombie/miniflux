// SPDX-License-Identifier: Apache-2.0

package storage

import (
    "database/sql"
    "encoding/json"
    "fmt"
    "math"
    "strconv"
    "strings"
    "time"
)

type studioFilter struct {
    Field string
    Op string
    Value string
}

type studioRule struct {
    Enabled bool
    Op string
    Filters []studioFilter
    Action string
    Value string
}

type studioRuleEntry struct {
    ID int64
    FeedID int64 `json:"feed_id"`
    CategoryID int64 `json:"category_id"`
    Title string
    Author string
    Text string
    Status string
    Tags []string
    Starred bool
    Minutes int
    Created time.Time
}

func studioMatches(folder, entry json.RawMessage) bool {
    var rule studioRule
    var e studioRuleEntry
    return json.Unmarshal(folder,&rule)==nil && json.Unmarshal(entry,&e)==nil && rule.matches(e,time.Now())
}

func (r studioRule) matches(e studioRuleEntry, now time.Time) bool {
    if len(r.Filters)==0 || (r.Op!="and" && r.Op!="or") {
        return false
    }
    for _, filter := range r.Filters {
        matched, valid := filter.matches(e,now)
        if !valid {
            return false
        }
        if matched && r.Op=="or" {
            return true
        }
        if !matched && r.Op=="and" {
            return false
        }
    }
    return r.Op=="and"
}

func (f studioFilter) matches(e studioRuleEntry, now time.Time) (bool,bool) {
    if f.Value=="" {
        return false,false
    }
    switch f.Field {
    case "age","minutes":
        limit,err := strconv.ParseFloat(f.Value,64)
        if err!=nil || limit<0 || math.IsNaN(limit) || math.IsInf(limit,0) {
            return false,false
        }
        actual:=float64(e.Minutes)
        if f.Field=="age" {
            actual=now.Sub(e.Created).Hours()/24
        }
        switch f.Op {
        case "gte": return actual>=limit,true
        case "lte": return actual<=limit,true
        }
    case "author","text","title":
        actual:=map[string]string{"author":e.Author,"text":e.Text,"title":e.Title}[f.Field]
        found:=strings.Contains(strings.ToLower(actual),strings.ToLower(f.Value))
        switch f.Op {
        case "contains": return found,true
        case "excludes": return !found,true
        }
    case "feed","category","status","starred","tag":
        actual:=map[string]string{
            "feed":strconv.FormatInt(e.FeedID,10),
            "category":strconv.FormatInt(e.CategoryID,10),
            "starred":strconv.FormatBool(e.Starred),
            "status":e.Status,
        }
        equal:=actual[f.Field]==f.Value
        if f.Field=="tag" {
            for _,tag:=range e.Tags {
                if strings.EqualFold(tag,f.Value) {
                    equal=true
                    break
                }
            }
        }
        switch f.Op {
        case "eq": return equal,true
        case "neq": return !equal,true
        }
    }
    return false,false
}

type studioActiveRule struct {
    studioRule
    key string
    activated time.Time
    cursor sql.NullTime
    now time.Time
}

func studioRunRules(tx *sql.Tx, uid int64) error {
    rows,err:=tx.Query(`SELECT d.key,d.data,d.changed,c.changed,now()
        FROM studio_docs d LEFT JOIN studio_docs c ON c.user_id=d.user_id
         AND c.kind='rule_cursor' AND c.key=d.key AND c.changed>=d.changed
        WHERE d.user_id=$1 AND d.kind='rule' AND d.data->'enabled'='true'::jsonb
        ORDER BY d.changed,d.key`,uid)
    if err!=nil {
        return err
    }
    defer rows.Close()
    var rules []studioActiveRule
    for rows.Next() {
        var rule studioActiveRule
        var data json.RawMessage
        if err:=rows.Scan(&rule.key,&data,&rule.activated,&rule.cursor,&rule.now); err!=nil {
            return err
        }
        if json.Unmarshal(data,&rule.studioRule)==nil && rule.Enabled {
            rules=append(rules,rule)
        }
    }
    if err:=rows.Err(); err!=nil {
        return err
    }
    for _,rule:=range rules {
        if err:=rule.run(tx,uid); err!=nil {
            return err
        }
    }
    return nil
}

// Start with new or newly indexed entries. Age filters additionally need the
// existing history once, then only the time ranges crossing an age boundary.
func (r studioActiveRule) candidates(uid int64) (string,[]any) {
    const overlap = 2*time.Minute
    since:=r.activated
    if r.cursor.Valid {
        since=r.cursor.Time.Add(-overlap)
    }
    args:=[]any{uid,r.key,since,r.activated}
    ranges:=[]string{"(m.fetched_at >= $3 AND e.created >= $4)"}
    for _,filter:=range r.Filters {
        if filter.Field!="age" {
            continue
        }
        if !r.cursor.Valid {
            ranges=[]string{"true"}
            args=args[:2]
            break
        }
        ranges[0]="m.fetched_at >= $3"
        args=args[:3]
        break
    }
    for _,filter:=range r.Filters {
        if filter.Field!="age" || !r.cursor.Valid {
            continue
        }
        days,err:=strconv.ParseFloat(filter.Value,64)
        if err!=nil || days<0 || days>100000 || math.IsNaN(days) {
            continue
        }
        age:=time.Duration(days*float64(24*time.Hour))
        args=append(args,since.Add(-age),r.now.Add(-age))
        ranges=append(ranges,fmt.Sprintf("e.created BETWEEN $%d AND $%d",len(args)-1,len(args)))
    }
    return `SELECT to_jsonb(e) FROM studio_entries e
        JOIN studio_metadata m ON m.entry_id=e.id
        WHERE e.user_id=$1 AND (`+strings.Join(ranges," OR ")+`)
        AND NOT EXISTS (SELECT FROM studio_seen s WHERE s.user_id=$1 AND s.rule_id=$2 AND s.entry_id=e.id)
        ORDER BY e.id`,args
}

func (r studioActiveRule) run(tx *sql.Tx, uid int64) error {
    query,args:=r.candidates(uid)
    rows,err:=tx.Query(query,args...)
    if err!=nil {
        return err
    }
    defer rows.Close()
    var matches []studioRuleEntry
    for rows.Next() {
        var e studioRuleEntry
        var data json.RawMessage
        if err:=rows.Scan(&data); err!=nil {
            return err
        }
        if err:=json.Unmarshal(data,&e);err!=nil {
            return err
        }
        if r.matches(e,r.now) {
            matches=append(matches,e)
        }
    }
    if err:=rows.Err();err!=nil {
        return err
    }
    for _,e:=range matches {
        if err:=r.apply(tx,uid,e);err!=nil {
            return err
        }
    }
    return studioPut(tx,uid,"rule_cursor",r.key,json.RawMessage(`{}`))
}

func (r studioActiveRule) apply(tx *sql.Tx, uid int64, e studioRuleEntry) error {
    var status string
    var starred bool
    err:=tx.QueryRow(`SELECT status,starred FROM entries WHERE user_id=$1 AND id=$2 FOR UPDATE`,uid,e.ID).Scan(&status,&starred)
    if err==sql.ErrNoRows {
        return nil
    }
    if err!=nil {
        return err
    }
    e.Status,e.Starred=status,starred
    if !r.matches(e,r.now) {
        return nil
    }
    if _,err:=tx.Exec(`INSERT INTO studio_seen(user_id,rule_id,entry_id) VALUES($1,$2,$3)`,uid,r.key,e.ID);err!=nil {
        return err
    }
    var before,after,message string
    switch r.Action {
    case "read","star":
        if r.Action=="read" && status!="unread" || r.Action=="star" && starred {
            return nil
        }
        err=tx.QueryRow(`UPDATE entries SET
            status=CASE WHEN $3='read' THEN 'read'::entry_status ELSE status END,
            starred=starred OR $3='star',changed_at=clock_timestamp()
            WHERE user_id=$1 AND id=$2
            RETURNING jsonb_build_object('status',status,'starred',starred,'changed',changed_at)`,uid,e.ID,r.Action).Scan(&after)
        before=string(studioRuleJSON(map[string]any{"status":status,"starred":starred}))
    case "snooze","collection":
        var data json.RawMessage
        if r.Action=="snooze" {
            hours,parseErr:=strconv.Atoi(r.Value)
            if parseErr!=nil || hours<1 || hours>720 {
                return nil
            }
            data=studioRuleJSON(map[string]any{"until":r.now.Add(time.Duration(hours)*time.Hour)})
        } else {
            if strings.TrimSpace(r.Value)=="" {
                return nil
            }
            data=studioRuleJSON(map[string]any{"name":r.Value})
        }
        key:=strconv.FormatInt(e.ID,10)
        before="null"
        err=tx.QueryRow(`SELECT data FROM studio_docs WHERE user_id=$1 AND kind=$2 AND key=$3 FOR UPDATE`,uid,r.Action,key).Scan(&before)
        if err!=nil && err!=sql.ErrNoRows {
            return err
        }
        if before==string(data) {
            return nil
        }
        err=tx.QueryRow(`INSERT INTO studio_docs(user_id,kind,key,data) VALUES($1,$2,$3,$4)
            ON CONFLICT(user_id,kind,key) DO UPDATE SET data=excluded.data,changed=clock_timestamp()
            RETURNING jsonb_build_object('data',data,'changed',changed)`,uid,r.Action,key,string(data)).Scan(&after)
    case "notify":
        message=r.Value
        before,after="null","null"
    default:
        return nil
    }
    if err!=nil {
        return err
    }
    _,err=tx.Exec(`INSERT INTO studio_log(user_id,rule_id,entry_id,title,action,message,before_value,after_value)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,uid,r.key,e.ID,e.Title,r.Action,message,before,after)
    return err
}

func studioRuleJSON(data map[string]any) json.RawMessage {
    raw,_:=json.Marshal(data)
    return raw
}


func studioUndo(tx *sql.Tx,uid,id int64) error {
    var entryID int64
    var action,before,after string
    err:=tx.QueryRow(`SELECT entry_id,action,before_value,after_value FROM studio_log
        WHERE user_id=$1 AND id=$2 AND NOT undone FOR UPDATE`,uid,id).Scan(&entryID,&action,&before,&after)
    if err!=nil {
        return err
    }
    var result sql.Result
    switch action {
    case "read","star":
        result,err=tx.Exec(`UPDATE entries SET status=($3::jsonb->>'status')::entry_status,
            starred=($3::jsonb->>'starred')::boolean,changed_at=clock_timestamp()
            WHERE user_id=$1 AND id=$2
            AND jsonb_build_object('status',status,'starred',starred,'changed',changed_at)=$4::jsonb`,
            uid,entryID,before,after)
    case "collection","snooze":
        key:=strconv.FormatInt(entryID,10)
        if before=="null" {
            result,err=tx.Exec(`DELETE FROM studio_docs WHERE user_id=$1 AND key=$2 AND kind=$3
                AND jsonb_build_object('data',data,'changed',changed)=$4::jsonb`,uid,key,action,after)
        } else {
            result,err=tx.Exec(`UPDATE studio_docs SET data=$5,changed=clock_timestamp()
                WHERE user_id=$1 AND key=$2 AND kind=$3
                AND jsonb_build_object('data',data,'changed',changed)=$4::jsonb`,uid,key,action,after,before)
        }
    case "notify":
    default:
        return errStudio
    }
    if err!=nil {
        return err
    }
    if result!=nil {
        count,err:=result.RowsAffected()
        if err!=nil {
            return err
        }
        if count!=1 {
            return errStudio
        }
    }
    _,err=tx.Exec(`UPDATE studio_log SET undone=true WHERE user_id=$1 AND id=$2`,uid,id)
    return err
}

