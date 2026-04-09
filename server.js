require("dotenv").config();
const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const OpenAI = require("openai");
const { getDb } = require("./db");

const app = express();
const port = process.env.PORT || 3000;

const rootDir = __dirname;
const dataDir = path.join(rootDir, "data");
const companyFilingsDir = path.join(dataDir, "company-filings");
const webUserAgent =
  process.env.WEB_USER_AGENT || "Company Financial Analysis Research App/1.0 mukka.nikhil@gmail.com";

fs.mkdirSync(companyFilingsDir, { recursive: true });

app.use(express.json({ limit: "4mb" }));
app.use(express.static(rootDir));

app.get("/", (_req, res) => {
  res.sendFile(path.join(rootDir, "index.html"));
});

app.get(["/upload.html", "/insights.html", "/experts.html"], (_req, res) => {
  res.redirect("/");
});

function nowIso() {
  return new Date().toISOString();
}

function safeJsonParse(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch (_error) {
    return fallback;
  }
}

function sanitizePathPart(value) {
  return String(value || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function stripHtml(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function extractOutputText(response) {
  if (response.output_text) {
    return response.output_text;
  }
  if (Array.isArray(response.output)) {
    for (const item of response.output) {
      if (Array.isArray(item.content)) {
        const textPart = item.content.find((part) => part.text);
        if (textPart) {
          return textPart.text;
        }
      }
    }
  }
  return "";
}

async function fetchRemoteJson(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": webUserAgent,
      Accept: "application/json,text/plain,*/*",
    },
  });

  if (!response.ok) {
    throw new Error(`Request failed (${response.status}) for ${url}`);
  }

  return response.json();
}

async function fetchRemoteText(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": webUserAgent,
      Accept: "text/html,text/plain,*/*",
    },
  });

  if (!response.ok) {
    throw new Error(`Request failed (${response.status}) for ${url}`);
  }

  return response.text();
}

function inferSourceMetadataFromUrl(sourceUrl) {
  const normalizedUrl = String(sourceUrl || "").toLowerCase();
  const periodLabel = normalizedUrl.includes("annual")
    ? "Annual Report"
    : normalizedUrl.includes("quarter") || normalizedUrl.includes("q1") || normalizedUrl.includes("q2") || normalizedUrl.includes("q3") || normalizedUrl.includes("q4")
      ? "Quarterly Results"
      : "Corporate Update";

  return {
    filingType: periodLabel,
    periodLabel,
    fiscalQuarter: periodLabel === "Quarterly Results" ? "Quarterly" : "Annual",
    sourceName: normalizedUrl.includes("nseindia")
      ? "NSE"
      : normalizedUrl.includes("bseindia")
        ? "BSE"
        : "Investor Relations",
  };
}

async function fetchLatestIndianSourcesForCompany(company, maxSources = 4) {
  const symbol = sanitizePathPart(company.ticker).toUpperCase();
  if (!symbol) {
    throw new Error("Ticker is required to fetch Indian company source documents.");
  }

  const sourceCandidates = [
    {
      filingType: "Latest Results Page",
      periodLabel: "NSE Financial Results",
      fiscalQuarter: "Quarterly",
      sourceName: "NSE",
      sourceUrl: `https://www.nseindia.com/companies-listing/corporate-filings-financial-results?symbol=${encodeURIComponent(symbol)}&tabIndex=equity`,
      contentType: "text/html",
    },
    {
      filingType: "Company Quote Page",
      periodLabel: "NSE Company Quote",
      fiscalQuarter: "",
      sourceName: "NSE",
      sourceUrl: `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(symbol)}`,
      contentType: "text/html",
    },
  ];

  if (company.investorRelationsUrl) {
    sourceCandidates.unshift({
      filingType: "Investor Relations",
      periodLabel: "Investor Relations Source",
      fiscalQuarter: "",
      sourceName: "Investor Relations",
      sourceUrl: company.investorRelationsUrl,
      contentType: "text/html",
    });
  }

  return sourceCandidates.slice(0, maxSources);
}

