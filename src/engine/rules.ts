import type { BoardState, Piece, PieceColor, Position } from '../types/chess';
import {
  ARABIC_NUMERALS,
  CHINESE_NUMERALS,
  FILE_MARKERS,
  MOVE_PREFIX,
  PIECE_NAMES
} from '../i18n/chess';

const BOARD_WIDTH = 9;
const BOARD_HEIGHT = 10;

const ORTHOGONAL_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1]
];

const DIAGONAL_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1]
];

const HORSE_STEPS: ReadonlyArray<readonly [number, number, number, number]> = [
  [2, 1, 1, 0],
  [2, -1, 1, 0],
  [-2, 1, -1, 0],
  [-2, -1, -1, 0],
  [1, 2, 0, 1],
  [-1, 2, 0, 1],
  [1, -2, 0, -1],
  [-1, -2, 0, -1]
];

const REVERSE_HORSE_ATTACKS: ReadonlyArray<readonly [number, number, number, number]> = [
  [-2, -1, -1, -1],
  [-2, 1, -1, 1],
  [2, -1, 1, -1],
  [2, 1, 1, 1],
  [-1, -2, -1, -1],
  [1, -2, 1, -1],
  [-1, 2, -1, 1],
  [1, 2, 1, 1]
];

const RED_BACK_RANK: Array<'chariot' | 'horse' | 'elephant' | 'advisor' | 'general' | 'advisor' | 'elephant' | 'horse' | 'chariot'> = [
  'chariot',
  'horse',
  'elephant',
  'advisor',
  'general',
  'advisor',
  'elephant',
  'horse',
  'chariot'
];

const BLACK_BACK_RANK = RED_BACK_RANK;

export function createEmptyBoard(): BoardState {
  return Array.from({ length: BOARD_HEIGHT }, () => Array<null>(BOARD_WIDTH).fill(null));
}

export function createInitialBoard(): BoardState {
  const board = createEmptyBoard();
  const put = (x: number, y: number, type: Piece['type'], color: PieceColor, suffix: string) => {
    board[y][x] = { id: `${color[0]}_${type}_${suffix}`, type, color };
  };

  RED_BACK_RANK.forEach((type, x) => put(x, 9, type, 'red', `back_${x}`));
  BLACK_BACK_RANK.forEach((type, x) => put(x, 0, type, 'black', `back_${x}`));
  put(1, 7, 'cannon', 'red', 'cannon_1');
  put(7, 7, 'cannon', 'red', 'cannon_2');
  put(1, 2, 'cannon', 'black', 'cannon_1');
  put(7, 2, 'cannon', 'black', 'cannon_2');

  for (let index = 0; index < 5; index += 1) {
    put(index * 2, 6, 'soldier', 'red', `soldier_${index}`);
    put(index * 2, 3, 'soldier', 'black', `soldier_${index}`);
  }

  return board;
}

export function cloneBoard(board: BoardState): BoardState {
  return board.map((row) => row.map((piece) => (piece ? { ...piece } : null)));
}

export function isInside(position: Position): boolean {
  return position[0] >= 0 && position[0] < BOARD_WIDTH && position[1] >= 0 && position[1] < BOARD_HEIGHT;
}

export function isInPalace(color: PieceColor, position: Position): boolean {
  const [x, y] = position;
  if (x < 3 || x > 5) return false;
  return color === 'red' ? y >= 7 && y <= 9 : y >= 0 && y <= 2;
}

export function findGeneral(board: BoardState, color: PieceColor): Position | null {
  const minY = color === 'red' ? 7 : 0;
  const maxY = color === 'red' ? 9 : 2;
  for (let y = minY; y <= maxY; y += 1) {
    const row = board[y];
    for (let x = 3; x <= 5; x += 1) {
      const piece = row[x];
      if (piece?.type === 'general' && piece.color === color) return [x, y];
    }
  }
  for (let y = 0; y < BOARD_HEIGHT; y += 1) {
    const row = board[y];
    for (let x = 0; x < BOARD_WIDTH; x += 1) {
      const piece = row[x];
      if (piece?.type === 'general' && piece.color === color) return [x, y];
    }
  }
  return null;
}

