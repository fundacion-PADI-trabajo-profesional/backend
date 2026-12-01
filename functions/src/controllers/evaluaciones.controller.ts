import { Request, Response } from "express";
import { EvaluacionService } from "../services/evaluaciones.service";
import { commonResponse } from "../interfaces/common-response.interface";
import { AuthenticatedRequest } from "../middlewares/auth.middleware";
import { withRLSContext } from "../config/prismaClient";
import { AuthorizationError, NotFoundError, TipoDuplicadoError, ValidationError } from "../utils/errors";
import { escuelaEnAlcance } from "../services/alcance.service";

const service = new EvaluacionService();

/**
 * Crea una nueva instancia de evaluación para un estudiante.
 *
 * `POST /evaluaciones`
 *
 * @param req - Request autenticado. Body: datos de la evaluación (estudiante, tipo, área, etc.).
 * @param res - `201` con la evaluación creada, `400` si la creación falla.
 */
export async function createEvaluacion(req: AuthenticatedRequest, res: Response) {
  try {
    const user = { id: req.user!.id, rol: req.user!.rol };

    const data = await service.createEvaluacion(req.body, user);
    res.status(201).json(commonResponse(true, "Evaluación creada con éxito", data));
  } catch (error: any) {
    if (error instanceof TipoDuplicadoError) {
      return res.status(400).json(respuestaTipoDuplicado(error));
    }
    if (error instanceof ValidationError) {
      return res.status(400).json(commonResponse(false, error.message, null, { code: error.code, description: error.message }));
    }
    const message = error.message || "Error al crear evaluación";
    res.status(400).json(commonResponse(false, message, null, { code: "CREATE_ERROR" }));
  }
}

/** 400 de duplicado: el código fijo y la evaluación existente en `error.details` para que el cliente pueda enlazarla. */
function respuestaTipoDuplicado(error: TipoDuplicadoError) {
  return commonResponse(false, error.message, null, {
    code: error.code,
    description: error.message,
    details: { evaluacion_existente: error.evaluacionExistente },
  });
}

/**
 * Lista evaluaciones con filtros opcionales, aplicando restricciones por rol.
 *
 * @remarks
 * Las restricciones de acceso son estrictas:
 * - **Director**: solo ve evaluaciones de su escuela (forzado desde el token).
 * - **Encargado de zona**: solo ve evaluaciones de escuelas en su zona.
 * - **Docente**: ve las evaluaciones de sus aulas activas más las que él tomó; `profesorId` se ignora.
 * - **Admin**: ve todas las evaluaciones.
 *
 * `GET /evaluaciones`
 *
 * @param req - Request autenticado. Query: `estudianteId?`, `profesorId?`, `salaId?`, `tipoId?`, `estadoId?`, `escuela_id?`.
 * @param res - `200` con el array de evaluaciones filtradas, `400` si faltan filtros, `500` error interno.
 */
export async function getEvaluaciones(req: AuthenticatedRequest, res: Response) {
  try {
    const { estudianteId, profesorId, salaId, tipoId, estadoId, escuela_id } = req.query;
    const { rol, id: userId, escuela_id: userEscuelaId } = req.user!;

    const filters = {
      estudianteId: typeof estudianteId === "string" ? estudianteId : undefined,
      profesorId: typeof profesorId === "string" ? profesorId : undefined,
      salaId: typeof salaId === "string" ? Number(salaId) : undefined,
      tipoId: typeof tipoId === "string" ? tipoId : undefined,
      estadoId: typeof estadoId === "string" ? estadoId : undefined,
      escuelaId: typeof escuela_id === "string" ? escuela_id : undefined,
    };

    let data;
    if (rol === "director") {
      const escuelaDirector = req.user!.escuela_id;
      if (!escuelaDirector) {
        return res
          .status(400)
          .json(commonResponse(false, "Usted no tiene una escuela asignada.", null, { code: "VALIDATION_ERROR" }));
      }
      filters.escuelaId = escuelaDirector;
    }

    if (rol === "encargado_zona") {
      const encargado = await withRLSContext(async (tx) => {
        return tx.encargados.findUnique({
          where: { usuario_id: userId },
          include: { zona: { include: { escuelas: { select: { id: true } } } } },
        });
      });
      const escuelasDeZona: string[] = encargado?.zona?.escuelas.map((e: any) => e.id) ?? [];

      if (filters.escuelaId) {
        if (!escuelasDeZona.includes(filters.escuelaId)) {
          return res.status(403).json(commonResponse(false,
            "No tienes permisos para ver evaluaciones de esa escuela.", null));
        }
      } else {
        (filters as any).escuelaIds = escuelasDeZona;
      }
    }

    if (rol === "docente") {
      // El docente puede ver evaluaciones de alumnos de sus aulas activas (no solo las que él tomó).
      const profesorAulas = await withRLSContext(async (tx) => {
        return tx.profesoresAulas.findMany({
          where: { profesor_id: userId, fecha_fin: null },
          select: { aula_id: true },
        });
      });
      const aulaIds = profesorAulas.map((pa: any) => pa.aula_id);
      if (aulaIds.length === 0) {
        // Sin aulas asignadas: solo ve sus propias evaluaciones
        filters.profesorId = userId;
      } else {
        // El alcance del docente lo decide el servidor: se descarta el `profesorId` de la query
        // (combinado con AND dejaba ver solo las propias) y se listan las de sus aulas más las que él tomó.
        filters.profesorId = undefined;
        (filters as any).aulaIds = aulaIds;
        (filters as any).incluirPropiasDe = userId;
      }
    }
    data = await service.listWithFilters(filters);

    res.status(200).json(commonResponse(true, "ok", data));
  } catch (error: any) {
    res.status(500).json(commonResponse(false, error.message, null, { code: "INTERNAL_ERROR" }));
  }
}

