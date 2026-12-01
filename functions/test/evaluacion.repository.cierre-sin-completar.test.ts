import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Prisma falso con una evaluación de tres áreas (ADR 0023):
 * - SM: una pauta, respondida bien → aprobada.
 * - CG: dos pautas, una sola respondida → en progreso.
 * - SE: una pauta, sin respuestas → sin empezar.
 */
const { tx, db } = vi.hoisted(() => {
  const db = {
    evaluacion: { id: "ev-1", sala_id: 3, estudiante_id: "est-1", estado_id: "E", motivo_incompleta: null as string | null },
    areas: [] as { id: string; area_id: string; estado_id: string; puntaje: number }[],
    filas: [] as { id: string; evaluaciones_area_id: string; pregunta_id: string; respuesta: number | null }[],
    /** Puntos con los que aprueba cualquier área; null = 60% del total. */
    apruebaCon: null as number | null,
  };
  const catalogo = [
    { id: "sm1", area_id: "SM", numero: 1 }, { id: "cg1", area_id: "CG", numero: 1 },
    { id: "cg2", area_id: "CG", numero: 2 }, { id: "se1", area_id: "SE", numero: 1 },
  ].map((p) => ({ ...p, sala_id: 3, activa: true, puntaje: 1, puntaje_invertido: false, minimo_aprobacion: null }));
  const cumple = (fila: Record<string, any>, where: Record<string, any> = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (k === "OR") return true;
      if (v && typeof v === "object" && "notIn" in v) return !v.notIn.includes(fila[k]);
      if (v && typeof v === "object" && "in" in v) return v.in.includes(fila[k]);
      return fila[k] === v;
    });
  const tx = {
    evaluacionEstudiante: {
      findUnique: async () => ({ ...db.evaluacion }),
      update: async ({ data }: any) => { Object.assign(db.evaluacion, data); return {}; },
    },
    estudiantes: { findUnique: async () => ({ fecha_baja: null }) },
    evaluacionesEstudianteArea: {
      findFirst: async ({ where }: any) => db.areas.find((a) => a.area_id === where.area_id) ?? null,
      findMany: async () => db.areas.map((a) => ({ ...a })),
      update: async ({ where, data }: any) => { Object.assign(db.areas.find((a) => a.id === where.id)!, data); return {}; },
      updateMany: async ({ where, data }: any) => {
        const { evaluacion_estudiante_id: _ev, ...resto } = where;
        const tocadas = db.areas.filter((a) => cumple(a, resto));
        tocadas.forEach((a) => Object.assign(a, data));
        return { count: tocadas.length };
      },
    },
    evaluacionesEstudianteAreaPreguntas: {
      findFirst: async ({ where }: any) => db.filas.find((f) => cumple(f, where)) ?? null,
      findMany: async ({ where }: any) => db.filas.filter((f) => cumple(f, where)),
      update: async ({ where, data }: any) => { Object.assign(db.filas.find((f) => f.id === where.id)!, { respuesta: data.respuesta }); return {}; },
      create: async ({ data }: any) => { db.filas.push({ id: `r${db.filas.length}`, evaluaciones_area_id: data.evaluaciones_area_id, pregunta_id: data.pregunta_id, respuesta: data.respuesta }); return {}; },
    },
    preguntas: { findMany: async ({ where }: any) => catalogo.filter((p) => p.area_id === where.area_id) },
    reglasAprobacion: { findFirst: async () => (db.apruebaCon === null ? null : { aprueba_con: db.apruebaCon, puntaje_total: null }) },
  };
  return { tx, db };
});

vi.mock("../src/config/prismaClient", () => ({
  withRLSContext: async (fn: (t: unknown) => unknown) => fn(tx),
  withRLSContextAsAdmin: async (fn: (t: unknown) => unknown) => fn(tx),
  getPrisma: () => tx,
}));

import { EvaluacionRepository } from "../src/repositories/evaluacion.repository";

const estados = () => Object.fromEntries(db.areas.map((a) => [a.area_id, a.estado_id]));