export function countPiecesBetween(board: BoardState, from: Position, to: Position): number {
  const [fromX, fromY] = from;
  const [toX, toY] = to;
  let count = 0;

  if (fromX === toX) {
    const start = Math.min(fromY, toY) + 1;
    const end = Math.max(fromY, toY);
    for (let y = start; y < end; y += 1) count += board[y][fromX] ? 1 : 0;
  } else if (fromY === toY) {
    const start = Math.min(fromX, toX) + 1;
    const end = Math.max(fromX, toX);
    for (let x = start; x < end; x += 1) count += board[fromY][x] ? 1 : 0;
  } else {
    return Number.POSITIVE_INFINITY;
  }

  return count;
}

export function areGeneralsFacing(board: BoardState): boolean {
  const redGeneral = findGeneral(board, 'red');
  const blackGeneral = findGeneral(board, 'black');
  if (!redGeneral || !blackGeneral || redGeneral[0] !== blackGeneral[0]) return false;
  return countPiecesBetween(board, redGeneral, blackGeneral) === 0;
}

function canSoldierMove(piece: Piece, from: Position, to: Position): boolean {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const forward = piece.color === 'red' ? -1 : 1;
  if (dx === 0 && dy === forward) return true;
  const hasCrossedRiver = piece.color === 'red' ? from[1] <= 4 : from[1] >= 5;
  return hasCrossedRiver && Math.abs(dx) === 1 && dy === 0;
}

export function isPseudoLegalMove(board: BoardState, from: Position, to: Position): boolean {
  if (!isInside(from) || !isInside(to)) return false;
  if (from[0] === to[0] && from[1] === to[1]) return false;

  const piece = board[from[1]][from[0]];
  if (!piece) return false;
  const target = board[to[1]][to[0]];
  if (target?.color === piece.color) return false;

  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  switch (piece.type) {
    case 'general': {
      if (target?.type === 'general' && dx === 0) {
        return countPiecesBetween(board, from, to) === 0;
      }
      return isInPalace(piece.color, to) && absDx + absDy === 1;
    }
    case 'advisor':
      return isInPalace(piece.color, to) && absDx === 1 && absDy === 1;
    case 'elephant': {
      if (absDx !== 2 || absDy !== 2) return false;
      const staysOnOwnSide = piece.color === 'red' ? to[1] >= 5 : to[1] <= 4;
      const eyeX = from[0] + (dx >> 1);
      const eyeY = from[1] + (dy >> 1);
      return staysOnOwnSide && board[eyeY][eyeX] === null;
    }
    case 'horse': {
      if (!((absDx === 1 && absDy === 2) || (absDx === 2 && absDy === 1))) return false;
      const legX = absDx === 2 ? from[0] + (dx >> 1) : from[0];
      const legY = absDx === 2 ? from[1] : from[1] + (dy >> 1);
      return board[legY][legX] === null;
    }
    case 'chariot':
      return (dx === 0 || dy === 0) && countPiecesBetween(board, from, to) === 0;
    case 'cannon': {
      if (dx !== 0 && dy !== 0) return false;
      const screens = countPiecesBetween(board, from, to);
      return target ? screens === 1 : screens === 0;
    }
    case 'soldier':
      return canSoldierMove(piece, from, to);
    default:
      return false;
  }
}

