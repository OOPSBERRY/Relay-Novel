// ===== 방 상태 맞추기 (데이터 전송량 아끼기) =====
// 예전에는 모든 기기가 2초마다 방과 문장 전체를 다시 받아서 Supabase 전송량 한도를 넘겼다.
// 지금은 실시간 알림으로 바뀐 것만 받고, 확인 요청은 "내가 가진 문장 다음부터"만 가볍게 묻는다.
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../supabase';

const FAST = 3000;          // 실시간 알림이 안 될 때 (학교 와이파이가 막는 경우 등)
const SLOW = 10000;         // 실시간 알림이 잘 될 때, 혹시 놓친 게 없는지 확인
const IDLE = 20000;         // 10분 넘게 아무 변화가 없을 때
const HIDDEN = 30000;       // 다른 탭을 보고 있을 때
const ERROR = 15000;        // 요청이 실패했을 때
const LONG = 10 * 60 * 1000;

let channelSeq = 0;         // 화면을 나갔다 바로 돌아와도 이전 연결과 이름이 겹치지 않게

// check(): 서버를 한 번 확인하고 'changed' | 'same' | 'error' | 'stop' 을 돌려준다.
// listen(channel, onEvent): 실시간 알림을 연결한다. 알림을 받으면 onEvent()를 부른다.
export function startSync({ channelName, listen, check }) {
  let stopped = false;
  let running = false;
  let again = false;
  let timer = null;
  let live = false;         // 실시간 연결됨
  let misses = 0;           // 연결됐다는데 알림 없이 바뀐 횟수
  let lastChange = Date.now();
  let hiddenAt = document.hidden ? Date.now() : null;

  function schedule(failed) {
    clearTimeout(timer);
    if (stopped) return;
    let delay = live && misses < 2 ? SLOW : FAST;
    if (Date.now() - lastChange > LONG) delay = Math.max(delay, IDLE);
    if (failed) delay = Math.max(delay, ERROR);
    if (hiddenAt) {
      if (Date.now() - hiddenAt > LONG) return; // 오래 안 보는 화면은 멈춤 → 다시 보면 바로 확인
      delay = Math.max(delay, HIDDEN);
    }
    timer = setTimeout(() => run(true), delay);
  }

  async function run(scheduled) {
    if (stopped) return;
    if (running) { again = true; return; }
    running = true;
    clearTimeout(timer);
    let result;
    try { result = await check(); } catch { result = 'error'; }
    running = false;
    if (stopped) return;
    if (result === 'stop') { stop(); return; }
    if (result === 'changed') {
      lastChange = Date.now();
      if (scheduled && live) misses += 1;
    }
    if (again) { again = false; run(false); return; }
    schedule(result === 'error');
  }

  const refresh = () => run(false);

  function onEvent() {
    misses = 0;
    lastChange = Date.now();
  }

  function onVisibility() {
    hiddenAt = document.hidden ? Date.now() : null;
    if (document.hidden) schedule(false);
    else refresh();
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    supabase.removeChannel(channel);
  }

  document.addEventListener('visibilitychange', onVisibility);
  const channel = listen(supabase.channel(`${channelName}-${channelSeq += 1}`), onEvent).subscribe(status => {
    if (stopped) return;
    live = status === 'SUBSCRIBED';
    if (live) refresh();               // 연결되는 사이에 놓친 것 확인
    else if (!running) schedule(false);
  });
  refresh();

  return { refresh, stop };
}

const ROOM_FIELDS = 'code,title,hint,max_sentences,status,player_order,player_names,turn_time_limit,turn_started_at,class_code';
const SENTENCE_FIELDS = 'sentences(id,text,player_name,order_index,skipped)';

// 0번부터 빠짐없이 가지고 있는 문장 수 (중간에 하나를 놓쳤다면 거기서부터 다시 받는다)
function countInOrder(list) {
  let n = 0;
  while (n < list.length && list[n].order_index === n) n += 1;
  return n;
}

// 글쓰기 중인 방: 방 정보 + 문장들
export function useRoomStory(roomCode, channelPrefix, onFinished) {
  const [room, setRoom] = useState(null);
  const [sentences, setSentences] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const syncRef = useRef(null);
  const onFinishedRef = useRef(onFinished);
  useEffect(() => { onFinishedRef.current = onFinished; }, [onFinished]);

  useEffect(() => {
    let active = true;
    let cur = null;
    let list = [];
    let lenAtLastTurn = 0;

    function addSentences(rows) {
      const fresh = (rows || []).filter(s => !list.some(p => p.id === s.id));
      if (!fresh.length) return false;
      list = [...list, ...fresh].sort((a, b) => a.order_index - b.order_index);
      setSentences(list);
      return true;
    }

    // 진행 중에 바뀌는 건 상태와 차례 시작 시각뿐이다
    function updateRoom({ status, turn_started_at }) {
      const sameTurn = new Date(cur.turn_started_at).getTime() === new Date(turn_started_at).getTime();
      if (sameTurn && cur.status === status) return false;
      cur = { ...cur, status, turn_started_at: sameTurn ? cur.turn_started_at : turn_started_at };
      setRoom(cur);
      return true;
    }

    async function check() {
      const first = !cur;
      // 방과 문장을 한 번에 물어봐서 서로 어긋나지 않게 한다
      let query = supabase.from('rooms')
        .select(`${first ? ROOM_FIELDS : 'status,turn_started_at'},${SENTENCE_FIELDS}`)
        .eq('code', roomCode);
      if (!first) query = query.gte('sentences.order_index', countInOrder(list));
      const { data, error } = await query.single();
      if (!active) return 'stop';
      if (error) { setLoadError(error); return 'error'; }
      setLoadError(null);

      const { sentences: rows, ...fields } = data;
      const added = addSentences(rows);
      let changed = added;
      if (first) { cur = fields; setRoom(cur); changed = true; }
      else if (updateRoom(fields)) changed = true;
      lenAtLastTurn = list.length;

      if (cur.status === 'finished') { onFinishedRef.current?.(); return 'stop'; }
      return changed ? 'changed' : 'same';
    }

    const sync = startSync({
      channelName: `${channelPrefix}-${roomCode}`,
      check,
      listen: (channel, onEvent) => channel
        .on('postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'rooms', filter: `code=eq.${roomCode}` },
          ({ new: r }) => {
            if (!active) return;
            onEvent();
            if (!cur) return;
            const turnChanged = updateRoom(r);
            // 끝났거나, 차례는 바뀌었는데 새 문장이 안 왔으면 바로 확인
            if (r.status === 'finished' || (turnChanged && list.length === lenAtLastTurn)) sync.refresh();
            lenAtLastTurn = list.length;
          })
        .on('postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'sentences', filter: `room_code=eq.${roomCode}` },
          ({ new: s }) => {
            if (!active) return;
            onEvent();
            if (!cur) return;
            addSentences([s]);
            if (countInOrder(list) < list.length) sync.refresh();
          }),
    });
    syncRef.current = sync;

    return () => {
      active = false;
      sync.stop();
    };
  }, [roomCode, channelPrefix]);

  const refresh = useCallback(() => syncRef.current?.refresh(), []);
  return { room, sentences, loadError, refresh };
}
