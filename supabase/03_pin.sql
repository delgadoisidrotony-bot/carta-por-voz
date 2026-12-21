-- =====================================================================
-- Migración 3 · Entrar como dueño con PIN de 6 dígitos
-- El PIN se guarda cifrado (bcrypt) y se verifica en el servidor.
-- Cada celular entra como sesión anónima; si el PIN es correcto, esa
-- sesión queda registrada como dueño por 90 días.
-- =====================================================================
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.ajustes (clave text primary key, valor text not null);
alter table public.ajustes enable row level security;  -- sin políticas: nadie la lee por la API

create table if not exists public.sesiones_dueno (uid uuid primary key, creado timestamptz not null default now());
alter table public.sesiones_dueno enable row level security;

create table if not exists public.intentos_pin (id bigint generated always as identity primary key, creado timestamptz not null default now(), ok boolean not null);
alter table public.intentos_pin enable row level security;

-- Dueño = correo autorizado o sesión desbloqueada con PIN (últimos 90 días)
create or replace function public.es_dueno() returns boolean
language sql stable security definer set search_path = public as $$
select exists (select 1 from public.duenos d where d.email = lower(coalesce(auth.jwt() ->> 'email', '')))
or exists (select 1 from public.sesiones_dueno s where s.uid = auth.uid() and s.creado > now() - interval '90 days');
$$;

-- Activar o cambiar el PIN con un código de activación de un solo uso
create or replace function public.configurar_pin(p_codigo text, p_pin text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
begin
if p_pin !~ '^[0-9]{6}$' then raise exception 'El PIN debe tener 6 números.'; end if;
if not exists (select 1 from canales c where c.id = 'activacion' and c.token = translate(upper(regexp_replace(coalesce(p_codigo, ''), '[^A-Za-z0-9]', '', 'g')), 'O', '0')) then raise exception 'Código de activación no válido.'; end if;
insert into ajustes (clave, valor) values ('pin_hash', crypt(p_pin, gen_salt('bf', 10))) on conflict (clave) do update set valor = excluded.valor;
delete from canales where id = 'activacion';
delete from sesiones_dueno where uid is not null;
return true;
end $$;

-- Entrar con PIN (requiere sesión, aunque sea anónima)
create or replace function public.entrar_con_pin(p_pin text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare v_hash text;
begin
if auth.uid() is null then raise exception 'Vuelve a cargar la página e inténtalo otra vez.'; end if;
if (select count(*) from intentos_pin i where not i.ok and i.creado > now() - interval '10 minutes') >= 10 then raise exception 'Demasiados intentos. Espera 10 minutos.'; end if;
select valor into v_hash from ajustes where clave = 'pin_hash';
if v_hash is null then raise exception 'Aún no se ha configurado el PIN.'; end if;
if coalesce(p_pin, '') !~ '^[0-9]{6}$' or crypt(p_pin, v_hash) <> v_hash then
insert into intentos_pin (ok) values (false);
return false;
end if;
insert into intentos_pin (ok) values (true);
insert into sesiones_dueno (uid) values (auth.uid()) on conflict (uid) do update set creado = now();
return true;
end $$;

-- Cambiar el PIN estando dentro (pide el PIN actual)
create or replace function public.cambiar_pin(p_actual text, p_nuevo text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare v_hash text;
begin
if not public.es_dueno() then raise exception 'Solo el dueño puede cambiar el PIN.'; end if;
if p_nuevo !~ '^[0-9]{6}$' then raise exception 'El PIN debe tener 6 números.'; end if;
select valor into v_hash from ajustes where clave = 'pin_hash';
if v_hash is null or crypt(coalesce(p_actual, ''), v_hash) <> v_hash then raise exception 'El PIN actual no es correcto.'; end if;
update ajustes set valor = crypt(p_nuevo, gen_salt('bf', 10)) where clave = 'pin_hash';
delete from sesiones_dueno where uid <> auth.uid();
return true;
end $$;

-- Salir: este celular deja de ser dueño
create or replace function public.salir_dueno() returns void
language sql security definer set search_path = public as $$
delete from sesiones_dueno where uid = auth.uid();
$$;

create or replace function public.pin_configurado() returns boolean
language sql stable security definer set search_path = public as $$
select exists (select 1 from ajustes where clave = 'pin_hash');
$$;

revoke all on function public.configurar_pin(text, text) from public;
revoke all on function public.entrar_con_pin(text) from public;
revoke all on function public.cambiar_pin(text, text) from public;
revoke all on function public.salir_dueno() from public;
grant execute on function public.configurar_pin(text, text) to anon, authenticated;
grant execute on function public.entrar_con_pin(text) to authenticated;
grant execute on function public.cambiar_pin(text, text) to authenticated;
grant execute on function public.salir_dueno() to authenticated;
grant execute on function public.pin_configurado() to anon, authenticated;
grant execute on function public.es_dueno() to anon, authenticated;

-- Código de activación de un solo uso (se borra al configurar el PIN)
insert into public.canales (id, token) values ('activacion', upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8))) on conflict (id) do nothing;
