-- Rol de sólo lectura para diagnóstico de soporte ("¿por qué no puede entrar X?").
--
-- Qué crea:
--   * el esquema privado `soporte` (no expuesto por la Data API de Supabase),
--   * el rol `soporte_ro`, que NO tiene ningún permiso sobre `public` ni `auth`,
--   * tres funciones de consulta que devuelven sólo cuentas y asignaciones de docentes.
--
-- Qué NO abre: estudiantes, personas (ahí están el DNI y la fecha de nacimiento de los alumnos),
-- evaluaciones, hashes de contraseña ni tokens. El límite de seguridad es la ausencia de permisos:
-- el rol sólo puede ejecutar estas tres funciones.
--
-- Por qué funciones y no vistas ni permisos directos: las tablas tienen RLS y `auth.users` es de
-- Supabase. Una vista sobre `auth.users` bloquearía futuras migraciones de Supabase Auth (Postgres
-- no deja alterar una columna de la que depende una vista); una función plpgsql no deja dependencia.
-- Las funciones son SECURITY DEFINER: corren con los permisos de quien las crea (`postgres`).
--
-- Cómo correrlo: Supabase (prod) -> SQL Editor, todo el archivo de una vez. Es aditivo e idempotente:
-- no toca ninguna tabla ni fila existente. Este archivo NO contiene la contraseña: se pone aparte
-- (paso 2 de las instrucciones) para que no quede escrita en el repo.
--
-- Vuelta atrás (deja todo como antes):
--   drop schema if exists soporte cascade;
--   drop owned by soporte_ro;
--   drop role if exists soporte_ro;

-- 1) Rol: puede conectarse y nada más. Sin contraseña todavía, así que aún no puede entrar.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'soporte_ro') then
    create role soporte_ro login nosuperuser nocreatedb nocreaterole noinherit nobypassrls connection limit 3;
  end if;
end $$;

-- Frenos adicionales (el rol podría cambiarlos en su sesión; no son el límite de seguridad).
alter role soporte_ro set default_transaction_read_only = on;
alter role soporte_ro set statement_timeout = '15s';

-- 2) Esquema privado.
create schema if not exists soporte;
revoke all on schema soporte from public;
grant usage on schema soporte to soporte_ro;

-- 3) Cuentas: perfil de la app + estado de la cuenta de acceso (Supabase Auth).
--    El full join deja ver los desincronizados: perfil sin cuenta, o cuenta sin perfil.
--    p_buscar filtra por mail, nombre o apellido (sin distinguir mayúsculas); null lista todo.
create or replace function soporte.cuentas(p_buscar text default null)
returns table (
  perfil_id            uuid,
  perfil_email         text,
  nombre               text,
  apellido             text,
  rol                  text,
  escuela_directivo    text,
  perfil_creado        timestamptz,
  auth_id              uuid,
  auth_email           text,
  auth_creado          timestamptz,
  invited_at           timestamptz,
  email_confirmed_at   timestamptz,
  recovery_sent_at     timestamptz,
  last_sign_in_at      timestamptz,
  banned_until         timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query
  select
    p.id::uuid,
    p.email::text,
    p.nombre::text,
    p.apellido::text,
    p.rol::text,
    e.nombre::text,
    p."createdAt"::timestamptz,
    a.id::uuid,
    a.email::text,
    a.created_at::timestamptz,
    a.invited_at::timestamptz,
    a.email_confirmed_at::timestamptz,
    a.recovery_sent_at::timestamptz,
    a.last_sign_in_at::timestamptz,
    a.banned_until::timestamptz
  from public.usuarios p
  full outer join auth.users a on a.id = p.id
  left join public.escuelas e on e.id = p.escuela_id
  where p_buscar is null
     or p.email    ilike '%' || p_buscar || '%'
     or a.email    ilike '%' || p_buscar || '%'
     or p.nombre   ilike '%' || p_buscar || '%'
     or p.apellido ilike '%' || p_buscar || '%'
  order by coalesce(p.email, a.email::text);
end $$;

-- 4) Asignaciones de un docente a escuelas y aulas (activas e históricas).
create or replace function soporte.asignaciones_docente(p_usuario_id uuid)
returns table (
  tipo           text,
  escuela_id     text,
  escuela        text,
  aula_id        uuid,
  sala           text,
  comision       text,
  turno          text,
  fecha_inicio   timestamptz,
  fecha_fin      timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query
  select 'escuela'::text, e.id::text, e.nombre::text, null::uuid, null::text, null::text, null::text,
         pe.fecha_inicio::timestamptz, pe.fecha_fin::timestamptz
  from public."_ProfesoresToEscuelas" pe
  join public.escuelas e on e.id = pe.escuela_id
  where pe.profesor_id = p_usuario_id
  union all
  select 'aula'::text, e.id::text, e.nombre::text, au.id::uuid, s.nombre::text, au.comision::text, au.turno::text,
         pa.fecha_inicio::timestamptz, pa.fecha_fin::timestamptz
  from public."_ProfesoresToAulas" pa
  join public.aulas au on au.id = pa.aula_id
  join public.escuelas e on e.id = au.escuela_id
  left join public.salas s on s.id = au.sala_id
  where pa.profesor_id = p_usuario_id
  order by 1 desc, 8 desc;
end $$;

-- 5) Zona de un encargado de zona.
create or replace function soporte.zona_encargado(p_usuario_id uuid)
returns table (
  zona_id   uuid,
  zona      text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query
  select z.id::uuid, z.nombre::text
  from public.encargados en
  left join public.zonas z on z.id = en.zona_id
  where en.usuario_id = p_usuario_id;
end $$;

-- 6) Permisos: por defecto Postgres deja ejecutar toda función nueva a cualquiera (PUBLIC). Se quita
--    eso y se da sólo a soporte_ro. anon/authenticated/service_role se revocan explícito por si el
--    proyecto tuviera privilegios por defecto configurados.
revoke all on all functions in schema soporte from public, anon, authenticated, service_role;
grant execute on function soporte.cuentas(text)               to soporte_ro;
grant execute on function soporte.asignaciones_docente(uuid)  to soporte_ro;
grant execute on function soporte.zona_encargado(uuid)        to soporte_ro;

