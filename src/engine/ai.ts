import type {
  AiLevel,
  BoardState,
  Piece,
  PieceColor,
  PieceType,
  Position
} from '../types/chess';
import {
  cloneBoard,
  getAllLegalMovesMutable,
  isInCheck
} from './rules';
import { findOpeningMove } from './openings';
import {
  computeZobristHash,
  pieceZobristKey,
  SIDE_TO_MOVE_KEY
} from './zobrist';

const PIECE_VALUES: Record<PieceType, number> = {
  general: 100000,
  chariot: 1100,
  cannon: 520,
  horse: 470,
  advisor: 240,
  elephant: 240,
  soldier: 120
};

const MATE_SCORE = 900000;
const MATE_THRESHOLD = 800000;
const MAX_TT_ENTRIES = 80_000;

const POSITION_TABLES: Partial<Record<PieceType, number[][]>> = {
  soldier: [
    [0, 4, 8, 12, 18, 12, 8, 4, 0],
    [18, 30, 48, 66, 88, 66, 48, 30, 18],
    [16, 26, 42, 58, 72, 58, 42, 26, 16],
    [10, 20, 30, 44, 56, 44, 30, 20, 10],
    [6, 12, 18, 28, 36, 28, 18, 12, 6],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0]
  ],
  horse: [
    [0, -4, 2, 4, 2, 4, 2, -4, 0],
    [2, 4, 8, 12, 10, 12, 8, 4, 2],
    [4, 8, 14, 18, 16, 18, 14, 8, 4],
    [6, 10, 18, 24, 22, 24, 18, 10, 6],
    [6, 12, 20, 28, 26, 28, 20, 12, 6],
    [4, 10, 18, 24, 22, 24, 18, 10, 4],
    [2, 8, 14, 18, 16, 18, 14, 8, 2],
    [0, 4, 8, 10, 8, 10, 8, 4, 0],
    [-2, 2, 4, 4, 2, 4, 4, 2, -2],
    [0, -4, 0, 2, 0, 2, 0, -4, 0]
  ],
  chariot: [
    [12, 14, 12, 18, 16, 18, 12, 14, 12],
    [14, 20, 18, 24, 26, 24, 18, 20, 14],
    [12, 16, 14, 20, 22, 20, 14, 16, 12],
    [12, 16, 14, 20, 22, 20, 14, 16, 12],
    [10, 14, 12, 18, 20, 18, 12, 14, 10],
    [8, 12, 10, 16, 18, 16, 10, 12, 8],
    [6, 10, 8, 14, 16, 14, 8, 10, 6],
    [4, 8, 6, 12, 14, 12, 6, 8, 4],
    [-2, 6, 2, 10, 12, 10, 2, 6, -2],
    [0, 0, -2, 6, 8, 6, -2, 0, 0]
  ],
  cannon: [
    [0, 0, 2, 4, 4, 4, 2, 0, 0],
    [0, 2, 4, 6, 6, 6, 4, 2, 0],
    [2, 4, 6, 8, 10, 8, 6, 4, 2],
    [2, 4, 6, 10, 12, 10, 6, 4, 2],
    [4, 6, 8, 12, 14, 12, 8, 6, 4],
    [4, 6, 8, 12, 14, 12, 8, 6, 4],
    [2, 4, 6, 8, 8, 8, 6, 4, 2],
    [0, 0, 2, 6, 6, 6, 2, 0, 0],
    [0, 0, 0, 2, 2, 2, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0]
  ]
};

interface SearchMove {
  from: Position;
  to: Position;
  captured: Piece | null;
  order: number;
}

