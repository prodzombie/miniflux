-- Fork-only migrations have a separate version so upstream can continue to append its own.
CREATE TABLE studio_docs (
    user_id bigint REFERENCES users ON DELETE CASCADE,
    kind text, key text, data jsonb NOT NULL,
    changed timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id,kind,key)
);
CREATE TABLE studio_history (
    id bigserial PRIMARY KEY, entry_id bigint NOT NULL REFERENCES entries ON DELETE CASCADE,
    until_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    title text, content text, status entry_status NOT NULL, starred boolean NOT NULL
);
CREATE INDEX studio_history_entry ON studio_history(entry_id,until_at);
CREATE TABLE studio_metadata (
    entry_id bigint PRIMARY KEY REFERENCES entries ON DELETE CASCADE,
    fetched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    canonical text NOT NULL, digest text NOT NULL, links jsonb NOT NULL, preview text NOT NULL,
    minutes integer NOT NULL, words integer NOT NULL
);
CREATE INDEX studio_fetched ON studio_metadata(fetched_at);
CREATE TABLE studio_activity (
    user_id bigint REFERENCES users ON DELETE CASCADE,
    entry_id bigint, day date, hour integer, seconds integer NOT NULL, completed boolean NOT NULL,
    details jsonb NOT NULL, PRIMARY KEY(user_id,day,entry_id,hour)
);
CREATE TABLE studio_log (
    id bigserial PRIMARY KEY, user_id bigint REFERENCES users ON DELETE CASCADE,
    rule_id text NOT NULL, entry_id bigint NOT NULL, title text NOT NULL,
    action text NOT NULL, message text NOT NULL, before_value jsonb, after_value jsonb,
    created timestamptz DEFAULT now(), undone boolean DEFAULT false,
    UNIQUE(user_id,rule_id,entry_id)
);
CREATE TABLE studio_seen (
    user_id bigint REFERENCES users ON DELETE CASCADE, rule_id text, entry_id bigint REFERENCES entries ON DELETE CASCADE,
    PRIMARY KEY(user_id,rule_id,entry_id)
);
CREATE TABLE studio_issues (
    user_id bigint REFERENCES users ON DELETE CASCADE, key text, items jsonb NOT NULL,
    PRIMARY KEY(user_id,key)
);
CREATE TABLE studio_receipts (
    user_id bigint REFERENCES users ON DELETE CASCADE, token text, conflict boolean NOT NULL DEFAULT false, created timestamptz DEFAULT now(),
    PRIMARY KEY(user_id,token)
);
CREATE FUNCTION studio_track() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE edited boolean;
BEGIN
    edited := OLD.title IS DISTINCT FROM NEW.title OR OLD.content IS DISTINCT FROM NEW.content;
    IF edited OR OLD.url IS DISTINCT FROM NEW.url THEN
        DELETE FROM studio_metadata WHERE entry_id=NEW.id;
    END IF;
    IF edited AND OLD.title IS NOT DISTINCT FROM NEW.title THEN
        edited := regexp_replace(regexp_replace(coalesce(OLD.content,''),'<[^>]+>',' ','g'),'\s+',' ','g')
          IS DISTINCT FROM regexp_replace(regexp_replace(coalesce(NEW.content,''),'<[^>]+>',' ','g'),'\s+',' ','g');
    END IF;
    IF edited OR OLD.status IS DISTINCT FROM NEW.status OR OLD.starred IS DISTINCT FROM NEW.starred THEN
        INSERT INTO studio_history(entry_id,title,content,status,starred)
        VALUES(OLD.id,CASE WHEN edited THEN OLD.title END,CASE WHEN edited THEN coalesce(OLD.content,'') END,OLD.status,OLD.starred);
    END IF;
    RETURN NEW;
END; $$;
CREATE TRIGGER studio_track_change AFTER UPDATE OF title,content,url,status,starred ON entries
FOR EACH ROW EXECUTE FUNCTION studio_track();
CREATE FUNCTION studio_visible(uid bigint,eid bigint,fid bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT NOT EXISTS (SELECT FROM studio_docs d WHERE d.user_id=uid AND kind='snooze' AND key=eid::text
    AND (data->>'until')::timestamptz>now())
 AND NOT EXISTS (
    SELECT FROM studio_docs d JOIN users u ON u.id=d.user_id
    CROSS JOIN LATERAL (SELECT now() AT TIME ZONE u.timezone AS localtime_at) AS t
    WHERE d.user_id=uid AND d.kind='quiet' AND d.key=fid::text AND NOT (
      d.data->'days' @> to_jsonb((extract(dow FROM t.localtime_at)::int +
        CASE WHEN d.data->>'start' >= d.data->>'end' AND to_char(t.localtime_at,'HH24:MI')<d.data->>'end' THEN 6 ELSE 0 END) % 7)
      AND CASE WHEN d.data->>'start' < d.data->>'end'
        THEN to_char(t.localtime_at,'HH24:MI')>=d.data->>'start' AND to_char(t.localtime_at,'HH24:MI')<d.data->>'end'
        ELSE to_char(t.localtime_at,'HH24:MI')>=d.data->>'start' OR to_char(t.localtime_at,'HH24:MI')<d.data->>'end' END
    ))
$$;
CREATE VIEW studio_entries AS SELECT e.id,e.user_id,e.feed_id,f.title AS feed,c.id AS category_id,c.title AS category,
 e.title,e.url,coalesce(e.author,'') AS author,coalesce(e.tags,'{}') AS tags,
 coalesce(m.minutes,greatest(1,e.reading_time)) AS minutes,e.status,e.starred,e.created_at AS created,e.published_at AS published,
 f.hide_globally OR c.hide_globally AS hidden,coalesce(m.canonical,e.url) AS canonical,coalesce(m.digest,'') AS digest,
 coalesce(m.links,'[]') AS links,coalesce(m.preview,'') AS text,coalesce(m.words,0) AS words
 FROM entries e JOIN feeds f ON e.feed_id=f.id JOIN categories c ON f.category_id=c.id
 LEFT JOIN studio_metadata m ON m.entry_id=e.id;
INSERT INTO studio_schema(version) VALUES(1);