async function upsertCompany(db, payload) {
  const timestamp = nowIso();
  const ticker = String(payload.ticker || "").trim().toUpperCase();
  const name = String(payload.name || "").trim();
  const peerTickers = Array.isArray(payload.peerTickers)
    ? payload.peerTickers.map((item) => String(item).trim().toUpperCase()).filter(Boolean)
    : String(payload.peerTickers || "")
        .split(",")
        .map((item) => item.trim().toUpperCase())
        .filter(Boolean);

  if (!ticker || !name) {
    throw new Error("Company ticker and company name are required.");
  }

  const existing = await db.get("SELECT id FROM companies WHERE ticker = ?", ticker);
  if (existing) {
    await db.run(
      `UPDATE companies
       SET name = ?, exchange = ?, sector = ?, peer_group = ?, peer_tickers_json = ?, investor_relations_url = ?, notes = ?, updated_at = ?
       WHERE id = ?`,
      name,
      payload.exchange || "",
      payload.sector || "",
      payload.peerGroup || "",
      JSON.stringify(peerTickers),
      payload.investorRelationsUrl || "",
      payload.notes || "",
      timestamp,
      existing.id
    );
    return db.get("SELECT * FROM companies WHERE id = ?", existing.id);
  }

  const id = crypto.randomUUID();
  await db.run(
    `INSERT INTO companies
     (id, ticker, name, exchange, sector, peer_group, peer_tickers_json, investor_relations_url, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    ticker,
    name,
    payload.exchange || "",
    payload.sector || "",
    payload.peerGroup || "",
    JSON.stringify(peerTickers),
    payload.investorRelationsUrl || "",
    payload.notes || "",
    timestamp,
    timestamp
  );

  return db.get("SELECT * FROM companies WHERE id = ?", id);
}

async function saveDownloadedFiling(db, company, filing) {
  const timestamp = nowIso();
  const existing = filing.accessionNumber
    ? await db.get(
        "SELECT * FROM company_filings WHERE company_id = ? AND accession_number = ?",
        company.id,
        filing.accessionNumber
      )
    : await db.get(
        "SELECT * FROM company_filings WHERE company_id = ? AND source_url = ?",
        company.id,
        filing.sourceUrl
      );

  if (existing?.local_path && fs.existsSync(path.join(rootDir, existing.local_path))) {
    return existing;
  }

  const downloadedText = await fetchRemoteText(filing.sourceUrl);
  const filingText = stripHtml(downloadedText).slice(0, 180000);
  const companyDir = path.join(companyFilingsDir, sanitizePathPart(company.ticker));
  fs.mkdirSync(companyDir, { recursive: true });

  const localFileName = `${sanitizePathPart(
    filing.accessionNumber || `${filing.filingType}-${filing.filingDate || timestamp}`
  )}.html`;
  const localFullPath = path.join(companyDir, localFileName);
  fs.writeFileSync(localFullPath, downloadedText, "utf8");

  const localPath = path.relative(rootDir, localFullPath);

  if (existing) {
    await db.run(
      `UPDATE company_filings
       SET filing_type = ?, period_label = ?, fiscal_year = ?, fiscal_quarter = ?, filing_date = ?, source_name = ?, source_url = ?,
           local_path = ?, content_type = ?, filing_text = ?, status = ?, updated_at = ?
       WHERE id = ?`,
      filing.filingType,
      filing.periodLabel || "",
      filing.fiscalYear || null,
      filing.fiscalQuarter || "",
      filing.filingDate || "",
      filing.sourceName || "Manual",
      filing.sourceUrl,
      localPath,
      filing.contentType || "text/html",
      filingText,
      "saved",
      timestamp,
      existing.id
    );
    return db.get("SELECT * FROM company_filings WHERE id = ?", existing.id);
  }

  const id = crypto.randomUUID();
  await db.run(
    `INSERT INTO company_filings
     (id, company_id, filing_type, period_label, fiscal_year, fiscal_quarter, accession_number, filing_date, source_name, source_url,
      local_path, content_type, filing_text, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    company.id,
    filing.filingType,
    filing.periodLabel || "",
    filing.fiscalYear || null,
    filing.fiscalQuarter || "",
    filing.accessionNumber || "",
    filing.filingDate || "",
    filing.sourceName || "Manual",
    filing.sourceUrl,
    localPath,
    filing.contentType || "text/html",
    filingText,
    "saved",
    timestamp,
    timestamp
  );

  return db.get("SELECT * FROM company_filings WHERE id = ?", id);
}

function mapCompanyRow(row) {
  return {
    id: row.id,
    ticker: row.ticker,
    name: row.name,
    exchange: row.exchange || "",
    sector: row.sector || "",
    peerGroup: row.peer_group || "",
    peerTickers: safeJsonParse(row.peer_tickers_json, []),
    investorRelationsUrl: row.investor_relations_url || "",
    notes: row.notes || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapFilingRow(row) {
  return {
    id: row.id,
    companyId: row.company_id,
    filingType: row.filing_type,
    periodLabel: row.period_label,
    fiscalYear: row.fiscal_year,
    fiscalQuarter: row.fiscal_quarter,
    accessionNumber: row.accession_number,
    filingDate: row.filing_date,
    sourceName: row.source_name,
    sourceUrl: row.source_url,
    localPath: row.local_path,
    contentType: row.content_type,
    status: row.status,
    analysis: safeJsonParse(row.analysis_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function analyzeCompanyFiling(company, filing) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("Missing OPENAI_API_KEY. Add it to .env before running analysis.");
  }

  const client = new OpenAI({ apiKey });
  const model = process.env.OPENAI_MODEL || "gpt-5-mini";
  const prompt = `
You are a sell-side style equity research analyst.

Analyze the company financial source material below and return strict JSON only.

Company:
- Name: ${company.name}
- Ticker: ${company.ticker}
- Source type: ${filing.filing_type}
- Period: ${filing.period_label || filing.filing_date || "Recent period"}

Return JSON with this shape:
{
  "companySummary": "short paragraph",
  "positives": ["..."],
  "negatives": ["..."],
  "watchItems": ["..."],
  "keyMetrics": [{"name":"Revenue growth","value":"...", "signal":"positive|neutral|negative"}],
  "overallView": "..."
}

Focus on:
- revenue, profitability, margins, cash flow, debt, guidance, and management commentary
- concrete positives and negatives from the latest company source material
- no investment advice wording
`;

  const response = await client.responses.create({
    model,
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: `${prompt}\n\nSource material:\n${filing.filing_text}`,
          },
        ],
      },
    ],
    text: { format: { type: "json_object" } },
  });

  const outputText = extractOutputText(response);
  return JSON.parse(outputText);
}

