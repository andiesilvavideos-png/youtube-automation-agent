'use strict';

const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');

class TrueCrimeEditorialService {
  constructor(options = {}) {
    this.dataDir = options.dataDir;
    if (!this.dataDir) throw new Error('True Crime editorial data directory is required');
    this.filePath = path.join(this.dataDir, 'true-crime', 'editorial.json');
  }

  async readStore() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      return { selected: Array.isArray(parsed.selected) ? parsed.selected : [] };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { selected: [] };
    }
  }

  async writeStore(store) {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tempPath = this.filePath + '.tmp';
    await fs.writeFile(tempPath, JSON.stringify(store, null, 2), { mode: 0o600 });
    await fs.rename(tempPath, this.filePath);
  }

  async list() {
    return this.readStore();
  }

  async selectLead(lead) {
    if (!lead || typeof lead !== 'object') throw new Error('A research lead is required');
    const title = String(lead.title || '').trim().slice(0, 500);
    const source = Array.isArray(lead.sources) ? lead.sources[0] : (lead.source || {});
    let url;
    try {
      url = new URL(String(source.url || lead.url || ''));
    } catch (_error) {
      throw new Error('The lead must include a valid HTTP or HTTPS source URL');
    }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS source URLs are allowed');
    if (!title) throw new Error('The lead title is required');

    const store = await this.readStore();
    const existing = store.selected.find(item => item.sourceUrl === url.toString());
    if (existing) return existing;

    const now = new Date().toISOString();
    const item = {
      id: crypto.randomUUID(),
      title,
      category: String(lead.category || source.category || 'uncategorized').slice(0, 80),
      region: String(source.region || lead.region || 'unknown').slice(0, 40),
      publisher: String(source.publisher || 'Public news RSS').slice(0, 160),
      publishedAt: source.publishedAt || null,
      sourceUrl: url.toString(),
      discoveryScore: Number.isFinite(Number(lead.score)) ? Number(lead.score) : 0,
      discoveryStatus: 'unverified_discovery_lead',
      selectedAt: now,
      dossier: {
        summary: 'Dossiê inicial criado a partir do título e dos metadados da notícia. Nenhuma verificação independente foi executada.',
        editorialAngle: 'Apresentar o caso em ordem cronológica, distinguindo o que a notícia informa do que ainda não está disponível.',
        availableInformation: [
          { label: 'Título da notícia', value: title },
          { label: 'Veículo', value: String(source.publisher || 'Não informado') },
          { label: 'Região', value: String(source.region || lead.region || 'Não informada') },
          { label: 'Data de publicação', value: source.publishedAt || 'Não informada' },
          { label: 'Link da notícia', value: url.toString() }
        ],
        unknowns: ['Contexto completo do caso', 'Identidade e situação das pessoas envolvidas', 'Cronologia detalhada', 'Desdobramentos posteriores'],
        createdAt: now
      },
      script: null
    };
    store.selected.unshift(item);
    await this.writeStore(store);
    return item;
  }

  async buildChatGPTHandoff(id) {
    const store = await this.readStore();
    const item = store.selected.find(entry => entry.id === id);
    if (!item) throw new Error('Selected True Crime lead not found');
    return [
      'Você é roteirista e editor de um canal documental True Crime produzido integralmente em português brasileiro (pt-BR).',
      'REGRA OBRIGATÓRIA DE IDIOMA: escreva em português brasileiro todos os títulos, subtítulos, títulos de Shorts, chamadas, textos de tela, descrições, resumo, capítulos, thumbnail, palavras-chave e metadados sugeridos para o YouTube. Não deixe títulos em inglês nem copie a manchete estrangeira como título final. Traduza e adapte a ideia da manchete para um título natural em português, sem alterar o sentido nem acrescentar fatos. Preserve nomes próprios e títulos oficiais de obras quando necessário.',
      'Crie um roteiro narrativo para um documentário de YouTube de 10 a 15 minutos, com abertura forte, contexto, desenvolvimento cronológico, conclusão e convite à inscrição.',
      'Use somente as informações fornecidas no dossiê. Não invente nomes, datas, falas, provas, motivações, estatísticas ou desfechos. Quando uma informação não estiver disponível, sinalize isso no texto ou omita-a.',
      'A pauta ainda é uma pista não verificada. Não apresente alegações como fatos estabelecidos. Não inclua descrições gráficas ou sensacionalistas.',
      'Ao final, proponha 3 ideias de Shorts derivados do documentário. Cada Short deve ter título em português brasileiro, gancho, trecho narrativo e chamada para ação.',
      '',
      'DOSSIÊ EDITORIAL',
      JSON.stringify(item, null, 2),
      '',
      'Entregue nesta ordem: (1) título principal em português brasileiro; (2) 3 opções alternativas de título, também em português; (3) resumo e descrição para YouTube em português; (4) roteiro completo dividido em cenas, com sugestões visuais e texto de narração em português; (5) textos de tela e capítulos em português; (6) 3 roteiros de Shorts, cada um com título em português; (7) texto curto para thumbnail em português; (8) palavras-chave e metadados em português. Antes de finalizar, revise e substitua qualquer título ou texto editorial que tenha permanecido em inglês, exceto nomes próprios e títulos oficiais que devam ser preservados.'
    ].join('\n');
  }

  async saveScript(id, scriptText) {
    const text = String(scriptText || '').trim();
    if (text.length < 100) throw new Error('Paste a complete script (at least 100 characters)');
    if (text.length > 100000) throw new Error('Script is too long (maximum 100,000 characters)');
    const store = await this.readStore();
    const item = store.selected.find(entry => entry.id === id);
    if (!item) throw new Error('Selected True Crime lead not found');
    item.script = { text, savedAt: new Date().toISOString(), status: 'draft_imported_from_chatgpt' };
    await this.writeStore(store);
    return item;
  }
}

module.exports = { TrueCrimeEditorialService };
