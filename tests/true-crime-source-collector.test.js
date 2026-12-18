'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { TrueCrimeSourceCollector, isPublicAddress, resolvePublicAddresses, robotsAllows } = require('../services/true-crime-source-collector');

const publicLookup = async () => [{ address: '8.8.8.8', family: 4 }];
const html = '<html><head><title>Relatório público do caso</title></head><body><article><p>O relatório oficial apresenta informações documentadas sobre a investigação e seus desdobramentos públicos.</p></article></body></html>';

test('classifies public and non-public IPv4 and IPv6 addresses', () => {
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  assert.equal(isPublicAddress('2001:4860:4860::8888'), true);
  for (const address of ['127.0.0.1', '10.0.0.8', '172.20.0.1', '192.168.1.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fc00::1', '2001:db8::1', '2001:20::1', '2002:c000:0204::1', '3fff::1']) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test('respects robots.txt allow and disallow rules', () => {
  const robots = 'User-agent: *\nDisallow: /private\nAllow: /private/public';
  assert.equal(robotsAllows(robots, '/public/article'), true);
  assert.equal(robotsAllows(robots, '/private/case'), false);
  assert.equal(robotsAllows(robots, '/private/public/summary'), true);
});

test('blocks article retrieval when robots.txt disallows the requested path', async () => {
  let articleRequested = false;
  const collector = new TrueCrimeSourceCollector({
    lookup: publicLookup,
    request: async url => {
      if (url.pathname === '/robots.txt') {
        return { statusCode: 200, headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /restricted' };
      }
      articleRequested = true;
      return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: html };
    }
  });
  await assert.rejects(() => collector.fetchArticle('https://news.example.org/restricted/case'), /robots.txt policy/);
  assert.equal(articleRequested, false);
});

test('rejects bracketed IPv6 loopback literals before requesting content', async () => {
  await assert.rejects(
    () => resolvePublicAddresses('[::1]', publicLookup),
    /non-public/
  );
});

test('collects bounded article excerpts and hashes without claiming factual verification', async () => {
  const collector = new TrueCrimeSourceCollector({
    lookup: publicLookup,
    robotsChecker: async () => true,
    request: async url => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: html
    })
  });
  const source = await collector.collect({
    url: 'https://news.example.org/case',
    publisher: 'News Example',
    independenceGroup: 'news-example',
    sourceType: 'secondary'
  });
  assert.equal(source.url, 'https://news.example.org/case');
  assert.equal(source.sourceType, 'secondary');
  assert.equal(source.factualVerification, 'not_performed');
  assert.equal(source.contentHash, crypto.createHash('sha256').update(html).digest('hex'));
  assert.ok(source.excerpt.length >= 30 && source.excerpt.length <= 1200);
});

test('requires explicit publisher, independence group, and source classification', async () => {
  const collector = new TrueCrimeSourceCollector({ lookup: publicLookup, request: async () => ({}) });
  await assert.rejects(() => collector.collect({ url: 'https://news.example.org/case' }), /explicit primary\/secondary classification/);
});

test('validates every redirect destination and rejects insecure or private targets', async () => {
  const visited = [];
  const collector = new TrueCrimeSourceCollector({
    lookup: async host => {
      if (host === 'private.example.org') return [{ address: '127.0.0.1', family: 4 }];
      return publicLookup();
    },
    robotsChecker: async () => true,
    request: async url => {
      visited.push(url.hostname);
      if (url.hostname === 'news.example.org') {
        return { statusCode: 302, headers: { location: 'https://private.example.org/internal' }, body: '' };
      }
      return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: html };
    }
  });
  await assert.rejects(() => collector.collect({
    url: 'https://news.example.org/case',
    publisher: 'News Example',
    independenceGroup: 'news-example',
    sourceType: 'secondary'
  }), /non-public/);
  assert.deepEqual(visited, ['news.example.org']);
});


test('normalizes whitespace in plain-text excerpts', async () => {
  const body = 'A public record describes the investigation.\n\nIt also documents the official procedural status and the next public steps.';
  const collector = new TrueCrimeSourceCollector({
    lookup: publicLookup,
    robotsChecker: async () => true,
    request: async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body
    })
  });
  const source = await collector.collect({
    url: 'https://records.example.org/case.txt',
    publisher: 'Public Records',
    independenceGroup: 'records.example.org',
    sourceType: 'primary'
  });
  assert.doesNotMatch(source.excerpt, /\s{2,}/);
});

test('rejects non-HTTPS URLs, nonstandard ports, and non-text responses', async () => {
  const collector = new TrueCrimeSourceCollector({ lookup: publicLookup, robotsChecker: async () => true, request: async () => ({
    statusCode: 200, headers: { 'content-type': 'application/pdf' }, body: 'binary'
  }) });
  await assert.rejects(() => collector.fetchArticle('http://news.example.org/case'), /HTTPS/);
  await assert.rejects(() => collector.fetchArticle('https://news.example.org:8443/case'), /standard port/);
  await assert.rejects(() => collector.fetchArticle('https://news.example.org/case'), /HTML or plain text/);
});
