'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { TrueCrimeEvidenceGate } = require('../services/true-crime-evidence-gate');

function source(id, sourceType, independenceGroup) {
  return {
    id,
    url: `https://example.org/${id}`,
    sourceType,
    publisher: `Publisher ${id}`,
    independenceGroup,
    excerpt: 'A sufficiently detailed source excerpt containing relevant case information.',
    contentHash: crypto.createHash('sha256').update(id).digest('hex')
  };
}

function validDossier() {
  return {
    schemaVersion: 1,
    status: 'ready_for_editorial_gate',
    caseId: 'case-001',
    factualVerification: 'not_performed',
    publicationEligible: false,
    sources: [
      source('primary-1', 'primary', 'official-records'),
      source('secondary-1', 'secondary', 'publisher-a')
    ],
    claims: [{
      text: 'A clearly scoped factual claim.',
      status: 'supported',
      evidenceIds: ['primary-1', 'secondary-1']
    }]
  };
}

test('accepts a structurally traceable dossier without claiming factual verification', () => {
  const result = new TrueCrimeEvidenceGate().validate(validDossier());
  assert.equal(result.eligible, true);
  assert.equal(result.factualVerification, 'not_performed');
  assert.equal(result.publicationEligible, false);
});

test('rejects unsupported claims and evidence without a primary source', () => {
  const dossier = validDossier();
  dossier.claims[0].status = 'unresolved';
  dossier.claims[0].evidenceIds = ['secondary-1'];
  const result = new TrueCrimeEvidenceGate().validate(dossier);
  assert.equal(result.eligible, false);
  assert.ok(result.errors.some(error => error.includes('not classified as supported')));
  assert.ok(result.errors.some(error => error.includes('primary source')));
});

test('rejects syndicated sources that share one independence group', () => {
  const dossier = validDossier();
  dossier.sources[1].independenceGroup = 'official-records';
  const result = new TrueCrimeEvidenceGate().validate(dossier);
  assert.equal(result.eligible, false);
  assert.ok(result.errors.some(error => error.includes('not demonstrably independent')));
});

test('rejects unsafe URLs, malformed hashes, and self-authorized publication', () => {
  const dossier = validDossier();
  dossier.sources[0].url = 'http://127.0.0.1/private';
  dossier.sources[1].contentHash = 'not-a-hash';
  dossier.publicationEligible = true;
  const result = new TrueCrimeEvidenceGate().validate(dossier);
  assert.equal(result.eligible, false);
  assert.ok(result.errors.some(error => error.includes('HTTPS URL')));
  assert.ok(result.errors.some(error => error.includes('SHA-256')));
  assert.ok(result.errors.some(error => error.includes('self-authorize')));
});

test('rejects a missing dossier and empty claim set', () => {
  const gate = new TrueCrimeEvidenceGate();
  assert.equal(gate.validate(null).eligible, false);
  const dossier = validDossier();
  dossier.claims = [];
  assert.equal(gate.validate(dossier).eligible, false);
});
