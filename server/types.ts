import type { ChatMessage, GameRecord, OnlineRoom, PlayerProfile } from '../src/types/chess';

export interface ChatReport {
  id: string;
  roomId: string;
  reporterName: string;
  message: ChatMessage;
  createdAt: number;
}

export interface PersistedData {
  profiles: Record<string, PlayerProfile>;
  records: Record<string, GameRecord[]>;
  friends: Record<string, string[]>;
  reports: ChatReport[];
  rooms?: OnlineRoom[];
}
