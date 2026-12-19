import type Database from 'better-sqlite3';

/**
 * Ordered migrations. Index i upgrades the database from user_version i to i+1.
 * Never edit a shipped migration; append a new one instead.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    gpa REAL CHECK (gpa IS NULL OR gpa >= 0),
    gpa_scale REAL CHECK (gpa_scale IS NULL OR gpa_scale > 0),
    graduation_date TEXT,
    work_experience_months INTEGER CHECK (work_experience_months IS NULL OR work_experience_months >= 0),
    english_test TEXT CHECK (english_test IS NULL OR english_test IN ('none', 'ielts', 'toefl')),
    english_score REAL CHECK (english_score IS NULL OR english_score >= 0),
    english_test_date TEXT,
    updated_at TEXT NOT NULL
  );

  INSERT INTO profile (id, updated_at) VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

  CREATE TABLE opportunities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    organization TEXT,
    type TEXT NOT NULL CHECK (type IN ('job', 'scholarship', 'program')),
    deadline TEXT,
    status TEXT NOT NULL DEFAULT 'saved'
      CHECK (status IN ('saved', 'preparing', 'submitted', 'waiting', 'rejected', 'accepted')),
    funding TEXT,
    source_url TEXT NOT NULL,
    source_kind TEXT NOT NULL DEFAULT 'unknown'
      CHECK (source_kind IN ('official', 'aggregator', 'unknown')),
    fetched_at TEXT NOT NULL,
    min_gpa REAL CHECK (min_gpa IS NULL OR min_gpa >= 0),
    min_work_experience_months INTEGER CHECK (min_work_experience_months IS NULL OR min_work_experience_months >= 0),
    english_requirement TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX idx_opportunities_deadline ON opportunities(deadline);

  CREATE TABLE documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    opportunity_id INTEGER NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'needed' CHECK (status IN ('needed', 'drafting', 'ready'))
  );

  CREATE UNIQUE INDEX idx_documents_opportunity_name ON documents (opportunity_id, name COLLATE NOCASE);

  CREATE TABLE referees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    opportunity_id INTEGER NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    asked_at TEXT,
    status TEXT NOT NULL DEFAULT 'not_asked'
      CHECK (status IN ('not_asked', 'asked', 'confirmed', 'submitted'))
  );

  CREATE UNIQUE INDEX idx_referees_opportunity_name ON referees (opportunity_id, name COLLATE NOCASE);

  CREATE TABLE submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    opportunity_id INTEGER NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
    cv_version TEXT,
    sop_version TEXT,
    submitted_at TEXT NOT NULL
  );

  CREATE INDEX idx_submissions_opportunity ON submissions (opportunity_id, id);

  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    opportunity_id INTEGER NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX idx_events_opportunity ON events (opportunity_id, id);
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Applies any pending migrations atomically. */
export function migrate(db: Database.Database): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let version = current; version < MIGRATIONS.length; version++) {
    const sql = MIGRATIONS[version];
    if (!sql) continue;
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${version + 1}`);
    })();
  }
}
