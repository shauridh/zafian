CREATE TABLE master_imports(
 base_owner_id TEXT PRIMARY KEY REFERENCES owner_credentials(id),
 outlet_id TEXT NOT NULL UNIQUE REFERENCES outlets(id),
 manifest_hash TEXT NOT NULL CHECK(length(manifest_hash)=64),
 manifest TEXT NOT NULL CHECK(json_valid(manifest)),
 state TEXT NOT NULL CHECK(state IN('staging','ready')),
 created_at TEXT NOT NULL,
 activated_at TEXT
);
--> statement-breakpoint
CREATE TABLE master_import_chunks(
 outlet_id TEXT NOT NULL REFERENCES master_imports(outlet_id),
 chunk_index INTEGER NOT NULL CHECK(chunk_index>=0),
 digest TEXT NOT NULL CHECK(length(digest)=64),
 row_count INTEGER NOT NULL CHECK(row_count>0),
 PRIMARY KEY(outlet_id,chunk_index)
);
--> statement-breakpoint
CREATE TRIGGER master_import_chunk_guard BEFORE INSERT ON master_import_chunks BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM master_imports WHERE outlet_id=NEW.outlet_id AND state='staging') THEN RAISE(ABORT,'master_import_not_staging') END;
END;