async function analyzeCompanySituation(company, filings) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("Missing OPENAI_API_KEY. Add it to .env before running company analysis.");
  }

  const client = new OpenAI({ apiKey });
  const model = process.env.OPENAI_MODEL || "gpt-5-mini";
  const sourcePayload = filings.map((filing) => ({
    filingType: filing.filing_type,
    periodLabel: filing.period_label || filing.filing_date || "Recent source",
    sourceName: filing.source_name || "Source",
    filingDate: filing.filing_date || "",
    text: filing.filing_text || "",
  }));

  const prompt = `
You are a buy-side quality financial analyst reviewing the latest result set for an Indian listed company.

Read the provided result sources, annual report extracts, management commentary, and investor material together as one company update.

Return strict JSON only in this shape:
{
  "currentPicture": "2-4 sentence snapshot of what is happening in the business right now",
  "positives": ["..."],
  "negatives": ["..."],
  "watchItems": ["..."],
  "keyMetrics": [{"name":"Revenue growth","value":"...", "signal":"positive|neutral|negative"}],
  "managementSignals": ["..."],
  "overallView": "short conclusion"
}

Rules:
- focus on what changed and what matters now
- use concrete financial/business language
- avoid investment advice wording
- treat the source bundle as supporting evidence for one current company view
`;

  const response = await client.responses.create({
    model,
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: `${prompt}\n\nCompany:\n${JSON.stringify(
              {
                name: company.name,
                ticker: company.ticker,
                exchange: company.exchange,
                sector: company.sector,
              },
              null,
              2
            )}\n\nSource bundle:\n${JSON.stringify(sourcePayload, null, 2)}`,
          },
        ],
      },
    ],
    text: { format: { type: "json_object" } },
  });

  const outputText = extractOutputText(response);
  return JSON.parse(outputText);
}

