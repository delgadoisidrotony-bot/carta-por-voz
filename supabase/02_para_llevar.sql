-- =====================================================================
-- Migración 2 · Canal "Para llevar" (clientes externos)
-- Cada pedido queda marcado: tipo 'mesa' (salón) o 'llevar' (externo).
-- =====================================================================
alter table public.pedidos add column if not exists tipo text not null default 'mesa' check (tipo in ('mesa','llevar'));
alter table public.pedidos add column if not exists cliente text check (char_length(cliente) <= 60);
alter table public.pedidos add column if not exists telefono text check (telefono ~ '^[+]?[0-9]{6,15}$');
alter table public.pedidos add column if not exists recojo text check (char_length(recojo) <= 20);
alter table public.pedidos alter column mesa drop not null;
do $$ begin alter table public.pedidos add constraint pedidos_tipo_ok check ((tipo = 'mesa' and mesa is not null) or (tipo = 'llevar' and cliente is not null and telefono is not null)); exception when duplicate_object then null; end $$;
create index if not exists pedidos_tel_idx on public.pedidos (telefono, creado desc);

-- Canal "Para llevar" con su propio código secreto (se puede cambiar si se filtra)
create table if not exists public.canales (id text primary key, token text not null default substr(md5(random()::text || clock_timestamp()::text), 1, 12));
alter table public.canales enable row level security;
drop policy if exists "dueno ve canales" on public.canales;
create policy "dueno ve canales" on public.canales for select to authenticated using (public.es_dueno());
grant select on public.canales to authenticated;
insert into public.canales (id) values ('llevar') on conflict do nothing;

-- Arma los ítems con precios de la carta (uso interno, no expuesto a la API)
create or replace function public._armar_pedido(p_carta jsonb, p_items jsonb, p_llevar boolean, out o_items jsonb, out o_total numeric)
language plpgsql stable set search_path = public as $$
declare v_it jsonb; v_nombre text; v_cant int; v_precio numeric; v_sec text; v_found jsonb; v_seg int := 0; v_taper numeric;
begin
o_items := '[]'::jsonb; o_total := 0;
if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 40 then raise exception 'El pedido está vacío.'; end if;
for v_it in select * from jsonb_array_elements(p_items) loop
v_nombre := v_it ->> 'nombre'; v_cant := coalesce((v_it ->> 'cant')::int, 0);
if v_cant < 1 or v_cant > 30 then raise exception 'Cantidad no válida para %', v_nombre; end if;
v_found := null; v_precio := null; v_sec := null;
select e into v_found from jsonb_array_elements(coalesce(p_carta -> 'segundos', '[]')) e where e ->> 'nombre' = v_nombre limit 1;
if v_found is not null then v_sec := 'segundos'; v_precio := (v_found ->> 'precio')::numeric; v_seg := v_seg + v_cant;
else
select e into v_found from jsonb_array_elements(coalesce(p_carta -> 'entradas', '[]')) e where e ->> 'nombre' = v_nombre limit 1;
if v_found is not null then v_sec := 'entradas'; v_precio := 0;
else
select e into v_found from jsonb_array_elements(coalesce(p_carta -> 'otros', '[]')) e where e ->> 'nombre' = v_nombre limit 1;
if v_found is not null then v_sec := 'otros'; v_precio := (v_found ->> 'precio')::numeric; end if;
end if;
end if;
if v_sec is null then raise exception '"%" ya no está en la carta de hoy.', v_nombre; end if;
if v_precio is null then raise exception '"%" aún no tiene precio. Consulta en el local.', v_nombre; end if;
o_items := o_items || jsonb_build_object('nombre', v_nombre, 'seccion', v_sec, 'cant', v_cant, 'precio', v_precio, 'subtotal', v_precio * v_cant);
o_total := o_total + v_precio * v_cant;
end loop;
if p_llevar and v_seg > 0 then
v_taper := nullif(p_carta ->> 'taper', '')::numeric;
if v_taper is not null and v_taper > 0 then
o_items := o_items || jsonb_build_object('nombre', 'Táper', 'seccion', 'taper', 'cant', v_seg, 'precio', v_taper, 'subtotal', v_taper * v_seg);
o_total := o_total + v_taper * v_seg;
end if;
end if;
end $$;
revoke all on function public._armar_pedido(jsonb, jsonb, boolean) from public, anon, authenticated;

