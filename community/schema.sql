CREATE TABLE IF NOT EXISTS publications (
 id TEXT PRIMARY KEY, number INTEGER UNIQUE, name TEXT NOT NULL, nickname TEXT NOT NULL,
 category TEXT NOT NULL, created INTEGER NOT NULL, state TEXT NOT NULL,
 discarded INTEGER, locked INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS publication_states ON publications(state,created);
CREATE TABLE IF NOT EXISTS frames (
 id TEXT NOT NULL REFERENCES publications(id) ON DELETE CASCADE, slot INTEGER NOT NULL,
 bytes INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, groupName TEXT NOT NULL,
 discarded INTEGER, missing INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(id,slot)
);
CREATE INDEX IF NOT EXISTS frame_checks ON frames(checked);
CREATE INDEX IF NOT EXISTS frame_trash ON frames(discarded);
CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, policy TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (at INTEGER NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS recent_audit ON audit(at);
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS throttle (client TEXT PRIMARY KEY, minute INTEGER NOT NULL, count INTEGER NOT NULL);
-- Backfill only missing counters. Triggers maintain them in the publication transaction.
INSERT OR IGNORE INTO counters SELECT 'reserved',coalesce(sum(bytes),0) FROM publications;
INSERT OR IGNORE INTO counters SELECT 'attached',coalesce(sum(bytes),0) FROM publications WHERE number IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS reserve_bytes AFTER INSERT ON publications BEGIN
 UPDATE counters SET count=count+NEW.bytes WHERE name='reserved' OR (name='attached' AND NEW.number IS NOT NULL);
END;
CREATE TRIGGER IF NOT EXISTS release_bytes AFTER DELETE ON publications BEGIN
 UPDATE counters SET count=count-OLD.bytes WHERE name='reserved' OR (name='attached' AND OLD.number IS NOT NULL);
END;
CREATE TRIGGER IF NOT EXISTS change_bytes AFTER UPDATE OF bytes,number ON publications BEGIN
 UPDATE counters SET count=count+NEW.bytes-OLD.bytes WHERE name='reserved' AND NEW.bytes<>OLD.bytes;
 UPDATE counters SET count=count+(NEW.number IS NOT NULL)*NEW.bytes-(OLD.number IS NOT NULL)*OLD.bytes WHERE name='attached';
END;
CREATE INDEX IF NOT EXISTS cleanup_order ON publications(state,created,number) WHERE number IS NOT NULL AND bytes>0;
