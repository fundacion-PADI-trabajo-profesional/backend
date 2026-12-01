import { EvaluacionRepository } from "../repositories/evaluacion.repository";
import type { CreateEvaluacionDTO } from "../interfaces/evaluacion.interface";
import { withRLSContext } from "../config/prismaClient";
import { AuthorizationError, NotFoundError, TipoDuplicadoError, ValidationError } from "../utils/errors";
import { escuelaEnAlcance, type UsuarioAlcance } from "./alcance.service";
import { normalizarDatosEvaluador } from "../utils/datos-evaluador";
import { hayAreasSinTerminar, normalizarMotivoIncompleta } from "../utils/cierre-sin-completar";
import { anioDe, diaUTC, esTipoEvaluacion, mensajeInicialDespuesDeCierre, mensajeTipoDuplicado, type TipoEvaluacion } from "../utils/evaluaciones-tipo";
import { elegirAulaDeEvaluacion } from "../utils/evaluaciones-aula";

/**
 * Servicio de gestión de evaluaciones infantiles.
 * * @remarks
 * Este servicio centraliza la lógica de creación y consulta de evaluaciones. 
 * Incluye un flujo de "auto-registro" de perfiles de evaluador mediante 
 * `ensureProfesorRecord` para garantizar la integridad referencial antes de 
 * persistir una evaluación.
 */
export class EvaluacionService {
  private repo = EvaluacionRepository;

  /**
   * Garantiza que el usuario tenga un registro en la tabla de profesores y personas.
   * * @remarks
   * Este método es vital para la primera evaluación de un usuario. Si el usuario
   * es válido (docente, director, encargado o PADI) pero no tiene perfil de 
   * profesor, se crea automáticamente extrayendo datos de `usuarioPerfil`.
   * * @param userId - UUID del usuario que realiza la acción.
   * @throws Error si la base de datos no está disponible o el rol del usuario no es apto.
   */
  private async ensureProfesorRecord(userId: string) {
    await withRLSContext(async (tx) => {

      const existing = await tx.profesores.findUnique({ where: { id: userId } });
      if (existing) return;

      const user = await tx.usuarioPerfil.findUnique({
        where: { id: userId },
        select: { id: true, nombre: true, apellido: true, rol: true },
      });
      if (!user) throw new Error("Usuario no encontrado.");
      if (user.rol !== "director" && user.rol !== "docente" && user.rol !== "encargado_zona" && user.rol !== "equipo_padi") {
        throw new Error("Solo docentes, directores, encargados de zona y equipo PADI pueden realizar evaluaciones.");
      }

      let persona = await tx.personas.findFirst({ where: { usuario_id: userId } });
      if (!persona) {
        persona = await tx.personas.create({
          data: {
            usuario_id: userId,
            nombre: user.nombre,
            primer_apellido: user.apellido,
          },
        });
      }

      await tx.profesores.create({
        data: { id: userId, persona_id: persona.id },
      });
    });
  }


  /**
   * Registra una nueva evaluación en el sistema.
   * * @remarks
   * Implementa una lógica de seguridad por rol: 
   * - Valida que el usuario tenga un rol autorizado.
   * - Si el usuario es `docente` o `director`, se fuerza su propio ID como `profesor_id` 
   * para evitar suplantación de identidad en el registro.
   * - Realiza validaciones de integridad: existencia del estudiante por DNI y 
   * verificación de asignación activa si se provee un `aula_id`.
   * * @param data - DTO con los datos de la evaluación (DNI, tipo, fecha, etc.).
   * @param user - Datos del usuario autenticado que realiza la acción.
   * @returns La evaluación creada con sus relaciones iniciales.
   * @throws Error si el rol no es válido, el estudiante no existe o la asignación al aula no es activa.
   */
  async createEvaluacion(data: CreateEvaluacionDTO, user: { id: string; rol: string }) {
    // Validar permisos para crear evaluación
    const allowedRoles = ["director", "docente", "encargado_zona", "equipo_padi"];
    if (!allowedRoles.includes(user.rol)) {
      throw new Error("No tienes permisos para crear evaluaciones.");
    }
    if (!esTipoEvaluacion(data.tipo_id)) {
      throw new ValidationError("tipo_id inválido: debe ser 'inicial' o 'cierre'", "TIPO_INVALIDO");
    }

    let profesorIdFinal = data.profesor_id;
    if (user.rol === "docente" || user.rol === "director") {
      profesorIdFinal = user.id;
    }

    await this.ensureProfesorRecord(profesorIdFinal);

    const estudiante = await this.repo.findEstudianteByDni(data.dni);
    if (!estudiante) throw new Error("Estudiante no encontrado");

    const salaId = data.sala_id || estudiante.sala_id;
    let aulaId: string | undefined = undefined;

    if (data.aula_id) {
      const asignacion = await this.repo.findActiveEstudianteAula(estudiante.id, data.aula_id);
      if (!asignacion?.aula) {
        throw new Error("El estudiante no está asignado activamente al aula indicada.");
      }
      aulaId = data.aula_id;
    }

    const fechaCreacion = new Date(data.fecha_creacion);
    await this.verificarTipoDuplicado(estudiante.id, salaId, data.tipo_id, fechaCreacion);
    if (data.tipo_id === "inicial") {
      await this.verificarInicialDespuesDeCierre(estudiante.id, salaId, fechaCreacion);
    }

    if (!aulaId) {
      // El formulario no mandó aula: se deduce de las asignaciones del alumno si no hay ambigüedad.
      const aulasActivas = await this.repo.findAulasActivasDeEstudiante(estudiante.id);
      aulaId = elegirAulaDeEvaluacion(aulasActivas, salaId);
    }

    return await this.repo.create({
      estudiante_id: estudiante.id,
      profesor_id: profesorIdFinal,
      sala_id: salaId,
      aula_id: aulaId,
      tipo_id: data.tipo_id,
      fecha_creacion: fechaCreacion
    });
  }

