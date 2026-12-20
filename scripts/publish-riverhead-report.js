#!/usr/bin/env node
'use strict';

// One-command English report production: Edge TTS -> FFmpeg MP4 -> YouTube public upload.
// Run from repository root: node scripts/publish-riverhead-report.js
// Requires existing config/credentials.json + config/tokens.json OAuth credentials.
// Does not use paid APIs. Does not upload an old/simulated MP4.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { promisify } = require('util');
const { execFile } = require('child_process');
const execFileAsync = promisify(execFile);

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'data', 'videos', 'riverhead_missing_person_report_en.mp4');
const AUDIO = path.join(ROOT, 'data', 'audio', 'riverhead_missing_person_report_en.mp3');
const THUMB = path.join(ROOT, 'data', 'assets', 'riverhead_missing_person_report_en.jpg');
const SRT = path.join(ROOT, 'data', 'captions', 'riverhead_missing_person_report_en.srt');
const BG = path.join(ROOT, 'data', 'assets', 'riverhead_report_background.jpg');

const TITLE = "Riverhead Police Seek Public's Help in Missing Teen Case | December 2026 Report";
const SOURCE = 'https://riverheadlocal.com/2026/12/20/riverhead-police-seek-teen-missing-from-timothy-hill-ranch/';
const DESCRIPTION = [
  'A dated news report summarizing information published by RiverheadLOCAL on December 20, 2026, citing the Riverhead Police Department.',
  '',
  'IMPORTANT: This video reflects the information in that publication only. It does not confirm the person’s current status and should not be treated as a current missing-person alert. Check the Riverhead Police Department for current official updates.',
  '',
  'Source:',
  SOURCE,
  '',
  '#Riverhead #MissingPerson #NewsReport #NewYork'
].join('\n');

const SCRIPT = [
  'A teenager was reported missing from a residential facility in Riverhead, New York. Police asked the public for help. This video summarizes what a local report published on December twentieth, twenty twenty-six said.',
  'According to RiverheadLOCAL, citing the Riverhead Police Department, the teenager had left the facility on December seventeenth. Police requested assistance from the public. The department said at the time that foul play was not suspected.',
  'That statement is important, but it does not tell us what happened afterward. The published report does not establish the teenager’s current whereabouts or current case status. We have not independently confirmed a later official update, so we will not describe this as an active alert.',
  'A missing-person report does not, by itself, prove that a crime occurred. It is also not a reason to speculate about a young person’s private circumstances. Responsible reporting means separating what authorities said at the time from what remains unknown.',
  'The original report listed the Riverhead Police Department as the point of contact for information. Anyone who has relevant information should use current contact details published by the department, rather than relying solely on an older news report.',
  'This video is based on the RiverheadLOCAL publication dated December twentieth, twenty twenty-six. Please check official police updates for the latest status before sharing this story. Do not spread rumors or private information.',
  'Subscribe for more carefully sourced news reports. Thank you for watching.'
].join('\n\n');

