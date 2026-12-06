import type { BoardState, Piece, PieceColor, PieceType } from '../types/chess';

const PIECE_INDEX: Record<PieceColor, Record<PieceType, number>> = {
  red: {
    general: 0,
    advisor: 1,
    elephant: 2,
    horse: 3,
    chariot: 4,
    cannon: 5,
    soldier: 6
  },
  black: {
    general: 7,
    advisor: 8,
    elephant: 9,
    horse: 10,
    chariot: 11,
    cannon: 12,
    soldier: 13
  }
};

function createSplitMix64(seed: bigint): () => bigint {
  let state = seed;
  const mask = (1n << 64n) - 1n;
  return () => {
    state = (state + 0x9e3779b97f4a7c15n) & mask;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & mask;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & mask;
    return (z ^ (z >> 31n)) & mask;
  };
}

const nextRandom = createSplitMix64(0x6a69616e676a6965n);

// 14 piece kinds x 90 squares
const PIECE_SQUARE_KEYS: bigint[] = Array.from({ length: 14 * 90 }, () => nextRandom());
export const SIDE_TO_MOVE_KEY: bigint = nextRandom();

export function pieceZobristKey(piece: Piece, x: number, y: number): bigint {
  return PIECE_SQUARE_KEYS[PIECE_INDEX[piece.color][piece.type] * 90 + (y * 9 + x)];
}

export function computeZobristHash(board: BoardState, turn: PieceColor): bigint {
  let hash = turn === 'black' ? SIDE_TO_MOVE_KEY : 0n;
  for (let y = 0; y < 10; y += 1) {
    const row = board[y];
    for (let x = 0; x < 9; x += 1) {
      const piece = row[x];
      if (piece) hash ^= pieceZobristKey(piece, x, y);
    }
  }
  return hash;
}
