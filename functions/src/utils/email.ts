/**
 * Forma única de un mail para buscarlo o guardarlo: sin espacios alrededor y en minúscula.
 *
 * Supabase Auth guarda los mails en minúscula y compara sin distinguir mayúsculas; la tabla `usuarios`
 * compara exacto. Todo lo que busca o guarda un mail en `usuarios` pasa primero por acá, para que
 * "Docente@padi.com" (el teclado del celular pone la mayúscula) y "docente@padi.com" sean la misma persona.
 *
 * @returns el mail normalizado, o `""` si el valor no es texto.
 */
export function normalizarEmail(valor: unknown): string {
  return typeof valor === "string" ? valor.trim().toLowerCase() : "";
}