function srtTime(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0');
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
  const milli = String(ms % 1000).padStart(3, '0');
  return \`\${h}:\${m}:\${s},\${milli}\`;
}

function splitCaption(text, maxWords = 12) {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const chunks = [];
  for (let i = 0; i < words.length; i += maxWords) chunks.push(words.slice(i, i + maxWords).join(' '));
  return chunks;
}

async function makeCaptions(duration) {
  const sentences = SCRIPT.replace(/\n+/g, ' ').match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [SCRIPT];
  const chunks = sentences.flatMap(s => splitCaption(s));
  const weights = chunks.map(s => Math.max(1, s.split(/\s+/).length));
  const total = weights.reduce((a, b) => a + b, 0);
  let cursor = 0;
  const entries = chunks.map((text, i) => {
    const start = cursor;
    cursor += duration * weights[i] / total;
    return \`\${i + 1}\\n\${srtTime(start)} --> \${srtTime(Math.min(duration, cursor + 0.15))}\\n\${text.trim()}\\n\`;
  });
  await fsp.writeFile(SRT, entries.join('\n'), 'utf8');
}

async function main() {
  for (const dir of ['data/videos', 'data/audio', 'data/assets', 'data/captions']) {
    await fsp.mkdir(path.join(ROOT, dir), { recursive: true });
  }

  const { EdgeTTS } = require('node-edge-tts');
  const tts = new EdgeTTS({
    voice: 'en-US-AriaNeural',
    lang: 'en-US',
    outputFormat: 'audio-24khz-96kbitrate-mono-mp3',
    saveSubtitles: false
  });
  console.log('Generating English narration with en-US-AriaNeural...');
  await tts.ttsPromise(SCRIPT, AUDIO);
  if (!fs.existsSync(AUDIO) || fs.statSync(AUDIO).size < 20000) {
    throw new Error('Narration file was not generated or is unexpectedly small.');
  }

  const ffmpeg = require('ffmpeg-static');
  if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error('ffmpeg-static binary is unavailable.');
  const ffprobe = require('ffprobe-static').path;
  const { stdout: probeOut } = await execFileAsync(ffprobe, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', AUDIO
  ]);
  const duration = Number(probeOut.trim());
  if (!Number.isFinite(duration) || duration < 20) throw new Error('Narration duration validation failed.');

  const sharp = require('sharp');
  const bgSvg = Buffer.from(\`<svg width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#090d16"/><stop offset="1" stop-color="#18243a"/></linearGradient></defs>
    <rect width="1920" height="1080" fill="url(#g)"/>
    <circle cx="1550" cy="220" r="520" fill="#28466b" opacity=".18"/>
    <path d="M0 850 L1920 430" stroke="#d6a84f" stroke-width="3" opacity=".35"/>
    <rect x="110" y="120" width="12" height="820" fill="#d6a84f"/>
    <text x="170" y="245" fill="#d6a84f" font-family="Arial" font-size="34" letter-spacing="8">PUBLIC SAFETY REPORT</text>
    <text x="170" y="390" fill="#ffffff" font-family="Arial" font-size="76" font-weight="bold">RIVERHEAD, NEW YORK</text>
    <text x="170" y="490" fill="#ffffff" font-family="Arial" font-size="52">Missing-person report</text>
    <text x="170" y="575" fill="#b9c5d6" font-family="Arial" font-size="34">Published December 20, 2026</text>
    <text x="170" y="890" fill="#d6a84f" font-family="Arial" font-size="28" letter-spacing="4">SOURCED REPORTING • NO SPECULATION</text>
  </svg>\`);
  await sharp(bgSvg).jpeg({ quality: 90 }).toFile(BG);

  const thumbSvg = Buffer.from(\`<svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg">
    <rect width="1280" height="720" fill="#0b1020"/>
    <rect x="0" y="0" width="24" height="720" fill="#d6a84f"/>
    <text x="90" y="190" fill="#d6a84f" font-family="Arial" font-size="32" letter-spacing="6">RIVERHEAD • NEW YORK</text>
    <text x="90" y="330" fill="white" font-family="Arial" font-size="72" font-weight="bold">POLICE SEEK</text>
    <text x="90" y="420" fill="white" font-family="Arial" font-size="72" font-weight="bold">PUBLIC'S HELP</text>
    <text x="90" y="535" fill="#b9c5d6" font-family="Arial" font-size="34">A dated news report • Dec 20, 2026</text>
    <text x="90" y="650" fill="#d6a84f" font-family="Arial" font-size="22" letter-spacing="4">CHECK OFFICIAL UPDATES</text>
  </svg>\`);
  await sharp(thumbSvg).jpeg({ quality: 92 }).toFile(THUMB);
  await makeCaptions(duration);

  console.log('Rendering MP4...');
  const subtitlePath = SRT.replace(/\\/g, '/').replace(/:/g, '\\\\:').replace(/'/g, "\\\\'");
  await execFileAsync(ffmpeg, [
    '-y', '-loop', '1', '-framerate', '30', '-i', BG, '-i', AUDIO,
    '-vf', \`scale=1920:1080,subtitles='\${subtitlePath}':force_style='FontName=Arial,FontSize=26,PrimaryColour=&H00FFFFFF,OutlineColour=&H80000000,BorderStyle=1,Outline=2,Shadow=1,Alignment=2,MarginV=70'\`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
    '-shortest', '-movflags', '+faststart', OUT
  ], { maxBuffer: 10 * 1024 * 1024 });

  if (!fs.existsSync(OUT) || fs.statSync(OUT).size < 200000) throw new Error('Rendered MP4 failed size validation.');
  const { stdout: videoProbe } = await execFileAsync(ffprobe, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', OUT
  ]);
  if (!(Number(videoProbe.trim()) > 20)) throw new Error('Rendered MP4 duration validation failed.');

  // Authenticate with the repository's existing local OAuth files. Never print tokens.
  const { CredentialManager } = require('../utils/credential-manager');
  const manager = new CredentialManager({ quiet: true });
  const initialized = await manager.initialize();
  if (!initialized) throw new Error('Could not load local OAuth credentials.');
  const youtube = manager.getYouTubeClient();

  // Confirm channel identity and ensure this is the intended connected account.
  const channelResponse = await youtube.channels.list({ part: 'snippet', mine: true });
  const channel = channelResponse.data.items?.[0];
  if (!channel) throw new Error('No YouTube channel is available for the authenticated account.');
  console.log(\`Authenticated YouTube channel: \${channel.snippet?.title || 'channel'}\`);

  console.log('Uploading video as PUBLIC...');
  const upload = await youtube.videos.insert({
    part: 'snippet,status',
    requestBody: {
      snippet: {
        title: TITLE,
        description: DESCRIPTION,
        tags: ['Riverhead Police', 'missing person report', 'Riverhead New York', 'public safety', 'news report', 'New York'],
        categoryId: '25',
        defaultLanguage: 'en',
        defaultAudioLanguage: 'en'
      },
      status: {
        privacyStatus: 'public',
        selfDeclaredMadeForKids: false
      }
    },
    media: { body: fs.createReadStream(OUT) }
  }, { onUploadProgress: evt => {
    if (evt.total) process.stdout.write(\`\\rUpload: \${Math.round(evt.bytesRead / evt.total * 100)}%\`);
  }});

  const videoId = upload.data.id;
  if (!videoId) throw new Error('YouTube did not return a video ID.');
  const verify = await youtube.videos.list({ part: 'snippet,status', id: videoId });
  const published = verify.data.items?.[0];
  if (!published) throw new Error('Upload returned an ID but verification did not find the video.');
  console.log('\\nUpload accepted. Video ID:', videoId);
  console.log('Privacy status:', published.status?.privacyStatus);
  console.log('Watch URL:', \`https://www.youtube.com/watch?v=\${videoId}\`);
  if (published.status?.privacyStatus !== 'public') {
    throw new Error('Video exists but is not PUBLIC. Check YouTube Studio before sharing.');
  }
}

main().catch(error => {
  console.error('\\nPUBLISH FAILED:', error.message);
  process.exitCode = 1;
});