interface PackedMove {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

interface TTEntry {
  depth: number;
  score: number;
  bound: 'exact' | 'lower' | 'upper';
  bestMove?: PackedMove;
}

interface RootCandidate {
  from: Position;
  to: Position;
  score: number;
}

export interface SearchResult {
  from: Position;
  to: Position;
  score: number;
  depth: number;
  nodes: number;
  elapsed: number;
  evaluation: number;
}

interface SearchContext {
  deadline: number;
  nodes: number;
  stopped: boolean;
  table: Map<bigint, TTEntry>;
  killers: Map<number, PackedMove[]>;
}

const LEVEL_CONFIG: Record<AiLevel, { depth: number; time: number; quiescence: number; noise: number; maxCandidates: number }> = {
  easy: { depth: 2, time: 300, quiescence: 2, noise: 90, maxCandidates: 3 },
  medium: { depth: 4, time: 900, quiescence: 3, noise: 24, maxCandidates: 2 },
  hard: { depth: 6, time: 1800, quiescence: 4, noise: 0, maxCandidates: 1 }
};

function sameMove(a: PackedMove | undefined, from: Position, to: Position): boolean {
  return Boolean(a && a.fromX === from[0] && a.fromY === from[1] && a.toX === to[0] && a.toY === to[1]);
}

function toTTScore(score: number, ply: number): number {
  if (score > MATE_THRESHOLD) return score + ply * 100;
  if (score < -MATE_THRESHOLD) return score - ply * 100;
  return score;
}

function fromTTScore(score: number, ply: number): number {
  if (score > MATE_THRESHOLD) return score - ply * 100;
  if (score < -MATE_THRESHOLD) return score + ply * 100;
  return score;
}

function storeTT(table: Map<bigint, TTEntry>, hash: bigint, entry: TTEntry): void {
  if (table.size >= MAX_TT_ENTRIES && !table.has(hash)) {
    // Evict oldest ~25% entries to keep memory bounded without thrashing
    let toRemove = MAX_TT_ENTRIES >> 2;
    for (const key of table.keys()) {
      table.delete(key);
      toRemove -= 1;
      if (toRemove <= 0) break;
    }
  }
  table.set(hash, entry);
}

function evaluate(board: BoardState, perspective: PieceColor): number {
  let score = 0;
  for (let y = 0; y < 10; y += 1) {
    const row = board[y];
    for (let x = 0; x < 9; x += 1) {
      const piece = row[x];
      if (!piece) continue;
      const tableY = piece.color === 'red' ? y : 9 - y;
      const positional = POSITION_TABLES[piece.type]?.[tableY]?.[x] ?? 0;
      const value = PIECE_VALUES[piece.type] + positional;
      score += piece.color === perspective ? value : -value;
    }
  }
  return score;
}

function makeMove(board: BoardState, hash: bigint, from: Position, to: Position): { piece: Piece; captured: Piece | null; nextHash: bigint } {
  const [fx, fy] = from;
  const [tx, ty] = to;
  const piece = board[fy][fx]!;
  const captured = board[ty][tx];
  let nextHash = hash ^ SIDE_TO_MOVE_KEY ^ pieceZobristKey(piece, fx, fy) ^ pieceZobristKey(piece, tx, ty);
  if (captured) nextHash ^= pieceZobristKey(captured, tx, ty);
  board[ty][tx] = piece;
  board[fy][fx] = null;
  return { piece, captured, nextHash };
}

function unmakeMove(board: BoardState, from: Position, to: Position, piece: Piece, captured: Piece | null): void {
  board[from[1]][from[0]] = piece;
  board[to[1]][to[0]] = captured;
}

function orderedMoves(
  board: BoardState,
  turn: PieceColor,
  context: SearchContext,
  ply: number,
  ttBest?: PackedMove,
  capturesOnly = false
): SearchMove[] {
  const legal = getAllLegalMovesMutable(board, turn);
  const killers = context.killers.get(ply);
  const moves: SearchMove[] = [];

  for (const { from, to, captured } of legal) {
    if (capturesOnly && !captured) continue;
    const piece = board[from[1]][from[0]]!;
    let order = 0;
    if (sameMove(ttBest, from, to)) {
      order = 1_000_000;
    } else if (captured) {
      order = 200_000 + PIECE_VALUES[captured.type] * 10 - PIECE_VALUES[piece.type];
    } else if (killers?.some((candidate) => sameMove(candidate, from, to))) {
      order = 120_000;
    } else {
      order = 60 - (Math.abs(4 - to[0]) + Math.abs(4 - to[1])) * 2;
    }
    moves.push({ from, to, captured, order });
  }

  moves.sort((a, b) => b.order - a.order);
  return moves;
}

function quiescence(
  board: BoardState,
  hash: bigint,
  turn: PieceColor,
  alpha: number,
  beta: number,
  depth: number,
  ply: number,
  context: SearchContext
): number {
  if ((context.nodes & 511) === 0 && Date.now() >= context.deadline) {
    context.stopped = true;
    return evaluate(board, turn);
  }
  context.nodes += 1;

  const inCheck = isInCheck(board, turn);
  let best = -Infinity;

  if (!inCheck) {
    best = evaluate(board, turn);
    if (depth <= 0) return best;
    if (best >= beta) return best;
    if (best > alpha) alpha = best;
  } else if (depth <= 0) {
    const evasions = getAllLegalMovesMutable(board, turn);
    return evasions.length === 0 ? -MATE_SCORE + ply * 100 : evaluate(board, turn);
  }

  const opponent: PieceColor = turn === 'red' ? 'black' : 'red';
  const moves = orderedMoves(board, turn, context, ply, undefined, !inCheck);
  if (inCheck && moves.length === 0) {
    return -MATE_SCORE + ply * 100;
  }

  for (const move of moves) {
    const { piece, captured, nextHash } = makeMove(board, hash, move.from, move.to);
    const score = -quiescence(board, nextHash, opponent, -beta, -alpha, depth - 1, ply + 1, context);
    unmakeMove(board, move.from, move.to, piece, captured);
    if (context.stopped) return best === -Infinity ? evaluate(board, turn) : best;
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) break;
  }