export function getPseudoLegalMoves(board: BoardState, from: Position): Position[] {
  const [fx, fy] = from;
  const piece = board[fy]?.[fx];
  if (!piece) return [];
  const moves: Position[] = [];
  const ownColor = piece.color;

  switch (piece.type) {
    case 'chariot': {
      for (const [dx, dy] of ORTHOGONAL_DIRS) {
        let x = fx + dx;
        let y = fy + dy;
        while (x >= 0 && x < BOARD_WIDTH && y >= 0 && y < BOARD_HEIGHT) {
          const target = board[y][x];
          if (target?.color !== ownColor) moves.push([x, y]);
          if (target) break;
          x += dx;
          y += dy;
        }
      }
      return moves;
    }
    case 'cannon': {
      for (const [dx, dy] of ORTHOGONAL_DIRS) {
        let x = fx + dx;
        let y = fy + dy;
        let screens = 0;
        while (x >= 0 && x < BOARD_WIDTH && y >= 0 && y < BOARD_HEIGHT) {
          const target = board[y][x];
          if (!target) {
            if (screens === 0) moves.push([x, y]);
          } else if (screens === 0) {
            screens = 1;
          } else {
            if (target.color !== ownColor) moves.push([x, y]);
            break;
          }
          x += dx;
          y += dy;
        }
      }
      return moves;
    }
    case 'horse': {
      for (const [dx, dy, legDx, legDy] of HORSE_STEPS) {
        const tx = fx + dx;
        const ty = fy + dy;
        if (tx < 0 || tx >= BOARD_WIDTH || ty < 0 || ty >= BOARD_HEIGHT) continue;
        if (board[fy + legDy][fx + legDx] !== null) continue;
        const target = board[ty][tx];
        if (target?.color !== ownColor) moves.push([tx, ty]);
      }
      return moves;
    }
    case 'elephant': {
      const minY = ownColor === 'red' ? 5 : 0;
      const maxY = ownColor === 'red' ? 9 : 4;
      for (const [dx, dy] of DIAGONAL_DIRS) {
        const tx = fx + dx * 2;
        const ty = fy + dy * 2;
        if (tx < 0 || tx >= BOARD_WIDTH || ty < minY || ty > maxY) continue;
        if (board[fy + dy][fx + dx] !== null) continue;
        const target = board[ty][tx];
        if (target?.color !== ownColor) moves.push([tx, ty]);
      }
      return moves;
    }
    case 'advisor': {
      const minY = ownColor === 'red' ? 7 : 0;
      const maxY = ownColor === 'red' ? 9 : 2;
      for (const [dx, dy] of DIAGONAL_DIRS) {
        const tx = fx + dx;
        const ty = fy + dy;
        if (tx < 3 || tx > 5 || ty < minY || ty > maxY) continue;
        const target = board[ty][tx];
        if (target?.color !== ownColor) moves.push([tx, ty]);
      }
      return moves;
    }
    case 'general': {
      const minY = ownColor === 'red' ? 7 : 0;
      const maxY = ownColor === 'red' ? 9 : 2;
      for (const [dx, dy] of ORTHOGONAL_DIRS) {
        const tx = fx + dx;
        const ty = fy + dy;
        if (tx < 3 || tx > 5 || ty < minY || ty > maxY) continue;
        const target = board[ty][tx];
        if (target?.color !== ownColor) moves.push([tx, ty]);
      }
      const enemyColor: PieceColor = ownColor === 'red' ? 'black' : 'red';
      const stepY = ownColor === 'red' ? -1 : 1;
      for (let y = fy + stepY; y >= 0 && y < BOARD_HEIGHT; y += stepY) {
        const occupant = board[y][fx];
        if (!occupant) continue;
        if (occupant.color === enemyColor && occupant.type === 'general') moves.push([fx, y]);
        break;
      }
      return moves;
    }
    case 'soldier': {
      const forwardY = fy + (ownColor === 'red' ? -1 : 1);
      if (forwardY >= 0 && forwardY < BOARD_HEIGHT && board[forwardY][fx]?.color !== ownColor) {
        moves.push([fx, forwardY]);
      }
      const crossedRiver = ownColor === 'red' ? fy <= 4 : fy >= 5;
      if (crossedRiver) {
        if (fx > 0 && board[fy][fx - 1]?.color !== ownColor) moves.push([fx - 1, fy]);
        if (fx < BOARD_WIDTH - 1 && board[fy][fx + 1]?.color !== ownColor) moves.push([fx + 1, fy]);
      }
      return moves;
    }
    default:
      return moves;
  }
}