async function compareCompanyWithPeers(company, focalFiling, peerFilings) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("Missing OPENAI_API_KEY. Add it to .env before running peer comparison.");
  }

  const client = new OpenAI({ apiKey });
  const model = process.env.OPENAI_MODEL || "gpt-5-mini";
  const prompt = `
You are a financial analyst comparing one company with its peers.

Return strict JSON with:
{
  "focusCompany": "${company.name}",
  "strengthsVsPeers": ["..."],
  "weaknessesVsPeers": ["..."],
  "peerHighlights": [{"company":"...", "positive":"...", "negative":"..."}],
  "overallVerdict": "..."
}

Use only the supplied company and peer source analyses. Be balanced and concise.
`;

  const payload = {
    company: {
      name: company.name,
      ticker: company.ticker,
      filingType: focalFiling.filing_type,
      period: focalFiling.period_label,
      analysis: safeJsonParse(focalFiling.analysis_json, null),
    },
    peers: peerFilings.map((row) => ({
      name: row.company_name,
      ticker: row.ticker,
      filingType: row.filing_type,
      period: row.period_label,
      analysis: safeJsonParse(row.analysis_json, null),
    })),
  };

  const response = await client.responses.create({
    model,
    input: [
      {
        role: "user",
        content: [{ type: "input_text", text: `${prompt}\n\nComparison payload:\n${JSON.stringify(payload, null, 2)}` }],
      },
    ],
    text: { format: { type: "json_object" } },
  });

  const outputText = extractOutputText(response);
  return JSON.parse(outputText);
}

async function compareCompanyAnalysisWithPeers(company, companyAnalysis, peerAnalyses) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("Missing OPENAI_API_KEY. Add it to .env before running peer comparison.");
  }

  const client = new OpenAI({ apiKey });
  const model = process.env.OPENAI_MODEL || "gpt-5-mini";
  const prompt = `
You are comparing the latest company-level financial analysis of one Indian listed company with its peers.

Return strict JSON with:
{
  "focusCompany": "${company.name}",
  "strengthsVsPeers": ["..."],
  "weaknessesVsPeers": ["..."],
  "peerHighlights": [{"company":"...", "positive":"...", "negative":"..."}],
  "overallVerdict": "..."
}

Be concise, balanced, and comparative. Do not give investment advice.
`;

  const payload = {
    company: {
      name: company.name,
      ticker: company.ticker,
      analysis: companyAnalysis,
    },
    peers: peerAnalyses.map((peer) => ({
      company: peer.company,
      ticker: peer.ticker,
      analysis: peer.analysis,
    })),
  };

  const response = await client.responses.create({
    model,
    input: [
      {
        role: "user",
        content: [{ type: "input_text", text: `${prompt}\n\nComparison payload:\n${JSON.stringify(payload, null, 2)}` }],
      },
    ],
    text: { format: { type: "json_object" } },
  });

  const outputText = extractOutputText(response);
  return JSON.parse(outputText);
}

