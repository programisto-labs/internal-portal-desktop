#!/usr/bin/env node
'use strict';

/**
 * Mode examen sécurisé (docs/exam-mode.md) : écrit la clé d'attestation dans l'app au moment du build.
 *
 * Lit `LASCO_EXAM_ATTESTATION_KEY` (32 caractères au moins) et écrit
 * `src/exam-window/attestation-key.generated.js` (ignoré par git, embarqué par electron-builder).
 * Sans clé valable, le module exporte `null` : l'app se construit, `examMode.available` vaut false.
 * La clé n'est jamais affichée.
 */
const fs = require('fs');
const path = require('path');
const { normalizeAttestationKey, MIN_KEY_LENGTH } = require('../src/exam-window/rules');

const target = path.join(__dirname, '..', 'src', 'exam-window', 'attestation-key.generated.js');
const key = normalizeAttestationKey(process.env.LASCO_EXAM_ATTESTATION_KEY);
const header = "'use strict';\n\n// Généré par scripts/write-exam-attestation-key.js. Ne pas versionner (docs/exam-mode.md).\n";
fs.writeFileSync(target, `${header}module.exports = ${key ? JSON.stringify(key) : 'null'};\n`, { mode: 0o600 });
if (key) {
  console.log('[exam-mode] clé d’attestation écrite dans le build.');
} else if (process.env.LASCO_EXAM_ATTESTATION_KEY) {
  console.warn(`[exam-mode] LASCO_EXAM_ATTESTATION_KEY trop courte (${MIN_KEY_LENGTH} caractères au moins) : mode examen indisponible.`);
} else {
  console.log('[exam-mode] pas de LASCO_EXAM_ATTESTATION_KEY : mode examen indisponible dans ce build.');
}
