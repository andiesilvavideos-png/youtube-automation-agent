'use strict';

const CATEGORY_QUERIES = [
  { category: 'unsolved_crimes', pt: '"crime sem solução" OR "caso não solucionado" OR "cold case"', en: '"unsolved murder" OR "cold case"' },
  { category: 'police_investigations', pt: '"investigação policial" OR "operação policial" OR "inquérito"', en: '"police investigation" OR "criminal investigation"' },
  { category: 'disappearances', pt: 'desaparecimento OR desaparecidos OR "pessoa desaparecida"', en: 'missing person OR disappearance' },
  { category: 'scams_and_fraud', pt: 'golpe OR fraude OR estelionato OR esquema financeiro', en: 'scam OR fraud OR con artist' },
  { category: 'historical_cases', pt: '"caso criminal histórico" OR "crime histórico" OR "caso arquivado"', en: '"historic criminal case" OR "historical murder case"' }
];

function decodeXml(value = '') {
  return String(value)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

function readTag(block, tag) {
  const match = block.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tag + '>', 'i'));
  return match ? decodeXml(match[1]).trim() : '';
}

function normalizeUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.toString();
  } catch (_error) {
    return '';
  }
}

class TrueCrimeResearchService {
  constructor(options = {}) {
    this.logger = options.logger || console;
    this.timeoutMs = Math.max(3000, Number(options.timeoutMs || 12000));
    this.maxItemsPerFeed = Math.min(30, Math.max(5, Number(options.maxItemsPerFeed || 15)));
    this.cache = null;
    this.cacheExpiresAt = 0;
  }

  buildFeedUrl(query, region) {
    const params = new URLSearchParams({
      q: query,
      hl: region === 'Brazil' ? 'pt-BR' : 'en-US',
      gl: region === 'Brazil' ? 'BR' : 'US',
      ceid: region === 'Brazil' ? 'BR:pt-419' : 'US:en'
    });
    return 'https://news.google.com/rss/search?' + params.toString();
  }

  async fetchFeed(url) {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'YouTubeAutomationAgent/1.0 (public RSS research)' },
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    if (!response.ok) throw new Error('RSS request failed with HTTP ' + response.status);
    return response.text();
  }

  parseFeed(xml, category, region, queryUrl) {
    const items = [];
    const blocks = String(xml).match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) || [];
    for (const block of blocks.slice(0, this.maxItemsPerFeed)) {
      const title = readTag(block, 'title');
      const link = normalizeUrl(readTag(block, 'link'));
      const publishedAt = readTag(block, 'pubDate');
      const sourceMatch = block.match(/<source(?:\s[^>]*)?>([\s\S]*?)<\/source>/i);
      const publisher = sourceMatch ? decodeXml(sourceMatch[1]).trim() : 'Google News RSS';
      if (!title || !link) continue;
      const timestamp = Date.parse(publishedAt);
      const ageHours = Number.isFinite(timestamp) ? Math.max(0, (Date.now() - timestamp) / 3600000) : 720;
      const recencyScore = Math.max(0.1, 1 / (1 + ageHours / 72));
      items.push({
        category,
        region,
        title,
        url: link,
        publisher,
        publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
        sourceType: 'news_rss_aggregator',
        discoverySource: 'Google News RSS',
        discoveryFeedUrl: queryUrl,
        verificationStatus: 'unverified_discovery_lead',
        requiresPrimarySourceVerification: true,
        score: Number(recencyScore.toFixed(4))
      });
    }
    return items;
  }

  async discover(profile = {}) {
    if (this.cache && Date.now() < this.cacheExpiresAt) return this.cache;
    const coverage = profile.editorial?.coverage || ['Brazil', 'international'];
    const tasks = [];
    for (const item of CATEGORY_QUERIES) {
      if (coverage.includes('Brazil')) {
        const url = this.buildFeedUrl(item.pt, 'Brazil');
        tasks.push({ category: item.category, region: 'Brazil', url });
      }
      if (coverage.includes('international')) {
        const url = this.buildFeedUrl(item.en, 'international');
        tasks.push({ category: item.category, region: 'international', url });
      }
    }

    const results = await Promise.allSettled(tasks.map(async task => {
      const xml = await this.fetchFeed(task.url);
      return this.parseFeed(xml, task.category, task.region, task.url);
    }));

    const articles = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') articles.push(...result.value);
      else if (this.logger.warn) this.logger.warn('True Crime RSS feed unavailable (' + tasks[index].category + '/' + tasks[index].region + '): ' + result.reason.message);
    });

    const deduped = [...new Map(articles.map(item => [item.url, item])).values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 100);
    this.cache = deduped;
    this.cacheExpiresAt = Date.now() + 30 * 60 * 1000;
    return deduped;
  }
  buildCorroborationQuery(lead) {
    const title = String(lead?.title || '').replace(/[“”"'<>]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!title) throw new Error('A lead title is required for corroboration research');
    return '"' + title.slice(0, 180) + '"';
  }

  async investigateLead(lead, options = {}) {
    if (!lead || typeof lead !== 'object' || !normalizeUrl(lead.url)) {
      throw new Error('A lead with a valid HTTP or HTTPS URL is required');
    }
    const query = this.buildCorroborationQuery(lead);
    const regions = options.regions || [lead.region === 'Brazil' ? 'Brazil' : 'international', 'Brazil'];
    const uniqueRegions = [...new Set(regions)].filter(region => ['Brazil', 'international'].includes(region));
    const searches = await Promise.allSettled(uniqueRegions.map(async region => {
      const feedUrl = this.buildFeedUrl(query, region);
      const xml = await this.fetchFeed(feedUrl);
      return this.parseFeed(xml, lead.category || 'uncategorized', region, feedUrl);
    }));
    const reports = searches.flatMap(result => result.status === 'fulfilled' ? result.value : []);
    const originalUrl = normalizeUrl(lead.url);
    const originalPublisher = String(lead.publisher || '').trim().toLowerCase();
    const uniqueReports = [...new Map(reports
      .filter(item => item.url !== originalUrl)
      .map(item => [item.url, item])).values()];
    const publishers = [...new Set(uniqueReports.map(item => item.publisher.trim().toLowerCase()).filter(Boolean))];
    const report = {
      investigatedAt: new Date().toISOString(),
      query,
      originalLead: { title: String(lead.title || ''), publisher: lead.publisher || null, url: originalUrl },
      corroboratingReports: uniqueReports,
      distinctPublisherCount: publishers.length + (originalPublisher ? 1 : 0),
      searchRegions: uniqueRegions,
      searchFailures: searches.filter(result => result.status === 'rejected').length,
      status: 'discovery_corroboration_only',
      factualVerification: 'not_performed',
      primarySourceVerificationRequired: true,
      publicationEligible: false,
      limitations: [
        'Search-result overlap is not proof that reports are independent or factually accurate.',
        'RSS metadata does not establish the truth of allegations, identities, dates, legal status, or chronology.',
        'A human-independent primary-source and claim-level verification stage is still required before publication.'
      ]
    };
    return report;
  }

}

module.exports = { TrueCrimeResearchService, CATEGORY_QUERIES };
