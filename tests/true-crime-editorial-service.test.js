'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { TrueCrimeEditorialService } = require('../services/true-crime-editorial-service');

test('selects a public RSS lead, creates a dossier and builds a ChatGPT handoff', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'true-crime-editorial-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = new TrueCrimeEditorialService({ dataDir: root });
  const lead = {
    title: 'Example missing person case',
    category: 'disappearances',
    score: 0.9,
    sources: [{ url: 'https://example.com/news/case', publisher: 'Example News', region: 'international', publishedAt: '2026-12-17T10:00:00.000Z' }]
  };
  const selected = await service.selectLead(lead);
  assert.equal(selected.title, lead.title);
  assert.equal(selected.discoveryStatus, 'unverified_discovery_lead');
  assert.ok(selected.dossier.availableInformation.length >= 4);
  const prompt = await service.buildChatGPTHandoff(selected.id);
  assert.match(prompt, /português brasileiro/);
  assert.match(prompt, /todos os títulos, subtítulos, títulos de Shorts/);
  assert.match(prompt, /Não deixe títulos em inglês/);
  assert.match(prompt, /Não invente/);
  assert.match(prompt, /DOSSIÊ EDITORIAL/);
  const list = await service.list();
  assert.equal(list.selected.length, 1);
});

test('deduplicates selected source URLs and saves imported script drafts', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'true-crime-editorial-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = new TrueCrimeEditorialService({ dataDir: root });
  const lead = { title: 'Example case', source: { url: 'https://example.com/case', publisher: 'News' } };
  const first = await service.selectLead(lead);
  const second = await service.selectLead(lead);
  assert.equal(first.id, second.id);
  const saved = await service.saveScript(first.id, 'A'.repeat(120));
  assert.equal(saved.script.status, 'draft_imported_from_chatgpt');
  assert.equal((await service.list()).selected[0].script.text.length, 120);
});

test('rejects invalid source URLs and unknown dossier IDs', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'true-crime-editorial-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = new TrueCrimeEditorialService({ dataDir: root });
  await assert.rejects(() => service.selectLead({ title: 'Unsafe', source: { url: 'javascript:alert(1)' } }));
  await assert.rejects(() => service.buildChatGPTHandoff('missing'));
});

test('localizes supported missing-child headlines for the Video Studio title fallback', async () => {
  const vm = require('node:vm');
  const app = await fs.readFile(path.join(__dirname, '../dashboard/app.js'), 'utf8');
  const helper = app.match(/function localizeTrueCrimeHeadline\(headline\) \{[\s\S]*?\n\}/);
  assert.ok(helper, 'dashboard title localizer should exist');
  const headline = 'Missing 11-year-old girl last seen in west Aurora on Tuesday';
  const localized = vm.runInNewContext(`${helper[0]}; localizeTrueCrimeHeadline(${JSON.stringify(headline)})`);
  assert.equal(localized, 'Menina de 11 anos desaparecida foi vista pela última vez na região oeste de Aurora na terça-feira');
  assert.equal(vm.runInNewContext(`${helper[0]}; localizeTrueCrimeHeadline("What's a forensic sculptor? This cold case can tell you")`), 'O que é um escultor forense? Este caso não solucionado pode explicar');
  assert.equal(vm.runInNewContext(`${helper[0]}; localizeTrueCrimeHeadline(${JSON.stringify('Trumpiana: Con artist, draft dodger, fraud, special agent! - The American Bazaar')})`), 'Trumpiana: vigarista, evasor do recrutamento militar, fraudador e agente especial!');
  const portugueseHeadline = 'Grande operação policial no Bayern de Munique termina: SEK domina homem em poste de iluminação';
  assert.equal(vm.runInNewContext(`${helper[0]}; localizeTrueCrimeHeadline(${JSON.stringify(portugueseHeadline)})`), portugueseHeadline);
  assert.equal(vm.runInNewContext(`${helper[0]}; localizeTrueCrimeHeadline('Unmatched headline')`), '');
});
