'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ContentStrategyAgent } = require('../agents/content-strategy-agent');

function createAgent() {
  const db = {
    getAllRows: async () => [],
    listLearningRecommendations: async () => [],
    listContentOpportunities: async () => []
  };
  const agent = new ContentStrategyAgent(db, {});
  agent.channelProfile = { editorial: { niche: 'true_crime' } };
  agent.analyzeTrends = async function() {
    this.trendingTopics = [{
      topic: 'Investigação policial sobre caso ainda sem solução',
      score: 0.99,
      sources: ['public_news_rss'],
      evidence: [{
        url: 'https://news.example.test/story',
        title: 'Investigação policial sobre caso ainda sem solução',
        publisher: 'News Example',
        sourceType: 'news_rss_aggregator',
        verificationStatus: 'unverified_discovery_lead',
        requiresPrimarySourceVerification: true
      }]
    }];
    this.competitorData = [];
  };
  return agent;
}

test('True Crime RSS discovery leads never become autonomous production plans', async () => {
  const agent = createAgent();
  const result = await agent.researchAndPlanChannel({
    objective: 'Produzir documentários True Crime responsáveis',
    audience: 'Público brasileiro',
    value_proposition: 'Apuração documental',
    contentPillars: ['Casos criminais'],
    videos_per_run: 1,
    default_format: 'story',
    default_length: 'long'
  });

  assert.equal(result.plan.length, 0);
  assert.equal(result.research.planningStatus, 'blocked_unverified_discovery_leads');
  assert.match(result.research.planBlockedReason, /claim-level evidence dossier/i);
});

test('True Crime fallback planner discards discovery-only signals', () => {
  const agent = createAgent();
  const fallback = agent.buildFallbackAutonomousPlan({}, {
    signals: [{
      topic: 'Caso criminal em investigação',
      evidence: [{ url: 'https://news.example.test/story' }]
    }],
    recentTopics: []
  }, 1);
  assert.deepEqual(fallback, []);
});

test('True Crime template strategy and generic topic fallback are blocked', async () => {
  const agent = createAgent();
  await assert.rejects(
    agent.generateContentStrategy('Caso criminal encontrado em notícias'),
    /blocked until an automatically researched, claim-level evidence dossier/i
  );
  assert.throws(
    () => agent.selectOptimalTopic(),
    /requires a validated evidence dossier/i
  );
});
