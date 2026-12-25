// Restore logic, proven against a SYNTHETIC database only. There is no writer
// for Airtable here, on purpose: nothing in this repo can restore into the
// real system.
//
// A new database gives records new ids, so links are restored in two passes:
// create every record, then replace old record ids with new ones everywhere
// (link fields and ids held inside text or JSON).

const { openZip } = require("./zip");
const { verifyBackup } = require("./fullbackup");

const remap = (value, ids) => {
  if (typeof value === "string") return value.replace(/rec[A-Za-z0-9]{14}/g, (id) => ids.get(id) || id);
  if (Array.isArray(value)) return value.map((v) => remap(v, ids));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remap(v, ids)]));
  return value;
};
const isFiles = (v) => Array.isArray(v) && v.length > 0 && v.every((a) => a && /^att/.test(String(a.id || "")));

/**
 * @param file    backup ZIP
 * @param target  { synthetic: true, create(table, fieldsList), update(table, updates), attach(table, id, field, file) }
 */
async function restoreBackup(file, target, { allowIncomplete = false } = {}) {
  if (target?.synthetic !== true) throw new Error("Restore only runs into a synthetic test database.");
  const check = await verifyBackup(file);
  if (!check.ok) throw new Error(`This backup is damaged: ${check.problems[0]}`);
  if (!check.complete && !allowIncomplete) throw new Error(`This backup is incomplete: ${check.manifest.missing.length} file(s) are missing.`);

  const zip = await openZip(file);
  try {
    const ids = new Map();
    const tables = {};
    for (const table of Object.keys(check.manifest.tables)) {
      tables[table] = JSON.parse(String(await zip.read(`records/${table}.json`)));
      for (const r of tables[table]) {
        const plain = Object.fromEntries(Object.entries(r.fields).filter(([, v]) => !isFiles(v)));
        const [made] = await target.create(table, [plain]);
        ids.set(r.id, made.id);
      }
    }
    for (const [table, rows] of Object.entries(tables)) {
      for (const r of rows) {
        const plain = Object.fromEntries(Object.entries(r.fields).filter(([, v]) => !isFiles(v)));
        await target.update(table, [{ id: ids.get(r.id), fields: remap(plain, ids) }]);
      }
    }
    for (const f of check.manifest.files) {
      await target.attach(f.table, ids.get(f.record), f.field, { id: f.id, filename: f.filename, type: f.type, buffer: await zip.read(f.path) });
    }
    return { records: ids.size, files: check.manifest.files.length, ids };
  } finally {
    await zip.close();
  }
}

module.exports = { restoreBackup };
