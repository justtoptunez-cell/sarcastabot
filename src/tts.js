// src/tts.js
// Monotone announcer preset using espeak-ng -> ffmpeg -> tmp_audio/tts-latest.wav
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const TMP_DIR = path.join(__dirname, '..', 'tmp_audio');
fs.mkdirSync(TMP_DIR, { recursive: true });

// Environment controls
const APPLY_ROBOT_FX = process.env.TTS_ROBOT_FX === '1'; // set to 1 to run ffmpeg postprocess
const PLAYBACK = process.env.TTS_PLAYBACK !== '0';      // set to 0 to disable local playback
const REPLY_GAP_MS = parseInt(process.env.REPLY_GAP_MS || '700', 10);

function uniqueFilename() {
  return path.join(TMP_DIR, `tts-${Date.now()}.wav`);
}

function copyLatest(src) {
  try { fs.copyFileSync(src, path.join(TMP_DIR, 'tts-latest.wav')); } catch (_) {}
}

// Produce WAV from espeak-ng or espeak
function produceWavFromEspeak(text, outPath) {
  return new Promise((resolve, reject) => {
    const binCandidates = ['espeak-ng', 'espeak'];
    (function tryNext(i) {
      if (i >= binCandidates.length) return reject(new Error('No espeak binary found'));
      const bin = binCandidates[i];
      // Monotone announcer: en+m2 slower, neutral pitch
      const args = ['--stdout', '-v', 'en+m2', '-s', '100', '-p', '0', text];
      const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'inherit'] });
      const outStream = fs.createWriteStream(outPath);
      p.stdout.pipe(outStream);
      p.on('error', (err) => {
        if (err && err.code === 'ENOENT') return tryNext(i + 1);
        reject(err);
      });
      p.on('close', (code) => {
        if (code === 0) return resolve(outPath);
        if (i + 1 < binCandidates.length) return tryNext(i + 1);
        reject(new Error(`${bin} exited ${code}`));
      });
    })(0);
  });
}

// Gentle monotone ffmpeg postprocess
function applyRobotEffect(inputPath, finalPath) {
  return new Promise((resolve, reject) => {
    const filter = "asetrate=44100*0.95,aresample=44100,atempo=1.0,afftfilt=real='hypot(re,im)*0.6',aecho=0.25:0.3:200:0.15";
    const args = ['-y', '-i', inputPath, '-af', filter, finalPath];
    const p = spawn('ffmpeg', args, { stdio: 'inherit' });
    p.on('error', reject);
    p.on('close', (code) => code === 0 ? resolve(finalPath) : reject(new Error('ffmpeg exited ' + code)));
  });
}

function playFileIfPossible(filePath) {
  return new Promise((resolve) => {
    if (!PLAYBACK) return resolve();
    // prefer ffplay; fallback to PowerShell SoundPlayer on Windows or aplay on Linux
    const ffplay = spawn('ffplay', ['-nodisp', '-autoexit', filePath], { stdio: 'ignore' });
    ffplay.on('error', () => {
      if (process.platform === 'win32') {
        const ps = spawn('powershell.exe', ['-NoProfile', '-Command',
          `$player = New-Object System.Media.SoundPlayer '${filePath}'; $player.PlaySync();`], { stdio: 'ignore' });
        ps.on('error', () => resolve());
        ps.on('close', () => resolve());
      } else {
        const aplay = spawn('aplay', [filePath], { stdio: 'ignore' });
        aplay.on('error', () => resolve());
        aplay.on('close', () => resolve());
      }
    });
    ffplay.on('close', () => resolve());
  });
}

async function speak(text) {
  const tmp = uniqueFilename();
  try {
    await produceWavFromEspeak(text, tmp);
  } catch (e) {
    throw new Error('TTS produce error: ' + e.message);
  }

  let finalPath = APPLY_ROBOT_FX ? tmp.replace('.wav', '-fx.wav') : tmp;

  if (APPLY_ROBOT_FX) {
    try {
      await applyRobotEffect(tmp, finalPath);
      try { fs.unlinkSync(tmp); } catch (_) {}
    } catch (e) {
      console.error('FFmpeg robot fx failed, using original WAV', e.message);
      finalPath = tmp;
    }
  }

  copyLatest(finalPath);

  try {
    await playFileIfPossible(finalPath);
    await new Promise(r => setTimeout(r, REPLY_GAP_MS));
  } catch (e) {
    console.error('Playback error (continuing, file is created):', e && e.message ? e.message : e);
  }

  return finalPath;
}

module.exports = { speak };