  /**
   * Un alumno tiene como mucho una evaluación de cada tipo por sala y año calendario.
   * Consulta como admin porque la evaluación previa puede ser de otra docente.
   *
   * @throws TipoDuplicadoError con la evaluación existente, para que el cliente pueda ofrecer ir a ella.
   */
  private async verificarTipoDuplicado(
    estudianteId: string,
    salaId: number,
    tipoId: TipoEvaluacion,
    fecha: Date,
    excluirId?: string
  ): Promise<void> {
    const existente = await this.repo.findDuplicadoTipo({
      estudianteId,
      salaId,
      tipoId,
      anio: anioDe(fecha),
      ...(excluirId ? { excluirId } : {}),
    });
    if (existente) {
      throw new TipoDuplicadoError(mensajeTipoDuplicado(tipoId, salaId, existente.fecha_creacion), existente);
    }
  }


  /**
   * No se crea una inicial con fecha igual o posterior a la del cierre del mismo alumno, sala y año (ADR 0021):
   * es una segunda carga de la misma evaluación (otro evaluador, o el tipo mal elegido), no una inicial.
   * Una inicial con fecha anterior al cierre sí se acepta (carga atrasada de una inicial real).
   *
   * @throws TipoDuplicadoError con el cierre existente, para que el cliente ofrezca continuarlo.
   */
  private async verificarInicialDespuesDeCierre(estudianteId: string, salaId: number, fecha: Date): Promise<void> {
    const cierre = await this.repo.findDuplicadoTipo({ estudianteId, salaId, tipoId: "cierre", anio: anioDe(fecha) });
    if (cierre && diaUTC(cierre.fecha_creacion) <= diaUTC(fecha)) {
      throw new TipoDuplicadoError(mensajeInicialDespuesDeCierre(salaId, cierre.fecha_creacion), cierre);
    }
  }

  /**
   * Obtiene todas las evaluaciones realizadas por un profesor específico.
   * * @param profesorId - UUID del profesor (vinculado a la tabla `personas`).
   * @returns Array de evaluaciones asociadas al docente.
   */
  async getListByDocente(profesorId: string) {
    return await this.repo.findAllByProfesor(profesorId);
  }


  /**
   * Recupera el listado global de evaluaciones.
   * * @remarks
   * Utilizado principalmente por el rol `equipo_padi` para auditoría o reportes generales.
   */
  async list() {
    return await this.repo.list();
  }

  /**
   * Lista evaluaciones aplicando filtros dinámicos.
   * * @param filters - Criterios de búsqueda (estudiante, profesor, sala, escuela, etc.).
   * @returns Lista de evaluaciones que coinciden con los criterios.
   */
  async listWithFilters(filters?: {
    estudianteId?: string;
    profesorId?: string;
    salaId?: number;
    tipoId?: string;
    estadoId?: string;
    escuelaId?: string;
    escuelaIds?: string[];
  }) {
    const evaluaciones = await this.repo.listWithFilters(filters);
    // El historial de un alumno muestra el avance de carga por área; en los listados generales
    // (cientos de evaluaciones) no se calcula.
    if (filters?.estudianteId) return await this.repo.agregarAvancePorArea(evaluaciones as any[]);
    return evaluaciones;
  }