  return best === -Infinity ? evaluate(board, turn) : best;
}

function negamax(
  board: BoardState,
  hash: bigint,
  turn: PieceColor,
  depth: number,
  alpha: number,
  beta: number,
  ply: number,
  context: SearchContext,
  quiescenceDepth: number
): number {
  if ((context.nodes & 511) === 0 && Date.now() >= context.deadline) {
    context.stopped = true;
    return evaluate(board, turn);
  }

  const cached = context.table.get(hash);
  if (cached && cached.depth >= depth) {
    const ttScore = fromTTScore(cached.score, ply);
    if (cached.bound === 'exact') return ttScore;
    if (cached.bound === 'lower' && ttScore >= beta) return ttScore;
    if (cached.bound === 'upper' && ttScore <= alpha) return ttScore;
    if (cached.bound === 'lower') alpha = Math.max(alpha, ttScore);
    if (cached.bound === 'upper') beta = Math.min(beta, ttScore);
    if (alpha >= beta) return ttScore;
  }

  if (depth <= 0) {
    return quiescence(board, hash, turn, alpha, beta, quiescenceDepth, ply, context);
  }

  const moves = orderedMoves(board, turn, context, ply, cached?.bestMove);
  if (moves.length === 0) {
    return -MATE_SCORE + ply * 100;
  }

  context.nodes += 1;
  const initialAlpha = alpha;
  const opponent: PieceColor = turn === 'red' ? 'black' : 'red';
  let best = -Infinity;
  let bestMove: PackedMove | undefined;

  for (const move of moves) {
    const { piece, captured, nextHash } = makeMove(board, hash, move.from, move.to);
    const score = -negamax(board, nextHash, opponent, depth - 1, -beta, -alpha, ply + 1, context, quiescenceDepth);
    unmakeMove(board, move.from, move.to, piece, captured);

    if (context.stopped) return best === -Infinity ? evaluate(board, turn) : best;
    if (score > best) {
      best = score;
      bestMove = { fromX: move.from[0], fromY: move.from[1], toX: move.to[0], toY: move.to[1] };
    }
    if (score > alpha) alpha = score;
    if (alpha >= beta) {
      if (!captured) {
        const killers = context.killers.get(ply) ?? [];
        if (!killers.some((candidate) => sameMove(candidate, move.from, move.to))) {
          const packed: PackedMove = { fromX: move.from[0], fromY: move.from[1], toX: move.to[0], toY: move.to[1] };
          context.killers.set(ply, [packed, ...killers].slice(0, 2));
        }
      }
      break;
    }
  }

  const bound = best <= initialAlpha ? 'upper' : best >= beta ? 'lower' : 'exact';
  storeTT(context.table, hash, { depth, score: toTTScore(best, ply), bound, bestMove });
  return best;
}