export function isSquareAttackedBy(
  board: BoardState,
  target: Position,
  attacker: PieceColor,
  includePalaceAndElephant = true
): boolean {
  const [tx, ty] = target;

  // 1. Orthogonal rays: chariot, cannon, and flying general
  for (const [dx, dy] of ORTHOGONAL_DIRS) {
    let x = tx + dx;
    let y = ty + dy;
    let screens = 0;
    while (x >= 0 && x < BOARD_WIDTH && y >= 0 && y < BOARD_HEIGHT) {
      const piece = board[y][x];
      if (piece) {
        if (screens === 0) {
          if (piece.color === attacker) {
            if (piece.type === 'chariot') return true;
            if (piece.type === 'general') {
              const targetPiece = board[ty][tx];
              if (dx === 0 && targetPiece?.type === 'general' && targetPiece.color !== attacker) return true;
              if (includePalaceAndElephant && isInPalace(attacker, target) && Math.abs(tx - x) + Math.abs(ty - y) === 1) {
                return true;
              }
            }
          }
          screens = 1;
        } else {
          if (piece.color === attacker && piece.type === 'cannon') return true;
          break;
        }
      }
      x += dx;
      y += dy;
    }
  }

  // 2. Horse attacks (reverse lookup with leg check)
  for (const [dx, dy, legDx, legDy] of REVERSE_HORSE_ATTACKS) {
    const hx = tx + dx;
    const hy = ty + dy;
    if (hx < 0 || hx >= BOARD_WIDTH || hy < 0 || hy >= BOARD_HEIGHT) continue;
    const piece = board[hy][hx];
    if (piece?.color === attacker && piece.type === 'horse' && board[ty + legDy][tx + legDx] === null) {
      return true;
    }
  }

  // 3. Soldier attacks
  const soldierFromY = attacker === 'red' ? ty + 1 : ty - 1;
  if (soldierFromY >= 0 && soldierFromY < BOARD_HEIGHT) {
    const p = board[soldierFromY][tx];
    if (p?.color === attacker && p.type === 'soldier') return true;
  }
  const attackerCrossedHere = attacker === 'red' ? ty <= 4 : ty >= 5;
  if (attackerCrossedHere) {
    if (tx > 0) {
      const left = board[ty][tx - 1];
      if (left?.color === attacker && left.type === 'soldier') return true;
    }
    if (tx < BOARD_WIDTH - 1) {
      const right = board[ty][tx + 1];
      if (right?.color === attacker && right.type === 'soldier') return true;
    }
  }

  if (!includePalaceAndElephant) return false;

  // 4. Advisor attacks (only if target is inside attacker's palace)
  if (isInPalace(attacker, target)) {
    for (const [dx, dy] of DIAGONAL_DIRS) {
      const ax = tx + dx;
      const ay = ty + dy;
      if (!isInPalace(attacker, [ax, ay])) continue;
      const p = board[ay][ax];
      if (p?.color === attacker && p.type === 'advisor') return true;
    }
  }

  // 5. Elephant attacks (only if target is on attacker's side of river)
  const onAttackerSide = attacker === 'red' ? ty >= 5 : ty <= 4;
  if (onAttackerSide) {
    for (const [dx, dy] of DIAGONAL_DIRS) {
      const ex = tx + dx * 2;
      const ey = ty + dy * 2;
      if (ex < 0 || ex >= BOARD_WIDTH || ey < 0 || ey >= BOARD_HEIGHT) continue;
      const elephantOnOwnSide = attacker === 'red' ? ey >= 5 : ey <= 4;
      if (!elephantOnOwnSide) continue;
      if (board[ty + dy][tx + dx] !== null) continue;
      const p = board[ey][ex];
      if (p?.color === attacker && p.type === 'elephant') return true;
    }
  }

  return false;
}

export function isInCheck(board: BoardState, color: PieceColor): boolean {
  const general = findGeneral(board, color);
  if (!general) return true;
  const enemy: PieceColor = color === 'red' ? 'black' : 'red';
  const insideOwnPalace = isInPalace(color, general);
  if (isSquareAttackedBy(board, general, enemy, !insideOwnPalace)) return true;
  // Also guard against flying general when generals are not in standard palace positions
  if (!insideOwnPalace && areGeneralsFacing(board)) return true;
  return false;
}

export function applyBoardMove(board: BoardState, from: Position, to: Position): BoardState {
  const [fx, fy] = from;
  const [tx, ty] = to;
  const piece = board[fy]?.[fx];
  if (!piece) return board.slice();
  const next = board.slice();
  if (fy === ty) {
    const row = board[fy].slice();
    row[tx] = piece;
    row[fx] = null;
    next[fy] = row;
  } else {
    const fromRow = board[fy].slice();
    const toRow = board[ty].slice();
    fromRow[fx] = null;
    toRow[tx] = piece;
    next[fy] = fromRow;
    next[ty] = toRow;
  }
  return next;
}

