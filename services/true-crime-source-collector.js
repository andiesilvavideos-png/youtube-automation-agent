'use strict';

const dns = require('node:dns').promises;
const https = require('node:https');
const net = require('node:net');
const crypto = require('node:crypto');
const { stripHtmlToStructuredText } = require('../utils/source-ingest-service');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 12000;

function ipv4ToNumber(address) {
  return address.split('.').reduce((value, part) => ((value << 8) | Number(part)) >>> 0, 0);
}

function inV4Range(address, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToNumber(address) & mask) === (ipv4ToNumber(base) & mask);
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const blocked = [
      ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10],
      ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
      ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
      ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
      ['224.0.0.0', 4], ['240.0.0.0', 4]
    ];
    return !blocked.some(([base, bits]) => inV4Range(address, base, bits));
  }
  if (family === 6) {
    const value = address.toLowerCase();
    // Accept only globally routed unicast space; reject mapped, local, multicast,
    // transition, and documentation ranges rather than trying to enumerate them.
    if (!/^2[0-9a-f]{3}:/.test(value)) return false;
    const segments = value.split(':');
    const secondSegment = Number.parseInt(segments[1] || '0', 16);
    if (segments[0] === '2001' && (secondSegment <= 0x01ff || secondSegment === 0x0db8)) return false; // IANA special-purpose and documentation ranges
    if (segments[0] === '2002' || segments[0] === '3fff') return false; // 6to4 and documentation space
    return true;
  }
  return false;
}

async function resolvePublicAddresses(hostname, lookup = dns.lookup) {
  const normalizedHost = String(hostname || '').replace(/^\[|\]$/g, '');
  const family = net.isIP(normalizedHost);
  const records = family
    ? [{ address: normalizedHost, family }]
    : await lookup(normalizedHost, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0 || records.some(record => !isPublicAddress(record.address))) {
    throw new Error('Source hostname resolves to a non-public or unsupported IP address');
  }
  return records;
}

