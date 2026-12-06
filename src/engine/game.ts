import type {
  BoardState,
  GameResult,
  GameSnapshot,
  Move,
  Piece,
  PieceColor,
  PieceType,
  Position
} from '../types/chess';
import {
  applyBoardMove,
  cloneBoard,
  createInitialBoard,
  getLegalMoves,
  hasAnyLegalMove,
  isInCheck,
  isLegalMove,
  isSquareAttackedBy,
  positionKey,
  toChineseNotation
} from './rules';

const CHASE_RANK: Record<PieceType, number> = {
  general: 100,
  chariot: 5,
  cannon: 3,
  horse: 3,
  advisor: 2,
  elephant: 2,
  soldier: 1
};

export function createGameSnapshot(board: BoardState = createInitialBoard()): GameSnapshot {
  return {
    board,
    turn: 'red',
    history: [],
    positionCounts: { [positionKey(board, 'red')]: 1 },
    status: 'playing'
  };
}

interface CycleStep {
  move: Move;
  before: BoardState;
  after: BoardState;
}

function unapplyMoveMutable(board: BoardState, move: Move): void {
  board[move.from[1]][move.from[0]] = move.piece;
  board[move.to[1]][move.to[0]] = move.captured ?? null;
}

function extractRepetitionCycle(
  history: Move[],
  latestBoard: BoardState,
  repeatedKey: string
): CycleStep[] {
  const cursor = cloneBoard(latestBoard);
  const steps: CycleStep[] = [];

  for (let i = history.length - 1; i >= 0; i -= 1) {
    const move = history[i];
    const after = cloneBoard(cursor);
    unapplyMoveMutable(cursor, move);
    const before = cloneBoard(cursor);
    steps.push({ move, before, after });
    if (positionKey(before, move.piece.color) === repeatedKey) {
      steps.reverse();
      return steps;
    }
  }

  steps.reverse();
  return steps;
}

function isValuableChaseTarget(piece: Piece, y: number): boolean {
  if (piece.type === 'general') return false;
  if (piece.type === 'soldier') {
    return piece.color === 'red' ? y <= 4 : y >= 5;
  }
  return true;
}

function chasedTargetIds(board: BoardState, attacker: PieceColor): Set<string> {
  const enemy: PieceColor = attacker === 'red' ? 'black' : 'red';
  const chased = new Set<string>();

  for (let y = 0; y < 10; y += 1) {
    for (let x = 0; x < 9; x += 1) {
      const target = board[y][x];
      if (!target || target.color !== enemy || !isValuableChaseTarget(target, y)) continue;
      if (!isSquareAttackedBy(board, [x, y], attacker)) continue;

      const defended = isSquareAttackedBy(board, [x, y], enemy);
      let canProfitablyCapture = false;

      for (let ay = 0; ay < 10 && !canProfitablyCapture; ay += 1) {
        for (let ax = 0; ax < 9; ax += 1) {
          const piece = board[ay][ax];
          if (!piece || piece.color !== attacker || piece.type === 'general') continue;
          if (!isLegalMove(board, [ax, ay], [x, y], attacker)) continue;
          if (!defended || CHASE_RANK[piece.type] < CHASE_RANK[target.type]) {
            canProfitablyCapture = true;
            break;
          }
        }
      }

      if (canProfitablyCapture) chased.add(target.id);
    }
  }

  return chased;
}

function moveCreatesChase(step: CycleStep): boolean {
  if (step.move.givesCheck) return false;
  const attacker = step.move.piece.color;
  const afterChased = chasedTargetIds(step.after, attacker);
  if (afterChased.size === 0) return false;
  const beforeChased = chasedTargetIds(step.before, attacker);
  for (const id of afterChased) {
    if (!beforeChased.has(id)) return true;
  }
  return false;
}

function repetitionResult(
  history: Move[],
  latestBoard: BoardState,
  repeatedKey: string
): GameResult {
  const cycle = extractRepetitionCycle(history, latestBoard, repeatedKey);
  const redSteps = cycle.filter((step) => step.move.piece.color === 'red');
  const blackSteps = cycle.filter((step) => step.move.piece.color === 'black');

  const redPerpetualCheck = redSteps.length >= 1 && redSteps.every((step) => step.move.givesCheck);
  const blackPerpetualCheck = blackSteps.length >= 1 && blackSteps.every((step) => step.move.givesCheck);

  if (redPerpetualCheck && !blackPerpetualCheck) {
    return { winner: 'black', winnerColor: 'black', reason: 'perpetual-check' };
  }
  if (blackPerpetualCheck && !redPerpetualCheck) {
    return { winner: 'red', winnerColor: 'red', reason: 'perpetual-check' };
  }

  const redPerpetualChase =
    redSteps.length >= 1 && redSteps.every((step) => step.move.givesCheck || moveCreatesChase(step));
  const blackPerpetualChase =
    blackSteps.length >= 1 && blackSteps.every((step) => step.move.givesCheck || moveCreatesChase(step));

  if (redPerpetualChase && !blackPerpetualChase) {
    return { winner: 'black', winnerColor: 'black', reason: 'perpetual-chase' };
  }
  if (blackPerpetualChase && !redPerpetualChase) {
    return { winner: 'red', winnerColor: 'red', reason: 'perpetual-chase' };
  }

  return { winner: 'draw', reason: 'repetition-draw' };
}