export function isLegalMoveMutable(
  board: BoardState,
  from: Position,
  to: Position,
  turn: PieceColor
): boolean {
  const [fx, fy] = from;
  const [tx, ty] = to;
  const piece = board[fy]?.[fx];
  if (!piece || piece.color !== turn) return false;
  const captured = board[ty][tx];
  board[ty][tx] = piece;
  board[fy][fx] = null;
  const legal = !isInCheck(board, turn);
  board[fy][fx] = piece;
  board[ty][tx] = captured;
  return legal;
}

export function isLegalMove(
  board: BoardState,
  from: Position,
  to: Position,
  turn: PieceColor
): boolean {
  const piece = board[from[1]]?.[from[0]];
  if (!piece || piece.color !== turn || !isPseudoLegalMove(board, from, to)) return false;
  const next = applyBoardMove(board, from, to);
  return !isInCheck(next, turn);
}

export function getLegalMoves(board: BoardState, from: Position, turn: PieceColor): Position[] {
  const piece = board[from[1]]?.[from[0]];
  if (!piece || piece.color !== turn) return [];
  return getPseudoLegalMoves(board, from).filter((to) => {
    const next = applyBoardMove(board, from, to);
    return !isInCheck(next, turn);
  });
}

export function getAllLegalMoves(board: BoardState, turn: PieceColor): Array<{ from: Position; to: Position }> {
  const moves: Array<{ from: Position; to: Position }> = [];
  for (let y = 0; y < BOARD_HEIGHT; y += 1) {
    const row = board[y];
    for (let x = 0; x < BOARD_WIDTH; x += 1) {
      const piece = row[x];
      if (!piece || piece.color !== turn) continue;
      const from: Position = [x, y];
      const pseudo = getPseudoLegalMoves(board, from);
      for (const to of pseudo) {
        const next = applyBoardMove(board, from, to);
        if (!isInCheck(next, turn)) moves.push({ from, to });
      }
    }
  }
  return moves;
}

export function getAllLegalMovesMutable(
  board: BoardState,
  turn: PieceColor
): Array<{ from: Position; to: Position; captured: Piece | null }> {
  const moves: Array<{ from: Position; to: Position; captured: Piece | null }> = [];
  for (let y = 0; y < BOARD_HEIGHT; y += 1) {
    const row = board[y];
    for (let x = 0; x < BOARD_WIDTH; x += 1) {
      const piece = row[x];
      if (!piece || piece.color !== turn) continue;
      const from: Position = [x, y];
      const pseudo = getPseudoLegalMoves(board, from);
      for (const to of pseudo) {
        const [tx, ty] = to;
        const captured = board[ty][tx];
        board[ty][tx] = piece;
        board[y][x] = null;
        const legal = !isInCheck(board, turn);
        board[y][x] = piece;
        board[ty][tx] = captured;
        if (legal) moves.push({ from, to, captured });
      }
    }
  }
  return moves;
}

export function hasAnyLegalMove(board: BoardState, turn: PieceColor): boolean {
  for (let y = 0; y < BOARD_HEIGHT; y += 1) {
    const row = board[y];
    for (let x = 0; x < BOARD_WIDTH; x += 1) {
      const piece = row[x];
      if (!piece || piece.color !== turn) continue;
      const from: Position = [x, y];
      for (const to of getPseudoLegalMoves(board, from)) {
        const next = applyBoardMove(board, from, to);
        if (!isInCheck(next, turn)) return true;
      }
    }
  }
  return false;
}

export function positionKey(board: BoardState, turn: PieceColor): string {
  const symbols: Record<PieceColor, Record<Piece['type'], string>> = {
    red: {
      general: 'K',
      advisor: 'A',
      elephant: 'B',
      horse: 'N',
      chariot: 'R',
      cannon: 'C',
      soldier: 'P'
    },
    black: {
      general: 'k',
      advisor: 'a',
      elephant: 'b',
      horse: 'n',
      chariot: 'r',
      cannon: 'c',
      soldier: 'p'
    }
  };
  const rows = board.map((row) => row.map((piece) => (piece ? symbols[piece.color][piece.type] : '.')).join(''));
  return `${rows.join('/')} ${turn}`;
}

function fileLabel(color: PieceColor, x: number): string {
  return color === 'red' ? CHINESE_NUMERALS[8 - x] : ARABIC_NUMERALS[x];
}

