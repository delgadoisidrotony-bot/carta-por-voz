-- =====================================================================
-- Carta por voz · Base de datos y reglas de acceso (API)
-- Dos apps separadas usan esta API:
--   · App del dueño (con sesión): edita la carta, ve pedidos y ventas.
--   · App del cliente (QR de cada mesa, sin sesión): solo lee la carta
--     y envía pedidos a través de crear_pedido(), que valida la mesa,
--     el código secreto del QR y recalcula los precios en el servidor.
-- =====================================================================

-- ---------- Tablas ----------
create table if not exists public.duenos (
  email text primary key check (email = lower(email))
);

create table if not exists public.mesas (
  numero int primary key check (numero between 1 and 50),
  token  text not null default substr(md5(random()::text || clock_timestamp()::text), 1, 12)
);

create table if not exists public.menus (
  fecha       date primary key,
  carta       jsonb not null,
  actualizado timestamptz not null default now()
);

create table if not exists public.pedidos (
  id          bigint generated always as identity primary key,
  creado      timestamptz not null default now(),
  fecha       date not null default (now() at time zone 'America/Lima')::date,
  mesa        int not null references public.mesas(numero),
  items       jsonb not null,
  total       numeric(10,2) not null,
  para_llevar boolean not null default false,
  nota        text check (char_length(nota) <= 200),
  estado      text not null default 'nuevo'
              check (estado in ('nuevo','preparando','entregado','cancelado'))
);
create index if not exists pedidos_fecha_idx on public.pedidos (fecha, creado desc);

alter table public.duenos  enable row level security;
alter table public.mesas   enable row level security;
alter table public.menus   enable row level security;
alter table public.pedidos enable row level security;

-- ---------- ¿Quien llama es dueño? ----------
create or replace function public.es_dueno() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.duenos d where d.email = lower(coalesce(auth.jwt() ->> 'email', '')));
$$;

-- ---------- Reglas (RLS) ----------
drop policy if exists "carta visible para todos" on public.menus;
create policy "carta visible para todos" on public.menus for select to anon, authenticated using (true);
drop policy if exists "dueno edita carta" on public.menus;
create policy "dueno edita carta" on public.menus for all to authenticated using (public.es_dueno()) with check (public.es_dueno());

drop policy if exists "dueno ve pedidos" on public.pedidos;
create policy "dueno ve pedidos" on public.pedidos for select to authenticated using (public.es_dueno());
drop policy if exists "dueno actualiza pedidos" on public.pedidos;
create policy "dueno actualiza pedidos" on public.pedidos for update to authenticated using (public.es_dueno()) with check (public.es_dueno());

drop policy if exists "dueno ve mesas" on public.mesas;
create policy "dueno ve mesas" on public.mesas for select to authenticated using (public.es_dueno());

drop policy if exists "cada uno se ve" on public.duenos;
create policy "cada uno se ve" on public.duenos for select to authenticated using (email = lower(auth.jwt() ->> 'email'));

-- Permisos de la API (el proyecto no los da automáticamente)
grant usage on schema public to anon, authenticated;
grant select on public.menus to anon, authenticated;
grant insert, update, delete on public.menus to authenticated;
grant select, update on public.pedidos to authenticated;
grant select on public.mesas, public.duenos to authenticated;

-- ---------- Enviar pedido (cliente, sin sesión) ----------
create or replace function public.crear_pedido(
  p_mesa int, p_token text, p_items jsonb, p_llevar boolean default false, p_nota text default null
) returns table (id bigint, total numeric)
language plpgsql security definer set search_path = public as $$
declare
  v_fecha date := (now() at time zone 'America/Lima')::date;
  v_carta jsonb; v_it jsonb; v_out jsonb := '[]'::jsonb; v_sum numeric := 0;
  v_nombre text; v_cant int; v_precio numeric; v_sec text; v_found jsonb; v_seg int := 0; v_taper numeric;
  v_id bigint;
