ALTER TABLE studio_history ADD COLUMN status_changed boolean NOT NULL DEFAULT false,
                           ADD COLUMN starred_changed boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION studio_track() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE edited boolean;
BEGIN
    edited := OLD.title IS DISTINCT FROM NEW.title OR OLD.content IS DISTINCT FROM NEW.content;
    IF edited OR OLD.url IS DISTINCT FROM NEW.url OR OLD.reading_time IS DISTINCT FROM NEW.reading_time THEN
        DELETE FROM studio_metadata WHERE entry_id=NEW.id;
    END IF;
    IF edited AND OLD.title IS NOT DISTINCT FROM NEW.title THEN
        edited := regexp_replace(regexp_replace(coalesce(OLD.content,''),'<[^>]+>',' ','g'),'\s+',' ','g')
          IS DISTINCT FROM regexp_replace(regexp_replace(coalesce(NEW.content,''),'<[^>]+>',' ','g'),'\s+',' ','g');
    END IF;
    IF edited OR OLD.status IS DISTINCT FROM NEW.status OR OLD.starred IS DISTINCT FROM NEW.starred THEN
        INSERT INTO studio_history(entry_id,title,content,status,starred,status_changed,starred_changed)
        VALUES(OLD.id,CASE WHEN edited THEN OLD.title END,CASE WHEN edited THEN coalesce(OLD.content,'') END,
            coalesce(OLD.status,'unread'),coalesce(OLD.starred,false),
            OLD.status IS DISTINCT FROM NEW.status,OLD.starred IS DISTINCT FROM NEW.starred);
    END IF;
    RETURN NEW;
END; $$;

DROP TRIGGER studio_track_change ON entries;
CREATE TRIGGER studio_track_change AFTER UPDATE OF title,content,url,status,starred,reading_time ON entries
FOR EACH ROW EXECUTE FUNCTION studio_track();

CREATE FUNCTION studio_snooze_until(value jsonb) RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
BEGIN
    RETURN (value->>'until')::timestamptz;
EXCEPTION WHEN data_exception THEN
    RETURN NULL;
END; $$;

CREATE OR REPLACE FUNCTION studio_visible(uid bigint,eid bigint,fid bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT NOT EXISTS (SELECT FROM studio_docs d WHERE d.user_id=uid AND kind='snooze' AND key=eid::text
    AND studio_snooze_until(d.data)>now())
 AND NOT EXISTS (
    SELECT FROM studio_docs d JOIN users u ON u.id=d.user_id
    CROSS JOIN LATERAL (SELECT now() AT TIME ZONE coalesce(u.timezone,'UTC') AS localtime_at) AS t
    WHERE d.user_id=uid AND d.kind='quiet' AND d.key=fid::text AND NOT (
      d.data->'days' @> to_jsonb((extract(dow FROM t.localtime_at)::int +
        CASE WHEN d.data->>'start' >= d.data->>'end' AND to_char(t.localtime_at,'HH24:MI')<d.data->>'end' THEN 6 ELSE 0 END) % 7)
      AND CASE WHEN d.data->>'start' < d.data->>'end'
        THEN to_char(t.localtime_at,'HH24:MI')>=d.data->>'start' AND to_char(t.localtime_at,'HH24:MI')<d.data->>'end'
        ELSE to_char(t.localtime_at,'HH24:MI')>=d.data->>'start' OR to_char(t.localtime_at,'HH24:MI')<d.data->>'end' END
    ))
$$;

CREATE OR REPLACE VIEW studio_entries AS SELECT e.id,e.user_id,e.feed_id,f.title AS feed,c.id AS category_id,c.title AS category,
 e.title,e.url,coalesce(e.author,'') AS author,coalesce(e.tags,'{}') AS tags,
 coalesce(m.minutes,greatest(1,e.reading_time)) AS minutes,e.status,coalesce(e.starred,false) AS starred,e.created_at AS created,e.published_at AS published,
 f.hide_globally OR c.hide_globally AS hidden,coalesce(m.canonical,e.url) AS canonical,coalesce(m.digest,'') AS digest,
 coalesce(m.links,'[]') AS links,coalesce(m.preview,'') AS text,coalesce(m.words,0) AS words
 FROM entries e JOIN feeds f ON e.feed_id=f.id AND f.user_id=e.user_id
 JOIN categories c ON f.category_id=c.id AND c.user_id=e.user_id
 LEFT JOIN studio_metadata m ON m.entry_id=e.id;

CREATE TABLE studio_history_bounds (
    entry_id bigint PRIMARY KEY REFERENCES entries ON DELETE CASCADE,
    available_from timestamptz NOT NULL
);

CREATE INDEX studio_log_user_recent ON studio_log(user_id,id DESC);
CREATE INDEX studio_seen_entry ON studio_seen(entry_id);
INSERT INTO studio_schema(version) VALUES(2);
