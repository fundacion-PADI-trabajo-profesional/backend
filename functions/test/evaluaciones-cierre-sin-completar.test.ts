import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { createApp } from "../src/server";
import { EvaluacionRepository } from "../src/repositories/evaluacion.repository";
import { mockAuthAs } from "./helpers/auth-mock";

/**
 * PUT /evaluaciones/:id/cierre-sin-completar — cerrar una evaluación que no se puede terminar (ADR 0023).
 */
const app = createApp();

afterEach(() => {
  vi.restoreAllMocks();
});

const area = (estado_id: string) => ({ estado_id });
const EN_PROGRESO = {
  id: "ev-1",
  profesor_id: "docente-1",
  estudiante_id: "s1",
  sala_id: 3,
  aula_id: "aula-1",
  tipo_id: "cierre",
  estado_id: "E",
  motivo_incompleta: null,
  estudiantes: { escuela_id: "esc-a" },
  evaluaciones_estudiante_area: [area("A"), area("D"), area("D"), area("N")],
};
const CERRADA = { ...EN_PROGRESO, estado_id: "D", motivo_incompleta: "rehuso", evaluaciones_estudiante_area: [area("A"), area("D"), area("D"), area("D")] };

function preparar(original: Record<string, unknown> | null = EN_PROGRESO, despues: Record<string, unknown> = CERRADA) {
  const findById = vi.spyOn(EvaluacionRepository, "findById");
  if (original) findById.mockResolvedValueOnce(original as any).mockResolvedValueOnce(despues as any);
  else findById.mockResolvedValue(null);
  return {
    cerrar: vi.spyOn(EvaluacionRepository, "cerrarSinCompletar").mockResolvedValue(undefined),
    reabrir: vi.spyOn(EvaluacionRepository, "reabrir").mockResolvedValue(undefined),
  };
}

const put = (body: unknown = { motivo: "rehuso" }) =>
  request(app).put("/evaluaciones/ev-1/cierre-sin-completar").set("Authorization", "Bearer fake-token").send(body as object);

describe("PUT /evaluaciones/:id/cierre-sin-completar", () => {
  it("sin token → 401", async () => {
    const res = await request(app).put("/evaluaciones/ev-1/cierre-sin-completar").send({ motivo: "rehuso" });
    expect(res.status).toBe(401);
  });

  it("cierra una evaluación en progreso: 200 con la evaluación ya desaprobada y su motivo", async () => {
    mockAuthAs("equipo_padi", "padi-1");
    const { cerrar, reabrir } = preparar();

    const res = await put();

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({ estado_id: "D", motivo_incompleta: "rehuso" });
    expect(cerrar).toHaveBeenCalledWith("ev-1", "rehuso");
    expect(reabrir).not.toHaveBeenCalled();
  });

  it("cierra también una evaluación sin empezar (el chico no vino)", async () => {
    mockAuthAs("equipo_padi", "padi-1");
    const { cerrar } = preparar({ ...EN_PROGRESO, estado_id: "N", evaluaciones_estudiante_area: [area("N"), area("N")] });

    expect((await put({ motivo: "no_evaluable" })).status).toBe(200);
    expect(cerrar).toHaveBeenCalledWith("ev-1", "no_evaluable");
  });

  it("motivo null reabre una evaluación cerrada sin completar", async () => {
    mockAuthAs("equipo_padi", "padi-1");
    const { cerrar, reabrir } = preparar(CERRADA, EN_PROGRESO);

    const res = await put({ motivo: null });

    expect(res.status).toBe(200);
    expect(res.body.data.motivo_incompleta).toBeNull();
    expect(reabrir).toHaveBeenCalledWith("ev-1");
    expect(cerrar).not.toHaveBeenCalled();
  });

  it("motivo null sobre una evaluación normal no toca nada", async () => {
    mockAuthAs("equipo_padi", "padi-1");
    const { cerrar, reabrir } = preparar(EN_PROGRESO, EN_PROGRESO);

    expect((await put({ motivo: null })).status).toBe(200);
    expect(cerrar).not.toHaveBeenCalled();
    expect(reabrir).not.toHaveBeenCalled();
  });

  it("se puede cambiar el motivo de una evaluación ya cerrada sin completar", async () => {
    mockAuthAs("equipo_padi", "padi-1");
    const { cerrar } = preparar(CERRADA, { ...CERRADA, motivo_incompleta: "no_evaluable" });

    expect((await put({ motivo: "no_evaluable" })).status).toBe(200);
    expect(cerrar).toHaveBeenCalledWith("ev-1", "no_evaluable");
  });

  it("evaluación con todas las áreas terminadas → 400 EVALUACION_YA_COMPLETA y no cambia nada", async () => {
    mockAuthAs("equipo_padi", "padi-1");
    const { cerrar } = preparar({ ...EN_PROGRESO, estado_id: "D", evaluaciones_estudiante_area: [area("A"), area("D")] });

    const res = await put();

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("EVALUACION_YA_COMPLETA");
    expect(cerrar).not.toHaveBeenCalled();
  });

  it("motivo fuera de la lista → 400 MOTIVO_INCOMPLETA_INVALIDO", async () => {
    mockAuthAs("equipo_padi", "padi-1");
    const { cerrar } = preparar();

    const res = await put({ motivo: "se_fue" });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe("MOTIVO_INCOMPLETA_INVALIDO");
    expect(cerrar).not.toHaveBeenCalled();
  });

  it("evaluación inexistente → 404", async () => {
    mockAuthAs("equipo_padi", "padi-1");
    const { cerrar } = preparar(null);

    expect((await put()).status).toBe(404);
    expect(cerrar).not.toHaveBeenCalled();
  });

  it("docente dueña → 200; docente ajena sin esa aula → 403 y no cierra", async () => {
    mockAuthAs("docente", "docente-1");
    preparar();
    expect((await put()).status).toBe(200);
    vi.restoreAllMocks();

    mockAuthAs("docente", "docente-2");
    const { cerrar } = preparar();
    const res = await put();
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
    expect(cerrar).not.toHaveBeenCalled();
  });

  it("director de otra escuela → 403", async () => {
    mockAuthAs("director", "dir-1", { escuela_id: "esc-b" });
    const { cerrar } = preparar();

    expect((await put()).status).toBe(403);
    expect(cerrar).not.toHaveBeenCalled();
  });

  it("alumno dado de baja → 403: sus evaluaciones son de solo lectura", async () => {
    mockAuthAs("equipo_padi", "padi-1");
    const { cerrar, reabrir } = preparar({ ...EN_PROGRESO, estudiantes: { escuela_id: "esc-a", fecha_baja: new Date("2026-10-01") } });

    expect((await put()).status).toBe(403);
    expect(cerrar).not.toHaveBeenCalled();
    expect(reabrir).not.toHaveBeenCalled();
  });
});
