-- Cierre de una evaluación sin completar (ADR 0023).
-- Correr ANTES de desplegar el backend: el detalle y los listados de evaluaciones traen todas las
-- columnas de evaluaciones_estudiante, así que sin ésta TODAS las consultas de evaluaciones fallan.
-- Es aditivo e idempotente: columna nullable, sin valor por defecto, no toca filas existentes.
-- Vuelta atrás: alter table evaluaciones_estudiante drop column motivo_incompleta;
--   (las evaluaciones cerradas sin completar quedan como desaprobadas comunes).

alter table evaluaciones_estudiante
  add column if not exists motivo_incompleta varchar;

-- null = evaluación normal; 'rehuso' = se rehusó a participar; 'no_evaluable' = no se pudo evaluar (inasistencias).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'evaluaciones_estudiante_motivo_incompleta_check') then
    alter table evaluaciones_estudiante
      add constraint evaluaciones_estudiante_motivo_incompleta_check
      check (motivo_incompleta is null or motivo_incompleta in ('rehuso', 'no_evaluable'));
  end if;
end $$;

-- Verificación (debe devolver 1 fila):
-- select column_name, data_type from information_schema.columns
--  where table_name = 'evaluaciones_estudiante' and column_name = 'motivo_incompleta';