async function runFilingAnalysis(db, filingId) {
  const filing = await db.get("SELECT * FROM company_filings WHERE id = ?", filingId);
  if (!filing) {
    throw new Error("Filing not found.");
  }

  const company = await db.get("SELECT * FROM companies WHERE id = ?", filing.company_id);
  const analysis = await analyzeCompanyFiling(company, filing);
  await db.run(
    "UPDATE company_filings SET analysis_json = ?, updated_at = ? WHERE id = ?",
    JSON.stringify(analysis),
    nowIso(),
    filing.id
  );

  return db.get("SELECT * FROM company_filings WHERE id = ?", filing.id);
}

async function runCompanyAnalysis(db, companyId) {
  const company = await db.get("SELECT * FROM companies WHERE id = ?", companyId);
  if (!company) {
    throw new Error("Company not found.");
  }

  const filings = await db.all(
    `SELECT * FROM company_filings
     WHERE company_id = ?
       AND filing_text IS NOT NULL
       AND TRIM(COALESCE(filing_text, '')) <> ''
     ORDER BY filing_date DESC, created_at DESC
     LIMIT 4`,
    companyId
  );

  if (!filings.length) {
    throw new Error("No source documents available for company-level analysis.");
  }

  const analysis = await analyzeCompanySituation(company, filings);
  const existing = await db.get(
    "SELECT id FROM company_analysis_runs WHERE company_id = ? ORDER BY created_at DESC LIMIT 1",
    companyId
  );
  const timestamp = nowIso();

  if (existing) {
    await db.run(
      `UPDATE company_analysis_runs
       SET source_filing_ids_json = ?, analysis_json = ?, updated_at = ?
       WHERE id = ?`,
      JSON.stringify(filings.map((filing) => filing.id)),
      JSON.stringify(analysis),
      timestamp,
      existing.id
    );
    return db.get("SELECT * FROM company_analysis_runs WHERE id = ?", existing.id);
  }

  const id = crypto.randomUUID();
  await db.run(
    `INSERT INTO company_analysis_runs
     (id, company_id, source_filing_ids_json, analysis_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    companyId,
    JSON.stringify(filings.map((filing) => filing.id)),
    JSON.stringify(analysis),
    timestamp,
    timestamp
  );

  return db.get("SELECT * FROM company_analysis_runs WHERE id = ?", id);
}

async function runIndianSourceFetch(db, companyId, maxSources) {
  const companyRow = await db.get("SELECT * FROM companies WHERE id = ?", companyId);
  if (!companyRow) {
    throw new Error("Company not found.");
  }

  const company = mapCompanyRow(companyRow);
  const indianSources = await fetchLatestIndianSourcesForCompany(company, maxSources);
  const saved = [];
  for (const source of indianSources) {
    const row = await saveDownloadedFiling(db, company, source);
    saved.push(mapFilingRow(row));
  }

  return { company, filings: saved };
}

async function getCompanyWithDetails(db, companyId) {
  const companyRow = await db.get("SELECT * FROM companies WHERE id = ?", companyId);
  if (!companyRow) return null;

  const filings = await db.all(
    "SELECT * FROM company_filings WHERE company_id = ? ORDER BY filing_date DESC, created_at DESC",
    companyId
  );
  const comparison = await db.get(
    "SELECT * FROM peer_comparisons WHERE company_id = ? ORDER BY created_at DESC LIMIT 1",
    companyId
  );
  const companyAnalysis = await db.get(
    "SELECT * FROM company_analysis_runs WHERE company_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1",
    companyId
  );

  return {
    company: mapCompanyRow(companyRow),
    filings: filings.map(mapFilingRow),
    latestCompanyAnalysis: companyAnalysis
      ? {
          id: companyAnalysis.id,
          sourceFilingIds: safeJsonParse(companyAnalysis.source_filing_ids_json, []),
          analysis: safeJsonParse(companyAnalysis.analysis_json, null),
          createdAt: companyAnalysis.created_at,
          updatedAt: companyAnalysis.updated_at,
        }
      : null,
    latestPeerComparison: comparison
      ? {
          id: comparison.id,
          focalFilingId: comparison.focal_filing_id,
          peerGroup: comparison.peer_group,
          comparison: safeJsonParse(comparison.comparison_json, null),
          createdAt: comparison.created_at,
        }
      : null,
  };
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, app: "Company Financial Analysis" });
});

app.get("/api/companies", async (_req, res) => {
  const db = await getDb();
  const rows = await db.all(
    `SELECT c.*,
            COUNT(f.id) AS filing_count,
            MAX(f.filing_date) AS latest_filing_date
     FROM companies c
     LEFT JOIN company_filings f ON f.company_id = c.id
     GROUP BY c.id
     ORDER BY c.updated_at DESC`
  );

  res.json({
    companies: rows.map((row) => ({
      ...mapCompanyRow(row),
      filingCount: Number(row.filing_count || 0),
      latestFilingDate: row.latest_filing_date || "",
    })),
  });
});

app.post("/api/companies", async (req, res) => {
  try {
    const db = await getDb();
    const company = await upsertCompany(db, req.body || {});
    res.json({ company: mapCompanyRow(company) });
  } catch (error) {
    res.status(400).json({ error: error.message || "Unable to save company." });
  }
});

app.get("/api/companies/:id", async (req, res) => {
  const db = await getDb();
  const details = await getCompanyWithDetails(db, req.params.id);
  if (!details) {
    res.status(404).json({ error: "Company not found." });
    return;
  }

  res.json(details);
});

app.post("/api/companies/:id/fetch-sources", async (req, res) => {
  try {
    const db = await getDb();
    const maxSources = Math.min(Math.max(Number(req.body?.maxSources || 4), 1), 8);
    const payload = await runIndianSourceFetch(db, req.params.id, maxSources);
    res.json(payload);
  } catch (error) {
    const status = error.message === "Company not found." ? 404 : 500;
    res.status(status).json({ error: error.message || "Unable to fetch source documents." });
  }
});

app.post("/api/companies/:id/fetch-filings", async (req, res) => {
  try {
    const db = await getDb();
    const maxSources = Math.min(Math.max(Number(req.body?.maxFilings || 4), 1), 8);
    const payload = await runIndianSourceFetch(db, req.params.id, maxSources);
    res.json(payload);
  } catch (error) {
    const status = error.message === "Company not found." ? 404 : 500;
    res.status(status).json({ error: error.message || "Unable to fetch source documents." });
  }
});

app.post("/api/companies/:id/manual-filing", async (req, res) => {
  try {
    const db = await getDb();
    const companyRow = await db.get("SELECT * FROM companies WHERE id = ?", req.params.id);
    if (!companyRow) {
      res.status(404).json({ error: "Company not found." });
      return;
    }

    const payload = req.body || {};
    if (!payload.sourceUrl || !payload.filingType) {
      res.status(400).json({ error: "sourceUrl and filingType are required." });
      return;
    }

    const row = await saveDownloadedFiling(db, mapCompanyRow(companyRow), {
      filingType: payload.filingType,
      periodLabel: payload.periodLabel || "",
      fiscalYear: payload.fiscalYear || null,
      fiscalQuarter: payload.fiscalQuarter || "",
      accessionNumber: payload.accessionNumber || "",
      filingDate: payload.filingDate || "",
      sourceName: payload.sourceName || "Manual URL",
      sourceUrl: payload.sourceUrl,
      contentType: payload.contentType || "text/html",
    });

    res.json({ filing: mapFilingRow(row) });
  } catch (error) {
    res.status(500).json({ error: error.message || "Unable to save manual source." });
  }
});

app.post("/api/filings/:id/analyze", async (req, res) => {
  try {
    const db = await getDb();
    const updated = await runFilingAnalysis(db, req.params.id);
    res.json({ filing: mapFilingRow(updated) });
  } catch (error) {
    const status = error.message === "Filing not found." ? 404 : 500;
    res.status(status).json({ error: error.message || "Unable to analyze source." });
  }
});

app.post("/api/companies/:id/analyze-latest", async (req, res) => {
  try {
    const db = await getDb();
    const updated = await runCompanyAnalysis(db, req.params.id);
    res.json({
      companyAnalysis: {
        id: updated.id,
        sourceFilingIds: safeJsonParse(updated.source_filing_ids_json, []),
        analysis: safeJsonParse(updated.analysis_json, null),
        createdAt: updated.created_at,
        updatedAt: updated.updated_at,
      },
    });
  } catch (error) {
    res.status(500).json({ error: error.message || "Unable to analyze the latest result source." });
  }
});

app.post("/api/companies/:id/compare-peers", async (req, res) => {
  try {
    const db = await getDb();
    const companyRow = await db.get("SELECT * FROM companies WHERE id = ?", req.params.id);
    if (!companyRow) {
      res.status(404).json({ error: "Company not found." });
      return;
    }

    const company = mapCompanyRow(companyRow);
    const latestCompanyAnalysis = await db.get(
      `SELECT * FROM company_analysis_runs
       WHERE company_id = ?
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
      company.id
    );

    if (!latestCompanyAnalysis) {
      res.status(400).json({ error: "Run company financial analysis for the focus company first." });
      return;
    }

    const peerTickers =
      (Array.isArray(req.body?.peerTickers) ? req.body.peerTickers : company.peerTickers || [])
        .map((item) => String(item).trim().toUpperCase())
        .filter(Boolean);

    let peerRows = [];
    if (peerTickers.length) {
      const placeholders = peerTickers.map(() => "?").join(",");
      peerRows = await db.all(
        `SELECT a.*, c.name AS company_name, c.ticker
         FROM company_analysis_runs a
         JOIN companies c ON c.id = a.company_id
         WHERE c.ticker IN (${placeholders})
           AND a.id IN (
             SELECT id FROM company_analysis_runs
             WHERE company_id = c.id
             ORDER BY updated_at DESC, created_at DESC
             LIMIT 1
           )`,
        ...peerTickers
      );
    } else if (company.peerGroup) {
      peerRows = await db.all(
        `SELECT a.*, c.name AS company_name, c.ticker
         FROM company_analysis_runs a
         JOIN companies c ON c.id = a.company_id
         WHERE c.peer_group = ?
           AND c.id != ?
           AND a.id IN (
             SELECT id FROM company_analysis_runs
             WHERE company_id = c.id
             ORDER BY updated_at DESC, created_at DESC
             LIMIT 1
           )`,
        company.peerGroup,
        company.id
      );
    }

    if (!peerRows.length) {
      res.status(400).json({ error: "No analyzed peer companies found. Add peer tickers and run company analysis for them first." });
      return;
    }

    const comparisonJson = await compareCompanyAnalysisWithPeers(
      company,
      safeJsonParse(latestCompanyAnalysis.analysis_json, null),
      peerRows.map((row) => ({
        company: row.company_name,
        ticker: row.ticker,
        analysis: safeJsonParse(row.analysis_json, null),
      }))
    );
    const comparisonId = crypto.randomUUID();
    await db.run(
      `INSERT INTO peer_comparisons (id, company_id, focal_filing_id, peer_group, comparison_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      comparisonId,
      company.id,
      null,
      company.peerGroup || "",
      JSON.stringify(comparisonJson),
      nowIso()
    );

    res.json({
      comparison: {
        id: comparisonId,
        companyId: company.id,
        focalFilingId: null,
        peerGroup: company.peerGroup || "",
        result: comparisonJson,
      },
    });
  } catch (error) {
    res.status(500).json({ error: error.message || "Unable to compare company with peers." });
  }
});

app.listen(port, () => {
  console.log(`Company Financial Analysis running at http://localhost:${port}`);
});
