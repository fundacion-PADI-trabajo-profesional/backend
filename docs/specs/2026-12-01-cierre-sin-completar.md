# Cerrar una evaluación sin completar — backend (1/12/2026)

Spec completa en `frontend/docs/specs/2026-12-01-cierre-sin-completar.md`; decisiones en ADR 0023.

- Columna nullable `evaluaciones_estudiante.motivo_incompleta` (`rehuso` | `no_evaluable`).
  SQL: `scripts/sql/2026-12-01-cierre-sin-completar.sql`. **Correr en producción antes de desplegar**: `findById` y los
  listados usan `include`, así que sin la columna fallan todas las consultas de evaluaciones.
- `PUT /evaluaciones/:id/cierre-sin-completar` body `{ motivo }` (router → `putCierreSinCompletar` →
  `EvaluacionService.cerrarSinCompletar` → `EvaluacionRepository.cerrarSinCompletar` / `reabrir`).
  Validación y regla en `src/utils/cierre-sin-completar.ts`.
- No hay estado nuevo: las áreas sin terminar quedan `D` y la evaluación `D`; estadísticas y reportes no se tocaron.
- `saveRespuestas` sobre una evaluación con motivo la reabre (`recalcularDesdeRespuestas`: todas las áreas, sin
  respuestas → `N`, borra el motivo).
- Los permisos de modificación (compartidos con `datos-evaluador`) están en `EvaluacionService.evaluacionModificable`.
- Tests: `test/cierre-sin-completar.util.test.ts`, `test/evaluacion.repository.cierre-sin-completar.test.ts`,
  `test/evaluaciones-cierre-sin-completar.test.ts`, contrato en `test/contracts/`.
- El test de contrato lee `frontend/src/api/evaluaciones.ts` y `frontend/src/utils/cierreSinCompletar.ts`: mergear el frontend primero.
