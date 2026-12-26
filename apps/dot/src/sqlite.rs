use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};

/// Best-effort access to metadata owned by another process.
pub struct ReadOnlyDatabase(Connection);

impl ReadOnlyDatabase {
    pub fn open(path: &Path) -> Option<Self> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
        // Skip busy databases so a writer cannot stall the caller.
        db.busy_timeout(Duration::ZERO).ok()?;
        Some(Self(db))
    }

    /// Return the first text column, skipping missing rows and unavailable data.
    pub fn query_text(&self, sql: &str, key: &str) -> Option<String> {
        self.0
            .prepare_cached(sql)
            .ok()?
            .query_row([key], |row| row.get(0))
            .ok()
    }
}

#[cfg(feature = "sqlite-test")]
pub fn create_fixture(path: &Path, sql: &str) {
    Connection::open(path).unwrap().execute_batch(sql).unwrap();
}
