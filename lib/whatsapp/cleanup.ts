import path from "node:path";
import { promises as fs } from "node:fs";
import { prisma } from "@/lib/prisma";
import { MEDIA_DIR } from "./media";
import { AVATAR_DIR } from "./avatar";

// O volume do Railway (.wa-auth) tem tamanho fixo e guarda, junto com os
// arquivos das conversas, as chaves do WhatsApp das linhas: volume cheio =
// chave que não grava = mensagem que o CRM não consegue abrir. Por isso
// arquivo de conversa (foto, áudio, vídeo, documento, recebido ou enviado)
// fica 20 dias no CRM e depois é apagado. A mensagem continua, com o aviso no
// lugar do arquivo (mediaUrl null e mediaType preenchido — ver ChatTimeline).
// Foto de perfil guardada também sai: volta sozinha quando o cliente aparecer
// de novo. A pasta das chaves (.wa-auth/<linha>) nunca é mexida.
export const MEDIA_RETENTION_DAYS = 20;
const RETENTION_MS = MEDIA_RETENTION_DAYS * 24 * 60 * 60_000;
// Primeira passada uns minutos depois do boot (não disputa com a reconexão
// das linhas), depois uma vez por dia.
const FIRST_RUN_DELAY_MS = 5 * 60_000;
const INTERVAL_MS = 24 * 60 * 60_000;
const DB_BATCH = 500;
const VOLUME_DIR = path.join(process.cwd(), ".wa-auth");

export type CleanupDeps = { mediaDir: string; avatarDir: string; now: number };
type Freed = { files: number; bytes: number; failed: number };
export type CleanupResult = { media: Freed; avatars: Freed };

const defaultDeps = (): CleanupDeps => ({ mediaDir: MEDIA_DIR, avatarDir: AVATAR_DIR, now: Date.now() });

type DiskFile = { name: string; size: number; mtimeMs: number };

// Arquivos da pasta, com tamanho e data em que foram gravados.
async function listFiles(dir: string): Promise<DiskFile[]> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return []; // pasta ainda não existe
  }
  const files: DiskFile[] = [];
  for (const name of names) {
    const stat = await fs.lstat(path.join(dir, name)).catch(() => null);
    if (stat?.isFile()) files.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
  }
  return files;
}

// Arquivos da pasta mais velhos que o prazo.
async function oldFiles(dir: string, now: number): Promise<DiskFile[]> {
  return (await listFiles(dir)).filter((f) => now - f.mtimeMs > RETENTION_MS);
}

// Banco primeiro: se o arquivo não sair agora, sai na próxima passada. Ao
// contrário, a mensagem ficaria apontando pra um arquivo que não existe mais.
async function removeMedia(dir: string, files: DiskFile[], freed: Freed): Promise<void> {
  for (let i = 0; i < files.length; i += DB_BATCH) {
    const batch = files.slice(i, i + DB_BATCH);
    await prisma.message.updateMany({
      where: { mediaUrl: { in: batch.map((f) => f.name) } },
      data: { mediaUrl: null },
    });
    await removeAll(dir, batch, freed);
  }
}

async function removeAll(dir: string, files: DiskFile[], freed: Freed): Promise<void> {
  for (const file of files) {
    try {
      await fs.unlink(path.join(dir, file.name));
      freed.files++;
      freed.bytes += file.size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") freed.failed++;
    }
  }
}

export async function cleanupOldMedia(deps: CleanupDeps = defaultDeps()): Promise<CleanupResult> {
  const media: Freed = { files: 0, bytes: 0, failed: 0 };
  await removeMedia(deps.mediaDir, await oldFiles(deps.mediaDir, deps.now), media);
  const avatars: Freed = { files: 0, bytes: 0, failed: 0 };
  await removeAll(deps.avatarDir, await oldFiles(deps.avatarDir, deps.now), avatars);
  return { media, avatars };
}

// --- Limpeza pelo espaço ---------------------------------------------------------
// O volume é pequeno (434 MB) e 20 dias de foto/áudio/vídeo não couberam: em
// 09/12/2026 ele chegou a 99%, as chaves pararam de gravar e as duas linhas
// caíram (código 408). Então, além do prazo, conta o espaço: passou de 80%
// (ou um arquivo novo deixaria menos que a reserva das chaves), saem os
// arquivos mais antigos — de conversa e foto de perfil, do mais velho pro mais
// novo — até voltar pra 65%. Confere de hora em hora e antes de gravar cada
// arquivo novo (um vídeo grande sozinho já enche o volume).
const SPACE_LIMIT = 0.8;
const SPACE_TARGET = 0.65;
const SPACE_CHECK_MS = 60 * 60_000;
const FIRST_SPACE_CHECK_MS = 60_000;
// Arquivo de poucos minutos pode ser o de uma mensagem que ainda está sendo gravada.
const KEEP_NEWER_THAN_MS = 10 * 60_000;
// Espaço que sempre fica livre pras chaves do WhatsApp (gravam o tempo todo).
const KEY_RESERVE_BYTES = 30 * 1024 * 1024;

