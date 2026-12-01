import { withRLSContext, withRLSContextAsAdmin } from "../config/prismaClient";
import { rangoAnioUTC } from "../utils/evaluaciones-tipo";
import { getSignedImageUrl } from "../utils/storage";
import { apruebaPauta, agruparPorPauta, avanceDeArea } from "../utils/pautas";
import type { DatosEvaluador } from "../utils/datos-evaluador";
import type { MotivoIncompleta } from "../utils/cierre-sin-completar";

/** Estado: no iniciada. */
const ESTADO_NO_INICIADA = "N";
/** Estado: en progreso (al menos un área respondida). */
const ESTADO_EN_PROGRESO = "E";
/** Estado: aprobada (todas las áreas aprobadas). */
const ESTADO_APROBADA = "A";
/** Estado: desaprobada (todas las áreas completadas pero alguna desaprobada). */
const ESTADO_DESAPROBADA = "D";

/**
 * Repositorio de acceso a datos para evaluaciones de estudiantes.
 */
export const EvaluacionRepository = {
  /**
   * Busca un estudiante por su DNI y retorna su ID y sala.
   */
  async findEstudianteByDni(dni: string) {
    return withRLSContextAsAdmin(async (tx) => {
      return tx.estudiantes.findFirst({
        where: { personas: { dni }, fecha_baja: null },
        select: { id: true, sala_id: true },
      });
    });
  },

  /**
   * Crea una evaluación y genera automáticamente los registros de área.
   */
  async create(data: {
    estudiante_id: string;
    profesor_id: string;
    sala_id: number;
    aula_id?: string;
    tipo_id: string;
    fecha_creacion: Date;
  }) {
    return withRLSContextAsAdmin(async (tx) => {
      const evaluacion = await tx.evaluacionEstudiante.create({
        data: {
          estudiante_id: data.estudiante_id,
          profesor_id: data.profesor_id,
          sala_id: data.sala_id,
          aula_id: data.aula_id ?? null,
          tipo_id: data.tipo_id,
          estado_id: ESTADO_NO_INICIADA,
          fecha_creacion: data.fecha_creacion,
        },
      });

      const todasLasAreas = await tx.areas.findMany({
        orderBy: { orden: "asc" },
      });

      const areasData = todasLasAreas.map((area: any) => ({
        evaluacion_estudiante_id: evaluacion.id,
        area_id: area.id,
        estado_id: ESTADO_NO_INICIADA,
        puntaje: 0,
      }));

      await tx.evaluacionesEstudianteArea.createMany({
        data: areasData,
      });

      return evaluacion;
    });
  },

  /**
   * Lista todas las evaluaciones asignadas a un docente.
   */
  async findAllByProfesor(profesor_id: string) {
    return withRLSContextAsAdmin(async (tx) => {
      return tx.evaluacionEstudiante.findMany({
        where: { profesor_id },
        include: {
          aulas: {
            select: { id: true, comision: true, turno: true },
          },
          estudiantes: {
            include: {
              personas: { select: { nombre: true, primer_apellido: true } },
              escuela: { select: { nombre: true } },
              salas: { select: { nombre: true } },
            },
          },
          tipos_evaluacion: { select: { descripcion: true } },
          estados_evaluacion: { select: { descripcion: true } },
        },
        orderBy: { fecha_creacion: "desc" },
      });
    });
  },

  /**
   * Lista todas las evaluaciones del sistema (uso exclusivo del rol `admin`).
   */
  async list() {
    return withRLSContextAsAdmin(async (tx) => {
      return tx.evaluacionEstudiante.findMany({
        include: this._commonIncludes(),
        orderBy: { fecha_creacion: "desc" },
      });
    });
  },

  /**
   * Lista evaluaciones aplicando filtros opcionales con restricciones por rol.
   */
  async listWithFilters(filters?: {
    estudianteId?: string;
    profesorId?: string;
    salaId?: number;
    tipoId?: string;
    estadoId?: string;
    escuelaId?: string;
    escuelaIds?: string[];
    aulaIds?: string[];
    /** Con `aulaIds`: suma las evaluaciones tomadas por este profesor aunque no sean de esas aulas (o no tengan aula). */
    incluirPropiasDe?: string;
  }) {
    return withRLSContextAsAdmin(async (tx) => {
      const where: any = {};
      if (filters?.estudianteId) where.estudiante_id = filters.estudianteId;
      if (filters?.profesorId) where.profesor_id = filters.profesorId;
      if (filters?.salaId !== undefined) where.sala_id = filters.salaId;
      if (filters?.tipoId) where.tipo_id = filters.tipoId;
      if (filters?.estadoId) where.estado_id = filters.estadoId;
      if (filters?.aulaIds && filters.aulaIds.length > 0 && filters.incluirPropiasDe) {
        where.OR = [{ aula_id: { in: filters.aulaIds } }, { profesor_id: filters.incluirPropiasDe }];
      } else if (filters?.aulaIds && filters.aulaIds.length > 0) {
        where.aula_id = { in: filters.aulaIds };
      } else if (filters?.escuelaId) {
        where.estudiantes = { escuela_id: filters.escuelaId };
      } else if (filters?.escuelaIds && filters.escuelaIds.length > 0) {
        where.estudiantes = { escuela_id: { in: filters.escuelaIds } };
      }

      return tx.evaluacionEstudiante.findMany({
        where,
        include: this._commonIncludes(),
        orderBy: { fecha_creacion: "desc" },
      });
    });
  },

  /**
   * Agrega a cada área de las evaluaciones dadas su avance de carga: `totalPreguntas` (pautas activas
   * del área en la sala de la evaluación) y `gruposRespondidos` (pautas con todas sus partes
   * respondidas). Son los mismos nombres que devuelve `findById`. Pensado para pocas evaluaciones
   * (el historial de un alumno): hace dos consultas en total, no dos por evaluación.
   */
  async agregarAvancePorArea<T extends { sala_id: number; evaluaciones_estudiante_area?: any[] }>(evaluaciones: T[]): Promise<T[]> {
    const areas = evaluaciones.flatMap((e) => e.evaluaciones_estudiante_area ?? []);
    if (areas.length === 0) return evaluaciones;

    return withRLSContextAsAdmin(async (tx) => {
      const [catalogo, filas] = await Promise.all([
        tx.preguntas.findMany({
          where: { sala_id: { in: [...new Set(evaluaciones.map((e) => e.sala_id))] }, OR: [{ activa: true }, { activa: null }] },
          select: { id: true, sala_id: true, area_id: true, numero: true },
        }),
        tx.evaluacionesEstudianteAreaPreguntas.findMany({
          where: { evaluaciones_area_id: { in: areas.map((a) => a.id) } },
          select: { evaluaciones_area_id: true, pregunta_id: true, respuesta: true },
        }),
      ]);

      const respuestasPorArea = new Map<string, Map<string, number | null>>();
      for (const f of filas as any[]) {
        const m = respuestasPorArea.get(f.evaluaciones_area_id) ?? new Map<string, number | null>();
        m.set(f.pregunta_id, f.respuesta);
        respuestasPorArea.set(f.evaluaciones_area_id, m);
      }

      for (const ev of evaluaciones) {
        for (const area of ev.evaluaciones_estudiante_area ?? []) {
          const partes = (catalogo as any[]).filter((p) => p.sala_id === ev.sala_id && p.area_id === area.area_id);
          const avance = avanceDeArea(partes, respuestasPorArea.get(area.id) ?? new Map());
          area.totalPreguntas = avance.totalPautas;
          area.gruposRespondidos = avance.pautasRespondidas;
        }
      }
      return evaluaciones;
    });
  },

  /**
   * Busca la asignación activa de un estudiante a un aula.
   */
  async findActiveEstudianteAula(estudianteId: string, aulaId: string) {
    return withRLSContextAsAdmin(async (tx) => {
      return tx.estudiantesAulas.findFirst({
        where: {
          estudiante_id: estudianteId,
          aula_id: aulaId,
          fecha_fin: null,
        },
        include: {
          aula: {
            select: {
              id: true,
              sala_id: true,
              escuela_id: true,
            },
          },
        },
      });
    });
  },

  /**
   * Aulas en las que el estudiante está asignado hoy (asignación sin `fecha_fin`), con su sala.
   * Se usa para deducir el aula de una evaluación cuando el alta no la trae. Corre como admin, igual
   * que `findActiveEstudianteAula`: quien evalúa puede no estar asignado al aula del alumno, y lo
   * único que sale de acá es el id del aula que se guarda en la evaluación.
   */
  async findAulasActivasDeEstudiante(estudianteId: string): Promise<{ id: string; sala_id: number }[]> {
    return withRLSContextAsAdmin(async (tx) => {
      const filas = await tx.estudiantesAulas.findMany({
        where: { estudiante_id: estudianteId, fecha_fin: null },
        select: { aula: { select: { id: true, sala_id: true } } },
      });
      return filas.map((f) => f.aula);
    });
  },

  /**
   * Busca una evaluación del mismo tipo para el mismo alumno, sala y año calendario (UTC).
   * Devuelve la más antigua, o null si no hay. `excluirId` deja afuera la propia evaluación
   * cuando se está cambiando el tipo de una existente.
   */
  async findDuplicadoTipo(params: {
    estudianteId: string;
    salaId: number;
    tipoId: string;
    anio: number;
    excluirId?: string;
  }): Promise<{ id: string; tipo_id: string; fecha_creacion: Date } | null> {
    return withRLSContextAsAdmin(async (tx) => {
      const where: Record<string, unknown> = {
        estudiante_id: params.estudianteId,
        sala_id: params.salaId,
        tipo_id: params.tipoId,
        fecha_creacion: rangoAnioUTC(params.anio),
      };
      if (params.excluirId) where.id = { not: params.excluirId };
      return tx.evaluacionEstudiante.findFirst({
        where,
        orderBy: { fecha_creacion: "asc" },
        select: { id: true, tipo_id: true, fecha_creacion: true },
      });
    });
  },

  /** Cambia solo el tipo de una evaluación; puntajes y respuestas no se tocan. */
  async updateTipo(id: string, tipoId: string): Promise<void> {
    await withRLSContextAsAdmin(async (tx) => {
      await tx.evaluacionEstudiante.update({ where: { id }, data: { tipo_id: tipoId } });
    });
  },

  /** Reemplaza las respuestas de "Preguntas para el evaluador" (ADR 0020); puntajes y estado no se tocan. */
  async updateDatosEvaluador(id: string, datos: DatosEvaluador): Promise<void> {
    await withRLSContextAsAdmin(async (tx) => {
      await tx.evaluacionEstudiante.update({
        where: { id },
        data: {
          sesiones_completadas: datos.sesiones_completadas,
          en_tratamiento: datos.en_tratamiento,
          tiene_cud: datos.tiene_cud,
          observaciones: datos.observaciones,
        },
      });
    });
  },

  /**
   * Cierra una evaluación que no se puede terminar (ADR 0023) y guarda el motivo.
   *
   * Cada área sin terminar se cierra con lo que tenga cargado, contando lo que falta responder como
   * no logrado (la regla del instrumento): casi siempre queda desaprobada, pero si los puntos ya
   * cargados alcanzan queda aprobada. No crea respuestas ni toca las áreas ya terminadas.
   */
  async cerrarSinCompletar(id: string, motivo: MotivoIncompleta): Promise<void> {
    await withRLSContextAsAdmin(async (tx) => {
      const evalEst = await tx.evaluacionEstudiante.findUnique({ where: { id }, select: { id: true, sala_id: true } });
      if (!evalEst) throw new Error("Evaluación no encontrada");

      const areas = await tx.evaluacionesEstudianteArea.findMany({
        where: { evaluacion_estudiante_id: id },
        select: { id: true, area_id: true, estado_id: true },
      });
      const estados: string[] = [];
      for (const area of areas) {
        if (area.estado_id === ESTADO_APROBADA || area.estado_id === ESTADO_DESAPROBADA) {
          estados.push(area.estado_id);
          continue;
        }
        const score = await calculateAreaScore(tx, area.id, evalEst.sala_id, area.area_id);
        const estado = score.alcanzaConLoCargado ? ESTADO_APROBADA : ESTADO_DESAPROBADA;
        await tx.evaluacionesEstudianteArea.update({
          where: { id: area.id },
          data: { estado_id: estado, puntaje: score.puntajeFinal },
        });
        estados.push(estado);
      }

      await tx.evaluacionEstudiante.update({
        where: { id },
        data: { estado_id: computeEvaluacionEstadoFromAreas(estados), motivo_incompleta: motivo },
      });
    });
  },

  /** Deshace un cierre sin completar: cada área vuelve al estado que dicen sus respuestas y se borra el motivo. */
  async reabrir(id: string): Promise<void> {
    await withRLSContextAsAdmin(async (tx) => {
      const evalEst = await tx.evaluacionEstudiante.findUnique({ where: { id }, select: { id: true, sala_id: true } });
      if (!evalEst) throw new Error("Evaluación no encontrada");
      await recalcularDesdeRespuestas(tx, id, evalEst.sala_id);
    });
  },

  /**
   * Lista evaluaciones filtradas por escuela (para directores y docentes).
   */
  async listByEscuela(escuelaId: string) {
    return withRLSContextAsAdmin(async (tx) => {
      return tx.evaluacionEstudiante.findMany({
        where: {
          estudiantes: { escuela_id: escuelaId },
        },
        include: this._commonIncludes(),
        orderBy: { fecha_creacion: "desc" },
      });
    });
  },

  /**
   * Retorna el detalle completo de una evaluación, incluyendo puntajes calculados por área.
   */
  async findById(id: string) {
    return withRLSContextAsAdmin(async (tx) => {

      const evaluacion = await tx.evaluacionEstudiante.findUnique({
        where: { id },
        include: {
          aulas: {
            select: { id: true, comision: true, turno: true, escuela_id: true },
          },
          estudiantes: {
            include: {
              personas: true,
              generos: { select: { descripcion: true } },
              salas: true,
              escuela: { select: { nombre: true } },
            },
          },
          evaluaciones_estudiante_area: {
            include: {
              areas: true,
              estados_evaluacion: true,
              evaluaciones_estudiante_area_preguntas: {
                include: {
                  preguntas: { select: { id: true, numero: true, activa: true, puntaje: true, puntaje_invertido: true, minimo_aprobacion: true } },
                },
              },
            },
            orderBy: { areas: { orden: "asc" } },
          },
        },
      });

      if (!evaluacion) return null;

      // Enriquecemos cada área con aciertos/total por pauta. Las partes se cuentan
      // desde el catálogo de la sala (una parte sin fila es una parte sin responder).
      const areaIds = evaluacion.evaluaciones_estudiante_area.map((a: any) => a.area_id);
      const catalogo = areaIds.length === 0 ? [] : await tx.preguntas.findMany({
        where: { sala_id: evaluacion.sala_id, area_id: { in: areaIds }, OR: [{ activa: true }, { activa: null }] },
        select: { id: true, area_id: true, numero: true, puntaje: true, puntaje_invertido: true, minimo_aprobacion: true },
      });

      for (const area of evaluacion.evaluaciones_estudiante_area) {
        const filas = area.evaluaciones_estudiante_area_preguntas || [];
        const respuestaPor = new Map<string, number | null>(filas.map((f: any) => [f.pregunta_id, f.respuesta]));
        const groups = agruparPorPauta(catalogo.filter((p: any) => p.area_id === area.area_id), respuestaPor);

        let gruposAprobados = 0;
        let totalPuntosPosibles = 0;
        let puntajeFinal = 0;
        for (const g of groups.values()) {
          totalPuntosPosibles += g.valor;
          if (apruebaPauta({ total: g.total, correctas: g.correctas, minimo: g.minimo })) {
            gruposAprobados += 1;
            puntajeFinal += g.valor;
          }
        }

        (area as any).aciertos_individuales = gruposAprobados;
        (area as any).totalPreguntas = groups.size;
        (area as any).totalPuntosPosibles = totalPuntosPosibles;
        (area as any).puntajeFinal = puntajeFinal;
        (area as any).gruposRespondidos = Array.from(groups.values()).filter((g) => g.respondidas === g.total).length;
      }

      return evaluacion;
    });
  },

  /**
   * Elimina una evaluación y sus datos dependientes en una transacción.
   */
  async delete(id: string) {
    try {
      return await withRLSContextAsAdmin(async (tx) => {

        // 1) Verificar existencia
        const exists = await tx.evaluacionEstudiante.findUnique({
          where: { id },
          select: { id: true },
        });
        if (!exists) {
          throw new Error("La evaluación no existe");
        }

        // 2) Buscar áreas asociadas
        const areas = await tx.evaluacionesEstudianteArea.findMany({
          where: { evaluacion_estudiante_id: id },
          select: { id: true },
        });

        const areaIds = areas.map((a: { id: string }) => a.id);

        // 3) Borrar respuestas (hijas) primero
        if (areaIds.length > 0) {
          await tx.evaluacionesEstudianteAreaPreguntas.deleteMany({
            where: { evaluaciones_area_id: { in: areaIds } },
          });
        }

        // 4) Borrar áreas
        await tx.evaluacionesEstudianteArea.deleteMany({
          where: { evaluacion_estudiante_id: id },
        });

        // 5) Borrar evaluación principal
        return tx.evaluacionEstudiante.delete({
          where: { id },
        });
      });
    } catch (error: any) {
      console.error("Error en deleteEvaluacion:", error);
      throw new Error(error?.message || "Error al eliminar evaluación");
    }
  },

  /**
   * Retorna las preguntas activas de un área para una evaluación y las respuestas previas.
   */
  async getPreguntasArea(evaluacionId: string, areaId: string) {
    return withRLSContextAsAdmin(async (tx) => {

      const evalEst = await tx.evaluacionEstudiante.findUnique({
        where: { id: evaluacionId },
        select: { id: true, sala_id: true },
      });
      if (!evalEst) throw new Error("Evaluación no encontrada");

      const evalArea = await tx.evaluacionesEstudianteArea.findFirst({
        where: { evaluacion_estudiante_id: evaluacionId, area_id: areaId },
        select: { id: true },
      });
      if (!evalArea) throw new Error("Área no encontrada para esta evaluación");

      const preguntas = await tx.preguntas.findMany({
        where: {
          sala_id: evalEst.sala_id,
          area_id: areaId,
          OR: [{ activa: true }, { activa: null }],
        },
        // Pauta por numero; dentro de la pauta, el orden del cuadernillo (orden) y, a falta de él, el id
        orderBy: [{ numero: "asc" }, { orden: "asc" }, { id: "asc" }],
      });

      console.log(
        "[getPreguntasArea] preguntas:",
        preguntas.length,
        "evaluacionId:",
        evaluacionId,
        "areaId:",
        areaId,
        "sala:",
        evalEst.sala_id
      );

      const respuestas = await tx.evaluacionesEstudianteAreaPreguntas.findMany({
        where: { evaluaciones_area_id: evalArea.id },
        select: { pregunta_id: true, respuesta: true },
      });

      const preguntasMapped = await Promise.all(
        preguntas.map(async (p: any) => ({
          ...p,
          tipoPregunta: p.tipopregunta ?? null,
          signed_url: p.imagen_url ? await getSignedImageUrl(p.imagen_url) : null,
        }))
      );
      return { preguntas: preguntasMapped, respuestas };
    });
  },

  /**
   * Guarda (o actualiza) las respuestas de un área y recalcula su estado y puntaje.
   */
  async saveRespuestas(
    evaluacionId: string,
    areaId: string,
    questions: { id: string; answer: number | null }[]
  ) {
    return withRLSContextAsAdmin(async (tx) => {

      const evalEst = await tx.evaluacionEstudiante.findUnique({
        where: { id: evaluacionId },
        select: { id: true, sala_id: true, estudiante_id: true, motivo_incompleta: true },
      });
      if (!evalEst) throw new Error("Evaluación no encontrada");

      const estudiante = await tx.estudiantes.findUnique({
        where: { id: evalEst.estudiante_id },
        select: { fecha_baja: true },
      });
      if (estudiante?.fecha_baja) throw new Error("No se pueden modificar evaluaciones de un estudiante dado de baja.");

      const evalArea = await tx.evaluacionesEstudianteArea.findFirst({
        where: { evaluacion_estudiante_id: evaluacionId, area_id: areaId },
        select: { id: true },
      });
      if (!evalArea) throw new Error("Área no encontrada para esta evaluación");

      // Upsert manual
      for (const q of questions) {
        const existing = await tx.evaluacionesEstudianteAreaPreguntas.findFirst({
          where: {
            evaluaciones_area_id: evalArea.id,
            pregunta_id: q.id,
          },
          select: { id: true },
        });

        if (existing) {
          await tx.evaluacionesEstudianteAreaPreguntas.update({
            where: { id: existing.id },
            data: {
              respuesta: q.answer,
              fecha_actualizacion: new Date(),
            },
          });
        } else {
          await tx.evaluacionesEstudianteAreaPreguntas.create({
            data: {
              evaluaciones_area_id: evalArea.id,
              pregunta_id: q.id,
              respuesta: q.answer,
              fecha_actualizacion: new Date(),
            },
          });
        }
      }

      let scoreResult: AreaScore;
      let nuevoEstadoEvaluacion: string;
      let areas: any[];

      if (evalEst.motivo_incompleta) {
        // Cargar respuestas en una evaluación cerrada sin completar la reabre (ADR 0023): las áreas
        // que el cierre dejó desaprobadas vuelven a depender de sus respuestas, no sólo la guardada.
        const recalculo = await recalcularDesdeRespuestas(tx, evaluacionId, evalEst.sala_id);
        scoreResult = recalculo.porArea.get(evalArea.id)!;
        nuevoEstadoEvaluacion = recalculo.estadoEvaluacion;
        areas = recalculo.areas;
      } else {
        scoreResult = await calculateAreaScore(
          tx,
          evalArea.id,
          evalEst.sala_id,
          areaId
        );

        await tx.evaluacionesEstudianteArea.update({
          where: { id: evalArea.id },
          data: {
            estado_id: scoreResult.estadoFinalArea,
            puntaje: scoreResult.puntajeFinal,
          },
        });

        areas = await tx.evaluacionesEstudianteArea.findMany({
          where: { evaluacion_estudiante_id: evaluacionId },
          select: { estado_id: true },
        });

        nuevoEstadoEvaluacion = computeEvaluacionEstadoFromAreas(areas.map((a: any) => a.estado_id));

        await tx.evaluacionEstudiante.update({
          where: { id: evaluacionId },
          data: { estado_id: nuevoEstadoEvaluacion },
        });
      }

      return {
        area: {
          areaId,
          evaluacionAreaId: evalArea.id,
          estado: scoreResult.estadoFinalArea,
          puntaje: scoreResult.puntajeFinal,
          aciertosIndividuales: scoreResult.aciertosIndividuales,
          totalPreguntas: scoreResult.totalPreguntasActivas,
        },
        evaluacion: {
          id: evaluacionId,
          estado: nuevoEstadoEvaluacion,
        },
        areasSnapshot: areas.map((a: any) => ({
          areaId: a.area_id,
          estado: a.estado_id,
          puntaje: a.puntaje,
        })),
      };
    });
  },

  /**
   * Retorna el objeto `include` estándar usado en la mayoría de los listados.
   */
  _commonIncludes() {
    return {
      aulas: {
        select: {
          id: true,
          comision: true,
          turno: true,
        },
      },
      estudiantes: {
        include: {
          personas: { select: { nombre: true, primer_apellido: true, dni: true } },
          generos: { select: { descripcion: true } },
          salas: { select: { nombre: true, grado: true } },
          escuela: { select: { nombre: true } },
        },
      },
      profesores: {
        include: {
          personas: { select: { nombre: true, primer_apellido: true } },
        },
      },
      tipos_evaluacion: { select: { descripcion: true } },
      estados_evaluacion: { select: { descripcion: true } },
      evaluaciones_estudiante_area: {
        select: {
          id: true,
          area_id: true,
          estado_id: true,
          puntaje: true,
          areas: {
            select: {
              nombre: true,
              orden: true,
            },
          },
          estados_evaluacion: {
            select: {
              descripcion: true,
            },
          },
        },
        orderBy: {
          areas: { orden: "asc" as const },
        },
      },
    };
  },
};

