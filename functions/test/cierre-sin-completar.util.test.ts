import { describe, it, expect } from "vitest";
import { hayAreasSinTerminar, normalizarMotivoIncompleta } from "../src/utils/cierre-sin-completar";
import { ValidationError } from "../src/utils/errors";

describe("normalizarMotivoIncompleta", () => {
  it("acepta los dos motivos", () => {
    expect(normalizarMotivoIncompleta({ motivo: "rehuso" })).toBe("rehuso");
    expect(normalizarMotivoIncompleta({ motivo: "no_evaluable" })).toBe("no_evaluable");
  });

  it("null o ausente significa reabrir", () => {
    expect(normalizarMotivoIncompleta({ motivo: null })).toBeNull();
    expect(normalizarMotivoIncompleta({})).toBeNull();
  });

  it.each([{ motivo: "otro" }, { motivo: 1 }, { motivo: "" }, null, "rehuso", ["rehuso"]])(
    "rechaza %j con MOTIVO_INCOMPLETA_INVALIDO",
    (body) => {
      try {
        normalizarMotivoIncompleta(body);
        expect.unreachable("debería haber lanzado");
      } catch (e) {
        expect(e).toBeInstanceOf(ValidationError);
        expect((e as ValidationError).code).toBe("MOTIVO_INCOMPLETA_INVALIDO");
      }
    },
  );
});

describe("hayAreasSinTerminar", () => {
  it("todas aprobadas o desaprobadas: no queda nada por cerrar", () => {
    expect(hayAreasSinTerminar(["A", "D", "A"])).toBe(false);
  });

  it("un área sin empezar o en progreso alcanza", () => {
    expect(hayAreasSinTerminar(["A", "N"])).toBe(true);
    expect(hayAreasSinTerminar(["E"])).toBe(true);
  });
});