/**
 * Retorna el detalle completo de una evaluación por su ID, con verificación de permisos por rol.
 *
 * @remarks
 * - **Docente**: solo puede ver sus propias evaluaciones.
 * - **Director**: solo puede ver evaluaciones de su escuela.
 * - **Encargado de zona**: solo puede ver evaluaciones de escuelas en su zona.
 *
 * `GET /evaluaciones/:id`
 *
 * @param req - Request autenticado. Param: `id` de la evaluación.
 * @param res - `200` con el detalle, `403` sin permisos, `404` si no existe.
 */
export async function getEvaluacionById(req: AuthenticatedRequest, res: Response) {
  try {
    const { rol, id: userId, escuela_id: userEscuelaId } = req.user!;
    const data = await service.getDetalle(req.params.id);

    // Docente: puede ver evaluaciones de sus propias aulas activas (no solo las que él tomó)
    if (rol === "docente" && data.profesor_id !== userId) {
      const aulaEvaluacion = (data as any).aula_id;
      if (!aulaEvaluacion) {
        return res.status(403).json(commonResponse(false, "No tienes permisos para ver esta evaluación.", null));
      }
      const asignacion = await withRLSContext(async (tx) => {
        return tx.profesoresAulas.findFirst({
          where: { profesor_id: userId, aula_id: aulaEvaluacion, fecha_fin: null },
        });
      });
      if (!asignacion) {
        return res.status(403).json(commonResponse(false, "No tienes permisos para ver esta evaluación.", null));
      }
    }
    // Director y encargado: solo evaluaciones de su escuela / de escuelas de su zona (ADR 0015).
    const escuelaEvaluacion = (data as any).estudiantes?.escuela_id ?? (data as any).escuela_id;
    if (!(await escuelaEnAlcance({ id: userId, rol, escuela_id: userEscuelaId }, escuelaEvaluacion))) {
      return res.status(403).json(commonResponse(false, "No tienes permisos para ver esta evaluación.", null));
    }

    res.status(200).json(commonResponse(true, "ok", data));
  } catch (error: any) {
    res.status(404).json(commonResponse(false, "Evaluación no encontrada", null));
  }
}


/**
 * Cambia solo el tipo (inicial/cierre) de una evaluación. Body: `{ tipo_id }`; cualquier otro campo se ignora.
 *
 * @remarks
 * - 200 con la evaluación completa (misma forma que `GET /evaluaciones/:id`).
 * - 400 `TIPO_INVALIDO` o `TIPO_DUPLICADO` (con `error.details.evaluacion_existente`).
 * - 403 fuera de alcance (docente ajena, director/encargado de otra escuela/zona). 404 si no existe.
 */
