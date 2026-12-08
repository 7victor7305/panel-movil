-- Panel Móvil: lo que necesita el proyecto de Supabase para la conexión desde fuera de casa.
-- Se pega entero en «SQL Editor» y se pulsa «Run». Se puede ejecutar varias veces sin romper nada:
-- todo usa "if not exists" o borra la regla antes de volver a crearla.
--
-- Idea: cada ordenador tiene un buzón (canal privado de Realtime) llamado "pc:<identificador>".
-- Solo puede entrar en ese buzón la cuenta dueña del ordenador, según la tabla "computers".
-- Las órdenes que viajen por ahí irán además firmadas con la clave del emparejamiento (Fase 2).


-- 1) Tabla de ordenadores ---------------------------------------------------------------

create table if not exists public.computers (
  -- el mismo identificador que "computerId" en config.json del ordenador (16 letras hexadecimales)
  id         text primary key check (id ~ '^[0-9a-f]{16}$'),
  -- la cuenta dueña; se rellena sola con la cuenta que ha iniciado sesión
  owner_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name       text not null default '' check (char_length(name) <= 80),
  -- última vez que el ordenador dijo "sigo aquí" (una vez al día)
  last_seen  timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists computers_owner_idx on public.computers (owner_id);

-- Seguridad por filas (RLS): sin una regla que lo permita, nadie ve ni toca nada.
alter table public.computers enable row level security;

-- Sin sesión (rol "anon") no se puede hacer nada con la tabla.
revoke all on public.computers from anon;
-- Con sesión: ver, añadir y quitar los suyos; de lo ya guardado solo se puede cambiar el nombre y last_seen
-- (así nadie puede cambiar el identificador ni pasar un ordenador a otra cuenta).
revoke all on public.computers from authenticated;
grant select, insert, delete on public.computers to authenticated;
grant update (name, last_seen) on public.computers to authenticated;

drop policy if exists "ver mis ordenadores" on public.computers;
create policy "ver mis ordenadores" on public.computers
  for select to authenticated
  using (owner_id = (select auth.uid()));

drop policy if exists "añadir un ordenador a mi cuenta" on public.computers;
create policy "añadir un ordenador a mi cuenta" on public.computers
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

drop policy if exists "cambiar mis ordenadores" on public.computers;
create policy "cambiar mis ordenadores" on public.computers
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

drop policy if exists "quitar mis ordenadores" on public.computers;
create policy "quitar mis ordenadores" on public.computers
  for delete to authenticated
  using (owner_id = (select auth.uid()));


-- 2) Buzones privados de Realtime: "pc:<identificador>" ---------------------------------
-- Supabase ya tiene activada la seguridad por filas en realtime.messages (no hay que activarla).
-- "Leer" (select) = poder entrar en el canal y recibir; "escribir" (insert) = poder enviar.
-- Vale para mensajes (broadcast) y para "quién está conectado" (presence).

drop policy if exists "panel: el dueño puede escuchar su ordenador" on realtime.messages;
create policy "panel: el dueño puede escuchar su ordenador" on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and (select realtime.topic()) like 'pc:%'
    and exists (
      select 1 from public.computers c
      where c.id = substr((select realtime.topic()), 4)
        and c.owner_id = (select auth.uid())
    )
  );

drop policy if exists "panel: el dueño puede hablar con su ordenador" on realtime.messages;
create policy "panel: el dueño puede hablar con su ordenador" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension in ('broadcast', 'presence')
    and (select realtime.topic()) like 'pc:%'
    and exists (
      select 1 from public.computers c
      where c.id = substr((select realtime.topic()), 4)
        and c.owner_id = (select auth.uid())
    )
  );


-- 3) «Borrar mi cuenta» -------------------------------------------------------------------
-- Cada persona puede borrar SU cuenta (y con ella sus ordenadores) desde la app o el ordenador,
-- sin la clave secreta: esta función corre con permisos del dueño de la base de datos (security
-- definer) pero solo borra a quien la llama (auth.uid()). Sin sesión no hace nada.
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Hace falta iniciar sesión';
  end if;
  delete from public.computers where owner_id = me;
  delete from auth.users where id = me;   -- también cierra todas sus sesiones
end;
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;


-- 4) Comprobación: debe salir la tabla con sus 4 reglas, las 2 reglas de los buzones y la función --
select 'computers' as donde, policyname as regla from pg_policies where schemaname = 'public' and tablename = 'computers'
union all
select 'realtime.messages', policyname from pg_policies where schemaname = 'realtime' and tablename = 'messages' and policyname like 'panel:%'
union all
select 'función', proname from pg_proc where proname = 'delete_my_account'
order by 1, 2;
