/**
 * El mail identifica a la persona sin distinguir mayúsculas ni espacios alrededor.
 *
 * Los perfiles se guardan en minúscula (igual que Supabase Auth), así que todo lo que busca o guarda por
 * mail lo normaliza primero. Sin esto, quien escribe "Docente@padi.com" (el teclado pone la mayúscula sola)
 * recibe "Este correo no está registrado" al pedir recuperar la contraseña.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/server";
import { AuthService } from "../src/services/auth.service";
import { AdminService } from "../src/services/admin.service";
import { normalizarEmail } from "../src/utils/email";
import * as supabaseClient from "../src/config/supabaseClient";
import * as prismaClient from "../src/config/prismaClient";

const app = createApp();
const PERFIL = { id: "u-1", email: "docente@padi.com", nombre: "Ana", apellido: "Pérez", rol: "docente" };

/** Supabase falso cuya tabla `usuarios` sólo encuentra el perfil si se busca por el mail exacto, como la real. */
function mockSupabase() {
  const eq = vi.fn();
  const insert = vi.fn().mockResolvedValue({ error: null });
  const builder: any = {
    select: vi.fn().mockReturnThis(),
    insert,
    eq: (columna: string, valor: string) => {
      eq(columna, valor);
      builder._encontrado = columna === "email" && valor === PERFIL.email;
      return builder;
    },
    maybeSingle: vi.fn().mockImplementation(async () => ({ data: builder._encontrado ? PERFIL : null, error: null })),
  };
  const resetPasswordForEmail = vi.fn().mockResolvedValue({ error: null });
  const inviteUserByEmail = vi.fn().mockResolvedValue({ data: { user: { id: "nuevo-id" } }, error: null });
  const getUserById = vi.fn().mockResolvedValue({ data: { user: { id: "u-1", last_sign_in_at: null } }, error: null });
  vi.spyOn(supabaseClient, "getSupabase").mockReturnValue({
    auth: { resetPasswordForEmail, admin: { inviteUserByEmail, getUserById } },
    from: vi.fn().mockReturnValue(builder),
  } as any);
  return { eq, insert, resetPasswordForEmail, inviteUserByEmail };
}

afterEach(() => vi.restoreAllMocks());

describe("normalizarEmail", () => {
  it("pasa a minúscula y saca los espacios de alrededor", () => {
    expect(normalizarEmail("  Docente@PADI.com ")).toBe("docente@padi.com");
    expect(normalizarEmail("docente@padi.com")).toBe("docente@padi.com");
  });

  it("lo que no es texto queda vacío", () => {
    expect(normalizarEmail(undefined)).toBe("");
    expect(normalizarEmail(null)).toBe("");
    expect(normalizarEmail(42)).toBe("");
  });
});

describe("recuperar contraseña con el mail escrito distinto a como se guardó", () => {
  it.each(["Docente@padi.com", "DOCENTE@PADI.COM", " docente@padi.com ", "docente@padi.com\n"])(
    "sendPasswordResetEmail(%j) encuentra el perfil y manda el correo a la dirección guardada",
    async (escrito) => {
      const m = mockSupabase();

      await expect(AuthService.sendPasswordResetEmail(escrito)).resolves.toEqual({ message: "Correo de recuperación enviado exitosamente." });

      expect(m.eq).toHaveBeenCalledWith("email", "docente@padi.com");
      expect(m.resetPasswordForEmail).toHaveBeenCalledWith("docente@padi.com", expect.anything());
    },
  );

  it("POST /auth/reset-password-request con mayúscula inicial → 200, no 'EMAIL_NOT_REGISTERED'", async () => {
    const m = mockSupabase();

    const res = await request(app).post("/auth/reset-password-request").send({ email: "Docente@padi.com" });

    expect(res.status).toBe(200);
    expect(m.resetPasswordForEmail).toHaveBeenCalled();
  });

  it("un mail que de verdad no está sigue respondiendo EMAIL_NOT_REGISTERED", async () => {
    mockSupabase();
    await expect(AuthService.sendPasswordResetEmail("otra@padi.com")).rejects.toThrow("EMAIL_NOT_REGISTERED");
  });

  it("POST /auth/reset-password-request con un email que no es texto → 400, no 500", async () => {
    mockSupabase();
    const res = await request(app).post("/auth/reset-password-request").send({ email: { $ne: "" } });
    expect(res.status).toBe(400);
  });
});

describe("reenviar invitación con el mail escrito distinto a como se guardó", () => {
  it("reenviarInvitacionPorEmail('Docente@PADI.com') encuentra la cuenta pendiente y reenvía", async () => {
    const m = mockSupabase();

    await expect(AuthService.reenviarInvitacionPorEmail("Docente@PADI.com")).resolves.toBe("enviada");

    expect(m.eq).toHaveBeenCalledWith("email", "docente@padi.com");
    expect(m.inviteUserByEmail).toHaveBeenCalledWith("docente@padi.com", expect.anything());
  });
});

describe("alta de usuario", () => {
  it("createUser guarda el perfil con el mail en minúscula y sin espacios, igual que lo guarda Auth", async () => {
    const m = mockSupabase();
    vi.spyOn(prismaClient, "withRLSContextAsAdmin").mockImplementation(async (fn: any) =>
      fn({ personas: { create: vi.fn().mockResolvedValue({ id: "p-1" }) }, profesores: { create: vi.fn().mockResolvedValue({}) } }),
    );

    const creado = await AdminService.createUser({ nombre: "Nora", apellido: "Paz", email: " Nueva@Padi.com ", rol: "docente" });

    expect(m.inviteUserByEmail).toHaveBeenCalledWith("nueva@padi.com", expect.anything());
    expect(m.insert).toHaveBeenCalledWith(expect.objectContaining({ email: "nueva@padi.com" }));
    expect(creado.email).toBe("nueva@padi.com");
  });
});
