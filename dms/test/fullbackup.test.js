// Full backup and restore, with a synthetic database and fake file downloads.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

process.env.APP_PASSWORD = "test-pass";
process.env.SESSION_SECRET = "test-secret";
process.env.SETTINGS_CACHE_MS = "0";

const db = require("../server/airtable");
const { createApp } = require("../server/index");
const fb = require("../server/fullbackup");
const { restoreBackup } = require("../server/restore");
const { openZip, createZip } = require("../server/zip");
const reference = require("./fixtures/reference-estimate.json");

const noSleep = async () => {};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "merclab-fb-test-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// ---------- synthetic data ----------
const ID = (n) => "rec" + String(n).padStart(14, "0");
const bytes = (id) => Buffer.from(`synthetic file ${id}`);
const att = (id, filename, type = "image/jpeg") => ({ id, filename, type, size: bytes(id).length, url: `https://files.test/${id}?sig=secret123` });
let data;
function reset() {
  data = Object.fromEntries(Object.keys(db.TABLES).map((t) => [t, []]));
  const add = (t, n, fields) => data[t].push({ id: ID(n), createdTime: "2026-01-01T00:00:00.000Z", fields });
  add("settings", 1, { Key: "main", "Legal name": "Demo Workshop", "DuitNow QR": [att("attQR", "qr.png", "image/png")] });
  add("customers", 2, { Name: "Demo Customer" });
  add("vehicles", 3, { Plate: "ABC 1234", Photo: [att("attCAR", "front.jpg")], "Condition photos": [att("attBEFORE", "before.jpg"), att("attAFTER", "a/b:c?.jpg")], Customer: [ID(2)] });
  add("quotes", 4, {
    "Quote no": "EST-2026-00001", "Invoice no": "INV-2026-00001", Date: "2026-11-19", "Invoice date": "2026-11-20", "Repair date": "2026-11-20", "Customer name": "Demo Customer",
    Car: "Mercedes-Benz C200", Plate: "ABC 1234", "Mileage km": 72000, "Items JSON": JSON.stringify(reference.groups), "Customer record": ID(2), "Vehicle record": ID(3),
    "Job photos": [att("attJOB", "inspection.jpg")], "Job JSON": JSON.stringify({ customerId: ID(2) }),
  });
  add("payments", 5, { "Receipt no": "OR-2026-00001", "Quotation record": ID(4), Amount: 100, "Paid on": "2026-11-20", Proof: [att("attSLIP", "slip.pdf", "application/pdf")] });
  add("purchases", 6, { "Supplier": "Demo Supplier", Receipt: [att("attSUPPLIER", "invoice.pdf", "application/pdf")] });
  add("expenses", 7, { Receipt: [att("attEXP", "bill.jpg")] });
  add("inbox", 8, { File: [att("attINBOX", "forwarded.jpg")] });
  add("faults", 9, { Title: "Demo fault", Files: [att("attHUB", "guide.pdf", "application/pdf")] });
  add("push", 10, { Name: "Server key (do not share)", Kind: "Server key", "Data JSON": JSON.stringify({ privateKey: "TOPSECRETKEY" }) });
  add("push", 11, { Name: "Phone", Kind: "Device", "Data JSON": "{}" });
}
const FILES = 10;
const copy = (r) => structuredClone(r);
db.list = async (t) => data[t].map(copy);
db.get = async (t, id) => copy(data[t].find((r) => r.id === id));

const okFetch = async (url) => {
  const id = new URL(url).pathname.slice(1);
  return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(bytes(id)).buffer };
};
const failing = (ids, status = 404) => async (url) => (ids.includes(new URL(url).pathname.slice(1)) ? { ok: false, status } : okFetch(url));

let n = 0;
const build = (opts = {}) => {
  const file = path.join(dir, `b${++n}.zip`);
  return fb.buildBackup({ file, fetchFn: okFetch, sleep: noSleep, ...opts }).then((manifest) => ({ file, manifest }));
};

