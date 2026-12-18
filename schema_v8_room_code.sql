-- =========================================================
-- schema_v8_room_code: 방 코드를 4자리 → 5자리로
-- Supabase 대시보드 → SQL Editor에 전체 붙여넣고 Run 하세요.
-- (5자리 코드를 입력할 수 있는 새 앱 코드가 배포된 뒤에 실행하세요)
--
-- 4자리 코드는 9,000개뿐이라 곧 다 찬다. 5자리는 90,000개.
-- 이미 만든 방과 이야기는 바뀌지 않고, 새로 만드는 방(모둠 포함)부터 5자리가 된다.
-- 여러 번 실행해도 안전합니다.
-- =========================================================

create or replace function public._free_room_code(p_taken text[] default '{}')
returns text
language plpgsql volatile security definer
set search_path = public, extensions
as $$
declare
  v_code text;
begin
  for i in 1..300 loop
    v_code := (10000 + floor(random() * 90000))::int::text;
    if not exists (select 1 from rooms where code = v_code) and not (v_code = any(p_taken)) then
      return v_code;
    end if;
  end loop;
  raise exception 'NO_FREE_CODE';
end $$;
revoke execute on function public._free_room_code(text[]) from public, anon, authenticated;
