CREATE TABLE outlets(id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0));
--> statement-breakpoint
CREATE TABLE owner_credentials(id TEXT PRIMARY KEY, outlet_id TEXT NOT NULL REFERENCES outlets(id), token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64), active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)));
--> statement-breakpoint
CREATE TABLE repo_rows(
 outlet_id TEXT NOT NULL REFERENCES outlets(id), table_name TEXT NOT NULL CHECK(table_name IN('app_settings','menu_categories','ingredient_categories','menu_items','ingredients','stock_movements','shifts','transactions','pos_documents')),
 row_id TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(outlet_id,table_name,row_id));
--> statement-breakpoint
CREATE TABLE commits(
 outlet_id TEXT NOT NULL REFERENCES outlets(id), revision INTEGER NOT NULL, request_id TEXT NOT NULL,
 owner_id TEXT NOT NULL REFERENCES owner_credentials(id), digest TEXT NOT NULL, at TEXT NOT NULL,
 PRIMARY KEY(outlet_id,revision), UNIQUE(outlet_id,request_id));
--> statement-breakpoint
CREATE TRIGGER commit_guard BEFORE INSERT ON commits BEGIN
 SELECT CASE WHEN NEW.revision<>(SELECT revision+1 FROM outlets WHERE id=NEW.outlet_id) THEN RAISE(ABORT,'revision_conflict') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM owner_credentials WHERE id=NEW.owner_id AND outlet_id=NEW.outlet_id AND active=1) THEN RAISE(ABORT,'owner_revoked') END;
END;
--> statement-breakpoint
CREATE TRIGGER commit_revision AFTER INSERT ON commits BEGIN UPDATE outlets SET revision=NEW.revision WHERE id=NEW.outlet_id; END;
--> statement-breakpoint
CREATE TRIGGER commit_no_update BEFORE UPDATE ON commits BEGIN SELECT RAISE(ABORT,'immutable_commit'); END;
--> statement-breakpoint
CREATE TRIGGER commit_no_delete BEFORE DELETE ON commits BEGIN SELECT RAISE(ABORT,'immutable_commit'); END;
--> statement-breakpoint
CREATE UNIQUE INDEX receipt_per_outlet ON repo_rows(outlet_id,json_extract(data,'$.number')) WHERE table_name='transactions';
--> statement-breakpoint
CREATE UNIQUE INDEX one_open_shift_per_outlet ON repo_rows(outlet_id) WHERE table_name='shifts' AND json_extract(data,'$.status')='open';