export async function patchEvaluacionTipo(req: AuthenticatedRequest, res: Response) {
  try {
    const { id: userId, rol, escuela_id } = req.user!;
    const data = await service.cambiarTipo(req.params.id, req.body?.tipo_id, { id: userId, rol, escuela_id });
    res.status(200).json(commonResponse(true, "Tipo de evaluación actualizado", data));
  } catch (error: any) {
    if (error instanceof TipoDuplicadoError) {
      return res.status(400).json(respuestaTipoDuplicado(error));
    }
    if (error instanceof ValidationError) {
      return res.status(400).json(commonResponse(false, error.message, null, { code: error.code, description: error.message }));
    }
    if (error instanceof AuthorizationError) {
      return res.status(403).json(commonResponse(false, error.message, null, { code: "FORBIDDEN", description: error.message }));
    }
    if (error instanceof NotFoundError) {
      return res.status(404).json(commonResponse(false, error.message, null, { code: "NOT_FOUND" }));
    }
    res.status(500).json(commonResponse(false, error?.message || "Error al cambiar el tipo de la evaluación", null, { code: "INTERNAL_ERROR" }));
  }
}

/**
 * Guarda las "Preguntas para el evaluador" de una evaluación (ADR 0020).
 *
 * `PUT /evaluaciones/:id/datos-evaluador`
 *
 * Body: `{ sesiones_completadas, en_tratamiento, tiene_cud, observaciones }` (todos opcionales; lo que no
 * viene queda en null). `sesiones_completadas` sólo se guarda en evaluaciones de cierre.
 *
 * - 200 con la evaluación actualizada (misma forma que `GET /evaluaciones/:id`).
 * - 400 `DATOS_EVALUADOR_INVALIDOS`. 403 fuera de alcance. 404 si no existe.
 */
export async function putDatosEvaluador(req: AuthenticatedRequest, res: Response) {
  try {
    const { id: userId, rol, escuela_id } = req.user!;
    const data = await service.guardarDatosEvaluador(req.params.id, req.body, { id: userId, rol, escuela_id });
    res.status(200).json(commonResponse(true, "Datos del evaluador guardados", data));
  } catch (error: any) {
    if (error instanceof ValidationError) {
      return res.status(400).json(commonResponse(false, error.message, null, { code: error.code, description: error.message }));
    }
    if (error instanceof AuthorizationError) {
      return res.status(403).json(commonResponse(false, error.message, null, { code: "FORBIDDEN", description: error.message }));
    }
    if (error instanceof NotFoundError) {
      return res.status(404).json(commonResponse(false, error.message, null, { code: "NOT_FOUND" }));
    }
    res.status(500).json(commonResponse(false, error?.message || "Error al guardar los datos del evaluador", null, { code: "INTERNAL_ERROR" }));
  }
}

/**
 * Cierra como desaprobada una evaluación que no se puede terminar, o la reabre (ADR 0023).
 *
 * `PUT /evaluaciones/:id/cierre-sin-completar`
 *
 * Body: `{ motivo }` con `"rehuso"`, `"no_evaluable"` o `null` (reabrir).
 *
 * - 200 con la evaluación actualizada (misma forma que `GET /evaluaciones/:id`).
 * - 400 `MOTIVO_INCOMPLETA_INVALIDO` o `EVALUACION_YA_COMPLETA`. 403 fuera de alcance. 404 si no existe.
 */
export async function putCierreSinCompletar(req: AuthenticatedRequest, res: Response) {
  try {
    const { id: userId, rol, escuela_id } = req.user!;
    const data = await service.cerrarSinCompletar(req.params.id, req.body, { id: userId, rol, escuela_id });
    const mensaje = (data as any)?.motivo_incompleta ? "Evaluación cerrada sin completar" : "Evaluación reabierta";
    res.status(200).json(commonResponse(true, mensaje, data));
  } catch (error: any) {
    if (error instanceof ValidationError) {
      return res.status(400).json(commonResponse(false, error.message, null, { code: error.code, description: error.message }));
    }
    if (error instanceof AuthorizationError) {
      return res.status(403).json(commonResponse(false, error.message, null, { code: "FORBIDDEN", description: error.message }));
    }
    if (error instanceof NotFoundError) {
      return res.status(404).json(commonResponse(false, error.message, null, { code: "NOT_FOUND" }));
    }
    res.status(500).json(commonResponse(false, error?.message || "Error al cerrar la evaluación", null, { code: "INTERNAL_ERROR" }));
  }
}

/**
 * Elimina una evaluación del sistema.
 *
 * `DELETE /evaluaciones/:id`
 *
 * @param req - Request autenticado. Param: `id` de la evaluación.
 * @param res - `200` si fue eliminada, `404` si no existe, `500` error interno.
 */