test("full backup: all records, files, documents, checksums; no server key, no file links in the manifest", async () => {
  reset();
  const { file, manifest } = await build();
  assert.equal(manifest.status, "complete");
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.totals.files, FILES);
  assert.equal(manifest.totals.records, 11);
  assert.deepEqual(Object.keys(manifest.tables), Object.keys(db.TABLES));
  assert.equal(manifest.tables.push.records, 2);
  assert.deepEqual(manifest.documentsSkipped, []);
  assert.deepEqual(manifest.documents.map((d) => d.kind).sort(), ["estimate", "invoice", "receipt"]);
  assert.deepEqual(manifest.documentsSkipped, []);
  const before = manifest.files.find((f) => f.id === "attBEFORE");
  assert.deepEqual([before.table, before.record, before.field], ["vehicles", ID(3), "Condition photos"]);

  const zip = await openZip(file);
  for (const f of manifest.files) assert.deepEqual(await zip.read(f.path), bytes(f.id));
  assert.ok(!String(await zip.read("records/push.json")).includes("TOPSECRETKEY"));
  assert.ok(!String(await zip.read("manifest.json")).includes("secret123"));
  const invoice = String(await zip.read(manifest.documents.find((d) => d.kind === "invoice").path));
  assert.match(invoice, /INV-2026-00001/);
  assert.match(invoice, /url\(fonts\/arimo/);
  assert.match(invoice, /data:image\/png;base64,/);
  await zip.close();
  assert.equal((await fb.verifyBackup(file)).complete, true);
});

test("the ZIP opens with a standard unzip tool", async () => {
  reset();
  const { file } = await build();
  const out = execFileSync("python3", ["-I", "-c", "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);print(z.testzip(),len(z.namelist()))", file]).toString();
  assert.match(out, /^None \d+/);
});

test("a missing file makes the backup incomplete, never complete", async () => {
  reset();
  const { file, manifest } = await build({ fetchFn: failing(["attSLIP"]) });
  assert.equal(manifest.status, "incomplete");
  assert.equal(manifest.missing.length, 1);
  assert.equal(manifest.missing[0].filename, "slip.pdf");
  assert.equal(manifest.totals.files, FILES - 1);
  const check = await fb.verifyBackup(file);
  assert.deepEqual([check.ok, check.complete], [true, false]);
});

test("an attachment without a link, or with the wrong size, counts as missing", async () => {
  reset();
  delete data.expenses[0].fields.Receipt[0].url;
  data.inbox[0].fields.File[0].size += 5;
  const { manifest } = await build();
  assert.equal(manifest.status, "incomplete");
  assert.deepEqual(manifest.missing.map((m) => m.id).sort(), ["attEXP", "attINBOX"]);
});

test("an expired link is refreshed from the record", async () => {
  reset();
  const listed = db.list;
  db.list = async (t) => {
    const rows = await listed(t);
    if (t === "purchases") rows[0].fields.Receipt[0].url = "https://files.test/expired";
    return rows;
  };
  try {
    const { manifest } = await build({ fetchFn: failing(["expired"], 410) });
    assert.equal(manifest.status, "complete");
    assert.equal(manifest.totals.files, FILES);
  } finally {
    db.list = listed;
  }
});

test("if a table cannot be read, the backup fails", async () => {
  reset();
  const listed = db.list;
  db.list = async (t) => {
    if (t === "payments") throw new Error("database down");
    return listed(t);
  };
  try {
    await assert.rejects(build(), /database down/);
  } finally {
    db.list = listed;
  }
});

test("damaged or cut-short files are detected", async () => {
  reset();
  const { file } = await build();
  const good = fs.readFileSync(file);
  const bad = Buffer.from(good);
  bad[bad.indexOf("synthetic file attCAR") + 3] ^= 1;
  fs.writeFileSync(file, bad);
  assert.equal((await fb.verifyBackup(file)).ok, false);
  fs.writeFileSync(file, good.subarray(0, good.length - 100));
  assert.equal((await fb.verifyBackup(file)).ok, false);
});

