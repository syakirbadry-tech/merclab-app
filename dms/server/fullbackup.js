// Full backup: every record, every attached file and a copy of every customer
// document, in one ZIP with a manifest. Made on the server (into a temporary
// file), checked by reading it back, then downloaded from the phone.
//
// "complete" is only ever reported when every attached file was downloaded at
// the expected size AND the finished ZIP passed the checksum check. Anything
// else is "incomplete" (with the list) or "failed" (nothing to download).

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const express = require("express");
const db = require("./airtable");
const { createZip, openZip, sha256 } = require("./zip");

const FORMAT = "merclab-backup";
const SCHEMA_VERSION = 1;
const APP_VERSION = (process.env.RENDER_GIT_COMMIT || "").slice(0, 7) || "local";
const KEEP_MS = 30 * 60 * 1000;
const FONTS = ["arimo-latin-400-normal.woff2", "arimo-latin-700-normal.woff2"];

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Signed file links must never end up in a message, a log or the manifest.
const safeMessage = (err) => String(err?.message || err).replace(/https?:\/\/\S+/g, "[link]").slice(0, 200);

const safeName = (name) => String(name || "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "").trim().slice(0, 100) || "file";

// Airtable attachment values: [{ id: "att…", url, filename, size, type }].
const isAttachmentValue = (v) => Array.isArray(v) && v.length > 0 && v.every((a) => a && typeof a === "object" && /^att/.test(String(a.id || "")));

// The server's private push key is a secret, not business data. It is left out
// of every backup; after a restore the server makes a new one and each phone
// turns alerts on again.
function redact(table, record) {
  const kind = record.fields?.Kind;
  if (table !== "push" || (kind?.name || kind) !== "Server key") return { record, redacted: false };
  const { "Data JSON": _secret, ...fields } = record.fields;
  return { record: { ...record, fields }, redacted: true };
}

async function withRetry(fn, { tries = 4, sleep = realSleep } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn(i);
    } catch (err) {
      last = err;
      if (i < tries - 1) await sleep(1000 * 2 ** i);
    }
  }
  throw last;
}