beforeEach(() => {
  db.evaluacion.estado_id = "E";
  db.evaluacion.motivo_incompleta = null;
  db.apruebaCon = null;
  db.areas = [
    { id: "a-sm", area_id: "SM", estado_id: "A", puntaje: 1 },
    { id: "a-cg", area_id: "CG", estado_id: "E", puntaje: 1 },
    { id: "a-se", area_id: "SE", estado_id: "N", puntaje: 0 },
  ];
  db.filas = [
    { id: "r0", evaluaciones_area_id: "a-sm", pregunta_id: "sm1", respuesta: 1 },
    { id: "r1", evaluaciones_area_id: "a-cg", pregunta_id: "cg1", respuesta: 1 },
  ];
});

describe("cerrarSinCompletar", () => {
  it("lo que falta responder cuenta como no logrado: si con lo cargado ya alcanza, el área queda aprobada", async () => {
    db.apruebaCon = 1; // CG tiene 1 pauta lograda de 2 y con 1 aprueba; SE no tiene nada

    await EvaluacionRepository.cerrarSinCompletar("ev-1", "rehuso");

    expect(estados()).toEqual({ SM: "A", CG: "A", SE: "D" });
    expect(db.evaluacion).toMatchObject({ estado_id: "D", motivo_incompleta: "rehuso" });
  });

  it("desaprueba las áreas sin terminar que no alcanzan, conserva su puntaje y no inventa respuestas", async () => {
    await EvaluacionRepository.cerrarSinCompletar("ev-1", "rehuso");

    expect(estados()).toEqual({ SM: "A", CG: "D", SE: "D" });
    expect(db.areas.find((a) => a.area_id === "CG")!.puntaje).toBe(1);
    expect(db.evaluacion).toMatchObject({ estado_id: "D", motivo_incompleta: "rehuso" });
    expect(db.filas).toHaveLength(2);
  });
});

describe("reabrir", () => {
  it("devuelve cada área al estado que dicen sus respuestas: sin respuestas vuelve a N, no a E", async () => {
    await EvaluacionRepository.cerrarSinCompletar("ev-1", "no_evaluable");
    await EvaluacionRepository.reabrir("ev-1");

    expect(estados()).toEqual({ SM: "A", CG: "E", SE: "N" });
    expect(db.evaluacion).toMatchObject({ estado_id: "E", motivo_incompleta: null });
  });

  it("un área con filas pero todas sin responder también vuelve a N", async () => {
    db.filas.push({ id: "r2", evaluaciones_area_id: "a-se", pregunta_id: "se1", respuesta: null });
    await EvaluacionRepository.cerrarSinCompletar("ev-1", "rehuso");
    await EvaluacionRepository.reabrir("ev-1");

    expect(estados().SE).toBe("N");
  });
});

describe("saveRespuestas sobre una evaluación cerrada sin completar", () => {
  it("la reabre: borra el motivo y recalcula todas las áreas, no sólo la guardada", async () => {
    await EvaluacionRepository.cerrarSinCompletar("ev-1", "rehuso");

    const r = await EvaluacionRepository.saveRespuestas("ev-1", "CG", [{ id: "cg2", answer: 0 }]);

    expect(estados()).toEqual({ SM: "A", CG: "D", SE: "N" });
    expect(db.evaluacion).toMatchObject({ estado_id: "E", motivo_incompleta: null });
    expect(r.area).toMatchObject({ areaId: "CG", estado: "D", puntaje: 1, totalPreguntas: 2 });
    expect(r.evaluacion).toEqual({ id: "ev-1", estado: "E" });
  });

  it("si con esa carga quedan todas las áreas completas, la evaluación cierra con su resultado real", async () => {
    await EvaluacionRepository.cerrarSinCompletar("ev-1", "rehuso");
    await EvaluacionRepository.saveRespuestas("ev-1", "CG", [{ id: "cg2", answer: 1 }]);
    const r = await EvaluacionRepository.saveRespuestas("ev-1", "SE", [{ id: "se1", answer: 1 }]);

    expect(estados()).toEqual({ SM: "A", CG: "A", SE: "A" });
    expect(r.evaluacion.estado).toBe("A");
    expect(db.evaluacion.motivo_incompleta).toBeNull();
  });

  it("sin motivo se comporta como siempre: recalcula sólo el área guardada", async () => {
    const r = await EvaluacionRepository.saveRespuestas("ev-1", "CG", [{ id: "cg2", answer: 1 }]);

    expect(estados()).toEqual({ SM: "A", CG: "A", SE: "N" });
    expect(r.evaluacion.estado).toBe("E");
  });
});