export async function deleteEvaluacion(req: AuthenticatedRequest, res: Response) {
  try {
    const user = { id: req.user!.id, rol: req.user!.rol };

    await service.remove(req.params.id, user);
    res.status(200).json(commonResponse(true, "Evaluación eliminada", null));
  } catch (error: any) {
    const msg = error?.message || "Error al eliminar la evaluación";
    const status = msg.includes("no existe") ? 404 : 500;
    res.status(status).json(commonResponse(false, msg, null));
  }
}

/**
 * Retorna las preguntas de un área específica dentro de una evaluación.
 *
 * `GET /evaluaciones/:id/areas/:areaId/preguntas`
 *
 * @param req - Request autenticado. Params: `id` (evaluación), `areaId`.
 * @param res - `200` con el array de preguntas, `400` si la consulta falla.
 */
export async function getPreguntasDeArea(req: AuthenticatedRequest, res: Response) {
  try {
    const { id, areaId } = req.params;
    const { rol, id: userId, escuela_id: userEscuelaId } = req.user!;

    const evaluacion = await service.getDetalle(id);
    const escuelaEvaluacion = (evaluacion as any).estudiantes?.escuela_id;

    if (rol === "docente" && evaluacion.profesor_id !== userId) {
      const aulaEvaluacion = (evaluacion as any).aula_id;
      if (!aulaEvaluacion) {
        return res.status(403).json(commonResponse(false, "No tienes permisos para ver esta evaluación.", null));
      }
      const asignacion = await withRLSContext(async (tx) => {
        return tx.profesoresAulas.findFirst({
          where: { profesor_id: userId, aula_id: aulaEvaluacion, fecha_fin: null },
        });
      });
      if (!asignacion) {
        return res.status(403).json(commonResponse(false, "No tienes permisos para ver esta evaluación.", null));
      }
    }
    if (!(await escuelaEnAlcance({ id: userId, rol, escuela_id: userEscuelaId }, escuelaEvaluacion))) {
      return res.status(403).json(commonResponse(false, "No tienes permisos para ver esta evaluación.", null));
    }

    const data = await service.getPreguntasArea(id, areaId);
    res.status(200).json(commonResponse(true, "ok", data));
  } catch (error: any) {
    const status = error.message?.includes("no encontrada") ? 404 : 400;
    res.status(status).json(commonResponse(false, error.message, null));
  }
}


/**
 * Guarda las respuestas de un área de evaluación.
 *
 * `POST /evaluaciones/:id/areas/:areaId/respuestas`
 *
 * @param req - Request autenticado. Param: `id` (evaluación). Body: `{ areaId, questions }`.
 * @param res - `200` con el resultado guardado, `400` si la operación falla.
 */
export async function guardarRespuestasArea(req: AuthenticatedRequest, res: Response) {
  try {
    const { id } = req.params; //evaluacionId
    const { areaId, questions } = req.body;
    const { rol, id: userId, escuela_id: userEscuelaId } = req.user!;

    const evaluacion = await service.getDetalle(id);
    const escuelaEvaluacion = (evaluacion as any).estudiantes?.escuela_id;

    if (rol === "docente" && evaluacion.profesor_id !== userId) {
      const aulaEvaluacion = (evaluacion as any).aula_id;
      if (!aulaEvaluacion) {
        return res.status(403).json(commonResponse(false, "No tienes permisos para modificar esta evaluación.", null));
      }
      const asignacion = await withRLSContext(async (tx) => {
        return tx.profesoresAulas.findFirst({
          where: { profesor_id: userId, aula_id: aulaEvaluacion, fecha_fin: null },
        });
      });
      if (!asignacion) {
        return res.status(403).json(commonResponse(false, "No tienes permisos para modificar esta evaluación.", null));
      }
    }
    if (!(await escuelaEnAlcance({ id: userId, rol, escuela_id: userEscuelaId }, escuelaEvaluacion))) {
      return res.status(403).json(commonResponse(false, "No tienes permisos para modificar esta evaluación.", null));
    }

    const data = await service.guardarRespuestas(id, areaId, questions);

    res.status(200).json(commonResponse(true, "ok", data));
  } catch (error: any) {
    const status = error.message?.includes("no encontrada") ? 404 : 400;
    res.status(status).json(commonResponse(false, error.message, null));
  }
}