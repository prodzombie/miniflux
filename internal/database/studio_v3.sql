DROP TRIGGER studio_track_change ON entries;
DROP FUNCTION studio_track();
DROP VIEW studio_entries;
DROP FUNCTION studio_visible(bigint,bigint,bigint);
DROP FUNCTION studio_snooze_until(jsonb);

CREATE INDEX studio_bookmark_entry ON studio_docs(user_id,(data->>'entry_id')) WHERE kind='bookmark';

ALTER TABLE users ADD COLUMN reader_on_end boolean NOT NULL DEFAULT true;
UPDATE users SET reader_on_end=coalesce(mark_read_on_view,false),mark_read_on_view=false;
ALTER TABLE users ALTER COLUMN mark_read_on_view SET DEFAULT false;

INSERT INTO studio_schema(version) VALUES(3);
