"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AulasRepository = void 0;
const prismaClient_1 = require("../config/prismaClient");
const datos_evaluador_1 = require("../utils/datos-evaluador");
/**
 * Repositorio de acceso a datos para la entidad `Aula`.
 *
 * @remarks
 * Cada método envuelve las operaciones en {@link withRLSContext} para aplicar
 * las políticas de Row Level Security de PostgreSQL.
 */
exports.AulasRepository = {
    /**
     * Crea un aula nueva en la base de datos.
     */
    async create(data) {
        return (0, prismaClient_1.withRLSContext)(async (tx) => {
            return tx.aulas.create({
                data: {
                    sala_id: data.sala_id,
                    escuela_id: data.escuela_id,
                    comision: data.comision,
                    turno: data.turno,
                },
            });
        });
    },
    /**
     * Lista todas las aulas de una escuela, incluyendo sala y docentes asignados.
     */
    async listByEscuela(escuela_id) {
        return (0, prismaClient_1.withRLSContext)(async (tx) => {
            return tx.aulas.findMany({
                where: { escuela_id },
                include: {
                    sala: {
                        select: {
                            id: true,
                            nombre: true,
                            grado: true,
                        },
                    },
                    profesores_aulas: {
                        select: {
                            profesor_id: true,
                            profesor: { select: { personas: { select: { nombre: true, primer_apellido: true } } } },
                        },
                    },
                },
                orderBy: [{ sala_id: "asc" }, { comision: "asc" }],
            });
        });
    },
    /**
     * Actualiza los campos de un aula existente.
     */
    async update(id, data) {
        return (0, prismaClient_1.withRLSContext)(async (tx) => {
            return tx.aulas.update({
                where: { id },
                data: {
                    ...(data.sala_id !== undefined ? { sala_id: data.sala_id } : {}),
                    ...(data.comision !== undefined ? { comision: data.comision } : {}),
                    ...(data.turno !== undefined ? { turno: data.turno } : {}),
                },
            });
        });
    },
    /**
     * Lista aulas de múltiples escuelas (para encargados de zona).
     */
    async listByEscuelas(escuela_ids) {
        return (0, prismaClient_1.withRLSContext)(async (tx) => {
            return tx.aulas.findMany({
                where: { escuela_id: { in: escuela_ids } },
                include: {
                    sala: {
                        select: {
                            id: true,
                            nombre: true,
                            grado: true,
                        },
                    },
                    escuela: {
                        select: {
                            id: true,
                            nombre: true,
                            zona: {
                                select: {
                                    nombre: true,
                                },
                            },
                        },
                    },
                    profesores_aulas: {
                        select: {
                            profesor_id: true,
                            profesor: { select: { personas: { select: { nombre: true, primer_apellido: true } } } },
                        },
                    },
                },
                orderBy: [{ escuela_id: "asc" }, { sala_id: "asc" }, { comision: "asc" }],
            });
        });
    },
    /**
     * Lista todas las aulas del sistema (uso exclusivo del rol `admin`).
     */
    async listAll() {
        return (0, prismaClient_1.withRLSContext)(async (tx) => {
            return tx.aulas.findMany({
                include: {
                    sala: {
                        select: {
                            id: true,
                            nombre: true,
                            grado: true,
                        },
                    },
                    escuela: {
                        select: {
                            id: true,
                            nombre: true,
                            zona: {
                                select: {
                                    nombre: true,
                                },
                            },
                        },
                    },
                    profesores_aulas: {
                        select: {
                            profesor_id: true,
                            profesor: { select: { personas: { select: { nombre: true, primer_apellido: true } } } },
                        },
                    },
                },
                orderBy: [{ escuela_id: "asc" }, { sala_id: "asc" }, { comision: "asc" }],
            });
        });
    },
    /**
     * Elimina un aula de la base de datos.
     */
    async delete(id) {
        return (0, prismaClient_1.withRLSContext)(async (tx) => {
            await tx.aulas.delete({ where: { id } });
        });
    },
    /**
     * Lista las aulas asignadas a un docente, incluyendo los estudiantes activos
     * y el resumen de evaluaciones de cada uno.
     */
    async listByProfesor(usuario_id) {
        return (0, prismaClient_1.withRLSContextAsAdmin)(async (tx) => {
            // usuario_id es el ID de auth/UsuarioPerfil
            // La cadena es: UsuarioPerfil.id → Personas.usuario_id → Profesores.persona_id
            const profesor = await tx.profesores.findFirst({
                where: { personas: { usuario_id } },
                select: { id: true },
            });
            if (!profesor)
                return [];
            const asignaciones = await tx.profesoresAulas.findMany({
                where: {
                    profesor_id: profesor.id,
                    fecha_fin: null,
                },
                include: {
                    aula: {
                        include: {
                            sala: {
                                select: {
                                    id: true,
                                    nombre: true,
                                    grado: true,
                                },
                            },
                            escuela: {
                                select: {
                                    id: true,
                                    nombre: true,
                                },
                            },
                            estudiantes_aulas: {
                                where: { fecha_fin: null, estudiante: { fecha_baja: null } },
                                include: {
                                    estudiante: {
                                        include: {
                                            personas: {
                                                select: {
                                                    id: true,
                                                    nombre: true,
                                                    primer_apellido: true,
                                                    segundo_apellido: true,
                                                    dni: true,
                                                    fecha_nacimiento: true,
                                                },
                                            },
                                            generos: {
                                                select: {
                                                    id: true,
                                                    descripcion: true,
                                                },
                                            },
                                            salas: {
                                                select: {
                                                    id: true,
                                                    nombre: true,
                                                    grado: true,
                                                },
                                            },
                                            escuela: {
                                                select: {
                                                    id: true,
                                                    nombre: true,
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
                orderBy: [{ aula: { escuela_id: "asc" } }, { aula: { sala_id: "asc" } }, { aula: { comision: "asc" } }],
            });
            const byAulaId = new Map();
            for (const asignacion of asignaciones) {
                const aula = asignacion.aula;
                if (!aula || byAulaId.has(aula.id))
                    continue;
                byAulaId.set(aula.id, {
                    id: aula.id,
                    sala_id: aula.sala_id,
                    escuela_id: aula.escuela_id,
                    comision: aula.comision,
                    turno: aula.turno,
                    fecha_creacion: aula.fecha_creacion,
                    sala: aula.sala,
                    escuela: aula.escuela,
                    estudiantes: (aula.estudiantes_aulas || []).map((ea) => ea.estudiante),
                });
            }
            const aulas = Array.from(byAulaId.values());
            const estudianteIds = aulas.flatMap((aula) => (aula.estudiantes || []).map((e) => e.id));
            const resumenPorEstudiante = new Map();
            let contextoPorEst = new Map();
            if (estudianteIds.length > 0) {
                const evalRows = await tx.evaluacionEstudiante.findMany({
                    where: {
                        estudiante_id: { in: estudianteIds },
                        tipo_id: { in: ["inicial", "cierre"] },
                    },
                    select: {
                        estudiante_id: true,
                        tipo_id: true,
                        estado_id: true,
                        fecha_creacion: true,
                        id: true,
                        en_tratamiento: true,
                        tiene_cud: true,
                    },
                    orderBy: [{ fecha_creacion: "desc" }, { id: "desc" }],
                });
                contextoPorEst = (0, datos_evaluador_1.contextoPorEstudiante)(evalRows);
                for (const row of evalRows) {
                    const current = resumenPorEstudiante.get(row.estudiante_id) || { inicial: null, cierre: null };
                    if (row.tipo_id === "inicial" && current.inicial === null)
                        current.inicial = row.estado_id;
                    if (row.tipo_id === "cierre" && current.cierre === null)
                        current.cierre = row.estado_id;
                    resumenPorEstudiante.set(row.estudiante_id, current);
                }
            }
            return aulas.map((aula) => ({
                ...aula,
                estudiantes: (aula.estudiantes || []).map((est) => ({
                    ...est,
                    evaluaciones_resumen: resumenPorEstudiante.get(est.id) ?? { inicial: null, cierre: null },
                    contexto_evaluador: contextoPorEst.get(est.id) ?? datos_evaluador_1.SIN_CONTEXTO,
                })),
            }));
        });
    },
    /**
     * Lista los estudiantes actualmente asignados a un aula específica.
     */
    async listEstudiantesByAula(aula_id) {
        return (0, prismaClient_1.withRLSContext)(async (tx) => {
            const asignaciones = await tx.estudiantesAulas.findMany({
                where: {
                    aula_id,
                    fecha_fin: null,
                    estudiante: { fecha_baja: null },
                },
                include: {
                    estudiante: {
                        include: {
                            personas: {
                                select: {
                                    id: true,
                                    nombre: true,
                                    primer_apellido: true,
                                    segundo_apellido: true,
                                    dni: true,
                                    fecha_nacimiento: true,
                                },
                            },
                            generos: {
                                select: {
                                    id: true,
                                    descripcion: true,
                                },
                            },
                            salas: {
                                select: {
                                    id: true,
                                    nombre: true,
                                    grado: true,
                                },
                            },
                            escuela: {
                                select: {
                                    id: true,
                                    nombre: true,
                                },
                            },
                        },
                    },
                },
                orderBy: [{ estudiante: { personas: { primer_apellido: "asc" } } }, { estudiante: { personas: { nombre: "asc" } } }],
            });
            return asignaciones.map((ea) => ea.estudiante);
        });
    },
    /**
     * Agrega un estudiante a un aula creando un registro activo en `estudiantesAulas`.
     */
    async addEstudiante(estudianteId, aulaId) {
        return (0, prismaClient_1.withRLSContext)(async (tx) => {
            const existing = await tx.estudiantesAulas.findFirst({
                where: { estudiante_id: estudianteId, aula_id: aulaId, fecha_fin: null },
            });
            if (existing) {
                throw new Error("El estudiante ya está asignado a esta aula.");
            }
            return tx.estudiantesAulas.create({
                data: { estudiante_id: estudianteId, aula_id: aulaId },
            });
        });
    },
    /**
     * Desasigna un estudiante de un aula estableciendo `fecha_fin` en la asignación activa.
     */
    async removeEstudiante(estudianteId, aulaId) {
        return (0, prismaClient_1.withRLSContext)(async (tx) => {
            const assignment = await tx.estudiantesAulas.findFirst({
                where: { estudiante_id: estudianteId, aula_id: aulaId, fecha_fin: null },
            });
            if (!assignment) {
                throw new Error("El estudiante no está asignado a esta aula.");
            }
            return tx.estudiantesAulas.update({
                where: { id: assignment.id },
                data: { fecha_fin: new Date() },
            });
        });
    },
};