function robotsAllows(robotsText, pathname, agentName = 'YouTubeAutomationAgent') {
  const groups = [];
  let agents = [];
  let rules = [];
  const flush = () => {
    if (agents.length) groups.push({ agents, rules });
    agents = [];
    rules = [];
  };
  for (const rawLine of String(robotsText || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const separator = line.indexOf(':');
    if (separator < 0) continue;
    const directive = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (directive === 'user-agent') {
      if (rules.length) flush();
      agents.push(value.toLowerCase());
    } else if ((directive === 'allow' || directive === 'disallow') && agents.length && value) {
      rules.push({ allow: directive === 'allow', path: value });
    }
  }
  flush();

  const exact = groups.filter(group => group.agents.some(agent => agent === agentName.toLowerCase()));
  const selected = exact.length ? exact : groups.filter(group => group.agents.includes('*'));
  const applicable = selected.flatMap(group => group.rules)
    .filter(rule => pathname.startsWith(rule.path))
    .sort((a, b) => b.path.length - a.path.length);
  if (!applicable.length) return true;
  const longest = applicable[0].path.length;
  return applicable.filter(rule => rule.path.length === longest).some(rule => rule.allow);
}

async function requestBounded(url, lookup = dns.lookup) {
  const records = await resolvePublicAddresses(url.hostname, lookup);
  const selected = records[0];
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'YouTubeAutomationAgent/1.0 (public-source research)',
        Accept: 'text/html, application/xhtml+xml, text/plain;q=0.9'
      },
      lookup: (_hostname, options, callback) => {
        if (options?.all) callback(null, records);
        else callback(null, selected.address, selected.family);
      },
      timeout: TIMEOUT_MS
    }, response => {
      const chunks = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) {
          request.destroy(new Error('Source response exceeds the 2 MiB research limit'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({
        statusCode: response.statusCode || 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    request.on('timeout', () => request.destroy(new Error('Source request timed out')));
    request.on('error', reject);
    request.end();
  });
}

class TrueCrimeSourceCollector {
  constructor(options = {}) {
    this.lookup = options.lookup || dns.lookup;
    this.request = options.request || ((url) => requestBounded(url, this.lookup));
    this.maxRedirects = Number.isInteger(options.maxRedirects) ? Math.min(5, Math.max(0, options.maxRedirects)) : MAX_REDIRECTS;
    this.robotsCache = new Map();
    this.robotsChecker = options.robotsChecker || (url => this.checkRobots(url));
  }

  async checkRobots(url) {
    const hostKey = url.origin;
    let robotsText = this.robotsCache.get(hostKey);
    if (robotsText === undefined) {
      const robotsUrl = new URL('/robots.txt', url.origin);
      const response = await this.request(robotsUrl);
      if ([404, 410].includes(response.statusCode)) {
        robotsText = '';
      } else if (response.statusCode >= 200 && response.statusCode < 300 &&
          /text\/plain/i.test(String(response.headers?.['content-type'] || ''))) {
        robotsText = String(response.body || '').slice(0, 256 * 1024);
      } else {
        throw new Error('Robots policy could not be retrieved safely; source access is blocked');
      }
      this.robotsCache.set(hostKey, robotsText);
    }
    if (!robotsAllows(robotsText, url.pathname + url.search)) {
      throw new Error('Source access is disallowed by the publisher robots.txt policy');
    }
    return true;
  }

  async fetchArticle(rawUrl) {
    let current;
    try { current = new URL(String(rawUrl || '').trim()); } catch (_error) {
      throw new Error('A valid HTTPS article URL is required');
    }
    if (current.protocol !== 'https:' || current.username || current.password || (current.port && current.port !== '443')) {
      throw new Error('Only credential-free HTTPS sources on the standard port are allowed');
    }

    for (let hop = 0; hop <= this.maxRedirects; hop += 1) {
      await resolvePublicAddresses(current.hostname, this.lookup);
      await this.robotsChecker(current);
      const response = await this.request(current);
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        if (hop === this.maxRedirects) throw new Error('Source exceeded the redirect limit');
        const location = response.headers?.location;
        if (!location) throw new Error('Source redirect did not include a location');
        const next = new URL(location, current);
        if (next.protocol !== 'https:' || next.username || next.password || (next.port && next.port !== '443')) {
          throw new Error('Source redirect target is not an allowed HTTPS URL');
        }
        current = next;
        continue;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error(`Source request failed with HTTP ${response.statusCode}`);
      }
      const contentType = String(response.headers?.['content-type'] || '').toLowerCase();
      if (!/(text\/html|application\/xhtml\+xml|text\/plain)/.test(contentType)) {
        throw new Error('Source response must be HTML or plain text');
      }
      if (Buffer.byteLength(response.body || '', 'utf8') > MAX_BYTES) {
        throw new Error('Source response exceeds the 2 MiB research limit');
      }
      return { url: current.toString(), contentType, body: String(response.body || '') };
    }
    throw new Error('Source could not be retrieved safely');
  }

  async collect(input = {}) {
    const publisher = String(input.publisher || '').trim().slice(0, 160);
    const independenceGroup = String(input.independenceGroup || '').trim().slice(0, 160);
    const sourceType = String(input.sourceType || '').trim();
    if (!publisher || !independenceGroup || !['primary', 'secondary'].includes(sourceType)) {
      throw new Error('Publisher, independenceGroup, and explicit primary/secondary classification are required');
    }

    const article = await this.fetchArticle(input.url);
    const parsed = stripHtmlToStructuredText(article.body);
    const plain = parsed.plainText || article.body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const excerpt = (parsed.paragraphs.join(' ') || parsed.description || plain).replace(/\s+/g, ' ').trim().slice(0, 1200);
    if (excerpt.length < 30) throw new Error('The retrieved source did not contain enough readable article text');

    const contentHash = crypto.createHash('sha256').update(article.body, 'utf8').digest('hex');
    return {
      id: crypto.createHash('sha256').update(article.url).digest('hex').slice(0, 24),
      url: article.url,
      title: (parsed.title || input.title || article.url).slice(0, 250),
      publisher,
      sourceType,
      independenceGroup,
      excerpt,
      contentHash,
      retrievedAt: new Date().toISOString(),
      contentType: article.contentType,
      factualVerification: 'not_performed'
    };
  }
}

module.exports = { TrueCrimeSourceCollector, isPublicAddress, resolvePublicAddresses, robotsAllows };
