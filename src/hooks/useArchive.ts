import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GameRecord, PlayerProfile } from '../types/chess';
import { calculateDailyStreak, getDailyEndgame, localDateKey } from '../engine/daily';
import { recordToIccs } from '../engine/notation';
import { getPlayerName, getPlayerToken, getSocket } from '../services/socket';
import {
  clearGameRecords,
  completeDaily,
  deleteGameRecord,
  loadDailyDates,
  loadGameRecords,
  loadProfile,
  mergeGameRecords,
  persistProfile,
  saveGameRecord,
  updateProfileName
} from '../services/storage';
import { copy } from '../i18n';

function applyRecordToProfile(profile: PlayerProfile, record: GameRecord): PlayerProfile {
  if (!record.result || !record.playerColor) return profile;
  const draw = record.result.winner === 'draw';
  const won = !draw && record.result.winner === record.playerColor;
  return {
    ...profile,
    gamesPlayed: profile.gamesPlayed + 1,
    wins: profile.wins + (won ? 1 : 0),
    losses: profile.losses + (!draw && !won ? 1 : 0),
    draws: profile.draws + (draw ? 1 : 0),
    totalMoves: profile.totalMoves + record.history.length,
    puzzlesSolved: profile.puzzlesSolved + (record.mode === 'puzzle' && won ? 1 : 0)
  };
}

function rebuildRecordStats(profile: PlayerProfile, records: GameRecord[]): PlayerProfile {
  const base = { ...profile, gamesPlayed: 0, wins: 0, losses: 0, draws: 0, totalMoves: 0 };
  return records.reduce((current, record) => applyRecordToProfile(current, record), base);
}

export function useArchive(showToast: (message: string) => void) {
  const [records, setRecords] = useState<GameRecord[]>(loadGameRecords);
  const [profile, setProfile] = useState<PlayerProfile>(() =>
    loadProfile(getPlayerToken(), getPlayerName() || copy.setup.namePlaceholder)
  );
  const [dailyDates, setDailyDates] = useState<string[]>(loadDailyDates);
  const [todayKey, setTodayKey] = useState(() => localDateKey());

  const recordsRef = useRef(records);
  recordsRef.current = records;
  const profileRef = useRef(profile);
  profileRef.current = profile;

  const dailyPuzzle = useMemo(() => getDailyEndgame(todayKey), [todayKey]);
  const dailyStreak = useMemo(() => calculateDailyStreak(dailyDates, todayKey), [dailyDates, todayKey]);
  const dailySolved = dailyDates.includes(todayKey);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const current = localDateKey();
      setTodayKey((previous) => (previous === current ? previous : current));
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const updateProfileDisplayName = useCallback((name: string) => {
    setProfile((current) => {
      const updated = updateProfileName(current, name);
      profileRef.current = updated;
      return updated;
    });
  }, []);

  const commitRecord = useCallback((record: GameRecord) => {
    const previous = recordsRef.current.find((item) => item.id === record.id);
    const next = saveGameRecord(record);
    recordsRef.current = next;
    setRecords(next);
    if (!previous?.result && record.result && record.playerColor) {
      setProfile((current) => {
        const updated = applyRecordToProfile(current, record);
        persistProfile(updated);
        profileRef.current = updated;
        return updated;
      });
    }
    const socket = getSocket();
    if (record.mode !== 'online' && socket.connected && record.history.length > 0) {
      socket.emit('save_history', {
        token: getPlayerToken(),
        record,
        name: record.playerColor === 'black' ? record.blackName : record.redName
      });
    }
  }, []);

  const removeRecord = useCallback((id: string) => {
    getSocket().emit('delete_history', { token: getPlayerToken(), recordId: id });
    const next = deleteGameRecord(id);
    recordsRef.current = next;
    setRecords(next);
    setProfile((current) => {
      const updated = rebuildRecordStats(current, next);
      persistProfile(updated);
      profileRef.current = updated;
      return updated;
    });
    showToast('棋谱已删除');
  }, [showToast]);

  const clearArchive = useCallback(() => {
    getSocket().emit('clear_history', { token: getPlayerToken() });
    clearGameRecords();
    recordsRef.current = [];
    setRecords([]);
    setProfile((current) => {
      const updated = rebuildRecordStats(current, []);
      persistProfile(updated);
      profileRef.current = updated;
      return updated;
    });
    showToast('棋谱数据已清空');
  }, [showToast]);

  const markDailyCompleted = useCallback((date: string) => {
    const dates = completeDaily(date);
    setDailyDates(dates);
    setProfile((current) => {
      const updated = { ...current, dailyDates: dates };
      persistProfile(updated);
      profileRef.current = updated;
      return updated;
    });
  }, []);

  const applyServerHistorySync = useCallback((serverRecords: GameRecord[], serverProfile?: PlayerProfile) => {
    const merged = mergeGameRecords(serverRecords);
    recordsRef.current = merged;
    setRecords(merged);
    if (serverProfile?.dailyDates) {
      setDailyDates((current) => {
        const dates = [...new Set([...current, ...serverProfile.dailyDates])].sort();
        localStorage.setItem('jiangjie-daily-completions-v1', JSON.stringify(dates));
        return dates;
      });
    }
    setProfile((current) => {
      const dates = [...new Set([...current.dailyDates, ...loadDailyDates(), ...(serverProfile?.dailyDates ?? [])])].sort();
      const rebuilt = rebuildRecordStats(
        {
          ...current,
          friendCode: serverProfile?.friendCode ?? current.friendCode,
          name: serverProfile?.name || current.name,
          dailyDates: dates,
          puzzlesSolved: Math.max(current.puzzlesSolved, serverProfile?.puzzlesSolved ?? 0)
        },
        merged
      );
      const updated = {
        ...rebuilt,
        puzzlesSolved: Math.max(rebuilt.puzzlesSolved, current.puzzlesSolved, serverProfile?.puzzlesSolved ?? 0)
      };
      persistProfile(updated);
      profileRef.current = updated;
      return updated;
    });
  }, []);

  const exportRecord = useCallback((record: GameRecord) => {
    const text = recordToIccs(record);
    const blob = new Blob([text], { type: 'application/x-xiangqi;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `jiangjie-${record.createdAt}-${record.redName}-vs-${record.blackName}.xq`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    showToast('棋谱已导出');
  }, [showToast]);

  const shareRecord = useCallback(async (record: GameRecord) => {
    const text = recordToIccs(record);
    if (navigator.share) {
      try {
        await navigator.share({ title: `${record.redName} 对 ${record.blackName} · 将·界棋谱`, text });
        return;
      } catch {
        return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast('棋谱已复制，可粘贴分享');
    } catch {
      showToast('分享失败，请使用导出功能');
    }
  }, [showToast]);

  return {
    records,
    profile,
    todayKey,
    dailyPuzzle,
    dailyStreak,
    dailySolved,
    commitRecord,
    removeRecord,
    clearArchive,
    exportRecord,
    shareRecord,
    markDailyCompleted,
    updateProfileDisplayName,
    applyServerHistorySync
  };
}
