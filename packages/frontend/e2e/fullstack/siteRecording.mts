import { createHash } from "node:crypto";

// By default, two seconds of a quiet 440 Hz tone, mono PCM at 8 kHz. No external codec or test asset.
export function recording(pcm?: Buffer) {
  const samples = pcm?.length ?? 16000;
  const wav = Buffer.alloc(44 + samples);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples, 40);
  if (pcm) pcm.copy(wav, 44);
  else for (let i = 0; i < samples; i++) wav[44 + i] = 128 + Math.round(8 * Math.sin(2 * Math.PI * 440 * i / 8000));
  return wav;
}

// A fixed 128 KiB of samples per recording, deliberately hard to compress.
export function noiseRecording(i: number) {
  return recording(createHash("shake256", { outputLength: 128 * 1024 }).update(String(i)).digest());
}
