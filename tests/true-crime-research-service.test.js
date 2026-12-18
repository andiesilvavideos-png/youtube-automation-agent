'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TrueCrimeResearchService, isTrustedPrimarySourceUrl } = require('../services/true-crime-research-service');

test('classifies only trusted official HTTPS domains as primary-source candidates', () => {
  assert.equal(isTrustedPrimarySourceUrl('https://www.gov.br/pf/pt-br'), true);
  assert.equal(isTrustedPrimarySourceUrl('https://processo.stj.jus.br/'), true);
  assert.equal(isTrustedPrimarySourceUrl('https://www.gov.uk/'), true);
  assert.equal(isTrustedPrimarySourceUrl('https://gov.br.attacker.example/'), false);
  assert.equal(isTrustedPrimarySourceUrl('http://www.gov.br/'), false);
  assert.equal(isTrustedPrimarySourceUrl('https://example.org/'), false);
});

test('builds a bounded official-source query without altering the case title', () => {
  const service = new TrueCrimeResearchService();
  const query = service.buildPrimarySourceQuery({ title: 'Caso  X  com  espaços' });
  assert.match(query, /site:gov\\.br/);
  assert.match(query, /Caso X com espaços/);
});

test('parses RSS items as unverified True Crime discovery leads', () => {
  const service = new TrueCrimeResearchService();
  const xml = `<?xml version="1.0"?>
    <rss><channel><item>
      <title><![CDATA[Polícia reabre investigação de desaparecimento]]></title>
      <link>https://example.org/noticia/caso-123</link>
      <pubDate>Wed, 17 Dec 2026 10:00:00 GMT</pubDate>
      <source>Jornal de Exemplo</source>
    </item></channel></rss>`;
  const results = service.parseFeed(xml, 'disappearances', 'Brazil', 'https://news.google.com/rss/search?q=desaparecimento');
  assert.equal(results.length, 1);
  assert.equal(results[0].title, 'Polícia reabre investigação de desaparecimento');
  assert.equal(results[0].publisher, 'Jornal de Exemplo');
  assert.equal(results[0].category, 'disappearances');
  assert.equal(results[0].verificationStatus, 'unverified_discovery_lead');
  assert.equal(results[0].requiresPrimarySourceVerification, true);
  assert.equal(results[0].url, 'https://example.org/noticia/caso-123');
});

test('rejects non-http links and items without titles', () => {
  const service = new TrueCrimeResearchService();
  const xml = `<rss><channel>
    <item><title>Sem link</title><link>javascript:alert(1)</link></item>
    <item><title></title><link>https://example.org/empty</link></item>
  </channel></rss>`;
  assert.deepEqual(service.parseFeed(xml, 'scams_and_fraud', 'Brazil', 'https://news.google.com/rss/search?q=fraude'), []);
});


test('investigateLead labels cross-report discovery as corroboration, never factual verification', async () => {
  const service = new TrueCrimeResearchService({
    sourceCollector: {
      collect: async source => ({ ...source, excerpt: 'Retrieved source excerpt for a documented investigation.', contentHash: 'a'.repeat(64), factualVerification: 'not_performed' })
    }
  });
  service.fetchFeed = async (url) => {
    if (url.includes('hl=pt-BR')) return `<rss><channel><item>
      <title>Outra reportagem sobre o caso</title>
      <link>https://outro-veiculo.example/reportagem</link>
      <pubDate>Wed, 17 Dec 2026 10:00:00 GMT</pubDate>
      <source>Outro Veículo</source>
    </item></channel></rss>`;
    return '<rss><channel></channel></rss>';
  };
  const result = await service.investigateLead({
    title: 'Caso de teste documentado',
    url: 'https://fonte.example/noticia',
    publisher: 'Fonte Original',
    category: 'historical_cases',
    region: 'Brazil'
  });
  assert.equal(result.status, 'discovery_corroboration_only');
  assert.equal(result.factualVerification, 'not_performed');
  assert.equal(result.primarySourceVerificationRequired, true);
  assert.equal(result.publicationEligible, false);
  assert.equal(result.corroboratingReports.length, 1);
  assert.equal(result.distinctPublisherCount, 2);
  assert.equal(result.collectedSources.length, 2);
  assert.equal(result.collectedSources[0].sourceType, 'secondary');
  assert.equal(result.sourceCollectionFailures, 0);
  assert.equal(result.publicationEligible, false);
});

test('investigateLead rejects invalid lead URLs', async () => {
  const service = new TrueCrimeResearchService();
  await assert.rejects(
    service.investigateLead({ title: 'Invalid', url: 'javascript:alert(1)' }),
    /valid HTTP or HTTPS URL/
  );
});


test('AI evidence triage constrains citations to supplied URLs and never marks a case verified', async () => {
  const service = new TrueCrimeResearchService();
  const investigation = {
    originalLead: { title: 'Caso', url: 'https://fonte.example/noticia' },
    corroboratingReports: [{ url: 'https://outro.example/reportagem' }]
  };
  const aiTextService = {
    isAvailable: () => true,
    generateText: async () => JSON.stringify({
      caseSummary: 'Resumo limitado às evidências.',
      claims: [
        { claim: 'A polícia abriu investigação.', status: 'supported', sourceUrls: ['https://fonte.example/noticia'], reason: 'A notícia afirma isso.', riskLevel: 'medium' },
        { claim: 'Fato inventado.', status: 'supported', sourceUrls: ['https://malicioso.example/fake'], reason: 'Sem base.', riskLevel: 'low' }
      ],
      missingEvidence: ['Documento oficial do inquérito'],
      legalStatusCaveats: [],
      editorialRecommendation: 'continue_research'
    })
  };
  const result = await service.assessEvidenceWithAI({ title: 'Caso' }, investigation, aiTextService);
  assert.equal(result.claims.length, 2);
  assert.deepEqual(result.claims[0].sourceUrls, ['https://fonte.example/noticia']);
  assert.deepEqual(result.claims[1].sourceUrls, []);
  assert.equal(result.factualVerification, 'not_performed');
  assert.equal(result.publicationEligible, false);
});

test('AI evidence triage rejects unavailable AI and malformed JSON', async () => {
  const service = new TrueCrimeResearchService();
  await assert.rejects(service.assessEvidenceWithAI({}, {}, { isAvailable: () => false }), /available AI text service/);
  await assert.rejects(service.assessEvidenceWithAI({}, {}, { generateText: async () => 'not json' }), /valid JSON/);
});
