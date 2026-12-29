CREATE TABLE owner_sessions(
 session_hash TEXT PRIMARY KEY CHECK(length(session_hash)=64),
 owner_id TEXT NOT NULL REFERENCES owner_credentials(id),
 credential_hash TEXT NOT NULL CHECK(length(credential_hash)=64),
 expires_at INTEGER NOT NULL
);
CREATE INDEX owner_sessions_owner_expiry ON owner_sessions(owner_id,expires_at);
