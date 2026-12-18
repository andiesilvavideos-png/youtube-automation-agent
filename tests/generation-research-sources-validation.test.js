'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { YouTubeAutomationAgent } = require('../index');

function validator() {
  return Object.create(YouTubeAutomationAgent.prototype);
}

test('preserves bounded researchSources in strategyContext for job persistence and recovery', () => {
  const result = validator().validateGenerateRequestBody({
    topic: 'Caso documentado',
    strategyContext: {
      angle: 'Contexto e cronologia',
      researchSources: [{
        url: 'https://example.org/report',
        title: 'Relatório público',
        publisher: 'Órgão oficial',
        publishedAt: '2026-12-01T10:00:00.000Z',
        sourceType: 'primary',
        category: 'investigation',
        region: 'Brazil'
      }]
    }
  });
  assert.equal(result.valid, true);
  assert.equal(result.value.strategyContext.researchSources.length, 1);
  assert.equal(result.value.strategyContext.researchSources[0].url, 'https://example.org/report');
  assert.equal(result.value.strategyContext.angle, 'Contexto e cronologia');
});

test('rejects malformed research source URLs and oversized source catalogs', () => {
  const agent = validator();
  const malformed = agent.validateGenerateRequestBody({
    strategyContext: { researchSources: [{ url: 'javascript:alert(1)' }] }
  });
  assert.equal(malformed.valid, false);
  const oversized = agent.validateGenerateRequestBody({
    strategyContext: { researchSources: Array.from({ length: 21 }, (_, i) => ({ url: `https://example.org/${i}` })) }
  });
  assert.equal(oversized.valid, false);
});

test('rejects research source credentials and malformed metadata types', () => {
  const agent = validator();
  const credentials = agent.validateGenerateRequestBody({
    strategyContext: { researchSources: [{ url: 'https://user:pass@example.org/report' }] }
  });
  assert.equal(credentials.valid, false);
  const badMetadata = agent.validateGenerateRequestBody({
    strategyContext: { researchSources: [{ url: 'https://example.org/report', title: 123 }] }
  });
  assert.equal(badMetadata.valid, false);
});