  /**
   * Filtra las evaluaciones pertenecientes a una institución específica.
   * * @param escuelaId - UUID de la escuela.
   * @returns Listado de evaluaciones de estudiantes vinculados a dicha escuela.
   */
  async listByEscuela(escuelaId: string) {
    return await this.repo.listByEscuela(escuelaId);
  }


  /**
   * Obtiene la información detallada de una evaluación específica.
   * * @param id - UUID de la evaluación.
   * @returns Objeto de la evaluación con sus metadatos.
   * @throws Error si el ID no corresponde a ninguna evaluación existente.
   */
  async getDetalle(id: string) {
    const evaluacion = await this.repo.findById(id);
    if (!evaluacion) throw new Error("Evaluación no encontrada");
    return evaluacion;
  }

  /**
   * Elimina una evaluación del sistema con validación de autoría.
   * * @remarks
   * Los usuarios con rol `"docente"` solo pueden eliminar evaluaciones que 
   * ellos mismos hayan creado. Otros roles administrativos tienen permisos globales.
   * * @param id - UUID de la evaluación a eliminar.
   * @param user - Objeto con el ID y rol del usuario autenticado.
   * @throws Error si la evaluación no existe o el docente intenta borrar una ajena.
   */
  async remove(id: string, user: { id: string; rol: string }) {
    const evaluacion = await this.repo.findById(id);
    if (!evaluacion) throw new Error("Evaluación no encontrada");

    if (user.rol === "docente" && evaluacion.profesor_id !== user.id) {
      throw new Error("No tenés permiso para eliminar una evaluación que no creaste.");
    }

    return await this.repo.delete(id);
  }


  /**
   * Cambia el tipo (inicial/cierre) de una evaluación. El tipo es una etiqueta: no toca puntajes ni respuestas.
   *
   * Permisos como la lectura (ADR 0015): la docente solo las suyas; director y encargado dentro de su
   * escuela/zona; equipo PADI cualquiera. Aplica el mismo freno de duplicados que el alta.
   *
   * @throws ValidationError (TIPO_INVALIDO), NotFoundError, AuthorizationError, TipoDuplicadoError
   */
  async cambiarTipo(id: string, tipoId: unknown, user: UsuarioAlcance) {
    if (!esTipoEvaluacion(tipoId)) {
      throw new ValidationError("tipo_id inválido: debe ser 'inicial' o 'cierre'", "TIPO_INVALIDO");
    }
    const evaluacion = await this.repo.findById(id);
    if (!evaluacion) throw new NotFoundError("Evaluación no encontrada");

    if (user.rol === "docente" && evaluacion.profesor_id !== user.id) {
      throw new AuthorizationError("No tenés permiso para modificar una evaluación que no creaste.");
    }
    const escuelaEvaluacion = (evaluacion as any).estudiantes?.escuela_id as string | undefined;
    if (!(await escuelaEnAlcance(user, escuelaEvaluacion))) {
      throw new AuthorizationError("No tenés permiso para modificar evaluaciones de otra escuela.");
    }

    if (evaluacion.tipo_id === tipoId) return evaluacion;

    await this.verificarTipoDuplicado(evaluacion.estudiante_id, evaluacion.sala_id, tipoId, evaluacion.fecha_creacion, id);
    await this.repo.updateTipo(id, tipoId);
    return await this.repo.findById(id);
  }

  /**
   * Guarda las "Preguntas para el evaluador" (ADR 0020): sesiones (sólo cierre), tratamiento, CUD y observaciones.
   * Reemplaza los cuatro campos; no toca puntajes, respuestas ni el estado de la evaluación.
   *
   * Permisos como el guardado de respuestas: la docente sobre las evaluaciones propias o de sus aulas activas;
   * director y encargado dentro de su escuela/zona; equipo PADI cualquiera.
   *
   * @throws NotFoundError, AuthorizationError, ValidationError (DATOS_EVALUADOR_INVALIDOS)
   */
  async guardarDatosEvaluador(id: string, body: unknown, user: UsuarioAlcance) {
    const evaluacion = await this.evaluacionModificable(id, user);

    const datos = normalizarDatosEvaluador(body, evaluacion.tipo_id);
    await this.repo.updateDatosEvaluador(id, datos);
    return await this.repo.findById(id);
  }

