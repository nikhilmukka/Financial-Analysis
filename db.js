const path = require("path");
const fs = require("fs");
const sqlite3 = require("sqlite3");
const { open } = require("sqlite");

const dataDir = path.join(__dirname, "data");
const dbFile = path.join(dataDir, "ledger-lens.sqlite");

fs.mkdirSync(dataDir, { recursive: true });

let dbInstance = null;

async function getDb() {
  if (dbInstance) return dbInstance;

  dbInstance = await open({
    filename: dbFile,
    driver: sqlite3.Database,
  });

  await dbInstance.exec("PRAGMA foreign_keys = ON;");

  await dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS statements (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      uploaded_at TEXT NOT NULL,
      csv_mapping TEXT,
      analysis_json TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      statement_id TEXT NOT NULL,
      date TEXT,
      description TEXT,
      amount REAL,
      category TEXT,
      confidence REAL,
      notes TEXT,
      raw_json TEXT,
      FOREIGN KEY (statement_id) REFERENCES statements(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      statement_id TEXT NOT NULL,
      transaction_id TEXT NOT NULL,
      category TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (statement_id) REFERENCES statements(id) ON DELETE CASCADE,
      FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS otp_requests (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS companies (
      id TEXT PRIMARY KEY,
      ticker TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      exchange TEXT,
      sector TEXT,
      peer_group TEXT,
      peer_tickers_json TEXT,
      investor_relations_url TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS company_filings (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      filing_type TEXT NOT NULL,
      period_label TEXT,
      fiscal_year INTEGER,
      fiscal_quarter TEXT,
      accession_number TEXT,
      filing_date TEXT,
      source_name TEXT,
      source_url TEXT NOT NULL,
      local_path TEXT,
      content_type TEXT,
      filing_text TEXT,
      status TEXT NOT NULL DEFAULT 'saved',
      analysis_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS peer_comparisons (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      focal_filing_id TEXT,
      peer_group TEXT,
      comparison_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
      FOREIGN KEY (focal_filing_id) REFERENCES company_filings(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS company_analysis_runs (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      source_filing_ids_json TEXT NOT NULL,
      analysis_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
    );
  `);

  await dbInstance.exec(`
    ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
  `).catch(() => {});

  return dbInstance;
}

module.exports = { getDb, dbFile };
