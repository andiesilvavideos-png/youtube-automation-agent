'use strict';

const express = require('express');
const fs = require('fs').promises;
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const sharp = require('sharp');
const { EdgeTTS } = require('node-edge-tts');
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;

const execFileAsync = promisify(execFile);
const MAX_SCRIPT_CHARS = 50000;

function escapeXml(value) {
  return String(value || '').replace(/[<>&"']/g, char => ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;'
  })[char]);
}

function splitLines(value, maxChars) {
  const words = String(value || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? line + ' ' + word : word;
    if (next.length > maxChars && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function sceneSvg(title, text, width, height, index, total) {
  const short = height > width;
  const titleSize = short ? 58 : 54;
  const bodySize = short ? 36 : 32;
  const titleLines = splitLines(title, short ? 22 : 32).slice(0, 3);
  const bodyLines = splitLines(text, short ? 27 : 48).slice(0, short ? 9 : 7);
  const titleStart = short ? 410 : 260;
  const bodyStart = titleStart + titleLines.length * (titleSize + 18) + 58;
  const titleMarkup = titleLines.map((line, i) =>
    `<text x="9%" y="${titleStart + i * (titleSize + 18)}" font-size="${titleSize}" font-weight="700" fill="#f8fafc">${escapeXml(line)}</text>`).join('');
  const bodyMarkup = bodyLines.map((line, i) =>
    `<text x="9%" y="${bodyStart + i * (bodySize + 20)}" font-size="${bodySize}" fill="#dbe4f0">${escapeXml(line)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#101827"/><stop offset="1" stop-color="#243b55"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#bg)"/>
    <circle cx="${width * .82}" cy="${height * .18}" r="${Math.min(width,height)*.24}" fill="#3a86ff" opacity=".12"/>
    <rect x="9%" y="12%" width="82%" height="2" fill="#b8860b" opacity=".9"/>
    <text x="9%" y="9%" font-size="22" letter-spacing="6" fill="#d6a93a">VIDEO STUDIO  /  ${String(index + 1).padStart(2,'0')}</text>
    ${titleMarkup}${bodyMarkup}
    <rect x="9%" y="88%" width="82%" height="2" fill="#94a3b8" opacity=".35"/>
    <text x="9%" y="92%" font-size="20" fill="#94a3b8">ROTEIRO ORIGINAL  •  ${index + 1}/${total}</text>
  </svg>`;
}

function createManualStudioRouter({ dataRoot, protect }) {
  const router = express.Router();
  const root = path.join(dataRoot, 'manual-studio');

  router.get('/status', async (_req, res) => {
    const checks = {};
    for (const [name, args] of Object.entries({
      ffmpeg: ['-version'], ffprobe: ['-version']
    })) {
      try {
        const binary = name === 'ffmpeg' ? ffmpegPath : ffprobePath;
        if (!binary) throw new Error(`${name} binary unavailable`);
        await execFileAsync(binary, args, { timeout: 5000 });
        checks[name] = true;
      } catch { checks[name] = false; }
    }
    checks.edgeTts = typeof EdgeTTS === 'function';
    res.json({ success: true, checks });
  });

  router.post('/render', protect, async (req, res) => {
    const { title, script, format = 'long', voice = 'pt-BR-FranciscaNeural' } = req.body || {};
    if (typeof title !== 'string' || !title.trim() || title.length > 120) {
      return res.status(400).json({ success: false, error: 'Informe um título com até 120 caracteres.' });
    }
    if (typeof script !== 'string' || script.trim().length < 80 || script.length > MAX_SCRIPT_CHARS) {
      return res.status(400).json({ success: false, error: 'O roteiro deve ter entre 80 e 50.000 caracteres.' });
    }
    if (!['long', 'short', 'both'].includes(format)) {
      return res.status(400).json({ success: false, error: 'Formato inválido. Use long, short ou both.' });
    }

    const id = `video_${Date.now()}`;
    const workDir = path.join(root, id);
    try {
      await fs.mkdir(workDir, { recursive: true });
      const paragraphs = script.split(/\n{2,}/).map(s => s.trim()).filter(Boolean);
      const chunks = paragraphs.length ? paragraphs : [script.trim()];
      const scenes = [title.trim(), ...chunks].slice(0, 24);

      const narration = path.join(workDir, 'narration.mp3');
      const tts = new EdgeTTS({
        voice,
        lang: 'pt-BR',
        outputFormat: 'audio-24khz-96kbitrate-mono-mp3',
        timeout: 180000
      });
      await tts.ttsPromise(script.trim(), narration);

      const probe = await execFileAsync(ffprobePath, [
        '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', narration
      ]);
      const audioDuration = Number(probe.stdout.trim());
      if (!Number.isFinite(audioDuration) || audioDuration <= 0) throw new Error('Não foi possível medir a narração gerada.');
      const perScene = audioDuration / scenes.length;
      const formats = format === 'both' ? ['long', 'short'] : [format];
      const outputs = [];

      for (const currentFormat of formats) {
        const width = currentFormat === 'short' ? 1080 : 1920;
        const height = currentFormat === 'short' ? 1920 : 1080;
        const segments = [];
        for (let i = 0; i < scenes.length; i++) {
          const heading = i === 0 ? title.trim() : `Parte ${i}`;
          const body = i === 0 ? 'Uma história em imagens, texto e narração.' : scenes[i];
          const imagePath = path.join(workDir, `scene_${currentFormat}_${String(i).padStart(2, '0')}.png`);
          await sharp(Buffer.from(sceneSvg(heading, body, width, height, i, scenes.length)))
            .png().toFile(imagePath);
          const segment = path.join(workDir, `segment_${currentFormat}_${String(i).padStart(2, '0')}.mp4`);
          await execFileAsync(ffmpegPath, [
            '-y', '-loop', '1', '-framerate', '30', '-i', imagePath, '-t', String(perScene),
            '-vf', `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},format=yuv420p`,
            '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', segment
          ], { timeout: 120000, maxBuffer: 1024 * 1024 * 4 });
          segments.push(segment);
        }

        const concatFile = path.join(workDir, `concat_${currentFormat}.txt`);
        await fs.writeFile(concatFile, segments.map(file => `file '${file.replace(/'/g, "'\\''")}'`).join('\n'));
        const output = path.join(workDir, `${id}_${currentFormat}.mp4`);
        await execFileAsync(ffmpegPath, [
          '-y', '-f', 'concat', '-safe', '0', '-i', concatFile, '-i', narration,
          '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac',
          '-b:a', '192k', '-shortest', '-movflags', '+faststart', output
        ], { timeout: 240000, maxBuffer: 1024 * 1024 * 4 });
        outputs.push({
          format: currentFormat,
          fileName: path.basename(output),
          downloadUrl: `/api/manual-studio/download/${id}/${path.basename(output)}`
        });
      }

      return res.json({
        success: true,
        result: {
          id, title: title.trim(), format, durationSeconds: Math.round(audioDuration), outputs,
          narrationProvider: 'Microsoft Edge TTS (sem chave de API)',
          visualStyle: 'cartões gráficos com gradientes e texto; sem imagens geradas por IA'
        }
      });
    } catch (error) {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
      const message = String(error?.stderr || error?.message || 'Falha ao montar vídeo').trim().slice(0, 700);
      return res.status(500).json({
        success: false,
        error: /Cannot find module ['\"]node-edge-tts/i.test(message)
          ? 'O módulo de narração não está instalado. No terminal do Codespaces, execute: npm install node-edge-tts'
          : message
      });
    }
  });

  router.get('/download/:id/:file', protect, async (req, res) => {
    if (!/^video_\d+$/.test(req.params.id) || !/^[a-zA-Z0-9_.-]+\.mp4$/.test(req.params.file)) {
      return res.status(400).json({ success: false, error: 'Arquivo inválido.' });
    }
    const file = path.join(root, req.params.id, req.params.file);
    if (!file.startsWith(root + path.sep)) return res.status(400).end();
    try {
      await fs.access(file);
      return res.download(file);
    } catch {
      return res.status(404).json({ success: false, error: 'Vídeo não encontrado.' });
    }
  });

  return router;
}

module.exports = { createManualStudioRouter };
