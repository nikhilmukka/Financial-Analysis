require("dotenv").config();
const express = require("express");
const session = require("express-session");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { parse } = require("csv-parse/sync");
const OpenAI = require("openai");
const { getDb } = require("./db");
const Stripe = require("stripe");
const nodemailer = require("nodemailer");

const app = express();
const port = process.env.PORT || 3000;

const dataDir = path.join(__dirname, "data");
const uploadDir = path.join(dataDir, "uploads");

fs.mkdirSync(uploadDir, { recursive: true });

const sessionSecret = process.env.SESSION_SECRET || "dev_session_secret_change_me";
const stripeSecretKey = process.env.STRIPE_SECRET_KEY || "";
const stripePublishableKey = process.env.STRIPE_PUBLISHABLE_KEY || "";
const stripe = stripeSecretKey ? new Stripe(stripeSecretKey) : null;
const smtpEmail = process.env.SMTP_EMAIL || "";
const smtpAppPassword = process.env.SMTP_APP_PASSWORD || "";

const mailer = smtpEmail && smtpAppPassword
  ? nodemailer.createTransport({
      service: "gmail",
      auth: { user: smtpEmail, pass: smtpAppPassword },
    })
  : null;

app.use(express.json({ limit: "2mb" }));
app.use(
  session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax" },
  })
);