begin
  if not exists (select 1 from mesas m where m.numero = p_mesa and m.token = p_token) then
    raise exception 'QR no válido. Vuelve a escanear el código de tu mesa.';
  end if;
  if exists (select 1 from pedidos p where p.mesa = p_mesa and p.creado > now() - interval '15 seconds') then
    raise exception 'Espera unos segundos antes de enviar otro pedido.';
  end if;
  select m.carta into v_carta from menus m where m.fecha = v_fecha;
  if v_carta is null then raise exception 'La carta de hoy aún no está publicada.'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 40 then
    raise exception 'El pedido está vacío.';
  end if;

  for v_it in select * from jsonb_array_elements(p_items) loop
    v_nombre := v_it ->> 'nombre';
    v_cant := coalesce((v_it ->> 'cant')::int, 0);
    if v_cant < 1 or v_cant > 30 then raise exception 'Cantidad no válida para %', v_nombre; end if;
    v_found := null; v_precio := null; v_sec := null;
    select e into v_found from jsonb_array_elements(coalesce(v_carta -> 'segundos', '[]')) e where e ->> 'nombre' = v_nombre limit 1;
    if v_found is not null then v_sec := 'segundos'; v_precio := (v_found ->> 'precio')::numeric; v_seg := v_seg + v_cant;
    else
      select e into v_found from jsonb_array_elements(coalesce(v_carta -> 'entradas', '[]')) e where e ->> 'nombre' = v_nombre limit 1;
      if v_found is not null then v_sec := 'entradas'; v_precio := 0;
      else
        select e into v_found from jsonb_array_elements(coalesce(v_carta -> 'otros', '[]')) e where e ->> 'nombre' = v_nombre limit 1;
        if v_found is not null then v_sec := 'otros'; v_precio := (v_found ->> 'precio')::numeric; end if;
      end if;
    end if;
    if v_sec is null then raise exception '"%" ya no está en la carta de hoy.', v_nombre; end if;
    if v_precio is null then raise exception '"%" aún no tiene precio. Consulta al mozo.', v_nombre; end if;
    v_out := v_out || jsonb_build_object('nombre', v_nombre, 'seccion', v_sec, 'cant', v_cant, 'precio', v_precio, 'subtotal', v_precio * v_cant);
    v_sum := v_sum + v_precio * v_cant;
  end loop;

  if p_llevar and v_seg > 0 then
    v_taper := nullif(v_carta ->> 'taper', '')::numeric;
    if v_taper is not null and v_taper > 0 then
      v_out := v_out || jsonb_build_object('nombre', 'Táper', 'seccion', 'taper', 'cant', v_seg, 'precio', v_taper, 'subtotal', v_taper * v_seg);
      v_sum := v_sum + v_taper * v_seg;
    end if;
  end if;

  insert into pedidos (mesa, items, total, para_llevar, nota, fecha)
  values (p_mesa, v_out, v_sum, coalesce(p_llevar, false), nullif(left(trim(coalesce(p_nota, '')), 200), ''), v_fecha)
  returning pedidos.id into v_id;
  return query select v_id, v_sum;
end $$;

-- ---------- Ver el estado de mis pedidos (cliente) ----------
create or replace function public.estado_pedidos(p_mesa int, p_token text, p_ids bigint[])
returns table (id bigint, estado text, total numeric, creado timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.estado, p.total, p.creado from pedidos p
  where p.mesa = p_mesa and p.id = any(p_ids)
    and exists (select 1 from mesas m where m.numero = p_mesa and m.token = p_token);
$$;

revoke all on function public.crear_pedido(int, text, jsonb, boolean, text) from public;
revoke all on function public.estado_pedidos(int, text, bigint[]) from public;
grant execute on function public.crear_pedido(int, text, jsonb, boolean, text) to anon, authenticated;
grant execute on function public.estado_pedidos(int, text, bigint[]) to anon, authenticated;
grant execute on function public.es_dueno() to authenticated;

-- ---------- Tiempo real: los pedidos llegan al instante al dueño ----------
do $$ begin
  alter publication supabase_realtime add table public.pedidos;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.menus;
exception when duplicate_object then null; end $$;

-- ---------- Datos iniciales ----------
insert into public.mesas (numero) select g from generate_series(1, 15) g on conflict do nothing;
insert into public.duenos (email) values ('delgadoisidrotony@gmail.com') on conflict do nothing;
