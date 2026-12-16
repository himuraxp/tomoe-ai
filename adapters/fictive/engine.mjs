#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const prompt = args[0] === "run" ? args.slice(1).join(" ") : "";

const modelId = process.env.TOMOE_MODEL_ID ?? "fictive-model";

process.stdout.write(`> build · ${modelId}\n`);

const diffText = existsSync("review-input.diff") ? readFileSync("review-input.diff", "utf8") : "";

const files = [];
let current = null;
for (const line of diffText.split("\n")) {
  const header = line.match(/^diff --git a\/(\S+) b\/(\S+)$/);
  if (header) {
    current = { path: header[2], added: 0, removed: 0, status: "modified" };
    files.push(current);
    continue;
  }
  if (!current) continue;
  if (/^new file mode/.test(line)) current.status = "added";
  if (/^deleted file mode/.test(line)) current.status = "deleted";
  if (line.startsWith("+") && !line.startsWith("+++")) current.added += 1;
  if (line.startsWith("-") && !line.startsWith("---")) current.removed += 1;
}

const section = (title, body) => `## ${title}\n\n${body}\n`;

let out = section("Revue (adaptateur fictif, déterministe)", `Prompt reçu : ${prompt || "(instruction générique)"}`);
out += section("Changements détectés", files.length === 0
  ? "Aucun changement suivi détecté dans review-input.diff."
  : files.map((f) => `- \`${f.path}\` — ${f.status} (+${f.added}/-${f.removed})`).join("\n"));
out += section("Observations", files.map((f) => `- \`${f.path}\`: ${f.added} ligne(s) ajoutée(s), ${f.removed} ligne(s) supprimée(s) (${f.status}).`).join("\n"));
out += section("Limites", "Cette revue fictive rapporte uniquement des faits de niveau fichier, sans analyse sémantique et sans appel réseau.");

process.stdout.write(out);