function searchAtDepth(
  board: BoardState,
  hash: bigint,
  turn: PieceColor,
  depth: number,
  context: SearchContext,
  quiescenceDepth: number,
  prevBest?: PackedMove,
  collectMargin = 0
): { best: SearchResult; candidates: RootCandidate[] } | null {
  const opponent: PieceColor = turn === 'red' ? 'black' : 'red';
  const moves = orderedMoves(board, turn, context, 0, prevBest);
  if (moves.length === 0) return null;

  let alpha = -Infinity;
  let best: SearchResult | null = null;
  const candidates: RootCandidate[] = [];

  for (const move of moves) {
    const { piece, captured, nextHash } = makeMove(board, hash, move.from, move.to);
    // Keep window slightly wider when collecting near-best alternatives for easy/medium noise
    const searchAlpha = collectMargin > 0 && alpha > -MATE_THRESHOLD ? alpha - collectMargin - 1 : alpha;
    const score = -negamax(board, nextHash, opponent, depth - 1, -Infinity, -searchAlpha, 1, context, quiescenceDepth);
    unmakeMove(board, move.from, move.to, piece, captured);

    if (context.stopped) break;

    candidates.push({ from: move.from, to: move.to, score });

    if (!best || score > best.score) {
      best = {
        from: move.from,
        to: move.to,
        score,
        depth,
        nodes: context.nodes,
        elapsed: 0,
        evaluation: score
      };
    }
    if (score > alpha) alpha = score;
  }

  if (!best) return null;
  return { best, candidates };
}

export function searchBestMove(
  board: BoardState,
  turn: PieceColor,
  level: AiLevel,
  overrideTime?: number
): SearchResult | null {
  const config = LEVEL_CONFIG[level];
  const began = Date.now();
  const workingBoard = cloneBoard(board);
  const rootHash = computeZobristHash(workingBoard, turn);

  const context: SearchContext = {
    deadline: began + (overrideTime ?? config.time),
    nodes: 0,
    stopped: false,
    table: new Map(),
    killers: new Map()
  };

  const legal = orderedMoves(workingBoard, turn, context, 0);
  if (legal.length === 0) return null;

  const bookChance = level === 'easy' ? 0.2 : level === 'medium' ? 0.38 : 0.55;
  const bookMove = findOpeningMove(workingBoard, turn);
  if (bookMove && Math.random() < bookChance) {
    const score = evaluate(workingBoard, turn);
    return {
      ...bookMove,
      score,
      depth: 0,
      nodes: 0,
      elapsed: Date.now() - began,
      evaluation: score
    };
  }

  const depth1 = searchAtDepth(workingBoard, rootHash, turn, 1, context, config.quiescence, undefined, config.noise);
  let completed: SearchResult = depth1?.best ?? {
    from: legal[0].from,
    to: legal[0].to,
    score: evaluate(workingBoard, turn),
    depth: 1,
    nodes: context.nodes,
    elapsed: 0,
    evaluation: evaluate(workingBoard, turn)
  };
  let bestCandidates: RootCandidate[] = depth1?.candidates ?? [{ from: completed.from, to: completed.to, score: completed.score }];

  for (let depth = 2; depth <= config.depth; depth += 1) {
    const prevBest: PackedMove = {
      fromX: completed.from[0],
      fromY: completed.from[1],
      toX: completed.to[0],
      toY: completed.to[1]
    };
    const outcome = searchAtDepth(workingBoard, rootHash, turn, depth, context, config.quiescence, prevBest, config.noise);
    if (!outcome || context.stopped) break;
    completed = outcome.best;
    bestCandidates = outcome.candidates;
    if (completed.score > MATE_THRESHOLD) break;
  }

  // Apply controlled variety ONLY among moves whose deep Negamax search score
  // is within `config.noise` of the best move—never discarding search results or hanging pieces.
  if (config.noise > 0 && completed.score < MATE_THRESHOLD && bestCandidates.length > 1) {
    const threshold = completed.score - config.noise;
    const safePool = bestCandidates
      .filter((candidate) => candidate.score >= threshold && candidate.score > -MATE_THRESHOLD)
      .sort((a, b) => (b.score + (Math.random() * 2 - 1) * config.noise * 0.5) - (a.score + (Math.random() * 2 - 1) * config.noise * 0.5))
      .slice(0, config.maxCandidates);

    const chosen = safePool[0];
    if (chosen) {
      completed = {
        ...completed,
        from: chosen.from,
        to: chosen.to,
        score: chosen.score,
        evaluation: chosen.score
      };
    }
  }

  return {
    ...completed,
    nodes: context.nodes,
    elapsed: Date.now() - began,
    evaluation: completed.score
  };
}

export function getAiMove(
  board: BoardState,
  turn: PieceColor,
  level: AiLevel,
  maxTime?: number
): { from: Position; to: Position } | null {
  const result = searchBestMove(board, turn, level, maxTime);
  return result ? { from: result.from, to: result.to } : null;
}