export type VolumeUsage = { used: number; total: number };
export type SpaceDeps = CleanupDeps & { usage: () => Promise<VolumeUsage | null> };
export type SpaceResult = { before: VolumeUsage; freed: Freed };

async function readUsage(): Promise<VolumeUsage | null> {
  try {
    const s = await fs.statfs(VOLUME_DIR);
    return { used: (s.blocks - s.bfree) * s.bsize, total: s.blocks * s.bsize };
  } catch {
    return null;
  }
}

const pct = (u: VolumeUsage) => `${Math.round((u.used / u.total) * 100)}%`;

// null = espaço sobrando, nada apagado. `incoming`: tamanho do arquivo que vai
// ser gravado agora.
export async function cleanupBySpace(deps: SpaceDeps, incoming = 0): Promise<SpaceResult | null> {
  const before = await deps.usage();
  if (!before || before.total <= 0) return null;
  const after = before.used + incoming;
  if (after / before.total <= SPACE_LIMIT && before.total - after >= KEY_RESERVE_BYTES) return null;

  let toFree = after - SPACE_TARGET * before.total;
  const media = (await listFiles(deps.mediaDir)).map((f) => ({ ...f, avatar: false }));
  const avatars = (await listFiles(deps.avatarDir)).map((f) => ({ ...f, avatar: true }));
  const chosen = [...media, ...avatars]
    .filter((f) => deps.now - f.mtimeMs > KEEP_NEWER_THAN_MS)
    .sort((a, b) => a.mtimeMs - b.mtimeMs)
    .filter((f) => {
      if (toFree <= 0) return false;
      toFree -= f.size;
      return true;
    });

  const freed: Freed = { files: 0, bytes: 0, failed: 0 };
  await removeMedia(deps.mediaDir, chosen.filter((f) => !f.avatar), freed);
  await removeAll(deps.avatarDir, chosen.filter((f) => f.avatar), freed);
  return { before, freed };
}

const defaultSpaceDeps = (): SpaceDeps => ({ ...defaultDeps(), usage: readUsage });

// Uma limpeza por vez: quem chega no meio espera a mesma.
const globalForSpace = globalThis as unknown as { __waSpaceRun?: Promise<void> };

async function runSpaceCleanup(incoming: number): Promise<void> {
  try {
    const result = await cleanupBySpace(defaultSpaceDeps(), incoming);
    if (!result) return;
    const now = await readUsage();
    console.log(
      `[limpeza-espaco] volume estava em ${pct(result.before)}: apagados ${result.freed.files} arquivos (${mb(result.freed.bytes)} MB), os mais antigos` +
        `${result.freed.failed ? ` — ${result.freed.failed} não saíram` : ""}; agora ${now ? pct(now) : "?"}`
    );
  } catch (err) {
    console.error("[limpeza-espaco] falhou:", err);
  }
}

// Antes de gravar um arquivo de conversa (media.ts): abre espaço se precisar.
// Nunca dá erro — quem grava segue em frente de qualquer jeito.
export async function makeRoomFor(bytes: number): Promise<void> {
  if (!process.env.RAILWAY_VOLUME_MOUNT_PATH) return;
  const running = globalForSpace.__waSpaceRun;
  if (running) return running;
  const run = runSpaceCleanup(bytes).finally(() => {
    if (globalForSpace.__waSpaceRun === run) globalForSpace.__waSpaceRun = undefined;
  });
  globalForSpace.__waSpaceRun = run;
  return run;
}

const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

async function volumeUsage(): Promise<string> {
  const u = await readUsage();
  if (!u) return "uso do volume indisponível";
  const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(2);
  return `volume com ${gb(u.used)} GB usados de ${gb(u.total)} GB (${pct(u)})`;
}

async function runCleanup(): Promise<void> {
  try {
    const { media, avatars } = await cleanupOldMedia();
    const failed = media.failed + avatars.failed;
    console.log(
      `[limpeza-arquivos] apagados ${media.files} arquivos de conversa (${mb(media.bytes)} MB) e ${avatars.files} fotos de perfil (${mb(avatars.bytes)} MB) com mais de ${MEDIA_RETENTION_DAYS} dias` +
        `${failed ? ` — ${failed} não saíram, tenta de novo amanhã` : ""}; ${await volumeUsage()}`
    );
  } catch (err) {
    console.error("[limpeza-arquivos] falhou:", err);
  }
}

// Só onde existe o volume do Railway (a variável vem dele): rodando o CRM no
// computador, não apaga nada.
const globalForCleanup = globalThis as unknown as { __waMediaCleanup?: boolean };
export function startMediaCleanup(): void {
  if (!process.env.RAILWAY_VOLUME_MOUNT_PATH || globalForCleanup.__waMediaCleanup) return;
  globalForCleanup.__waMediaCleanup = true;
  setTimeout(() => void runCleanup(), FIRST_RUN_DELAY_MS).unref();
  setInterval(() => void runCleanup(), INTERVAL_MS).unref();
  // Pelo espaço: logo depois do boot e de hora em hora.
  setTimeout(() => void makeRoomFor(0), FIRST_SPACE_CHECK_MS).unref();
  setInterval(() => void makeRoomFor(0), SPACE_CHECK_MS).unref();
}
