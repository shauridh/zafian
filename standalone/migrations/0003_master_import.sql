CREATE TABLE standalone_master_imports(
 outlet_id TEXT PRIMARY KEY REFERENCES outlets(id),
 owner_id TEXT NOT NULL REFERENCES owner_credentials(id),
 base_revision INTEGER NOT NULL CHECK(base_revision IN(0,1)),
 base_digest TEXT NOT NULL CHECK(length(base_digest)=64),
 manifest_hash TEXT NOT NULL CHECK(length(manifest_hash)=64),
 manifest TEXT NOT NULL CHECK(json_valid(manifest)),
 state TEXT NOT NULL CHECK(state IN('staging','ready')),
 started_at TEXT NOT NULL,
 activated_at TEXT
);
CREATE TABLE standalone_master_chunks(
 outlet_id TEXT NOT NULL REFERENCES standalone_master_imports(outlet_id),
 chunk_index INTEGER NOT NULL CHECK(chunk_index>=0),
 digest TEXT NOT NULL CHECK(length(digest)=64),
 row_count INTEGER NOT NULL CHECK(row_count>0),
 PRIMARY KEY(outlet_id,chunk_index)
);
CREATE TABLE standalone_master_rows(
 outlet_id TEXT NOT NULL REFERENCES standalone_master_imports(outlet_id),
 table_name TEXT NOT NULL CHECK(table_name IN('menu_categories','ingredient_categories','ingredients','menu_items')),
 row_id TEXT NOT NULL,
 chunk_index INTEGER NOT NULL CHECK(chunk_index>=0),
 ordinal INTEGER NOT NULL CHECK(ordinal>=0),
 data TEXT NOT NULL CHECK(json_valid(data)),
 PRIMARY KEY(outlet_id,table_name,row_id),
 UNIQUE(outlet_id,chunk_index,ordinal)
);
CREATE TRIGGER standalone_master_blank_guard BEFORE INSERT ON standalone_master_imports BEGIN
 SELECT CASE WHEN NEW.state<>'staging' OR NOT EXISTS(SELECT 1 FROM owner_credentials WHERE id=NEW.owner_id AND outlet_id=NEW.outlet_id AND active=1) OR NOT EXISTS(SELECT 1 FROM outlets WHERE id=NEW.outlet_id AND revision=NEW.base_revision) OR (NEW.base_revision=0 AND EXISTS(SELECT 1 FROM repo_rows WHERE outlet_id=NEW.outlet_id)) OR (NEW.base_revision=1 AND ((SELECT count(*) FROM repo_rows WHERE outlet_id=NEW.outlet_id)<>6 OR EXISTS(SELECT 1 FROM repo_rows WHERE outlet_id=NEW.outlet_id AND table_name NOT IN('app_settings','pos_documents')))) THEN RAISE(ABORT,'master_import_requires_blank') END;
END;
CREATE TRIGGER standalone_master_chunk_guard BEFORE INSERT ON standalone_master_chunks BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM standalone_master_imports WHERE outlet_id=NEW.outlet_id AND state='staging') THEN RAISE(ABORT,'master_import_not_staging') END;
END;
CREATE TRIGGER standalone_master_row_guard BEFORE INSERT ON standalone_master_rows BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM standalone_master_imports WHERE outlet_id=NEW.outlet_id AND state='staging') THEN RAISE(ABORT,'master_import_not_staging') END;
END;
CREATE TRIGGER standalone_master_commit_guard BEFORE INSERT ON commits WHEN EXISTS(SELECT 1 FROM standalone_master_imports WHERE outlet_id=NEW.outlet_id AND state='staging') BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM standalone_master_imports m WHERE m.outlet_id=NEW.outlet_id AND m.owner_id=NEW.owner_id AND NEW.revision=m.base_revision+1 AND NEW.request_id='standalone-master-import-v1' AND NEW.digest=m.manifest_hash AND m.state='staging') THEN RAISE(ABORT,'master_import_pending') END;
END;

-- Operator-prepared raw chunk payloads are never part of the public catalog or asset bundle.
CREATE TABLE standalone_prepared_import(
 outlet_id TEXT PRIMARY KEY REFERENCES outlets(id),
 owner_id TEXT NOT NULL REFERENCES owner_credentials(id),
 manifest_hash TEXT NOT NULL CHECK(length(manifest_hash)=64),
 manifest TEXT NOT NULL CHECK(json_valid(manifest)),
 prepared_at TEXT NOT NULL
);
CREATE TABLE standalone_prepared_chunks(
 outlet_id TEXT NOT NULL REFERENCES standalone_prepared_import(outlet_id),
 chunk_index INTEGER NOT NULL CHECK(chunk_index>=0),
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(outlet_id,chunk_index)
);