export function applyMoveToSnapshot(
  snapshot: GameSnapshot,
  from: Position,
  to: Position
): { snapshot: GameSnapshot; move: Move } {
  if (snapshot.status !== 'playing') throw new Error('GAME_ENDED');
  if (!isLegalMove(snapshot.board, from, to, snapshot.turn)) throw new Error('ILLEGAL_MOVE');

  const piece = snapshot.board[from[1]][from[0]];
  if (!piece) throw new Error('NO_PIECE');
  const captured = snapshot.board[to[1]][to[0]] ?? undefined;
  const nextBoard = applyBoardMove(snapshot.board, from, to);
  const opponent: PieceColor = snapshot.turn === 'red' ? 'black' : 'red';
  const givesCheck = isInCheck(nextBoard, opponent);
  const opponentCanMove = hasAnyLegalMove(nextBoard, opponent);
  const checkmate = givesCheck && !opponentCanMove;
  const stalemate = !givesCheck && !opponentCanMove;

  const move: Move = {
    from,
    to,
    piece,
    captured,
    notation: toChineseNotation(snapshot.board, from, to),
    kind: checkmate ? 'checkmate' : givesCheck ? 'check' : captured ? 'capture' : 'quiet',
    givesCheck,
    checkmate,
    createdAt: Date.now()
  };

  const key = positionKey(nextBoard, opponent);
  const positionCounts = {
    ...snapshot.positionCounts,
    [key]: (snapshot.positionCounts[key] ?? 0) + 1
  };
  const history = [...snapshot.history, move];
  let result: GameResult | undefined;

  if (checkmate) {
    result = { winner: snapshot.turn, winnerColor: snapshot.turn, reason: 'checkmate' };
  } else if (stalemate) {
    result = { winner: snapshot.turn, winnerColor: snapshot.turn, reason: 'stalemate' };
  } else if (positionCounts[key] >= 3) {
    result = repetitionResult(history, nextBoard, key);
  }

  return {
    snapshot: {
      board: nextBoard,
      turn: opponent,
      history,
      positionCounts,
      status: result ? 'ended' : 'playing',
      result,
      lastMove: move
    },
    move
  };
}

export function legalDestinations(snapshot: GameSnapshot, from: Position): Position[] {
  if (snapshot.status !== 'playing') return [];
  return getLegalMoves(snapshot.board, from, snapshot.turn);
}

export function replayMoves(
  initialBoard: BoardState,
  history: Move[],
  startingTurn: PieceColor = 'red'
): GameSnapshot {
  let snapshot: GameSnapshot = {
    ...createGameSnapshot(initialBoard),
    turn: startingTurn,
    positionCounts: { [positionKey(initialBoard, startingTurn)]: 1 }
  };
  for (const move of history) {
    snapshot = applyMoveToSnapshot(snapshot, move.from, move.to).snapshot;
  }
  return snapshot;
}

export function endByResignation(snapshot: GameSnapshot, loser: PieceColor): GameSnapshot {
  if (snapshot.status === 'ended') return snapshot;
  return {
    ...snapshot,
    status: 'ended',
    result: { winner: loser === 'red' ? 'black' : 'red', winnerColor: loser === 'red' ? 'black' : 'red', reason: 'resignation' }
  };
}

export function endByTimeout(snapshot: GameSnapshot, loser: PieceColor): GameSnapshot {
  if (snapshot.status === 'ended') return snapshot;
  return {
    ...snapshot,
    status: 'ended',
    result: { winner: loser === 'red' ? 'black' : 'red', winnerColor: loser === 'red' ? 'black' : 'red', reason: 'timeout' }
  };
}

export function endByAgreement(snapshot: GameSnapshot): GameSnapshot {
  if (snapshot.status === 'ended') return snapshot;
  return {
    ...snapshot,
    status: 'ended',
    result: { winner: 'draw', reason: 'agreement' }
  };
}
