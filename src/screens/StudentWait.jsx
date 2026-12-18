import { useState, useEffect, useRef } from 'react';
import { supabase } from '../supabase';
import { startSync } from '../utils/roomSync';

export default function StudentWait({ roomCode, myId, myName, onStarted, onRemoved }) {
  const [roomTitle, setRoomTitle] = useState('');
  const [playerCount, setPlayerCount] = useState(0);
  const onStartedRef = useRef(onStarted);
  useEffect(() => { onStartedRef.current = onStarted; }, [onStarted]);
  const onRemovedRef = useRef(onRemoved);
  useEffect(() => { onRemovedRef.current = onRemoved; }, [onRemoved]);

  useEffect(() => {
    let active = true;
    let loaded = false;
    let ids = new Set();

    function showCount(next) {
      ids = next;
      setPlayerCount(ids.size);
    }

    // 내 자리 확인: 모둠이 정해졌으면 그 방으로, 선생님이 내보냈으면 입장 화면으로
    async function checkMe(status) {
      const { data: me, error } = await supabase
        .from('players').select('room_code').eq('id', myId).maybeSingle();
      if (!active) return 'stop';
      if (error) return 'error';
      if (me && me.room_code !== roomCode) { onStartedRef.current(me.room_code); return 'stop'; }
      if (!me && status === 'waiting') { onRemovedRef.current?.(); return 'stop'; }
      return 'same';
    }

    async function check() {
      const { data: room, error } = await supabase.from('rooms')
        .select(`${loaded ? '' : 'title,'}status,players(id)`).eq('code', roomCode).single();
      if (!active) return 'stop';
      if (error) return 'error';
      if (!loaded) { loaded = true; setRoomTitle(room.title); }
      if (room.status === 'playing') { onStartedRef.current(roomCode); return 'stop'; }

      const next = new Set(room.players.map(p => p.id));
      const changed = next.size !== ids.size || [...next].some(id => !ids.has(id));
      showCount(next);
      if (room.status === 'group_monitoring' || !next.has(myId)) {
        const result = await checkMe(room.status);
        if (result !== 'same') return result;
      }
      return changed ? 'changed' : 'same';
    }

    const sync = startSync({
      channelName: 'student-wait-' + roomCode,
      check,
      listen: (channel, onEvent) => channel
        .on('postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'rooms', filter: `code=eq.${roomCode}` },
          ({ new: r }) => {
            if (!active) return;
            onEvent();
            if (r.status === 'playing') onStartedRef.current(roomCode);
            else if (r.status === 'group_monitoring') sync.refresh();
          })
        .on('postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'players', filter: `room_code=eq.${roomCode}` },
          ({ new: p }) => {
            if (!active) return;
            onEvent();
            showCount(new Set(ids).add(p.id));
          })
        // 삭제 알림에는 학생 번호만 들어 있어서 방으로 거를 수 없다 → 우리 방 학생일 때만 확인
        .on('postgres_changes',
          { event: 'DELETE', schema: 'public', table: 'players' },
          ({ old: p }) => {
            if (!active || !ids.has(p.id)) return;
            onEvent();
            sync.refresh();
          }),
    });

    return () => {
      active = false;
      sync.stop();
    };
  }, [roomCode, myId]);

  return (
    <div className="screen screen-center">
      <div className="wait-content">
        {roomTitle && <p className="wait-story-title">{roomTitle}</p>}
        <h2>선생님을 기다리고 있어요</h2>
        <p className="wait-name">{myName} 님, 잘 오셨어요!</p>
        <div className="wait-player-count">
          <span className="wait-player-dot" />
          현재 <strong>{playerCount}명</strong> 참가 중
        </div>
        <div className="waiting-dots"><span /><span /><span /></div>
        <p className="muted">선생님이 시작 버튼을 누르면 소설이 시작됩니다.</p>
        <div className="room-code-small">방 코드: <strong>{roomCode}</strong></div>
      </div>
    </div>
  );
}