app.use(express.static(__dirname));

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const id = crypto.randomUUID();
    const ext = path.extname(file.originalname) || ".dat";
    cb(null, `${id}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.includes("pdf") && !file.mimetype.includes("csv")) {
      cb(new Error("Only CSV or PDF files are allowed."));
      return;
    }
    cb(null, true);
  },
});

function requireAuth(req, res, next) {
  if (!req.session.userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

function normalizeHeader(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function buildCsvMapping(headers) {
  const normalized = headers.map((header) => ({
    header,
    key: normalizeHeader(header),
  }));

  const pick = (candidates) => {
    for (const candidate of candidates) {
      const found = normalized.find((h) => h.key.includes(candidate));
      if (found) return found.header;
    }
    return null;
  };

  return {
    date: pick(["date", "transactiondate", "posteddate"]),
    description: pick(["description", "memo", "details", "narrative", "transactiondescription"]),
    amount: pick(["amount", "transactionamount", "amt", "amountusd", "value"]),
    debit: pick(["debit", "withdrawal", "dr", "outflow"]),
    credit: pick(["credit", "deposit", "cr", "inflow"]),
    balance: pick(["balance", "runningbalance", "endingbalance"]),
    currency: pick(["currency", "curr"]),
  };
}

function parseAmount(raw) {
  return parseFloat(String(raw || "").replace(/[^0-9.-]/g, "")) || 0;
}

function normalizeCsvRecords(records, mapping, statementId) {
  return records
    .map((record, index) => {
      const date = mapping.date ? record[mapping.date] : record.Date || record.date || "";
      const description =
        (mapping.description && record[mapping.description]) ||
        record.Description ||
        record.description ||
        record.Memo ||
        record.memo ||
        record["Transaction Description"] ||
        `Transaction ${index + 1}`;

      const amountRaw = mapping.amount ? record[mapping.amount] : record.Amount || record.amount || "";
      const debitRaw = mapping.debit ? record[mapping.debit] : record.Debit || record.debit || "";
      const creditRaw = mapping.credit ? record[mapping.credit] : record.Credit || record.credit || "";

      let amount = 0;
      if (amountRaw !== "" && amountRaw !== undefined) {
        amount = parseAmount(amountRaw);
      } else if (debitRaw !== "" || creditRaw !== "") {
        const debit = parseAmount(debitRaw);
        const credit = parseAmount(creditRaw);
        amount = credit - debit;
      }

      return {
        id: crypto
          .createHash("sha256")
          .update(`${statementId}-${date}-${description}-${amount}`)
          .digest("hex")
          .slice(0, 16),
        date,
        description,
        amount,
        raw: record,
      };
    })
    .filter((tx) => tx.description);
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

async function analyzeWithOpenAI({ transactions, fileMeta, feedback }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return {
      error: "Missing OPENAI_API_KEY. Set it in your environment to run analysis.",
    };
  }

  const client = new OpenAI({ apiKey });
  const model = process.env.OPENAI_MODEL || "gpt-5-mini";

  const feedbackText = feedback.length
    ? `User overrides to respect: ${feedback.map((f) => `${f.transaction_id || f.transactionId}: ${f.category}`).join("; ")}`
    : "No overrides.";

  const basePrompt = `You are a financial analyst. Categorize every transaction and return JSON only.\n\n${feedbackText}\n\nReturn JSON with:\n- transactions: array of {id,date,description,amount,category,confidence,notes}\n- summary: {total_income,total_expense,net,top_categories:[{category,total}]}\n- suggestions: {streamline:[...], investments:[...]}\n\nCategories must be one of: Housing, Utilities, Groceries, Dining, Transport, Healthcare, Entertainment, Shopping, Travel, Education, Transfers, Income, Fees, Other.\n\nKeep investment suggestions general and non-personal.`;

  let uploadedFileId = null;
  if (fileMeta) {
    const uploadResult = await client.files.create({
      file: fs.createReadStream(fileMeta.filePath),
      purpose: "user_data",
    });
    uploadedFileId = uploadResult.id;
  }

  const input = fileMeta
    ? [
        {
          role: "user",
          content: [
            { type: "input_file", file_id: uploadedFileId },
            { type: "input_text", text: basePrompt },
          ],
        },
      ]
    : [
        {
          role: "user",
          content: [
            { type: "input_text", text: `${basePrompt}\n\nTransactions:\n${JSON.stringify(transactions, null, 2)}` },
          ],
        },
      ];

  const response = await client.responses.create({
    model,
    input,
    text: { format: { type: "json_object" } },
  });

  const outputText = extractOutputText(response);
  try {
    return JSON.parse(outputText);
  } catch (error) {
    return {
      error: "Model response could not be parsed as JSON.",
      raw: outputText,
    };
  }
}

app.post("/api/register-init", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    res.status(400).json({ error: "Email and password are required." });
    return;
  }
  if (!mailer) {
    res.status(500).json({ error: "Email service not configured. Set SMTP_EMAIL and SMTP_APP_PASSWORD." });
    return;
  }

  const db = await getDb();
  const existing = await db.get("SELECT id FROM users WHERE email = ?", email);
  if (existing) {
    res.status(409).json({ error: "Email already registered." });
    return;
  }

  const otpCode = String(Math.floor(100000 + Math.random() * 900000));
  const otpHash = bcrypt.hashSync(otpCode, 10);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
  const requestId = crypto.randomUUID();

  await db.run(
    "INSERT INTO otp_requests (id, email, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    requestId,
    email,
    otpHash,
    expiresAt,
    now.toISOString()
  );

  await mailer.sendMail({
    from: smtpEmail,
    to: email,
    subject: "Your Ledger Lens verification code",
    text: `Your verification code is ${otpCode}. It expires in 10 minutes.`,
  });

  const passwordHash = bcrypt.hashSync(password, 10);
  res.json({ ok: true, requestId, passwordHash });
});

app.post("/api/register-verify", async (req, res) => {
  const { email, passwordHash, otp, requestId } = req.body;
  if (!email || !passwordHash || !otp || !requestId) {
    res.status(400).json({ error: "Missing verification data." });
    return;
  }

  const db = await getDb();
  const otpRow = await db.get(
    "SELECT * FROM otp_requests WHERE id = ? AND email = ?",
    requestId,
    email
  );
  if (!otpRow) {
    res.status(400).json({ error: "OTP request not found." });
    return;
  }

  if (new Date(otpRow.expires_at) < new Date()) {
    res.status(400).json({ error: "OTP expired. Request a new one." });
    return;
  }

  const otpMatches = bcrypt.compareSync(otp, otpRow.code_hash);
  if (!otpMatches) {
    res.status(400).json({ error: "Invalid OTP." });
    return;
  }

  const existing = await db.get("SELECT id FROM users WHERE email = ?", email);
  if (existing) {
    res.status(409).json({ error: "Email already registered." });
    return;
  }

  const user = { id: crypto.randomUUID(), email, passwordHash, createdAt: new Date().toISOString() };
  await db.run(
    "INSERT INTO users (id, email, password_hash, created_at, email_verified) VALUES (?, ?, ?, ?, 1)",
    user.id,
    user.email,
    user.passwordHash,
    user.createdAt
  );
  await db.run("DELETE FROM otp_requests WHERE id = ?", requestId);

  req.session.userId = user.id;
  res.json({ id: user.id, email: user.email });
});

app.post("/api/login", async (req, res) => {
  const { email, password } = req.body;
  const db = await getDb();
  const user = await db.get("SELECT * FROM users WHERE email = ?", email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    res.status(401).json({ error: "Invalid credentials." });
    return;
  }
  if (!user.email_verified) {
    res.status(403).json({ error: "Email not verified." });
    return;
  }
  req.session.userId = user.id;
  res.json({ id: user.id, email: user.email });
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => {
    res.json({ ok: true });
  });
});

app.get("/api/me", async (req, res) => {
  if (!req.session.userId) {
    res.json({ user: null });
    return;
  }
  const db = await getDb();
  const user = await db.get("SELECT id, email FROM users WHERE id = ?", req.session.userId);
  if (!user) {
    res.json({ user: null });
    return;
  }
  res.json({ user: { id: user.id, email: user.email } });
});

app.get("/api/stripe-config", (_req, res) => {
  res.json({ publishableKey: stripePublishableKey });
});

app.post("/api/upload", requireAuth, upload.single("statement"), async (req, res) => {
  try {
    const db = await getDb();
    const user = await db.get("SELECT id FROM users WHERE id = ?", req.session.userId);
    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "File missing." });
      return;
    }

    const statementId = crypto.randomUUID();
    const filePath = file.path;
    const uploadedAt = new Date().toISOString();
    let transactions = [];
    let analysisResult = null;
    let csvMapping = null;

    if (file.mimetype.includes("csv")) {
      const csvText = fs.readFileSync(filePath, "utf8");
      const records = parse(csvText, { columns: true, skip_empty_lines: true, trim: true });
      const headers = Object.keys(records[0] || {});
      csvMapping = buildCsvMapping(headers);
      transactions = normalizeCsvRecords(records, csvMapping, statementId);

      await db.run(
        "INSERT INTO statements (id, user_id, filename, original_name, mime_type, uploaded_at, csv_mapping, analysis_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        statementId,
        user.id,
        path.basename(filePath),
        file.originalname,
        file.mimetype,
        uploadedAt,
        JSON.stringify(csvMapping),
        null
      );

      const insertTx = await db.prepare(
        "INSERT INTO transactions (id, statement_id, date, description, amount, raw_json) VALUES (?, ?, ?, ?, ?, ?)"
      );
      for (const tx of transactions) {
        await insertTx.run(tx.id, statementId, tx.date, tx.description, tx.amount, JSON.stringify(tx.raw));
      }
      await insertTx.finalize();

      const feedback = await db.all("SELECT transaction_id, category FROM feedback WHERE user_id = ?", user.id);
      analysisResult = await analyzeWithOpenAI({ transactions, feedback });
    } else {
      await db.run(
        "INSERT INTO statements (id, user_id, filename, original_name, mime_type, uploaded_at, csv_mapping, analysis_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        statementId,
        user.id,
        path.basename(filePath),
        file.originalname,
        file.mimetype,
        uploadedAt,
        null,
        null
      );

      const feedback = await db.all("SELECT transaction_id, category FROM feedback WHERE user_id = ?", user.id);
      analysisResult = await analyzeWithOpenAI({
        transactions: [],
        feedback,
        fileMeta: { originalName: file.originalname, filePath },
      });

      if (analysisResult && Array.isArray(analysisResult.transactions)) {
        const insertTx = await db.prepare(
          "INSERT INTO transactions (id, statement_id, date, description, amount, category, confidence, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        );
        for (const tx of analysisResult.transactions) {
          await insertTx.run(
            tx.id,
            statementId,
            tx.date,
            tx.description,
            tx.amount,
            tx.category,
            tx.confidence,
            tx.notes
          );
        }
        await insertTx.finalize();
      }
    }

    if (analysisResult && Array.isArray(analysisResult.transactions)) {
      const updateTx = await db.prepare(
        "UPDATE transactions SET category = ?, confidence = ?, notes = ? WHERE id = ? AND statement_id = ?"
      );
      for (const tx of analysisResult.transactions) {
        await updateTx.run(tx.category, tx.confidence, tx.notes, tx.id, statementId);
      }
      await updateTx.finalize();
    }

    await db.run(
      "UPDATE statements SET analysis_json = ? WHERE id = ?",
      JSON.stringify(analysisResult),
      statementId
    );

    const statement = await db.get("SELECT * FROM statements WHERE id = ?", statementId);
    const storedTransactions = await db.all(
      "SELECT id, date, description, amount, category, confidence, notes FROM transactions WHERE statement_id = ?",
      statementId
    );

    res.json({
      statement: {
        id: statement.id,
        originalName: statement.original_name,
        uploadedAt: statement.uploaded_at,
        mimeType: statement.mime_type,
        csvMapping: statement.csv_mapping ? JSON.parse(statement.csv_mapping) : null,
        analysis: analysisResult,
        transactions: storedTransactions,
      },
    });
  } catch (error) {
    console.error("Upload failed:", error);
    res.status(500).json({ error: "Upload failed. Check server logs for details." });
  }
});

app.get("/api/statements", requireAuth, async (req, res) => {
  const db = await getDb();
  const statements = await db.all(
    "SELECT id, original_name, uploaded_at, mime_type FROM statements WHERE user_id = ? ORDER BY uploaded_at DESC",
    req.session.userId
  );
  res.json({
    statements: statements.map((s) => ({
      id: s.id,
      originalName: s.original_name,
      uploadedAt: s.uploaded_at,
      mimeType: s.mime_type,
    })),
  });
});

app.get("/api/statements/:id", requireAuth, async (req, res) => {
  const db = await getDb();
  const statement = await db.get(
    "SELECT * FROM statements WHERE id = ? AND user_id = ?",
    req.params.id,
    req.session.userId
  );
  if (!statement) {
    res.status(404).json({ error: "Not found." });
    return;
  }
  const transactions = await db.all(
    "SELECT id, date, description, amount, category, confidence, notes FROM transactions WHERE statement_id = ?",
    statement.id
  );
  res.json({
    statement: {
      id: statement.id,
      originalName: statement.original_name,
      uploadedAt: statement.uploaded_at,
      mimeType: statement.mime_type,
      csvMapping: statement.csv_mapping ? JSON.parse(statement.csv_mapping) : null,
      analysis: statement.analysis_json ? JSON.parse(statement.analysis_json) : null,
      transactions,
    },
  });
});

app.post("/api/statements/:id/feedback", requireAuth, async (req, res) => {
  const { transactionId, category, note } = req.body;
  const db = await getDb();
  const statement = await db.get(
    "SELECT id FROM statements WHERE id = ? AND user_id = ?",
    req.params.id,
    req.session.userId
  );
  if (!statement) {
    res.status(404).json({ error: "Statement not found." });
    return;
  }

  const feedbackId = crypto.randomUUID();
  await db.run(
    "INSERT INTO feedback (id, user_id, statement_id, transaction_id, category, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    feedbackId,
    req.session.userId,
    statement.id,
    transactionId,
    category,
    note || "",
    new Date().toISOString()
  );

  await db.run(
    "UPDATE transactions SET category = ? WHERE id = ? AND statement_id = ?",
    category,
    transactionId,
    statement.id
  );

  res.json({ ok: true });
});

app.post("/api/statements/:id/reanalyze", requireAuth, async (req, res) => {
  const db = await getDb();
  const statement = await db.get(
    "SELECT * FROM statements WHERE id = ? AND user_id = ?",
    req.params.id,
    req.session.userId
  );
  if (!statement) {
    res.status(404).json({ error: "Statement not found." });
    return;
  }

  const feedback = await db.all("SELECT transaction_id, category FROM feedback WHERE user_id = ?", req.session.userId);
  let analysisResult = null;

  if (statement.mime_type.includes("csv")) {
    const transactions = await db.all(
      "SELECT id, date, description, amount FROM transactions WHERE statement_id = ?",
      statement.id
    );
    analysisResult = await analyzeWithOpenAI({ transactions, feedback });
  } else {
    const filePath = path.join(uploadDir, statement.filename);
    analysisResult = await analyzeWithOpenAI({
      transactions: [],
      feedback,
      fileMeta: { originalName: statement.original_name, filePath },
    });
  }

  if (analysisResult && Array.isArray(analysisResult.transactions)) {
    const updateTx = await db.prepare(
      "UPDATE transactions SET category = ?, confidence = ?, notes = ? WHERE id = ? AND statement_id = ?"
    );
    for (const tx of analysisResult.transactions) {
      await updateTx.run(tx.category, tx.confidence, tx.notes, tx.id, statement.id);
    }
    await updateTx.finalize();
  }

  await db.run(
    "UPDATE statements SET analysis_json = ? WHERE id = ?",
    JSON.stringify(analysisResult),
    statement.id
  );

  const transactions = await db.all(
    "SELECT id, date, description, amount, category, confidence, notes FROM transactions WHERE statement_id = ?",
    statement.id
  );

  res.json({
    statement: {
      id: statement.id,
      originalName: statement.original_name,
      uploadedAt: statement.uploaded_at,
      mimeType: statement.mime_type,
      csvMapping: statement.csv_mapping ? JSON.parse(statement.csv_mapping) : null,
      analysis: analysisResult,
      transactions,
    },
  });
});

app.post("/api/create-checkout-session", requireAuth, async (req, res) => {
  if (!stripe) {
    res.status(500).json({ error: "Stripe not configured. Set STRIPE_SECRET_KEY." });
    return;
  }

  const { expertName, amount } = req.body;
  if (!expertName || !amount) {
    res.status(400).json({ error: "Missing expert or amount." });
    return;
  }

  const safeAmount = Math.round(Number(amount) * 100);
  if (!Number.isFinite(safeAmount) || safeAmount <= 0) {
    res.status(400).json({ error: "Invalid amount." });
    return;
  }

  const baseUrl = `${req.protocol}://${req.get("host")}`;

  try {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: `Consultation with ${expertName}`,
            },
            unit_amount: safeAmount,
          },
          quantity: 1,
        },
      ],
      success_url: `${baseUrl}/experts.html?success=1`,
      cancel_url: `${baseUrl}/experts.html?canceled=1`,
    });

    res.json({ id: session.id });
  } catch (error) {
    console.error("Stripe session error:", error);
    res.status(500).json({ error: "Stripe session failed." });
  }
});

app.listen(port, () => {
  console.log(`Ledger Lens backend running at http://localhost:${port}`);
});
