/**
 * Cierre de una evaluación sin completar (ADR 0023): cuando al chico no se lo puede terminar de
 * evaluar, la evaluación se cierra como desaprobada y se guarda el motivo en `motivo_incompleta`.
 *
 * No es un estado nuevo: los estados siguen siendo N/E/A/D, así las estadísticas y los reportes
 * (que filtran A y D) cuentan estas evaluaciones como desaprobadas sin enterarse del motivo.
 * `null` significa "evaluación normal".
 */
import { ValidationError } from "./errors";

export const MOTIVOS_INCOMPLETA = ["rehuso", "no_evaluable"] as const;
export type MotivoIncompleta = (typeof MOTIVOS_INCOMPLETA)[number];

/**
 * Valida el body de `PUT /evaluaciones/:id/cierre-sin-completar`.
 *
 * @returns el motivo, o `null` (también si no viene) para reabrir la evaluación.
 * @throws ValidationError (`MOTIVO_INCOMPLETA_INVALIDO`)
 */
export function normalizarMotivoIncompleta(body: unknown): MotivoIncompleta | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("Cuerpo inválido: se esperaba un objeto", "MOTIVO_INCOMPLETA_INVALIDO");
  }
  const motivo = (body as Record<string, unknown>).motivo;
  if (motivo === undefined || motivo === null) return null;
  if (typeof motivo !== "string" || !(MOTIVOS_INCOMPLETA as readonly string[]).includes(motivo)) {
    throw new ValidationError(
      `motivo inválido: debe ser ${MOTIVOS_INCOMPLETA.join(", ")} o null`,
      "MOTIVO_INCOMPLETA_INVALIDO",
    );
  }
  return motivo as MotivoIncompleta;
}

/** Un área terminó cuando quedó aprobada o desaprobada. */
export function areaTerminada(estadoId: string | null | undefined): boolean {
  return estadoId === "A" || estadoId === "D";
}

/** Si queda algo por cerrar: alguna área sin empezar o en progreso. */
export function hayAreasSinTerminar(estados: (string | null | undefined)[]): boolean {
  return estados.some((e) => !areaTerminada(e));
}