interface AreaScore {
  puntajeFinal: number;
  completado: boolean;
  totalPuntosPosibles: number;
  estadoFinalArea: string;
  aciertosIndividuales: number;
  totalPreguntasActivas: number;
  /** false cuando el área no tiene ninguna parte respondida. */
  algunaRespondida: boolean;
  /** Si los puntos ya cargados alcanzan para aprobar aunque falten pautas (lo que falta cuenta como no logrado). */
  alcanzaConLoCargado: boolean;
}

/**
 * Recalcula todas las áreas de una evaluación desde sus respuestas, recalcula la evaluación y borra
 * el motivo de cierre sin completar (ADR 0023). Un área sin ninguna respuesta vuelve a "no iniciada".
 */
async function recalcularDesdeRespuestas(tx: any, evaluacionId: string, salaId: number) {
  const registros = await tx.evaluacionesEstudianteArea.findMany({
    where: { evaluacion_estudiante_id: evaluacionId },
    select: { id: true, area_id: true },
  });

  const porArea = new Map<string, AreaScore>();
  const areas: { area_id: string; estado_id: string; puntaje: number }[] = [];
  for (const registro of registros) {
    const score = await calculateAreaScore(tx, registro.id, salaId, registro.area_id);
    if (!score.algunaRespondida) score.estadoFinalArea = ESTADO_NO_INICIADA;
    await tx.evaluacionesEstudianteArea.update({
      where: { id: registro.id },
      data: { estado_id: score.estadoFinalArea, puntaje: score.puntajeFinal },
    });
    porArea.set(registro.id, score);
    areas.push({ area_id: registro.area_id, estado_id: score.estadoFinalArea, puntaje: score.puntajeFinal });
  }

  const estadoEvaluacion = computeEvaluacionEstadoFromAreas(areas.map((a) => a.estado_id));
  await tx.evaluacionEstudiante.update({
    where: { id: evaluacionId },
    data: { estado_id: estadoEvaluacion, motivo_incompleta: null },
  });

  return { porArea, areas, estadoEvaluacion };
}