// Airtable file links expire (about two hours). So a failed download reads the
// record again for a fresh link before the next try.
async function download(item, { database, fetchFn, sleep }) {
  let url = item.att.url;
  return withRetry(async (attempt) => {
    if (attempt > 0) {
      const fresh = await database.get(item.table, item.record).catch(() => null);
      url = fresh?.fields?.[item.field]?.find?.((a) => a.id === item.att.id)?.url || url;
    }
    if (!url) throw new Error("the database gave no download link");
    const res = await fetchFn(url, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`download failed (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (Number.isFinite(item.att.size) && buf.length !== item.att.size) {
      throw new Error(`wrong size: got ${buf.length} bytes, expected ${item.att.size}`);
    }
    return buf;
  }, { sleep });
}

// Printable copies of estimates, invoices, receipts and credit notes. These
// are made from the records (the app never stores them), so a failure here is
// listed but does not make the backup incomplete.
async function addDocuments(zip, tables, qr, manifest) {
  // Loaded here: these modules load the routes, which load this file.
  const { render } = require("./template");
  const { jobDoc, receiptDoc } = require("./docs");
  const { jobOut, paymentOut, loadSettings, companyFor } = require("./routes");
  const F = require("./finance");

  const company = companyFor(await loadSettings());
  company.duitNowQrImage = qr ? `data:${qr.type};base64,${qr.buf.toString("base64")}` : null;
  const opts = { screen: false, fontBase: "fonts/" };
  for (const f of FONTS) await zip.add(`documents/fonts/${f}`, await fs.promises.readFile(path.join(__dirname, "..", "public", "fonts", f)));

  async function put(kind, record, number, make) {
    try {
      const html = make();
      const name = `documents/${safeName(number)}-${kind}-${record}.html`;
      const meta = await zip.add(name, html);
      manifest.documents.push({ path: name, kind, record, ...meta });
    } catch (err) {
      manifest.documentsSkipped.push({ kind, record, number, reason: safeMessage(err) });
    }
  }

  const jobs = new Map((tables.quotes || []).map((r) => [r.id, jobOut(r)]));
  for (const job of jobs.values()) {
    if (job.estimateNo) await put("estimate", job.id, job.estimateNo, () => render(jobDoc(job, "estimate"), company, opts));
    if (job.invoiceNo) await put("invoice", job.id, job.invoiceNo, () => render(jobDoc(job, "invoice"), company, opts));
  }
  const payments = (tables.payments || []).map(paymentOut);
  for (const p of payments) {
    await put("receipt", p.id, p.receiptNo || "receipt", () => {
      const job = jobs.get(p.jobId);
      if (!job) throw new Error("its job is not in the database");
      return render(receiptDoc(p, job, payments.filter((x) => x.jobId === job.id), company), company, opts);
    });
  }
  for (const row of tables.credits || []) {
    const cn = F.creditOut(row);
    await put("credit-note", row.id, cn.no || "CN", () => F.creditNotePage(cn, jobs.get(cn.jobId) || null, company));
  }
}

const README = `The Merc Lab DMS: full backup

manifest.json     What is in this backup. "status" must say "complete".
records/          Every database table, one JSON file each.
files/            Every uploaded file: files/<table>/<record id>/<file id>-<name>.
                  manifest.json links each one to its table, record and field.
documents/        Printable copies of estimates, invoices, receipts and credit
                  notes, made from the records at backup time.

This file holds customer details. Keep it private.
`;

/**
 * Write a full backup ZIP to `file`.
 * @returns the manifest, with status "complete" or "incomplete"
 * @throws if the records cannot all be read or the ZIP cannot be written/verified
 */
async function buildBackup({ file, database = db, fetchFn = fetch, now = new Date(), sleep = realSleep, documents = true, onProgress = () => {} }) {
  const zip = await createZip(file, now);
  const manifest = {
    format: FORMAT,
    schemaVersion: SCHEMA_VERSION,
    appVersion: APP_VERSION,
    madeAt: now.toISOString(),
    status: "incomplete",
    totals: {},
    tables: {},
    files: [],
    missing: [],
    documents: [],
    documentsSkipped: [],
    redacted: [],
  };
  try {
    await zip.add("README.txt", README);

    const tables = {};
    let qr = null;
    for (const table of Object.keys(database.TABLES)) {
      onProgress({ step: `Reading ${table}` });
      const rows = (await withRetry(() => database.list(table), { sleep })).map((r) => {
        const x = redact(table, r);
        if (x.redacted) manifest.redacted.push({ table, record: r.id, field: "Data JSON", reason: "server push key (secret)" });
        return { id: x.record.id, createdTime: x.record.createdTime, fields: x.record.fields };
      });
      tables[table] = rows;
      const meta = await zip.add(`records/${table}.json`, JSON.stringify(rows, null, 1));
      manifest.tables[table] = { id: database.TABLES[table], records: rows.length, fields: [...new Set(rows.flatMap((r) => Object.keys(r.fields || {})))].sort(), ...meta };

      // Files are saved table by table, while their links are still fresh.
      const items = [];
      for (const r of rows) {
        for (const [field, v] of Object.entries(r.fields || {})) {
          if (isAttachmentValue(v)) for (const att of v) items.push({ table, record: r.id, field, att });
        }
      }
      let done = 0;
      const queue = [...items];
      const worker = async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          const { record, field, att } = item;
          const about = { table, record, field, id: att.id, filename: att.filename || "" };
          let buf;
          try {
            buf = await download(item, { database, fetchFn, sleep });
          } catch (err) {
            manifest.missing.push({ ...about, error: safeMessage(err) });
            continue;
          }
          const name = `files/${table}/${record}/${att.id}-${safeName(att.filename)}`;
          const saved = await zip.add(name, buf); // a write error fails the whole backup
          manifest.files.push({ path: name, ...about, type: att.type || "", ...saved });
          if (table === "settings" && field === "DuitNow QR" && /^image\/(png|jpeg|webp)$/.test(att.type || "")) qr = { type: att.type, buf };
          onProgress({ step: `Saving files of ${table}`, done: ++done, of: items.length });
        }
      };
      // Settle every worker before going on, so a failure cannot leave one writing.
      const results = await Promise.allSettled([worker(), worker(), worker()]);
      const broken = results.find((r) => r.status === "rejected");
      if (broken) throw broken.reason;
    }

    if (documents) {
      onProgress({ step: "Making document copies" });
      await addDocuments(zip, tables, qr, manifest);
    }

    manifest.files.sort((a, b) => a.path.localeCompare(b.path));
    manifest.status = manifest.missing.length ? "incomplete" : "complete";
    manifest.totals = {
      tables: Object.keys(manifest.tables).length,
      records: Object.values(manifest.tables).reduce((s, t) => s + t.records, 0),
      files: manifest.files.length,
      fileBytes: manifest.files.reduce((s, f) => s + f.size, 0),
      missing: manifest.missing.length,
      documents: manifest.documents.length,
      documentsSkipped: manifest.documentsSkipped.length,
    };
    const text = JSON.stringify(manifest, null, 1);
    await zip.add("manifest.json", text);
    await zip.add("manifest.sha256", `${sha256(Buffer.from(text))}  manifest.json\n`);
    await zip.close();
  } catch (err) {
    await zip.abort();
    throw err;
  }

  onProgress({ step: "Checking the file" });
  const check = await verifyBackup(file);
  if (check.problems.length) throw new Error(`The finished file failed its check: ${check.problems[0]}`);
  return manifest;
}

/**
 * Read a backup ZIP back and check it against its own manifest.
 * @returns { ok, complete, problems[], manifest }. ok = undamaged; complete = undamaged AND nothing missing.
 */
async function verifyBackup(file) {
  const problems = [];
  let manifest = null;
  let zip;
  try {
    zip = await openZip(file);
    const text = await zip.read("manifest.json");
    const expected = String(await zip.read("manifest.sha256")).split(" ")[0];
    if (sha256(text) !== expected) problems.push("manifest.json does not match its checksum");
    manifest = JSON.parse(String(text));
    if (manifest.format !== FORMAT) problems.push("not a Merc Lab backup");
    if (manifest.schemaVersion !== SCHEMA_VERSION) problems.push(`unknown schema version ${manifest.schemaVersion}`);

    const listed = new Set(["manifest.json", "manifest.sha256", "README.txt"]);
    const entries = [
      ...Object.entries(manifest.tables || {}).map(([t, m]) => ({ ...m, path: `records/${t}.json`, table: t })),
      ...(manifest.files || []),
      ...(manifest.documents || []),
    ];
    for (const e of entries) {
      listed.add(e.path);
      try {
        const buf = await zip.read(e.path);
        if (buf.length !== e.size || sha256(buf) !== e.sha256) problems.push(`${e.path} does not match its checksum`);
        else if (e.records !== undefined && JSON.parse(String(buf)).length !== e.records) problems.push(`${e.table}: record count is wrong`);
      } catch (err) {
        problems.push(safeMessage(err));
      }
    }
    for (const name of zip.names) if (!listed.has(name) && !name.startsWith("documents/fonts/")) problems.push(`unlisted file: ${name}`);

    // Every attachment named in the records must be saved or listed as missing.
    const have = new Set([...(manifest.files || []), ...(manifest.missing || [])].map((f) => `${f.table}/${f.record}/${f.id}`));
    for (const table of Object.keys(manifest.tables || {})) {
      for (const r of JSON.parse(String(await zip.read(`records/${table}.json`)))) {
        for (const v of Object.values(r.fields || {})) {
          if (isAttachmentValue(v)) for (const a of v) if (!have.has(`${table}/${r.id}/${a.id}`)) problems.push(`${table}/${r.id}: a file is not accounted for`);
        }
      }
    }
  } catch (err) {
    problems.push(safeMessage(err));
  } finally {
    await zip?.close();
  }
  const ok = !problems.length;
  return { ok, complete: ok && manifest?.status === "complete" && !manifest.missing.length, problems, manifest };
}

// ---------- jobs and routes (login is required by the caller) ----------

// One backup at a time, kept in memory and in the temp folder. A server
// restart forgets it, which only means making it again.
let job = null;
const options = {}; // tests swap fetchFn and sleep here

function discard() {
  if (!job) return;
  clearTimeout(job.timer);
  fs.rmSync(job.dir, { recursive: true, force: true });
  job = null;
}

function start() {
  if (job?.state === "running") return job;
  discard();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "merclab-backup-"));
  const current = { id: crypto.randomBytes(16).toString("hex"), dir, file: path.join(dir, "backup.zip"), state: "running", startedAt: new Date().toISOString(), progress: { step: "Starting" } };
  job = current;
  current.promise = buildBackup({ ...options, file: current.file, onProgress: (p) => (current.progress = p) })
    .then((m) => {
      current.state = m.status;
      current.totals = m.totals;
      current.madeAt = m.madeAt;
      current.missing = m.missing.slice(0, 50).map(({ table, record, field, filename, error }) => ({ table, record, field, filename, error }));
      current.bytes = fs.statSync(current.file).size;
    })
    .catch((err) => {
      console.error("[backup]", safeMessage(err));
      current.state = "failed";
      current.error = safeMessage(err);
      fs.rmSync(current.file, { force: true });
    })
    .finally(() => {
      current.timer = setTimeout(() => job === current && discard(), KEEP_MS);
      current.timer.unref?.();
    });
  return current;
}

const status = (j) => (j ? { id: j.id, state: j.state, startedAt: j.startedAt, madeAt: j.madeAt, progress: j.progress, totals: j.totals, missing: j.missing, bytes: j.bytes, error: j.error } : { state: "none" });

const router = express.Router();
router.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
router.post("/", (req, res) => res.status(202).json(status(start())));
router.get("/", (req, res) => res.json(status(job)));
router.get("/:id/download", (req, res) => {
  if (!job || req.params.id !== job.id || !["complete", "incomplete"].includes(job.state)) {
    return res.status(404).json({ error: "That backup is no longer here. Please make a new one." });
  }
  const mark = job.state === "complete" ? "" : "-INCOMPLETE";
  res.download(job.file, `merclab-full-backup-${job.madeAt.slice(0, 16).replace(/[:T]/g, "-")}${mark}.zip`, (err) => {
    if (err && !res.headersSent) res.status(500).json({ error: "Could not send the file. Please try again." });
  });
});

module.exports = { router, buildBackup, verifyBackup, redact, SCHEMA_VERSION, options, _current: () => job, _reset: discard };
