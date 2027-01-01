DROP TRIGGER studio_track_change ON entries;
DROP FUNCTION studio_track();
DROP VIEW studio_entries;
DROP FUNCTION studio_visible(bigint,bigint,bigint);
DROP FUNCTION studio_snooze_until(jsonb);

CREATE INDEX studio_bookmark_entry ON studio_docs(user_id,(data->>'entry_id')) WHERE kind='bookmark';

INSERT INTO studio_schema(version) VALUES(3);
