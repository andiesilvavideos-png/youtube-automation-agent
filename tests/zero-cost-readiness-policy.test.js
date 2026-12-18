const test = require('node:test');
const assert = require('node:assert/strict');

const { ProductionReadinessService } = require('../utils/production-readiness-service');
const { AITextService } = require('../utils/ai-text-service');
const { AIVideoGenerator } = require('../utils/ai-video-generator');
const { MediaGenerationService } = require('../utils/media-generation-service');

function readinessService(run, now = new Date('2026-12-17T12:00:00.000Z')) {
  const db = { getLatestReadinessRun: async () => run };
  return new ProductionReadinessService(db, {}, { now: () => now });
}

test('readiness blocks when no successful run exists', async () => {
  const service = readinessService(null);
  await assert.rejects(service.assertReady('Autonomous publishing'), error => error.code === 'READINESS_BLOCKED');
});

test('readiness blocks stale runs and blocking checks that were skipped', async () => {
  const now = new Date('2026-12-17T12:00:00.000Z');
  const stale = readinessService({
    status: 'passed',
    completed_at: '2026-12-16T00:00:00.000Z',
    checks: [{ id: 'youtube_access', blocking: true, status: 'passed' }]
  }, now);
  await assert.rejects(stale.assertReady('Autonomous publishing'), /older than 24 hours/);

  const skipped = readinessService({
    status: 'warning',
    completed_at: now.toISOString(),
    checks: [{ id: 'voice_narration', blocking: true, status: 'skipped' }]
  }, now);
  await assert.rejects(skipped.assertReady('Autonomous publishing'), /not passed/);
});

test('readiness accepts fresh runs when every blocking check passed', async () => {
  const now = new Date('2026-12-17T12:00:00.000Z');
  const service = readinessService({
    status: 'warning',
    completed_at: now.toISOString(),
    checks: [
      { id: 'youtube_access', blocking: true, status: 'passed' },
      { id: 'image_provider', blocking: false, status: 'warning' }
    ]
  }, now);
  await assert.doesNotReject(service.assertReady('Autonomous publishing'));
});

test('Gemini credentials remain available for free-tier text while paid providers stay disabled', () => {
  const previous = process.env.ALLOW_PAID_APIS;
  delete process.env.ALLOW_PAID_APIS;
  try {
    const gemini = new AITextService({
      gemini: { apiKey: 'test-key', model: 'gemini-3.5-flash-lite' }
    }, { allowEnvFallback: false });
    assert.equal(gemini.isAvailable(), true);
    assert.equal(gemini.providerName, 'Google Gemini');

    const openai = new AITextService({
      openai: { apiKey: 'test-key' }
    }, { allowEnvFallback: false });
    assert.equal(openai.isAvailable(), false);
  } finally {
    if (previous === undefined) delete process.env.ALLOW_PAID_APIS;
    else process.env.ALLOW_PAID_APIS = previous;
  }
});

test('TTS candidate selection excludes paid providers by default', () => {
  const previous = process.env.ALLOW_PAID_APIS;
  delete process.env.ALLOW_PAID_APIS;
  try {
    const generator = Object.create(AIVideoGenerator.prototype);
    Object.assign(generator, {
      allowPaidProviders: false,
      elevenLabsApiKey: 'key',
      elevenLabsVoiceId: 'voice',
      elevenLabsModel: 'test',
      gemini: {},
      openai: {},
      localTtsUrl: 'http://127.0.0.1:8880',
      localTtsModel: 'kokoro',
      edgeTtsVoice: 'pt-BR-FranciscaNeural',
      piperModelPath: '/models/pt_BR.onnx'
    });
    const ids = generator.buildTTSCandidates('auto').map(candidate => candidate.id);
    assert.deepEqual(ids, ['local_tts', 'edge_tts', 'piper']);
  } finally {
    if (previous === undefined) delete process.env.ALLOW_PAID_APIS;
    else process.env.ALLOW_PAID_APIS = previous;
  }
});

test('video generation selects local slideshow unless paid APIs are explicitly enabled', async () => {
  const previous = process.env.ALLOW_PAID_APIS;
  const previousProvider = process.env.VIDEO_PROVIDER;
  delete process.env.ALLOW_PAID_APIS;
  process.env.VIDEO_PROVIDER = 'auto';
  try {
    const service = new MediaGenerationService({
      getAllSettings: async () => ({
        video_provider: 'auto',
        video_provider_order: 'paid-provider,slideshow',
        video_generation_mode: 'hybrid',
        video_max_generated_seconds: '60'
      })
    }, {});
    const settings = await service.settings();
    assert.equal(settings.provider, 'slideshow');
    assert.deepEqual(settings.order, ['slideshow']);
    assert.equal(settings.mode, 'slideshow');
    assert.equal(settings.maxGeneratedSeconds, 0);
  } finally {
    if (previous === undefined) delete process.env.ALLOW_PAID_APIS;
    else process.env.ALLOW_PAID_APIS = previous;
    if (previousProvider === undefined) delete process.env.VIDEO_PROVIDER;
    else process.env.VIDEO_PROVIDER = previousProvider;
  }
});