/**
 * Calcula el puntaje final de un área a partir de las respuestas registradas.
 */
async function calculateAreaScore(
  tx: any,
  evaluacionAreaId: string,
  salaId: number,
  areaId: string
): Promise<AreaScore> {
  const ESTADO_EN_PROGRESO = "E";
  const ESTADO_APROBADA = "A";
  const ESTADO_DESAPROBADA = "D";

  // Las partes de cada pauta salen del catálogo de preguntas activas de la sala/área,
  // no de las filas de respuesta: el wizard guarda solo las partes tocadas, así que
  // una parte sin fila es una parte sin responder (ver agruparPorPauta).
  const preguntasActivas = await tx.preguntas.findMany({
    where: {
      sala_id: salaId,
      area_id: areaId,
      OR: [{ activa: true }, { activa: null }],
    },
    select: { id: true, numero: true, puntaje: true, puntaje_invertido: true, minimo_aprobacion: true },
  });

  const filas = await tx.evaluacionesEstudianteAreaPreguntas.findMany({
    where: { evaluaciones_area_id: evaluacionAreaId },
    select: { pregunta_id: true, respuesta: true },
  });
  const respuestaPor = new Map<string, number | null>(filas.map((f: any) => [f.pregunta_id, f.respuesta]));

  const groups = agruparPorPauta(preguntasActivas, respuestaPor);
  const totalGrupos = groups.size;

  const algunaRespondida = Array.from(groups.values()).some((g) => g.respondidas > 0);
  if (!algunaRespondida) {
    return {
      puntajeFinal: 0,
      completado: false,
      totalPuntosPosibles: 0,
      estadoFinalArea: ESTADO_EN_PROGRESO,
      aciertosIndividuales: 0,
      totalPreguntasActivas: totalGrupos,
      algunaRespondida: false,
      alcanzaConLoCargado: false,
    };
  }

  // completado = todas las pautas del área tienen todas sus partes respondidas
  let completado = totalGrupos > 0;
  let gruposAprobados = 0;
  let puntajeFinal = 0;
  let totalPuntosPosibles = 0;

  for (const g of groups.values()) {
    if (g.respondidas < g.total) completado = false;
    totalPuntosPosibles += g.valor;
    if (apruebaPauta({ total: g.total, correctas: g.correctas, minimo: g.minimo })) {
      gruposAprobados += 1;
      puntajeFinal += g.valor;
    }
  }

  const areaRule = await tx.reglasAprobacion.findFirst({
    where: { sala_id: salaId, area_id: areaId },
    select: { aprueba_con: true, puntaje_total: true },
  });

  if (areaRule?.puntaje_total !== null && areaRule?.puntaje_total !== undefined) {
    totalPuntosPosibles = Number(areaRule.puntaje_total);
  }

  const requiredToPass =
    (areaRule?.aprueba_con !== null && areaRule?.aprueba_con !== undefined)
      ? Number(areaRule.aprueba_con)
      : Math.ceil(totalPuntosPosibles * 0.6);

  const estadoFinalArea = !completado
    ? ESTADO_EN_PROGRESO
    : puntajeFinal >= requiredToPass ? ESTADO_APROBADA : ESTADO_DESAPROBADA;

  return {
    puntajeFinal,
    completado,
    totalPuntosPosibles,
    estadoFinalArea,
    aciertosIndividuales: gruposAprobados,
    totalPreguntasActivas: totalGrupos,
    algunaRespondida: true,
    alcanzaConLoCargado: puntajeFinal >= requiredToPass,
  };
}

/**
 * Determina el estado global de una evaluación a partir del estado de sus áreas.
 */
function computeEvaluacionEstadoFromAreas(areaEstados: string[]) {
  const allN = areaEstados.every(s => s === ESTADO_NO_INICIADA);
  if (allN) return ESTADO_NO_INICIADA;

  const anyE = areaEstados.some(s => s === ESTADO_EN_PROGRESO);
  if (anyE) return ESTADO_EN_PROGRESO;

  const allFinal = areaEstados.every(s => s === ESTADO_APROBADA || s === ESTADO_DESAPROBADA);
  if (!allFinal) return ESTADO_EN_PROGRESO;

  const allA = areaEstados.every(s => s === ESTADO_APROBADA);
  if (allA) return ESTADO_APROBADA;

  return ESTADO_DESAPROBADA;
}