function duplicateMarker(index: number, count: number): string {
  if (count === 2) return FILE_MARKERS.two[index];
  if (count === 3) return FILE_MARKERS.three[index];
  return FILE_MARKERS.many[Math.min(index, FILE_MARKERS.many.length - 1)];
}

export function toChineseNotation(board: BoardState, from: Position, to: Position): string {
  const piece = board[from[1]][from[0]];
  if (!piece) return '';

  const peers: number[] = [];
  for (let y = 0; y < BOARD_HEIGHT; y += 1) {
    const candidate = board[y][from[0]];
    if (candidate?.color === piece.color && candidate.type === piece.type) peers.push(y);
  }

  peers.sort((a, b) => (piece.color === 'red' ? a - b : b - a));
  const sameFile = peers.length > 1;
  let prefix: string;

  if (sameFile) {
    // Traditional Xiangqi rule: when soldiers have duplicates on 2+ different files,
    // disambiguate with the file number (e.g. 前兵七平六 / 后卒3进1).
    let multiFileSoldierConflict = false;
    if (piece.type === 'soldier') {
      for (let x = 0; x < BOARD_WIDTH; x += 1) {
        if (x === from[0]) continue;
        let countOnOtherFile = 0;
        for (let y = 0; y < BOARD_HEIGHT; y += 1) {
          const candidate = board[y][x];
          if (candidate?.color === piece.color && candidate.type === 'soldier') countOnOtherFile += 1;
        }
        if (countOnOtherFile > 1) {
          multiFileSoldierConflict = true;
          break;
        }
      }
    }
    const marker = duplicateMarker(peers.indexOf(from[1]), peers.length);
    prefix = multiFileSoldierConflict
      ? `${marker}${PIECE_NAMES[piece.color][piece.type]}${fileLabel(piece.color, from[0])}`
      : `${marker}${PIECE_NAMES[piece.color][piece.type]}`;
  } else {
    prefix = `${PIECE_NAMES[piece.color][piece.type]}${fileLabel(piece.color, from[0])}`;
  }

  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  if (dy === 0) {
    return `${prefix}${MOVE_PREFIX.horizontal}${fileLabel(piece.color, to[0])}`;
  }

  const advancing = piece.color === 'red' ? dy < 0 : dy > 0;
  const direction = advancing ? MOVE_PREFIX.advance : MOVE_PREFIX.retreat;
  if (dx !== 0) {
    return `${prefix}${direction}${fileLabel(piece.color, to[0])}`;
  }

  const distance = Math.abs(dy);
  const numeral = piece.color === 'red' ? CHINESE_NUMERALS[distance - 1] : ARABIC_NUMERALS[distance - 1];
  return `${prefix}${direction}${numeral}`;
}

export function parseBoard(layout: string[]): BoardState {
  const board = createEmptyBoard();
  const symbols: Record<string, { type: Piece['type']; color: PieceColor }> = {
    K: { type: 'general', color: 'red' },
    A: { type: 'advisor', color: 'red' },
    B: { type: 'elephant', color: 'red' },
    N: { type: 'horse', color: 'red' },
    R: { type: 'chariot', color: 'red' },
    C: { type: 'cannon', color: 'red' },
    P: { type: 'soldier', color: 'red' },
    k: { type: 'general', color: 'black' },
    a: { type: 'advisor', color: 'black' },
    b: { type: 'elephant', color: 'black' },
    n: { type: 'horse', color: 'black' },
    r: { type: 'chariot', color: 'black' },
    c: { type: 'cannon', color: 'black' },
    p: { type: 'soldier', color: 'black' }
  };
  const counters: Record<string, number> = {};

  layout.forEach((row, y) => {
    if (row.length !== BOARD_WIDTH) throw new Error(`Invalid board row ${y}: ${row}`);
    for (let x = 0; x < row.length; x += 1) {
      const symbol = row[x];
      if (symbol === '.' || symbol === ' ') continue;
      const descriptor = symbols[symbol];
      if (!descriptor) throw new Error(`Unknown piece symbol ${symbol}`);
      const key = `${descriptor.color}_${descriptor.type}`;
      counters[key] = (counters[key] ?? 0) + 1;
      board[y][x] = { id: `${key}_${counters[key]}`, ...descriptor };
    }
  });

  return board;
}
