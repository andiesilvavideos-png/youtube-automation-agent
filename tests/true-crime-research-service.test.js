'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TrueCrimeResearchService } = require('../services/true-crime-research-service');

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