-- Pedido desde una mesa (salón): ahora usa la misma función de precios
create or replace function public.crear_pedido( p_mesa int, p_token text, p_items jsonb, p_llevar boolean default false, p_nota text default null ) returns table (id bigint, total numeric)
language plpgsql security definer set search_path = public as $$
declare v_fecha date := (now() at time zone 'America/Lima')::date; v_carta jsonb; v_items jsonb; v_sum numeric; v_id bigint;
begin
if not exists (select 1 from mesas m where m.numero = p_mesa and m.token = p_token) then raise exception 'QR no válido. Vuelve a escanear el código de tu mesa.'; end if;
if exists (select 1 from pedidos p where p.mesa = p_mesa and p.creado > now() - interval '15 seconds') then raise exception 'Espera unos segundos antes de enviar otro pedido.'; end if;
select m.carta into v_carta from menus m where m.fecha = v_fecha;
if v_carta is null then raise exception 'La carta de hoy aún no está publicada.'; end if;
select a.o_items, a.o_total into v_items, v_sum from _armar_pedido(v_carta, p_items, coalesce(p_llevar, false)) a;
insert into pedidos (tipo, mesa, items, total, para_llevar, nota, fecha)
values ('mesa', p_mesa, v_items, v_sum, coalesce(p_llevar, false), nullif(left(trim(coalesce(p_nota, '')), 200), ''), v_fecha)
returning pedidos.id into v_id;
return query select v_id, v_sum;
end $$;

-- Pedido para llevar (cliente externo, sin mesa)
create or replace function public.crear_pedido_llevar( p_token text, p_cliente text, p_telefono text, p_items jsonb, p_recojo text default null, p_nota text default null ) returns table (id bigint, total numeric)
language plpgsql security definer set search_path = public as $$
declare v_fecha date := (now() at time zone 'America/Lima')::date; v_carta jsonb; v_items jsonb; v_sum numeric; v_id bigint; v_tel text; v_cli text;
begin
if not exists (select 1 from canales c where c.id = 'llevar' and c.token = p_token) then raise exception 'Enlace no válido. Pide al restaurante el enlace para llevar.'; end if;
v_cli := left(trim(coalesce(p_cliente, '')), 60);
v_tel := regexp_replace(coalesce(p_telefono, ''), '[^0-9+]', '', 'g');
if char_length(v_cli) < 2 then raise exception 'Escribe tu nombre para entregarte el pedido.'; end if;
if v_tel !~ '^[+]?[0-9]{6,15}$' then raise exception 'Escribe un número de celular válido.'; end if;
if exists (select 1 from pedidos p where p.telefono = v_tel and p.creado > now() - interval '30 seconds') then raise exception 'Espera unos segundos antes de enviar otro pedido.'; end if;
if (select count(*) from pedidos p where p.tipo = 'llevar' and p.creado > now() - interval '1 minute') >= 15 then raise exception 'Hay muchos pedidos en este momento. Intenta en un minuto.'; end if;
select m.carta into v_carta from menus m where m.fecha = v_fecha;
if v_carta is null then raise exception 'La carta de hoy aún no está publicada.'; end if;
select a.o_items, a.o_total into v_items, v_sum from _armar_pedido(v_carta, p_items, true) a;
insert into pedidos (tipo, mesa, cliente, telefono, recojo, items, total, para_llevar, nota, fecha)
values ('llevar', null, v_cli, v_tel, nullif(left(trim(coalesce(p_recojo, '')), 20), ''), v_items, v_sum, true, nullif(left(trim(coalesce(p_nota, '')), 200), ''), v_fecha)
returning pedidos.id into v_id;
return query select v_id, v_sum;
end $$;

create or replace function public.estado_pedidos_llevar(p_token text, p_telefono text, p_ids bigint[])
returns table (id bigint, estado text, total numeric, creado timestamptz)
language sql stable security definer set search_path = public as $$
select p.id, p.estado, p.total, p.creado from pedidos p
where p.tipo = 'llevar' and p.telefono = regexp_replace(coalesce(p_telefono, ''), '[^0-9+]', '', 'g') and p.id = any(p_ids)
and exists (select 1 from canales c where c.id = 'llevar' and c.token = p_token);
$$;

revoke all on function public.crear_pedido_llevar(text, text, text, jsonb, text, text) from public;
revoke all on function public.estado_pedidos_llevar(text, text, bigint[]) from public;
grant execute on function public.crear_pedido_llevar(text, text, text, jsonb, text, text) to anon, authenticated;
grant execute on function public.estado_pedidos_llevar(text, text, bigint[]) to anon, authenticated;