test("the ZIP writer refuses the same name twice", async () => {
  const zip = await createZip(path.join(dir, "dup.zip"));
  await zip.add("a", "1");
  await assert.rejects(zip.add("a", "2"), /twice/);
  await zip.abort();
});

test("restore into a synthetic database keeps records, files and links under new ids", async () => {
  reset();
  const { file } = await build();
  const restored = Object.fromEntries(Object.keys(db.TABLES).map((t) => [t, new Map()]));
  const files = [];
  let id = 500;
  const target = {
    synthetic: true,
    create: async (t, list) => list.map((fields) => {
      const rec = { id: ID(++id), fields };
      restored[t].set(rec.id, rec);
      return rec;
    }),
    update: async (t, ups) => ups.forEach((u) => Object.assign(restored[t].get(u.id).fields, u.fields)),
    attach: async (t, rid, field, f) => files.push({ t, rid, field, ...f }),
  };
  const r = await restoreBackup(file, target);
  assert.equal(r.records, 11);
  assert.equal(files.length, FILES);
  const quote = [...restored.quotes.values()][0];
  const vehicleId = r.ids.get(ID(3));
  assert.notEqual(vehicleId, ID(3));
  assert.equal(quote.fields["Vehicle record"], vehicleId);
  assert.equal(JSON.parse(quote.fields["Job JSON"]).customerId, r.ids.get(ID(2)));
  assert.equal([...restored.payments.values()][0].fields["Quotation record"], quote.id);
  assert.deepEqual([...restored.vehicles.values()][0].fields.Customer, [r.ids.get(ID(2))]);
  assert.deepEqual(files.find((f) => f.id === "attSLIP").buffer, bytes("attSLIP"));
  assert.equal(files.find((f) => f.id === "attSLIP").rid, r.ids.get(ID(5)));
});

test("restore refuses a real database and an incomplete backup", async () => {
  reset();
  const { file } = await build({ fetchFn: failing(["attCAR"]) });
  await assert.rejects(restoreBackup(file, db), /synthetic/);
  await assert.rejects(restoreBackup(file, { synthetic: true }), /incomplete/);
});

test("routes: login required; make, check status and download; incomplete is named so", async () => {
  reset();
  fb._reset();
  Object.assign(fb.options, { fetchFn: okFetch, sleep: noSleep });
  const server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const [method, url] of [["POST", "/api/backup/full"], ["GET", "/api/backup/full"], ["GET", "/api/backup/full/abc/download"], ["GET", "/api/backup"]]) {
      assert.equal((await fetch(base + url, { method })).status, 401, `${method} ${url}`);
    }
    const login = await fetch(base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "test-pass" }) });
    const headers = { cookie: login.headers.get("set-cookie").split(";")[0] };
    const get = (url, init) => fetch(base + url, { headers, ...init });

    for (const [fetchFn, state, name] of [[okFetch, "complete", /full-backup-[\d-]+\.zip"/], [failing(["attHUB"]), "incomplete", /-INCOMPLETE\.zip"/]]) {
      fb.options.fetchFn = fetchFn;
      const started = await (await get("/api/backup/full", { method: "POST" })).json();
      assert.equal(started.state, "running");
      assert.equal((await get(`/api/backup/full/${started.id}/download`)).status, 404, "not before it is checked");
      await fb._current().promise;
      const done = await (await get("/api/backup/full")).json();
      assert.equal(done.state, state);
      const res = await get(`/api/backup/full/${done.id}/download`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-disposition"), name);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal((await res.arrayBuffer()).byteLength, done.bytes);
    }
    assert.equal((await get("/api/backup/full/0123/download")).status, 404);
    const json = await (await get("/api/backup")).text();
    assert.ok(!json.includes("TOPSECRETKEY"), "records-only backup leaves the server key out too");
  } finally {
    fb._reset();
    server.close();
  }
});
