// Check a downloaded full backup. Reads the file only; touches no database.
//   npm run backup:verify -- path/to/merclab-full-backup-....zip
const { verifyBackup } = require("../server/fullbackup");

(async () => {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: npm run backup:verify -- <backup.zip>");
    process.exit(2);
  }
  const r = await verifyBackup(file);
  if (r.manifest?.totals) console.log(`Made ${r.manifest.madeAt} · app ${r.manifest.appVersion} · ${JSON.stringify(r.manifest.totals)}`);
  for (const p of r.problems) console.error(`PROBLEM: ${p}`);
  for (const m of r.manifest?.missing || []) console.error(`MISSING: ${m.table}/${m.record} ${m.field} "${m.filename}": ${m.error}`);
  console.log(r.complete ? "COMPLETE: all checks passed." : r.ok ? "INCOMPLETE: undamaged, but files are missing." : "DAMAGED: do not rely on this file.");
  process.exit(r.complete ? 0 : 1);
})();