-- 7) Verificación: qué puede hacer realmente soporte_ro. Es la única salida que muestra el editor;
--    copiarla entera y pasársela a quien revisa. Lo esperado está en la columna `esperado`.
select * from (
  select 1 as orden, 'atributos del rol' as chequeo,
         format('login=%s super=%s createrole=%s createdb=%s bypassrls=%s inherit=%s',
                rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolinherit) as detalle,
         'login=t y todo lo demás f' as esperado
  from pg_roles where rolname = 'soporte_ro'

  union all
  select 2, 'es miembro de otros roles',
         coalesce(string_agg(r.rolname, ', '), '(ninguno)'), '(ninguno)'
  from pg_auth_members m join pg_roles r on r.oid = m.roleid
  where m.member = (select oid from pg_roles where rolname = 'soporte_ro')

  union all
  select 3, 'tablas/vistas que puede leer (fuera de catálogos del sistema)',
         coalesce(string_agg(n.nspname || '.' || c.relname, ', ' order by n.nspname, c.relname), '(ninguna)'),
         '(ninguna) en public y auth'
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'v', 'm', 'p', 'f')
    and n.nspname not in ('pg_catalog', 'information_schema')
    and n.nspname not like 'pg_toast%'
    and has_any_column_privilege('soporte_ro', c.oid, 'SELECT')

  union all
  select 4, 'tablas que puede MODIFICAR',
         coalesce(string_agg(n.nspname || '.' || c.relname, ', ' order by n.nspname, c.relname), '(ninguna)'),
         '(ninguna)'
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'v', 'm', 'p', 'f')
    and n.nspname not in ('pg_catalog', 'information_schema')
    and n.nspname not like 'pg_toast%'
    and (has_table_privilege('soporte_ro', c.oid, 'INSERT')
      or has_table_privilege('soporte_ro', c.oid, 'UPDATE')
      or has_table_privilege('soporte_ro', c.oid, 'DELETE')
      or has_table_privilege('soporte_ro', c.oid, 'TRUNCATE'))

  union all
  select 5, 'funciones SECURITY DEFINER que puede ejecutar',
         coalesce(string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname, p.proname), '(ninguna)'),
         'sólo las tres de soporte'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where p.prosecdef
    and n.nspname not in ('pg_catalog', 'information_schema')
    and has_schema_privilege('soporte_ro', n.oid, 'USAGE')
    and has_function_privilege('soporte_ro', p.oid, 'EXECUTE')

  union all
  select 6, 'esquemas (no de sistema) donde tiene USAGE',
         coalesce(string_agg(n.nspname, ', ' order by n.nspname), '(ninguno)'),
         'soporte (y los que Supabase da a todos, p. ej. public/extensions)'
  from pg_namespace n
  where n.nspname not in ('pg_catalog', 'information_schema')
    and n.nspname not like 'pg_toast%' and n.nspname not like 'pg_temp%'
    and has_schema_privilege('soporte_ro', n.oid, 'USAGE')

  union all
  select 7, 'esquemas donde puede CREAR objetos',
         coalesce(string_agg(n.nspname, ', ' order by n.nspname), '(ninguno)'), '(ninguno)'
  from pg_namespace n
  where n.nspname not like 'pg_toast%' and n.nspname not like 'pg_temp%'
    and has_schema_privilege('soporte_ro', n.oid, 'CREATE')

  union all
  select 8, 'anon / authenticated pueden usar el esquema soporte',
         format('anon=%s authenticated=%s',
                has_schema_privilege('anon', 'soporte', 'USAGE'),
                has_schema_privilege('authenticated', 'soporte', 'USAGE')),
         'anon=f authenticated=f'

  union all
  select 9, 'anon / authenticated pueden ejecutar soporte.cuentas',
         format('anon=%s authenticated=%s',
                has_function_privilege('anon', 'soporte.cuentas(text)', 'EXECUTE'),
                has_function_privilege('authenticated', 'soporte.cuentas(text)', 'EXECUTE')),
         'anon=f authenticated=f'

  union all
  select 10, 'quien creó las funciones saltea RLS (si no, devuelven vacío)',
         format('owner=%s bypassrls=%s', r.rolname, r.rolbypassrls), 'bypassrls=t'
  from pg_proc p join pg_roles r on r.oid = p.proowner
  where p.oid = 'soporte.cuentas(text)'::regprocedure
) v
order by orden;
