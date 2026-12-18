'use strict';

const crypto = require('crypto');

const ALLOWED_SOURCE_TYPES = new Set(['primary', 'secondary']);

function isHttpsUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && Boolean(url.hostname);
  } catch (_error) {
    return false;
  }
}

/**
 * Validates evidence-package structure and traceability only.
 * It does not independently establish that a source is authentic or a claim is true.
 */
class TrueCrimeEvidenceGate {
  validate(dossier) {
    const errors = [];
    if (!dossier || typeof dossier !== 'object' || Array.isArray(dossier)) {
      return { eligible: false, errors: ['A structured evidence dossier is required'] };
    }

    if (dossier.schemaVersion !== 1) errors.push('Unsupported or missing evidence dossier schemaVersion');
    if (dossier.status !== 'ready_for_editorial_gate') errors.push('Evidence dossier is not marked ready_for_editorial_gate');
    if (!Array.isArray(dossier.sources) || dossier.sources.length < 2) {
      errors.push('At least two source records are required');
    }
    if (!Array.isArray(dossier.claims) || dossier.claims.length === 0) {
      errors.push('At least one claim-level evidence record is required');
    }

    const sources = Array.isArray(dossier.sources) ? dossier.sources : [];
    const sourceById = new Map();
    for (const source of sources) {
      const id = String(source?.id || '').trim();
      if (!id || sourceById.has(id)) {
        errors.push('Every source must have a unique non-empty id');
        continue;
      }
      sourceById.set(id, source);
      if (!isHttpsUrl(source.url)) errors.push(`Source ${id} must use a valid HTTPS URL`);
      if (!ALLOWED_SOURCE_TYPES.has(source.sourceType)) errors.push(`Source ${id} must be classified as primary or secondary`);
      if (!String(source.publisher || '').trim()) errors.push(`Source ${id} is missing publisher`);
      if (!String(source.independenceGroup || '').trim()) errors.push(`Source ${id} is missing independenceGroup`);
      const excerpt = String(source.excerpt || '').trim();
      if (excerpt.length < 30 || excerpt.length > 1200) errors.push(`Source ${id} excerpt must contain 30 to 1200 characters`);
      if (!/^[a-f0-9]{64}$/i.test(String(source.contentHash || ''))) errors.push(`Source ${id} must include a SHA-256 contentHash`);
    }

    const claims = Array.isArray(dossier.claims) ? dossier.claims : [];
    for (const [index, claim] of claims.entries()) {
      const label = `Claim ${index + 1}`;
      if (!String(claim?.text || '').trim()) errors.push(`${label} is missing text`);
      if (claim?.status !== 'supported') errors.push(`${label} is not classified as supported`);
      const evidenceIds = Array.isArray(claim?.evidenceIds) ? [...new Set(claim.evidenceIds)] : [];
      const evidence = evidenceIds.map(id => sourceById.get(id)).filter(Boolean);
      if (evidence.length < 2) {
        errors.push(`${label} must cite at least two available evidence sources`);
        continue;
      }
      const independenceGroups = new Set(evidence.map(source => String(source.independenceGroup || '').trim()).filter(Boolean));
      if (independenceGroups.size < 2) errors.push(`${label} sources are not demonstrably independent`);
      if (!evidence.some(source => source.sourceType === 'primary')) {
        errors.push(`${label} must cite at least one primary source`);
      }
    }

    if (dossier.factualVerification !== 'not_performed') {
      errors.push('Automated structural validation cannot certify factual verification');
    }
    if (dossier.publicationEligible !== false) {
      errors.push('Evidence package cannot self-authorize publication');
    }
    if (!String(dossier.caseId || '').trim()) errors.push('Evidence dossier is missing caseId');

    return {
      eligible: errors.length === 0,
      errors,
      assessment: 'structural_traceability_only',
      factualVerification: 'not_performed',
      publicationEligible: false,
      sourceCount: sources.length,
      claimCount: claims.length
    };
  }
}

module.exports = { TrueCrimeEvidenceGate, isHttpsUrl };
