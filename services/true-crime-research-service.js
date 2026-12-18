'use strict';

const { TrueCrimeSourceCollector } = require('./true-crime-source-collector');
const crypto = require('node:crypto');
const { TrueCrimeEvidenceGate } = require('./true-crime-evidence-gate');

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

function isTrustedPrimarySourceUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const trustedSuffixes = [
      '.gov.br', '.jus.br', '.mp.br', '.def.br',
      '.gov', '.gov.uk', '.gov.au', '.gov.ca',
      '.police.uk', '.europa.eu'
    ];
    return trustedSuffixes.some(suffix => host === suffix.slice(1) || host.endsWith(suffix));
  } catch (_error) {
    return false;
  }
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
    this.sourceCollector = options.sourceCollector || new TrueCrimeSourceCollector();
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
  buildPrimarySourceQuery(lead) {
    const title = String(lead?.title || '').replace(/[“”\"'<>]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!title) throw new Error('A lead title is required for primary-source research');
    return '\"' + title.slice(0, 160) + '\" (site:gov.br OR site:jus.br OR site:mp.br OR site:def.br OR site:gov OR site:gov.uk OR site:police.uk OR site:europa.eu)';
  }

  buildCorroborationQuery(lead) {
    const title = String(lead?.title || '').replace(/[“”"'<>]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!title) throw new Error('A lead title is required for corroboration research');
    return '"' + title.slice(0, 180) + '"';
  }


  buildEvidenceAssessmentPrompt(lead, investigation) {
    return [
      'Você é um assistente de apuração documental True Crime. Analise apenas os dados fornecidos.',
      'Não trate repetição de manchetes como confirmação independente. Não invente fatos, identidades, datas, vínculos ou conclusões.',
      'Separe alegações explícitas de inferências. Para cada alegação, cite somente URLs presentes no pacote de evidências.',
      'Classifique cada alegação como supported, contradicted ou unresolved, explicando brevemente a base textual.',
      'Uma notícia secundária não equivale a fonte primária. Não declare que uma alegação está factualmente verificada.',
      'A saída deve ser somente JSON válido com o formato: {"caseSummary":"...","claims":[{"claim":"...","status":"supported|contradicted|unresolved","sourceUrls":["https://..."],"reason":"...","riskLevel":"low|medium|high"}],"missingEvidence":["..."],"legalStatusCaveats":["..."],"editorialRecommendation":"continue_research|discard|insufficient_evidence"}.',
      'Pauta: ' + JSON.stringify({ title: lead.title, category: lead.category, region: lead.region }),
      'Evidências: ' + JSON.stringify(investigation)
    ].join('\\n');
  }

  async assessEvidenceWithAI(lead, investigation, aiTextService) {
    if (!aiTextService || typeof aiTextService.generateText !== 'function' ||
        (typeof aiTextService.isAvailable === 'function' && !aiTextService.isAvailable())) {
      throw new Error('An available AI text service is required for evidence assessment');
    }
    const response = await aiTextService.generateText(this.buildEvidenceAssessmentPrompt(lead, investigation), {
      maxTokens: 3000,
      temperature: 0.1
    });
    const raw = String(response || '').trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\x60\x60\x60$/i, '').trim();
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (_error) { throw new Error('AI evidence assessment did not return valid JSON'); }
    if (!Array.isArray(parsed.claims) || !Array.isArray(parsed.missingEvidence)) {
      throw new Error('AI evidence assessment is missing required claims or missingEvidence arrays');
    }
    const allowedUrls = new Set([
      investigation?.originalLead?.url,
      ...(investigation?.corroboratingReports || []).map(item => item.url)
    ].filter(Boolean));
    const claims = parsed.claims.slice(0, 60).map(item => {
      const status = ['supported', 'contradicted', 'unresolved'].includes(item?.status) ? item.status : 'unresolved';
      const sourceUrls = [...new Set((Array.isArray(item?.sourceUrls) ? item.sourceUrls : [])
        .filter(url => allowedUrls.has(url)))];
      return {
        claim: String(item?.claim || '').trim().slice(0, 1000),
        status,
        sourceUrls,
        reason: String(item?.reason || '').trim().slice(0, 1200),
        riskLevel: ['low', 'medium', 'high'].includes(item?.riskLevel) ? item.riskLevel : 'high'
      };
    }).filter(item => item.claim);
    return {
      assessedAt: new Date().toISOString(),
      assessmentType: 'ai_assisted_evidence_triage',
      caseSummary: String(parsed.caseSummary || '').slice(0, 3000),
      claims,
      missingEvidence: parsed.missingEvidence.slice(0, 40).map(item => String(item).slice(0, 500)),
      legalStatusCaveats: Array.isArray(parsed.legalStatusCaveats) ? parsed.legalStatusCaveats.slice(0, 30).map(item => String(item).slice(0, 500)) : [],
      editorialRecommendation: ['continue_research', 'discard', 'insufficient_evidence'].includes(parsed.editorialRecommendation)
        ? parsed.editorialRecommendation : 'insufficient_evidence',
      factualVerification: 'not_performed',
      publicationEligible: false,
      note: 'AI triage is not factual verification. Primary-source checks and independent claim-level evidence are still required.'
    };
  }


  async researchCase(lead, aiTextService, options = {}) {
    const investigation = await this.investigateLead(lead, options);
    const assessment = await this.assessEvidenceWithAI(lead, investigation, aiTextService);
    const dossierResult = this.buildEvidenceDossier(lead, investigation, assessment);
    return {
      lead: { title: String(lead.title || ''), url: normalizeUrl(lead.url), category: lead.category || null },
      investigation,
      assessment,
      dossier: dossierResult.dossier,
      evidenceGate: dossierResult.validation,
      editorialEligible: dossierResult.validation.eligible &&
        assessment.editorialRecommendation === 'continue_research',
      publicationEligible: false,
      factualVerification: 'not_performed'
    };
  }

  async researchCandidates(leads, aiTextService, options = {}) {
    const maxCandidates = Math.min(10, Math.max(1, Number(options.maxCandidates || 5)));
    const maxAccepted = Math.min(5, Math.max(1, Number(options.maxAccepted || 2)));
    const accepted = [];
    const discarded = [];
    const candidates = (Array.isArray(leads) ? leads : []).slice(0, maxCandidates);
    if (!aiTextService || typeof aiTextService.generateText !== 'function' ||
        (typeof aiTextService.isAvailable === 'function' && !aiTextService.isAvailable())) {
      return {
        accepted,
        discarded: candidates.map(lead => ({
          title: String(lead?.title || '').slice(0, 250),
          reason: 'AI text service unavailable for claim-level evidence triage'
        })),
        candidatesProcessed: candidates.length,
        publicationEligible: false,
        factualVerification: 'not_performed',
        note: 'No candidate was investigated or promoted because claim-level triage was unavailable.'
      };
    }
    for (const lead of candidates) {
      try {
        const result = await this.researchCase(lead, aiTextService, options);
        if (result.editorialEligible) {
          accepted.push(result);
          if (accepted.length >= maxAccepted) break;
        } else {
          discarded.push({
            title: String(lead?.title || '').slice(0, 250),
            reason: result.assessment.editorialRecommendation !== 'continue_research'
              ? result.assessment.editorialRecommendation
              : result.evidenceGate.errors.join('; ') || 'Evidence gate did not pass'
          });
        }
      } catch (error) {
        discarded.push({
          title: String(lead?.title || '').slice(0, 250),
          reason: String(error.message || 'Research failed').slice(0, 500)
        });
      }
    }
    return {
      accepted,
      discarded,
      candidatesProcessed: accepted.length + discarded.length,
      publicationEligible: false,
      factualVerification: 'not_performed',
      note: 'Automatic triage only. Accepted dossiers are structurally traceable research packages, not factual verification or publication approval.'
    };
  }

  buildEvidenceDossier(lead, investigation, assessment) {
    const sources = Array.isArray(investigation?.collectedSources) ? investigation.collectedSources : [];
    const sourceByUrl = new Map(sources.map(source => [source.url, source]));
    const claims = (Array.isArray(assessment?.claims) ? assessment.claims : [])
      .slice(0, 60)
      .map(claim => ({
        text: String(claim.claim || '').trim().slice(0, 1000),
        status: claim.status,
        evidenceIds: [...new Set((Array.isArray(claim.sourceUrls) ? claim.sourceUrls : [])
          .map(url => sourceByUrl.get(url)?.id)
          .filter(Boolean))]
      }))
      .filter(claim => claim.text);

    const caseId = crypto.createHash('sha256')
      .update(String(lead?.url || lead?.title || 'unknown-case'))
      .digest('hex')
      .slice(0, 24);
    const dossier = {
      schemaVersion: 1,
      status: 'ready_for_editorial_gate',
      caseId,
      createdAt: new Date().toISOString(),
      sources,
      claims,
      assessmentType: 'ai_assisted_evidence_triage',
      editorialRecommendation: assessment?.editorialRecommendation || 'insufficient_evidence',
      missingEvidence: Array.isArray(assessment?.missingEvidence) ? assessment.missingEvidence.slice(0, 40) : [],
      legalStatusCaveats: Array.isArray(assessment?.legalStatusCaveats) ? assessment.legalStatusCaveats.slice(0, 30) : [],
      factualVerification: 'not_performed',
      publicationEligible: false
    };
    const validation = new TrueCrimeEvidenceGate().validate(dossier);
    return {
      dossier,
      validation,
      note: 'A structurally traceable dossier is not factual verification and never authorizes publication. AI-supported claims must remain attributed to their cited sources.'
    };
  }

  async investigateLead(lead, options = {}) {
    if (!lead || typeof lead !== 'object' || !normalizeUrl(lead.url)) {
      throw new Error('A lead with a valid HTTP or HTTPS URL is required');
    }
    const query = this.buildCorroborationQuery(lead);
    const regions = options.regions || [lead.region === 'Brazil' ? 'Brazil' : 'international', 'Brazil'];
    const uniqueRegions = [...new Set(regions)].filter(region => ['Brazil', 'international'].includes(region));
    const primaryQuery = this.buildPrimarySourceQuery(lead);
    const searchTasks = uniqueRegions.flatMap(region => [
      { region, query, kind: 'secondary' },
      { region, query: primaryQuery, kind: 'primary' }
    ]);
    const searches = await Promise.allSettled(searchTasks.map(async task => {
      const feedUrl = this.buildFeedUrl(task.query, task.region);
      const xml = await this.fetchFeed(feedUrl);
      return { kind: task.kind, reports: this.parseFeed(xml, lead.category || 'uncategorized', task.region, feedUrl) };
    }));
    const reports = searches.flatMap(result => result.status === 'fulfilled' ? result.value.reports : []);
    const primarySourceReports = [...new Map(reports
      .filter(item => isTrustedPrimarySourceUrl(item.url))
      .map(item => [item.url, item])).values()];
    const secondaryReports = reports.filter(item => !isTrustedPrimarySourceUrl(item.url));
    const originalUrl = normalizeUrl(lead.url);
    const originalPublisher = String(lead.publisher || '').trim().toLowerCase();
    const uniqueReports = [...new Map(secondaryReports
      .filter(item => item.url !== originalUrl)
      .map(item => [item.url, item])).values()];
    const publishers = [...new Set(uniqueReports.map(item => item.publisher.trim().toLowerCase()).filter(Boolean))];
    // Retrieve bounded article text for editorial triage. RSS publisher labels remain
    // discovery metadata; official-domain results are only classified as primary-source material.
    // Host grouping is a deduplication hint, not proof of source independence.
    const sourceCandidates = [
      { ...lead, url: originalUrl },
      ...uniqueReports,
      ...primarySourceReports
    ].slice(0, 10);
    const sourceResults = await Promise.allSettled(sourceCandidates.map(item => {
      let hostname = '';
      try { hostname = new URL(item.url).hostname.toLowerCase(); } catch (_error) { /* rejected by collector */ }
      return this.sourceCollector.collect({
        url: item.url,
        title: item.title,
        publisher: item.publisher || 'Publisher not identified',
        independenceGroup: hostname || 'unknown-publisher',
        sourceType: isTrustedPrimarySourceUrl(item.url) ? 'primary' : 'secondary'
      });
    }));
    const collectedSources = sourceResults
      .filter(result => result.status === 'fulfilled')
      .map(result => result.value);
    const sourceCollectionFailures = sourceResults.filter(result => result.status === 'rejected').length;

    const report = {
      investigatedAt: new Date().toISOString(),
      query,
      originalLead: { title: String(lead.title || ''), publisher: lead.publisher || null, url: originalUrl },
      corroboratingReports: uniqueReports,
      primarySourceReports,
      collectedSources,
      sourceCollectionFailures,
      sourceCollectionPolicy: 'Primary classification is a conservative HTTPS domain-suffix heuristic for official public-sector domains; it identifies the source type, not the truth of the underlying claim. Host grouping does not prove independence.',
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

module.exports = { TrueCrimeResearchService, CATEGORY_QUERIES, isTrustedPrimarySourceUrl };
