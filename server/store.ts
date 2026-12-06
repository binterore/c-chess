import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type {
  BoardState,
  GameMode,
  GameRecord,
  GameResult,
  Move,
  OnlineRoom,
  Piece,
  PieceColor,
  PieceType,
  PlayerProfile
} from '../src/types/chess';
import type { ChatReport, PersistedData } from './types';

const FRIEND_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_RECORDS_PER_USER = 100;
const MAX_HISTORY_MOVES = 400;
const MAX_REPORTS = 500;
const SAVE_DEBOUNCE_MS = 300;

const VALID_PIECE_TYPES = new Set<PieceType>([
  'general',
  'advisor',
  'elephant',
  'horse',
  'chariot',
  'cannon',
  'soldier'
]);

const VALID_CLIENT_MODES = new Set<GameMode>(['ai', 'local', 'puzzle', 'replay', 'analysis']);

const VALID_REASONS = new Set<GameResult['reason']>([
  'checkmate',
  'stalemate',
  'resignation',
  'timeout',
  'agreement',
  'repetition-draw',
  'perpetual-check',
  'perpetual-chase',
  'disconnect'
]);

function isValidColor(value: unknown): value is PieceColor {
  return value === 'red' || value === 'black';
}

function isValidPosition(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    Number.isInteger(value[0]) &&
    Number.isInteger(value[1]) &&
    value[0] >= 0 &&
    value[0] < 9 &&
    value[1] >= 0 &&
    value[1] < 10
  );
}

function sanitizePiece(raw: unknown): Piece | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.id !== 'string' ||
    candidate.id.length === 0 ||
    candidate.id.length > 40 ||
    !isValidColor(candidate.color) ||
    typeof candidate.type !== 'string' ||
    !VALID_PIECE_TYPES.has(candidate.type as PieceType)
  ) {
    return null;
  }
  return {
    id: candidate.id,
    type: candidate.type as PieceType,
    color: candidate.color
  };
}

function sanitizeBoard(raw: unknown): BoardState | null {
  if (!Array.isArray(raw) || raw.length !== 10) return null;
  const board: BoardState = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length !== 9) return null;
    const sanitizedRow: Array<Piece | null> = [];
    for (const cell of row) {
      if (cell === null) {
        sanitizedRow.push(null);
      } else {
        const piece = sanitizePiece(cell);
        if (!piece) return null;
        sanitizedRow.push(piece);
      }
    }
    board.push(sanitizedRow);
  }
  return board;
}

function sanitizeMove(raw: unknown): Move | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  if (!isValidPosition(candidate.from) || !isValidPosition(candidate.to)) return null;
  const piece = sanitizePiece(candidate.piece);
  if (!piece) return null;
  const captured = candidate.captured === undefined ? undefined : (sanitizePiece(candidate.captured) ?? undefined);
  const kind = candidate.kind;
  if (kind !== 'quiet' && kind !== 'capture' && kind !== 'check' && kind !== 'checkmate') return null;
  return {
    from: candidate.from,
    to: candidate.to,
    piece,
    captured,
    notation: typeof candidate.notation === 'string' ? candidate.notation.slice(0, 16) : '',
    kind,
    givesCheck: Boolean(candidate.givesCheck),
    checkmate: Boolean(candidate.checkmate),
    createdAt: typeof candidate.createdAt === 'number' && Number.isFinite(candidate.createdAt) ? candidate.createdAt : undefined
  };
}

export function validateIncomingRecord(raw: unknown): GameRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.id !== 'string' || candidate.id.length === 0 || candidate.id.length > 80) return null;
  // Online records are strictly server-authoritative and cannot be spoofed by clients.
  if (typeof candidate.mode !== 'string' || !VALID_CLIENT_MODES.has(candidate.mode as GameMode)) return null;
  if (!isValidColor(candidate.initialTurn)) return null;

  const initialBoard = sanitizeBoard(candidate.initialBoard);
  if (!initialBoard) return null;

  if (!Array.isArray(candidate.history) || candidate.history.length > MAX_HISTORY_MOVES) return null;
  const history: Move[] = [];
  for (const item of candidate.history) {
    const move = sanitizeMove(item);
    if (!move) return null;
    history.push(move);
  }

  let result: GameResult | undefined;
  if (candidate.result !== undefined) {
    if (!candidate.result || typeof candidate.result !== 'object') return null;
    const rawResult = candidate.result as Record<string, unknown>;
    const winner = rawResult.winner;
    const reason = rawResult.reason;
    if ((winner !== 'red' && winner !== 'black' && winner !== 'draw') || typeof reason !== 'string' || !VALID_REASONS.has(reason as GameResult['reason'])) {
      return null;
    }
    result = {
      winner,
      reason: reason as GameResult['reason'],
      winnerColor: isValidColor(rawResult.winnerColor) ? rawResult.winnerColor : undefined
    };
  }

  const now = Date.now();
  const createdAt = typeof candidate.createdAt === 'number' && Number.isFinite(candidate.createdAt) ? candidate.createdAt : now;
  const updatedAt = typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt) ? candidate.updatedAt : now;

  return {
    id: candidate.id,
    mode: candidate.mode as GameMode,
    createdAt,
    updatedAt,
    redName: typeof candidate.redName === 'string' && candidate.redName.trim() ? candidate.redName.trim().slice(0, 24) : '红方',
    blackName: typeof candidate.blackName === 'string' && candidate.blackName.trim() ? candidate.blackName.trim().slice(0, 24) : '黑方',
    playerColor: isValidColor(candidate.playerColor) ? candidate.playerColor : undefined,
    initialBoard,
    initialTurn: candidate.initialTurn,
    history,
    result,
    timeControl:
      candidate.timeControl && typeof candidate.timeControl === 'object'
        ? {
            initial: Math.max(0, Math.min(3600, Number((candidate.timeControl as Record<string, unknown>).initial) || 0)),
            increment: Math.max(0, Math.min(60, Number((candidate.timeControl as Record<string, unknown>).increment) || 0))
          }
        : undefined,
    puzzleId: typeof candidate.puzzleId === 'string' ? candidate.puzzleId.slice(0, 48) : undefined,
    dailyDate: typeof candidate.dailyDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(candidate.dailyDate) ? candidate.dailyDate : undefined,
    analysisSummary: typeof candidate.analysisSummary === 'string' ? candidate.analysisSummary.slice(0, 160) : undefined
  };
}

