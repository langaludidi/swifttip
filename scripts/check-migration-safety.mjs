#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

const DIRS = ["supabase/migrations", "db/neon/migrations"];
const APPROVAL_MARKER = "SWIFTTIP-DESTRUCTIVE-REVIEW: APPROVED";
const destructivePatterns = [
  { label: "DROP TABLE", regex: /\bdrop\s+table\b/i },
  { label: "DROP SCHEMA", regex: /\bdrop\s+schema\b/i },
  { label: "TRUNCATE", regex: /\btruncate\b/i },
  { label: "DROP COLUMN", regex: /\balter\s+table[\s\S]{0,500}?\bdrop\s+column\b/i }
];

function stripComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--.*$/gm, " ");
}

const failures = [];
let migrationCount = 0;
for (const dir of DIRS) {
  if (!fs.existsSync(dir)) {
    failures.push(`${dir}: migration directory is missing`);
    continue;
  }
  const files = fs.readdirSync(dir).filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name)).sort();
  if (!files.length) failures.push(`${dir}: no numbered migrations found`);
  const seenNumbers = new Set();
  let previous = 0;
  for (const file of files) {
    const number = Number(file.slice(0, 4));
    const location = path.join(dir, file);
    if (seenNumbers.has(number)) failures.push(`${location}: duplicate migration number`);
    seenNumbers.add(number);
    if (number <= previous) failures.push(`${location}: migration numbers are not strictly increasing`);
    previous = number;
    const raw = fs.readFileSync(location, "utf8");
    const sql = stripComments(raw);
    const findings = destructivePatterns.filter(({ regex }) => regex.test(sql)).map(({ label }) => label);
    if (findings.length && !raw.includes(APPROVAL_MARKER)) {
      failures.push(`${location}: destructive SQL detected (${findings.join(", ")}); independently reviewed backup/forward-recovery planning is required before '${APPROVAL_MARKER}'`);
    }
  }
  migrationCount += files.length;
}

if (failures.length) {
  console.error("SwiftTip migration safety check failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`SwiftTip migration safety check passed for ${migrationCount} migration(s) in ${DIRS.length} directories.`);