  /**
   * Cierra una evaluación que no se puede terminar, o la reabre (ADR 0023).
   *
   * - `motivo` (`rehuso` | `no_evaluable`): las áreas sin terminar se cierran contando lo que falta como no
   *   logrado (desaprobadas, salvo que lo cargado ya alcance) y se guarda el motivo.
   *   Si la evaluación ya estaba cerrada sin completar, sólo cambia el motivo.
   * - `motivo: null`: reabre; cada área vuelve al estado que dicen sus respuestas.
   *
   * Mismos permisos que {@link guardarDatosEvaluador}.
   *
   * @throws NotFoundError, AuthorizationError, ValidationError (MOTIVO_INCOMPLETA_INVALIDO, EVALUACION_YA_COMPLETA)
   */
  async cerrarSinCompletar(id: string, body: unknown, user: UsuarioAlcance) {
    const motivo = normalizarMotivoIncompleta(body);
    const evaluacion = await this.evaluacionModificable(id, user);
    const motivoActual = (evaluacion as any).motivo_incompleta as string | null | undefined;

    if (motivo === null) {
      if (!motivoActual) return evaluacion;
      await this.repo.reabrir(id);
      return await this.repo.findById(id);
    }

    const estados = ((evaluacion as any).evaluaciones_estudiante_area ?? []).map((a: any) => a.estado_id);
    if (!motivoActual && !hayAreasSinTerminar(estados)) {
      throw new ValidationError(
        "La evaluación ya está completa: no queda ningún área por cerrar.",
        "EVALUACION_YA_COMPLETA",
      );
    }
    await this.repo.cerrarSinCompletar(id, motivo);
    return await this.repo.findById(id);
  }

  /**
   * Trae una evaluación verificando que el usuario pueda modificarla: la docente las propias o las de
   * sus aulas activas; director y encargado dentro de su escuela/zona; equipo PADI cualquiera.
   * Las evaluaciones de un alumno dado de baja son de solo lectura.
   *
   * @throws NotFoundError, AuthorizationError
   */
  private async evaluacionModificable(id: string, user: UsuarioAlcance) {
    const evaluacion = await this.repo.findById(id);
    if (!evaluacion) throw new NotFoundError("Evaluación no encontrada");

    if (user.rol === "docente" && evaluacion.profesor_id !== user.id) {
      const aulaId = evaluacion.aula_id;
      const asignacion = !aulaId
        ? null
        : await withRLSContext(async (tx) =>
            tx.profesoresAulas.findFirst({ where: { profesor_id: user.id, aula_id: aulaId, fecha_fin: null } }),
          );
      if (!asignacion) {
        throw new AuthorizationError("No tenés permiso para modificar esta evaluación.");
      }
    }
    const escuelaEvaluacion = (evaluacion as any).estudiantes?.escuela_id as string | undefined;
    if (!(await escuelaEnAlcance(user, escuelaEvaluacion))) {
      throw new AuthorizationError("No tenés permiso para modificar evaluaciones de otra escuela.");
    }
    if ((evaluacion as any).estudiantes?.fecha_baja) {
      throw new AuthorizationError("No se pueden modificar evaluaciones de un estudiante dado de baja.");
    }
    return evaluacion;
  }

  /**
   * Recupera las preguntas y respuestas asociadas a un área específica dentro de una evaluación.
   * * @param evaluacionId - UUID de la evaluación en curso.
   * @param areaId - ID del área de desarrollo (Motor, Socio-emocional, etc.).
   * @returns Listado de preguntas con sus respectivos estados de respuesta.
   */
  async getPreguntasArea(evaluacionId: string, areaId: string) {
    return await this.repo.getPreguntasArea(evaluacionId, areaId);
  }


  /**
   * Persiste de forma masiva las respuestas para las preguntas de un área.
   * * @remarks
   * Este método gestiona la actualización de los instrumentos de evaluación. 
   * Se espera un array de preguntas donde el valor `answer` representa la escala 
   * de puntuación definida para el ítem.
   * * @param evaluacionId - UUID de la evaluación.
   * @param areaId - ID del área que se está calificando.
   * @param questions - Array de objetos con `id` de pregunta y el valor de la respuesta.
   */
  async guardarRespuestas(evaluacionId: string, areaId: string, questions: { id: string; answer: number | null }[]) {
    return await this.repo.saveRespuestas(evaluacionId, areaId, questions);
  }
}