export class ServerStore {
  readonly dataDir: string;
  readonly dataFile: string;
  readonly data: PersistedData;
  private friendCodeToToken = new Map<string, string>();
  private roomsProvider: () => Iterable<OnlineRoom> = () => [];
  private debounceTimer: NodeJS.Timeout | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.dataFile = path.join(this.dataDir, 'store.json');
    this.data = this.load();
    this.rebuildFriendCodeIndex();
  }

  bindRoomsProvider(provider: () => Iterable<OnlineRoom>): void {
    this.roomsProvider = provider;
  }

  private load(): PersistedData {
    try {
      if (!existsSync(this.dataFile)) {
        return { profiles: {}, records: {}, friends: {}, reports: [] };
      }
      const parsed = JSON.parse(readFileSync(this.dataFile, 'utf8')) as Partial<PersistedData>;
      return {
        profiles: parsed.profiles ?? {},
        records: parsed.records ?? {},
        friends: parsed.friends ?? {},
        reports: parsed.reports ?? [],
        rooms: parsed.rooms ?? []
      };
    } catch (error) {
      console.error('Unable to read persisted data:', error);
      return { profiles: {}, records: {}, friends: {}, reports: [] };
    }
  }

  private generateFriendCode(): string {
    let code = '';
    do {
      const bytes = randomBytes(8);
      code = Array.from(bytes, (byte) => FRIEND_CODE_ALPHABET[byte % FRIEND_CODE_ALPHABET.length]).join('');
    } while (this.friendCodeToToken.has(code));
    return code;
  }

  private rebuildFriendCodeIndex(): void {
    let migrated = false;
    for (const [token, profile] of Object.entries(this.data.profiles)) {
      if (!profile.friendCode) {
        profile.friendCode = this.generateFriendCode();
        migrated = true;
      }
      this.friendCodeToToken.set(profile.friendCode.toUpperCase(), token);
    }
    if (migrated) this.scheduleSave();
  }

  private buildSnapshot(): PersistedData {
    const rooms = [...this.roomsProvider()].map((room) => ({
      ...room,
      players: room.players.map((player) => ({ ...player, socketId: '', connected: false }))
    }));
    return {
      ...this.data,
      rooms
    };
  }

  scheduleSave(): void {
    if (this.debounceTimer) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flushAsync();
    }, SAVE_DEBOUNCE_MS);
    this.debounceTimer.unref();
  }

  flushAsync(): Promise<void> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    const payload = JSON.stringify(this.buildSnapshot());
    const tempFile = `${this.dataFile}.${process.pid}.tmp`;
    this.writeQueue = this.writeQueue
      .then(async () => {
        await mkdir(this.dataDir, { recursive: true });
        await writeFile(tempFile, payload, 'utf8');
        await rename(tempFile, this.dataFile);
      })
      .catch((error) => {
        console.error('Unable to persist data asynchronously:', error);
      });
    return this.writeQueue;
  }

  flushSync(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    mkdirSync(this.dataDir, { recursive: true });
    const tempFile = `${this.dataFile}.${process.pid}.sync.tmp`;
    writeFileSync(tempFile, JSON.stringify(this.buildSnapshot()), 'utf8');
    renameSync(tempFile, this.dataFile);
  }

  ensureProfile(token: string, name: string): PlayerProfile {
    const existing = this.data.profiles[token];
    if (existing) {
      let changed = false;
      if (!existing.friendCode) {
        existing.friendCode = this.generateFriendCode();
        this.friendCodeToToken.set(existing.friendCode.toUpperCase(), token);
        changed = true;
      }
      if (name && existing.name !== name) {
        existing.name = name;
        changed = true;
      }
      if (changed) this.scheduleSave();
      return existing;
    }

    const friendCode = this.generateFriendCode();
    const profile: PlayerProfile = {
      id: token,
      friendCode,
      name,
      createdAt: Date.now(),
      gamesPlayed: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      puzzlesSolved: 0,
      totalMoves: 0,
      dailyDates: []
    };
    this.data.profiles[token] = profile;
    this.friendCodeToToken.set(friendCode.toUpperCase(), token);
    this.scheduleSave();
    return profile;
  }

  resolveFriendToken(friendCode: string): string | undefined {
    const normalized = friendCode.trim().toUpperCase();
    if (!normalized) return undefined;
    return this.friendCodeToToken.get(normalized);
  }

  toPublicFriend(profile: PlayerProfile): PlayerProfile {
    const code = profile.friendCode ?? this.generateFriendCode();
    return {
      ...profile,
      // Never leak another player's private auth token in friend lists
      id: code,
      friendCode: code
    };
  }

  getPublicFriends(token: string): PlayerProfile[] {
    return (this.data.friends[token] ?? [])
      .map((friendToken) => this.data.profiles[friendToken])
      .filter((profile): profile is PlayerProfile => Boolean(profile))
      .map((profile) => this.toPublicFriend(profile));
  }

  addFriend(token: string, friendCode: string): PlayerProfile[] | null {
    const friendToken = this.resolveFriendToken(friendCode);
    if (!friendToken || friendToken === token || !this.data.profiles[friendToken]) return null;
    this.data.friends[token] = [...new Set([...(this.data.friends[token] ?? []), friendToken])];
    this.data.friends[friendToken] = [...new Set([...(this.data.friends[friendToken] ?? []), token])];
    this.scheduleSave();
    return this.getPublicFriends(token);
  }

  removeFriend(token: string, friendCode: string): PlayerProfile[] {
    const friendToken = this.resolveFriendToken(friendCode);
    if (friendToken) {
      this.data.friends[token] = (this.data.friends[token] ?? []).filter((id) => id !== friendToken);
      this.data.friends[friendToken] = (this.data.friends[friendToken] ?? []).filter((id) => id !== token);
      this.scheduleSave();
    }
    return this.getPublicFriends(token);
  }

  storeRecord(token: string, record: GameRecord): void {
    const records = this.data.records[token] ?? [];
    const previous = records.find((item) => item.id === record.id);
    const next = [record, ...records.filter((item) => item.id !== record.id)].slice(0, MAX_RECORDS_PER_USER);
    this.data.records[token] = next;
    const profile = this.ensureProfile(token, record.playerColor === 'black' ? record.blackName : record.redName);
    const becameFinished = !previous?.result && Boolean(record.result && record.playerColor);
    if (becameFinished && record.result && record.playerColor) {
      const draw = record.result.winner === 'draw';
      const won = !draw && record.result.winner === record.playerColor;
      profile.gamesPlayed += 1;
      profile.wins += won ? 1 : 0;
      profile.losses += !draw && !won ? 1 : 0;
      profile.draws += draw ? 1 : 0;
      if (record.mode === 'puzzle' && won) profile.puzzlesSolved += 1;
    }
    profile.totalMoves += record.history.length - (previous?.history.length ?? 0);
    profile.totalMoves = Math.max(0, profile.totalMoves);
    if (record.dailyDate && !profile.dailyDates.includes(record.dailyDate)) {
      profile.dailyDates.push(record.dailyDate);
    }
    this.scheduleSave();
  }

  deleteRecord(token: string, recordId: string): { records: GameRecord[]; profile: PlayerProfile | undefined } {
    this.data.records[token] = (this.data.records[token] ?? []).filter((record) => record.id !== recordId);
    const profile = this.recalculateProfileFromRecords(token);
    return { records: this.data.records[token], profile };
  }

  clearRecords(token: string): { records: GameRecord[]; profile: PlayerProfile | undefined } {
    this.data.records[token] = [];
    const profile = this.recalculateProfileFromRecords(token);
    return { records: [], profile };
  }

  recalculateProfileFromRecords(token: string): PlayerProfile | undefined {
    const profile = this.data.profiles[token];
    if (!profile) return undefined;
    const records = this.data.records[token] ?? [];
    profile.gamesPlayed = 0;
    profile.wins = 0;
    profile.losses = 0;
    profile.draws = 0;
    profile.totalMoves = records.reduce((sum, record) => sum + record.history.length, 0);
    profile.puzzlesSolved = 0;
    for (const record of records) {
      if (!record.result || !record.playerColor) continue;
      const draw = record.result.winner === 'draw';
      const won = !draw && record.result.winner === record.playerColor;
      profile.gamesPlayed += 1;
      profile.wins += won ? 1 : 0;
      profile.losses += !draw && !won ? 1 : 0;
      profile.draws += draw ? 1 : 0;
      if (record.mode === 'puzzle' && won) profile.puzzlesSolved += 1;
    }
    this.scheduleSave();
    return profile;
  }

  addReport(report: ChatReport): void {
    this.data.reports.unshift(report);
    this.data.reports = this.data.reports.slice(0, MAX_REPORTS);
    this.scheduleSave();
  }
}
