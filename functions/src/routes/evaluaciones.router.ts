import { Router } from "express";
import {
    createEvaluacion,
    getEvaluaciones,
    getEvaluacionById,
    deleteEvaluacion,
    getPreguntasDeArea,
    guardarRespuestasArea,
    patchEvaluacionTipo,
    putDatosEvaluador,
    putCierreSinCompletar
} from "../controllers/evaluaciones.controller";

/**
 * Crea el router de evaluaciones y su flujo de respuestas por área.
 *
 * @remarks
 * Las rutas de este router requieren JWT válido. Los controles de acceso
 * por rol (director, docente, encargado zona, equipo padi) se aplican dentro de
 * cada controlador, ya que la lógica de filtrado es específica por endpoint.
 *
 * Rutas expuestas:
 * - `POST   /evaluaciones` — crea una nueva evaluación para un estudiante.
 * - `GET    /evaluaciones` — lista evaluaciones con filtros opcionales por rol.
 * - `GET    /evaluaciones/:id` — retorna el detalle completo de una evaluación.
 * - `PUT    /evaluaciones/:id/datos-evaluador` — guarda las "Preguntas para el evaluador"
 *   (sesiones, tratamiento, CUD, observaciones); no afecta puntajes.
 * - `PUT    /evaluaciones/:id/cierre-sin-completar` — cierra como desaprobada una evaluación que no se
 *   puede terminar (el chico se rehusó o no se lo pudo evaluar), o la reabre (ADR 0023).
 * - `DELETE /evaluaciones/:id` — elimina una evaluación y sus datos dependientes.
 * - `GET    /evaluaciones/:id/areas/:areaId/preguntas` — retorna las preguntas de un área
 *   junto con las respuestas previas del evaluador.
 * - `POST   /evaluaciones/:id/respuestas` — guarda las respuestas de un área y recalcula
 *   el estado y puntaje.
 *
 * @returns Router de Express configurado con las rutas de evaluaciones.
 */
export function createEvaluacionesRouter() {
    const router = Router();

    router.post("/evaluaciones", createEvaluacion);
    router.get("/evaluaciones", getEvaluaciones);
    router.get("/evaluaciones/:id", getEvaluacionById);
    router.patch("/evaluaciones/:id", patchEvaluacionTipo);
    router.put("/evaluaciones/:id/datos-evaluador", putDatosEvaluador);
    router.put("/evaluaciones/:id/cierre-sin-completar", putCierreSinCompletar);
    router.delete("/evaluaciones/:id", deleteEvaluacion);
    //endpoints para preguntas y respuestas de áreas específicas dentro de una evaluación
    router.get("/evaluaciones/:id/areas/:areaId/preguntas", getPreguntasDeArea);
    router.post("/evaluaciones/:id/respuestas", guardarRespuestasArea);

    return router;
}
