import { createSelector } from '@reduxjs/toolkit';
import { RootState } from '../store';
import { ReparacionRelacionada, ReparacionType, Reparaciones } from '../../types/reparacion';
import { Drones } from '../../types/drone';
import { ModeloDrone, ModelosDrone } from '../../types/modeloDrone';
import { Filtro } from '../../types/Filtro';
import { AsignacionCompromiso, AsignacionIntervencion, EstadoAsignacion, OrigenAsignacion } from '../../types/intervencion';
import { estados } from '../../datos/estados';
import { obtenerEstadoSeguro, esEstadoLegacy } from '../../utils/estadosHelper';
import { esReparacionResuelta, esEstadoPrevioAAceptacion, esTransicionValida, EstadoReparacion } from '../../usecases/estadosReparacion';
import { calcularRankingModelosDrone } from '../../usecases/estadisticasModelosDrone';
import { puedeConfirmarAbandono, puedeEnviarAvisoAbandono } from '../../usecases/abandonoReparacion';

// Constantes para filtros
/**
 * Estados que no se consideran prioritarios en los filtros
 * Incluye estados finalizados, cancelados y legacy
 */
const ESTADOS_NO_PRIORITARIOS = ["Entregado", "Liquidación", "Abandonado", "Respondido", "Finalizado", "Cancelado"];
const ASIGNACIONES_COMPROMISO_VACIAS: AsignacionCompromiso[] = [];
const DRONES_VACIOS: Drones = {};
const MODELOS_DRONE_VACIOS: ModelosDrone = {};

/**
 * Normaliza un string removiendo tildes y diacríticos
 * @param str - String a normalizar
 * @returns String sin tildes ni diacríticos
 */
const normalizeString = (str: string | undefined): string => {
  if (!str) return '';
  return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
};

export const getPrecioParaListaReparaciones = (reparacion: ReparacionType): number => {
  const precioDiagnostico = Number(reparacion.data.PresuDiRep ?? 0);
  return precioDiagnostico > 0
    ? precioDiagnostico
    : Number(reparacion.data.PresuFiRep ?? 0);
};

// Tipos para los selectores
type ReparacionSelector = (state: RootState) => ReparacionType | undefined;
type ReparacionArraySelector = (state: RootState) => ReparacionType[];
type BooleanSelector = (state: RootState) => boolean;
type PaginacionSelector = (state: RootState) => {
  items: ReparacionType[];
  total: number;
  hasMore: boolean;
};

// ============================================================================
// SELECTORES BASE
// ============================================================================

/**
 * Selector base para obtener el diccionario completo de reparaciones
 * Complejidad: O(1)
 * @param state - Estado global de Redux
 * @returns Diccionario de reparaciones
 */
export const selectReparacionesDictionary = (state: RootState): Reparaciones =>
  state.reparacion.coleccionReparaciones;

/**
 * Selector base para obtener el filtro actual
 * Complejidad: O(1)
 * @param state - Estado global de Redux
 * @returns Filtro actual
 */
export const selectReparacionFilter = (state: RootState): Filtro =>
  state.reparacion.filter;

const selectPedidosRepuestoArray = createSelector(
  [(state: RootState) => state.pedidoRepuesto.coleccionPedidos],
  (pedidos) => Object.values(pedidos)
);

/**
 * Selector base para obtener las asignaciones de intervenciones de la reparación actual
 * Complejidad: O(1)
 * @param state - Estado global de Redux
 * @returns Array de asignaciones de intervenciones de la reparación actual
 */
export const selectIntervencionesDeReparacionActual = (state: RootState): AsignacionIntervencion[] =>
  state.reparacion.intervencionesDeReparacionActual;

export const selectAsignacionesCompromiso = (state: RootState) =>
  state.reparacion?.asignacionesCompromiso || ASIGNACIONES_COMPROMISO_VACIAS;

export const selectDemandaPorRepuesto = createSelector(
  [selectAsignacionesCompromiso],
  (asignaciones): Record<string, number> => {
    const demanda: Record<string, number> = {};

    asignaciones.forEach(asignacion => {
      if (asignacion.estadoReparacion !== 'Aceptado' && asignacion.estadoReparacion !== 'Repuestos') return;
      if (!asignacion.incluyeRepuestosTaller) return;

      asignacion.repuestosSnapshot.forEach(repuesto => {
        const cantidad = Number(repuesto.quantity) || 0;
        if (cantidad <= 0) return;
        demanda[repuesto.partId] = (demanda[repuesto.partId] || 0) + cantidad;
      });
    });

    return demanda;
  }
);

export const selectCompromisoPorRepuesto = createSelector(
  [selectDemandaPorRepuesto, (state: RootState) => state.repuesto?.coleccionRepuestos],
  (demanda, coleccionRepuestos): Record<string, number> => {
    const compromiso: Record<string, number> = {};

    Object.entries(demanda).forEach(([partId, cantidadDemandada]) => {
      const repuesto = coleccionRepuestos?.[partId];
      // Durante la carga inicial puede no existir aún el catálogo. Se conserva
      // la demanda hasta que haya stock disponible para evaluar el tope.
      if (!repuesto) {
        compromiso[partId] = cantidadDemandada;
        return;
      }

      const stockDisponible = Math.max(0, Number(repuesto.data.StockRepu) || 0);
      const cantidadComprometida = Math.min(cantidadDemandada, stockDisponible);
      if (cantidadComprometida > 0) compromiso[partId] = cantidadComprometida;
    });

    return compromiso;
  }
);

export const selectIntervencionesPresupuestadas = createSelector(
  [selectIntervencionesDeReparacionActual],
  (intervenciones): AsignacionIntervencion[] => intervenciones.filter(
    asignacion => asignacion.data.origen !== OrigenAsignacion.ADICIONAL
  )
);

export const selectReparacionesPorIntervencionId = (
  state: RootState,
  intervencionId: string,
): ReparacionRelacionada[] =>
  state.reparacion.reparacionesPorIntervencion[intervencionId]?.reparaciones || [];

export const selectEstadoReparacionesPorIntervencionId = (
  state: RootState,
  intervencionId: string,
): 'idle' | 'loading' | 'succeeded' | 'failed' =>
  state.reparacion.reparacionesPorIntervencion[intervencionId]?.status || 'idle';

// ============================================================================
// SELECTORES DE ACCESO POR ID
// ============================================================================

/**
 * Selector para obtener una reparación específica por ID
 * Complejidad: O(1) - Acceso directo por clave
 * @param reparacionId - ID de la reparación
 * @returns Función selector que retorna la reparación o undefined
 */
export const selectReparacionById = (reparacionId: string): ReparacionSelector =>
  createSelector(
    [selectReparacionesDictionary],
    (reparaciones): ReparacionType | undefined => reparaciones[reparacionId]
  );

/**
 * Selector para obtener múltiples reparaciones por IDs
 * Complejidad: O(k) donde k es la cantidad de IDs
 * @param reparacionIds - Array de IDs de reparaciones
 * @returns Función selector que retorna array de reparaciones
 */
export const selectReparacionesByIds = (reparacionIds: string[]): ReparacionArraySelector =>
  createSelector(
    [selectReparacionesDictionary],
    (reparaciones): ReparacionType[] =>
      reparacionIds
        .map(id => reparaciones[id])
        .filter((reparacion): reparacion is ReparacionType => reparacion !== undefined)
  );

// ============================================================================
// SELECTORES DE TRANSFORMACIÓN
// ============================================================================

/**
 * Selector memoizado para convertir diccionario a array
 * Complejidad: O(n) solo cuando cambia la colección
 * @returns Array de todas las reparaciones
 */
export const selectReparacionesArray = createSelector(
  [selectReparacionesDictionary],
  (reparaciones): ReparacionType[] => Object.values(reparaciones)
);

export const selectReparacionesListasParaAvisoAbandono = createSelector(
  [
    selectReparacionesArray,
    (_state: RootState, ahora: number = Date.now()) => ahora,
  ],
  (reparaciones, ahora): ReparacionType[] => reparaciones
    .filter(reparacion => puedeEnviarAvisoAbandono(reparacion, ahora))
    .sort((a, b) => Number(a.data.FeRecRep) - Number(b.data.FeRecRep))
);

export const selectRankingModelosDrone = createSelector(
  [
    selectReparacionesArray,
    (state: RootState) => state.drone.coleccionDrones,
    (state: RootState) => state.modeloDrone.coleccionModelosDrone,
  ],
  (reparaciones, drones, modelosDrone) => calcularRankingModelosDrone(
    reparaciones,
    drones,
    modelosDrone,
  )
);

/**
 * Selector memoizado para obtener todos los IDs de reparaciones
 * Complejidad: O(n) solo cuando cambia la colección
 * @returns Array de IDs de reparaciones
 */
export const selectReparacionIds = createSelector(
  [selectReparacionesDictionary],
  (reparaciones): string[] => Object.keys(reparaciones)
);

// ============================================================================
// SELECTORES DE FILTRADO Y BÚSQUEDA
// ============================================================================

/**
 * Selector memoizado para obtener reparaciones filtradas
 * Complejidad: O(n) solo cuando cambian las reparaciones o el filtro
 * @returns Array de reparaciones filtradas
 */
export const selectReparacionesFiltradas = createSelector(
  [selectReparacionesArray, selectReparacionFilter],
  (reparaciones, filtro): ReparacionType[] => {
    let reparacionesFiltradas = [...reparaciones];

    // Filtro por búsqueda de texto
    if (filtro.search && filtro.search.trim() !== '') {
      // Cuando hay búsqueda activa, buscar en TODAS las reparaciones (ignorar filtro de prioritarias)
      const searchTerm = normalizeString(filtro.search);
      reparacionesFiltradas = reparacionesFiltradas.filter(reparacion => {
        const data = reparacion.data;
        return (
          // Campos de identificación
          normalizeString(data.ModeloDroneNameRep).includes(searchTerm) ||
          normalizeString(data.NumeroSerieRep).includes(searchTerm) ||
          normalizeString(data.EstadoRep).includes(searchTerm) ||
          // Campos de usuario
          normalizeString(data.NombreUsu).includes(searchTerm) ||
          normalizeString(data.ApellidoUsu).includes(searchTerm) ||
          normalizeString(data.EmailUsu).includes(searchTerm) ||
          normalizeString(data.TelefonoUsu).includes(searchTerm) ||
          // Campos de descripción y diagnóstico
          normalizeString(data.DescripcionUsuRep).includes(searchTerm) ||
          normalizeString(data.DiagnosticoRep).includes(searchTerm) ||
          normalizeString(data.DescripcionTecRep).includes(searchTerm) ||
          // Campos de notas y observaciones
          normalizeString(data.AnotacionesRep).includes(searchTerm) ||
          normalizeString(data.DriveRep).includes(searchTerm) ||
          normalizeString(data.InformeRep).includes(searchTerm) ||
          // Campos de repuestos
          normalizeString(data.TxtRepuestosRep).includes(searchTerm) ||
          normalizeString(data.ObsRepuestos).includes(searchTerm) ||
          // Campos de entrega
          normalizeString(data.TxtEntregaRep).includes(searchTerm) ||
          normalizeString(data.SeguimientoEntregaRep).includes(searchTerm)
        );
      });
    } else {
      // Solo aplicar filtro de estados prioritarios cuando NO hay búsqueda activa
      if (filtro.estadosPrioritarios) {
        reparacionesFiltradas = reparacionesFiltradas.filter(reparacion =>
          !ESTADOS_NO_PRIORITARIOS.includes(reparacion.data.EstadoRep)
        );
      }
    }

    // Filtro por estados específicos (OR: muestra si coincide con alguno de los seleccionados)
    if (filtro.estadosReparacion && filtro.estadosReparacion.length > 0) {
      reparacionesFiltradas = reparacionesFiltradas.filter(reparacion =>
        filtro.estadosReparacion.includes(reparacion.data.EstadoRep)
      );
    }

    return reparacionesFiltradas;
  }
);

/**
 * Selector memoizado para reparaciones filtradas y ordenadas por prioridad de estado y fecha
 * Combina filtrado y ordenamiento en una sola operación memoizada
 * Primero ordena por prioridad, luego por fecha (más recientes primero) dentro de cada prioridad
 * Complejidad: O(n log n) solo cuando cambian las reparaciones, filtro o estados
 * @returns Array de reparaciones filtradas y ordenadas por prioridad de estado y fecha
 */
export const selectReparacionesFitradasYOrdenadas = createSelector(
  [selectReparacionesFiltradas],
  (reparacionesFiltradas): ReparacionType[] => {
    return [...reparacionesFiltradas].sort((a, b) => {
      const prioridadA = estados[a.data.EstadoRep]?.prioridad || 999;
      const prioridadB = estados[b.data.EstadoRep]?.prioridad || 999;
      
      // Primero comparar por prioridad
      if (prioridadA !== prioridadB) {
        return prioridadA - prioridadB;
      }
      
      // Si tienen la misma prioridad, ordenar por fecha (más recientes primero)
      const fechaA = a.data.FeConRep || 0;
      const fechaB = b.data.FeConRep || 0;
      return fechaB - fechaA;
    });
  }
);

/**
 * Selector para buscar reparaciones por término específico
 * @param searchTerm - Término de búsqueda
 * @returns Función selector que retorna reparaciones que coinciden
 */
export const selectReparacionesBySearch = (searchTerm: string): ReparacionArraySelector =>
  createSelector(
    [selectReparacionesArray],
    (reparaciones): ReparacionType[] => {
      if (!searchTerm || searchTerm.trim() === '') return reparaciones;

      const term = searchTerm.toLowerCase();
      return reparaciones.filter(reparacion => {
        const data = reparacion.data;
        return (
          // Campos de identificación
          data.ModeloDroneNameRep?.toLowerCase().includes(term) ||
          data.NumeroSerieRep?.toLowerCase().includes(term) ||
          data.EstadoRep?.toLowerCase().includes(term) ||
          // Campos de usuario
          data.NombreUsu?.toLowerCase().includes(term) ||
          data.ApellidoUsu?.toLowerCase().includes(term) ||
          data.EmailUsu?.toLowerCase().includes(term) ||
          data.TelefonoUsu?.toLowerCase().includes(term) ||
          // Campos de descripción y diagnóstico
          data.DescripcionUsuRep?.toLowerCase().includes(term) ||
          data.DiagnosticoRep?.toLowerCase().includes(term) ||
          data.DescripcionTecRep?.toLowerCase().includes(term) ||
          // Campos de notas y observaciones
          data.AnotacionesRep?.toLowerCase().includes(term) ||
          data.DriveRep?.toLowerCase().includes(term) ||
          data.InformeRep?.toLowerCase().includes(term) ||
          // Campos de repuestos
          data.TxtRepuestosRep?.toLowerCase().includes(term) ||
          data.ObsRepuestos?.toLowerCase().includes(term) ||
          // Campos de entrega
          data.TxtEntregaRep?.toLowerCase().includes(term) ||
          data.SeguimientoEntregaRep?.toLowerCase().includes(term)
        );
      });
    }
  );

// ============================================================================
// SELECTORES DE FILTRADO POR ESTADO
// ============================================================================

/**
 * Selector para reparaciones por estado específico
 * @param estado - Estado de la reparación
 * @returns Función selector que retorna reparaciones con el estado especificado
 */
export const selectReparacionesByEstado = (estado: string): ReparacionArraySelector =>
  createSelector(
    [selectReparacionesArray],
    (reparaciones): ReparacionType[] =>
      reparaciones.filter(reparacion => reparacion.data.EstadoRep === estado)
  );

/**
 * Selector memoizado para reparaciones por estados prioritarios
 * @returns Array de reparaciones con estados prioritarios
 */
export const selectReparacionesEstadosPrioritarios = createSelector(
  [selectReparacionesArray],
  (reparaciones): ReparacionType[] => {
    return reparaciones.filter(reparacion =>
      !ESTADOS_NO_PRIORITARIOS.includes(reparacion.data.EstadoRep)
    );
  }
);

// Días de tolerancia por estado antes de considerarse urgente
const UMBRAL_URGENCIA_DIAS: Record<string, number> = {
  Consulta: 5,
  Recibido: 5,
  Revisado: 5,
  Aceptado: 15,
};

// Orden normal de prioridad (sin urgencia)
const ORDEN_ESTADO_NORMAL: Record<string, number> = {
  Consulta: 1,
  Recibido: 2,
  Revisado: 3,
  Aceptado: 4,
};

function getFechaIngresoMs(reparacion: ReparacionType): number {
  return Number(reparacion.data.FeRecRep) || Number(reparacion.data.FeConRep) || 0;
}

function getDiasDesdeIngreso(reparacion: ReparacionType): number {
  const fechaMs = getFechaIngresoMs(reparacion);
  if (!fechaMs) return 0;
  return (Date.now() - fechaMs) / (1000 * 60 * 60 * 24);
}

export function esUrgente(reparacion: ReparacionType): boolean {
  const estado = reparacion.data.EstadoRep;
  const umbral = UMBRAL_URGENCIA_DIAS[estado];
  if (umbral === undefined) return false;
  return getDiasDesdeIngreso(reparacion) > umbral;
}

export function getDiasAtrasoUrgencia(reparacion: ReparacionType): number {
  const estado = reparacion.data.EstadoRep;
  const umbral = UMBRAL_URGENCIA_DIAS[estado];
  if (umbral === undefined) return 0;

  const diasAtraso = Math.floor(getDiasDesdeIngreso(reparacion) - umbral);
  return Math.max(0, diasAtraso);
}

/**
 * Selector memoizado para reparaciones que requieren acción inmediata.
 * Orden: urgentes primero (más antiguas primero), luego por estado
 * (Consulta → Recibido → Revisado → Aceptado), y dentro de cada grupo
 * las más antiguas primero.
 * Una reparación es urgente si supera el umbral de días por estado:
 * Consulta > 5 días, Recibido > 5 días, Revisado > 5 días, Aceptado > 15 días.
 */
export const selectReparacionesAccionInmediata = createSelector(
  [selectReparacionesArray],
  (reparaciones): ReparacionType[] => {
    const estadosAccion = ["Consulta", "Recibido", "Revisado", "Aceptado"];
    return reparaciones
      .filter(reparacion => estadosAccion.includes(reparacion.data.EstadoRep))
      .sort((a, b) => {
        const urgenteA = esUrgente(a);
        const urgenteB = esUrgente(b);
        // Urgentes van primero
        if (urgenteA !== urgenteB) return urgenteA ? -1 : 1;
        // En ambos casos (urgentes y no urgentes): ordenar por estado, luego por fecha
        const ordenA = ORDEN_ESTADO_NORMAL[a.data.EstadoRep] ?? 99;
        const ordenB = ORDEN_ESTADO_NORMAL[b.data.EstadoRep] ?? 99;
        if (ordenA !== ordenB) return ordenA - ordenB;
        const fechaA = getFechaIngresoMs(a);
        const fechaB = getFechaIngresoMs(b);
        return fechaA - fechaB;
      });
  }
);

/**
 * Selector para obtener el ModeloDroneId del drone asociado a una reparación
 * @param reparacionId - ID de la reparación
 * @returns Función selector que retorna el ModeloDroneId o null si no hay drone
 */
export const selectModeloDroneIdByReparacionId = (reparacionId: string) =>
  createSelector(
    [
      (state: RootState) => selectReparacionById(reparacionId)(state),
      (state: RootState) => state.drone.coleccionDrones,
    ],
    (reparacion, drones) => {
      if (!reparacion?.data.DroneId) return null;
      
      const drone = drones[reparacion.data.DroneId];
      if (!drone?.data.ModeloDroneId) return null;
      
      return drone.data.ModeloDroneId;
    }
  );

/**
 * Selector para obtener el nombre del modelo de drone de una reparación
 * @param reparacionId - ID de la reparación
 * @returns Función selector que retorna el nombre del modelo o null
 */
export const selectModeloNombreByReparacionId = (reparacionId: string) =>
  createSelector(
    [
      (state: RootState) => selectReparacionById(reparacionId)(state),
      (state: RootState) => state.drone.coleccionDrones,
      (state: RootState) => state.modeloDrone.coleccionModelosDrone
    ],
    (reparacion, drones, modelos) => {
      if (!reparacion?.data.DroneId) return null;
      
      const drone = drones[reparacion.data.DroneId];
      if (!drone?.data.ModeloDroneId) return null;
      
      const modelo = modelos[drone.data.ModeloDroneId];
      return modelo?.data.NombreModelo || null;
    }
  );

/**
 * Selector memoizado para reparaciones pendientes
 * @returns Array de reparaciones pendientes
 */
export const selectReparacionesPendientes = createSelector(
  [selectReparacionesArray],
  (reparaciones): ReparacionType[] =>
    reparaciones.filter(reparacion =>
      !['Entregado', 'Cancelado'].includes(reparacion.data.EstadoRep)
    )
);

/**
 * Selector memoizado para reparaciones completadas
 * @returns Array de reparaciones completadas
 */
export const selectReparacionesCompletadas = createSelector(
  [selectReparacionesArray],
  (reparaciones): ReparacionType[] =>
    reparaciones.filter(reparacion =>
      ['Entregado', 'Reparado'].includes(reparacion.data.EstadoRep)
    )
);

// ============================================================================
// SELECTORES DE FILTRADO POR USUARIO
// ============================================================================

/**
 * Selector para reparaciones de un usuario específico
 * @param usuarioId - ID del usuario
 * @returns Función selector que retorna reparaciones del usuario
 */
export const selectReparacionesByUsuario = (usuarioId: string): ReparacionArraySelector =>
  createSelector(
    [selectReparacionesArray],
    (reparaciones): ReparacionType[] =>
      reparaciones.filter(reparacion => reparacion.data.UsuarioRep === usuarioId)
  );

/**
 * Selector para reparaciones por email de usuario
 * @param email - Email del usuario
 * @returns Función selector que retorna reparaciones del usuario
 */
export const selectReparacionesByEmail = (email: string): ReparacionArraySelector =>
  createSelector(
    [selectReparacionesArray],
    (reparaciones): ReparacionType[] =>
      reparaciones.filter(reparacion => reparacion.data.EmailUsu === email)
  );

// ============================================================================
// SELECTORES DE FILTRADO POR DRONE
// ============================================================================

/**
 * Selector para reparaciones de un drone específico
 * @param droneId - ID del drone
 * @returns Función selector que retorna reparaciones del drone
 */
export const selectReparacionesByDrone = (droneId: string): ReparacionArraySelector =>
  createSelector(
    [selectReparacionesArray],
    (reparaciones): ReparacionType[] =>
      reparaciones.filter(reparacion => reparacion.data.DroneId === droneId)
  );

/**
 * Selector para ampliaciones de una reparación padre.
 * @param parentRepairId - ID de la reparación padre
 * @returns Función selector que retorna reparaciones vinculadas al padre
 */
export const selectReparacionesByParentId = (parentRepairId: string): ReparacionArraySelector =>
  createSelector(
    [selectReparacionesArray],
    (reparaciones): ReparacionType[] =>
      reparaciones.filter(reparacion => reparacion.data.ParentRepairId === parentRepairId)
  );

/**
 * Selector para obtener todas las fotos de las reparaciones de un drone
 * @param droneId - ID del drone
 * @returns Función selector que retorna array de URLs de fotos
 */
export const selectFotosByDrone = (droneId: string): (state: RootState) => string[] =>
  createSelector(
    [(state: RootState) => selectReparacionesByDrone(droneId)(state)],
    (reparaciones): string[] => {
      const fotos: string[] = [];
      reparaciones.forEach(reparacion => {
        if (reparacion.data.urlsFotos && reparacion.data.urlsFotos.length > 0) {
          fotos.push(...reparacion.data.urlsFotos);
        }
      });
      return fotos;
    }
  );

/**
 * Selector para reparaciones por número de serie
 * @param numeroSerie - Número de serie del drone
 * @returns Función selector que retorna reparaciones del drone
 */
export const selectReparacionesByNumeroSerie = (numeroSerie: string): ReparacionArraySelector =>
  createSelector(
    [selectReparacionesArray],
    (reparaciones): ReparacionType[] =>
      reparaciones.filter(reparacion => reparacion.data.NumeroSerieRep === numeroSerie)
  );

// ============================================================================
// SELECTORES DE ORDENAMIENTO
// ============================================================================

/**
 * Selector memoizado para reparaciones ordenadas por fecha de creación (más recientes primero)
 * @returns Array de reparaciones ordenadas
 */
export const selectReparacionesOrdenadas = createSelector(
  [selectReparacionesFiltradas],
  (reparaciones): ReparacionType[] =>
    [...reparaciones].sort((a, b) => b.data.FeConRep as number - (a.data.FeConRep as number))
);

/**
 * Selector memoizado para reparaciones ordenadas por prioridad
 * @returns Array de reparaciones ordenadas por prioridad
 */
export const selectReparacionesByPrioridad = createSelector(
  [selectReparacionesArray],
  (reparaciones): ReparacionType[] =>
    [...reparaciones].sort((a, b) => b.data.PrioridadRep as number - (a.data.PrioridadRep as number))
);

/**
 * Selector para reparaciones ordenadas por campo específico
 * @param campo - Campo por el cual ordenar
 * @param ascendente - Si el orden es ascendente (true) o descendente (false)
 * @returns Función selector que retorna reparaciones ordenadas
 */
export const selectReparacionesOrderBy = (
  campo: keyof ReparacionType['data'],
  ascendente = true
): ReparacionArraySelector =>
  createSelector(
    [selectReparacionesArray],
    (reparaciones): ReparacionType[] =>
      [...reparaciones].sort((a, b) => {
        const valorA = a.data[campo];
        const valorB = b.data[campo];
        
        // Manejo de valores undefined/null
        if (valorA == null && valorB == null) return 0;
        if (valorA == null) return ascendente ? 1 : -1;
        if (valorB == null) return ascendente ? -1 : 1;
        
        if (valorA < valorB) return ascendente ? -1 : 1;
        if (valorA > valorB) return ascendente ? 1 : -1;
        return 0;
      })
  );

// ============================================================================
// SELECTORES DE ESTADÍSTICAS
// ============================================================================

/**
 * Selector memoizado para el total de reparaciones
 * @returns Número total de reparaciones
 */
export const selectTotalReparaciones = createSelector(
  [selectReparacionesDictionary],
  (reparaciones): number => Object.keys(reparaciones).length
);

/**
 * Selector memoizado para estadísticas por estado
 * @returns Objeto con conteo de reparaciones por estado
 */
export const selectEstadisticasPorEstado = createSelector(
  [selectReparacionesArray],
  (reparaciones): Record<string, number> => {
    const estadisticas: Record<string, number> = {};
    
    reparaciones.forEach(reparacion => {
      const estado = reparacion.data.EstadoRep;
      estadisticas[estado] = (estadisticas[estado] || 0) + 1;
    });
    
    return estadisticas;
  }
);

/**
 * Selector memoizado para estadísticas de prioridad
 * @returns Objeto con conteo de reparaciones por nivel de prioridad
 */
export const selectEstadisticasPorPrioridad = createSelector(
  [selectReparacionesArray],
  (reparaciones): Record<number, number> => {
    const estadisticas: Record<number, number> = {};
    
    reparaciones.forEach(reparacion => {
      const prioridad = reparacion.data.PrioridadRep;
      estadisticas[prioridad as number] = (estadisticas[prioridad as number] || 0) + 1;
    });
    
    return estadisticas;
  }
);

/**
 * Selector memoizado para total de presupuestos
 * @returns Suma total de todos los presupuestos finales
 */
export const selectTotalPresupuestos = createSelector(
  [selectReparacionesArray],
  (reparaciones): number =>
    reparaciones.reduce((total, reparacion) => total + (reparacion.data.PresuFiRep || 0), 0)
);

// ============================================================================
// SELECTORES DE FILTRADO POR FECHAS
// ============================================================================

/**
 * Selector para reparaciones en rango de fechas
 * @param fechaInicio - Fecha de inicio (timestamp)
 * @param fechaFin - Fecha de fin (timestamp)
 * @returns Función selector que retorna reparaciones en el rango
 */
export const selectReparacionesByFechas = (fechaInicio: number, fechaFin: number): ReparacionArraySelector =>
  createSelector(
    [selectReparacionesArray],
    (reparaciones): ReparacionType[] =>
      reparaciones.filter(reparacion => {
        const fecha = reparacion.data.FeConRep;
        return fecha as number >= fechaInicio && fecha as number <= fechaFin;
      })
  );

/**
 * Selector memoizado para reparaciones del mes actual
 * @returns Array de reparaciones del mes actual
 */
export const selectReparacionesMesActual = createSelector(
  [selectReparacionesArray],
  (reparaciones): ReparacionType[] => {
    const ahora = new Date();
    const inicioMes = new Date(ahora.getFullYear(), ahora.getMonth(), 1).getTime();
    const finMes = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 0, 23, 59, 59).getTime();
    
    return reparaciones.filter(reparacion => {
      const fecha = reparacion.data.FeConRep;
      return fecha as number >= inicioMes && fecha as number <= finMes;
    });
  }
);

// ============================================================================
// SELECTORES DE VALIDACIÓN
// ============================================================================

/**
 * Selector para verificar si existe una reparación
 * @param reparacionId - ID de la reparación
 * @returns Función selector que retorna true si existe
 */
export const selectReparacionExists = (reparacionId: string): BooleanSelector =>
  createSelector(
    [selectReparacionesDictionary],
    (reparaciones): boolean => reparacionId in reparaciones
  );

/**
 * Selector memoizado para verificar si hay reparaciones cargadas
 * @returns true si hay al menos una reparación
 */
export const selectHasReparaciones = createSelector(
  [selectReparacionesDictionary],
  (reparaciones): boolean => Object.keys(reparaciones).length > 0
);

// ============================================================================
// SELECTORES PARA COMPONENTES ESPECÍFICOS
// ============================================================================

/**
 * Selector optimizado para lista de reparaciones con paginación
 * @param page - Número de página (base 0)
 * @param pageSize - Tamaño de página
 * @returns Función selector con reparaciones paginadas
 */
export const selectReparacionesPaginadas = (page: number, pageSize: number): PaginacionSelector =>
  createSelector(
    [selectReparacionesOrdenadas],
    (reparaciones): {
      items: ReparacionType[];
      total: number;
      hasMore: boolean;
    } => {
      const startIndex = page * pageSize;
      const endIndex = startIndex + pageSize;
      const items = reparaciones.slice(startIndex, endIndex);
      
      return {
        items,
        total: reparaciones.length,
        hasMore: endIndex < reparaciones.length,
      };
    }
  );

/**
 * Selector para dashboard de reparaciones
 * @returns Objeto con datos resumidos para dashboard
 */
export const selectReparacionesDashboard = createSelector(
  [
    selectTotalReparaciones,
    selectReparacionesPendientes,
    selectReparacionesCompletadas,
    selectEstadisticasPorEstado,
    selectTotalPresupuestos,
  ],
  (total, pendientes, completadas, estadisticasPorEstado, totalPresupuestos) => ({
    total,
    pendientes: pendientes.length,
    completadas: completadas.length,
    estadisticasPorEstado,
    totalPresupuestos,
    porcentajeCompletadas: total > 0 ? Math.round((completadas.length / total) * 100) : 0,
  })
);

// ============================================================================
// SELECTORES DE COMPATIBILIDAD Y MIGRACIÓN
// ============================================================================

/**
 * Selector memoizado para reparaciones con estados legacy
 * @returns Array de reparaciones que requieren migración
 */
export const selectReparacionesConEstadosLegacy = createSelector(
  [selectReparacionesArray],
  (reparaciones): ReparacionType[] => {
    const estadosLegacy = ['Reparar', 'Repuestos', 'Entregado', 'Venta', 'Liquidación'];
    return reparaciones.filter(reparacion =>
      estadosLegacy.includes(reparacion.data.EstadoRep)
    );
  }
);

/**
 * Selector memoizado para reparaciones con estados indefinidos
 * @returns Array de reparaciones con estado "Indefinido"
 */
export const selectReparacionesEstadoIndefinido = createSelector(
  [selectReparacionesArray],
  (reparaciones): ReparacionType[] =>
    reparaciones.filter(reparacion => reparacion.data.EstadoRep === "Indefinido")
);

/**
 * Selector memoizado para estadísticas de migración
 * @returns Objeto con estadísticas de estados legacy
 */
export const selectEstadisticasMigracion = createSelector(
  [selectReparacionesArray, selectReparacionesConEstadosLegacy, selectReparacionesEstadoIndefinido],
  (todasReparaciones, reparacionesLegacy, reparacionesIndefinidas) => {
    const estadisticasLegacy = reparacionesLegacy.reduce((acc, reparacion) => {
      const estado = reparacion.data.EstadoRep;
      acc[estado] = (acc[estado] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    return {
      total: todasReparaciones.length,
      conEstadosLegacy: reparacionesLegacy.length,
      conEstadoIndefinido: reparacionesIndefinidas.length,
      estadisticasLegacy,
      porcentajeLegacy: todasReparaciones.length > 0 
        ? Math.round((reparacionesLegacy.length / todasReparaciones.length) * 100) 
        : 0,
    };
  }
);

// ============================================================================
// SELECTORES PARA ESTADO "REPUESTOS"
// ============================================================================

/**
 * Selector memoizado para reparaciones en estado "Repuestos"
 * Retorna todas las reparaciones que están esperando la llegada de repuestos
 * Complejidad: O(n) donde n = total de reparaciones
 * 
 * @returns Array de reparaciones en estado "Repuestos"
 */
export const selectReparacionesEnRepuestos = createSelector(
  [selectReparacionesArray],
  (reparaciones): ReparacionType[] =>
    reparaciones.filter(reparacion => reparacion.data.EstadoRep === "Repuestos")
);

/**
 * Selector memoizado para contador de reparaciones en cada estado
 * Incluye el nuevo estado "Repuestos"
 * Complejidad: O(n) donde n = total de reparaciones
 * 
 * @returns Record con cantidad de reparaciones por estado
 */
export const selectContadorEstados = createSelector(
  [selectReparacionesArray],
  (reparaciones): Record<string, number> => {
    return reparaciones.reduce((acc, rep) => {
      const estado = rep.data.EstadoRep;
      acc[estado] = (acc[estado] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
  }
);

/**
 * Selector memoizado para cantidad de reparaciones en Repuestos
 * Útil para mostrar badges en UI
 * Complejidad: O(n) donde n = total de reparaciones
 * 
 * @returns Número de reparaciones esperando repuestos
 */
export const selectCantidadEnRepuestos = createSelector(
  [selectReparacionesEnRepuestos],
  (reparacionesEnRepuestos): number => reparacionesEnRepuestos.length
);

/**
 * Selector memoizado para reparaciones en Repuestos con observaciones
 * Útil para filtrar reparaciones que tienen detalles específicos
 * Complejidad: O(n) donde n = reparaciones en Repuestos
 * 
 * @returns Array de reparaciones en Repuestos con observaciones
 */
export const selectReparacionesEnRepuestosConObservaciones = createSelector(
  [selectReparacionesEnRepuestos],
  (reparacionesEnRepuestos): ReparacionType[] =>
    reparacionesEnRepuestos.filter(rep => 
      rep.data.ObsRepuestos && rep.data.ObsRepuestos.trim().length > 0
    )
);

// ============================================================================
// SELECTORES DERIVADOS PARA LÓGICA DE NEGOCIO
// ============================================================================

/**
 * Selector que verifica si todas las asignaciones de una reparación están completadas
 * @param reparacionId - ID de la reparación
 * @returns Función selector que retorna true si todas las asignaciones están completadas
 */
export const selectTodasAsignacionesCompletadas = (reparacionId: string) =>
  createSelector(
    [selectIntervencionesDeReparacionActual],
    (asignaciones): boolean => {
      // Si no hay asignaciones, consideramos que no hay nada que completar
      // por lo que devolvemos true (no hay impedimento)
      if (!asignaciones || asignaciones.length === 0) {
        return true;
      }
      
      // Verificar que la reparación actual corresponde al reparacionId solicitado
      const perteneceAReparacion = asignaciones.every(
        asignacion => asignacion.data.reparacionId === reparacionId
      );
      
      if (!perteneceAReparacion) {
        // Si las asignaciones no pertenecen a esta reparación, asumir que no hay asignaciones
        return true;
      }
      
      // Todas las asignaciones deben estar completadas
      return asignaciones.every(
        asignacion => asignacion.data.estado === EstadoAsignacion.COMPLETADA
      );
    }
  );

/**
 * Selector que verifica si una reparación puede avanzar a un estado específico
 * Encapsula toda la lógica de transiciones de estado, incluyendo reglas de negocio
 * como la verificación de asignaciones completadas para el estado "Reparado"
 */
export const selectPuedeAvanzarA = (reparacionId: string, nombreEstadoDestino: string) =>
  createSelector(
    [
      (state: RootState) => selectReparacionById(reparacionId)(state),
      (state: RootState) => selectTodasAsignacionesCompletadas(reparacionId)(state),
    ],
    (reparacion, todasAsignacionesCompletadas): boolean => {
      if (!reparacion) return false;

      const estadoActual = obtenerEstadoSeguro(reparacion.data.EstadoRep);
      const estadoDestino = estados[nombreEstadoDestino];

      if (!estadoDestino) return false;

      if (
        nombreEstadoDestino === 'Esperando adelanto' ||
        (estadoActual.nombre === 'Esperando adelanto' && nombreEstadoDestino === 'Aceptado')
      ) {
        return esTransicionValida(
          estadoActual.nombre as EstadoReparacion,
          nombreEstadoDestino as EstadoReparacion
        );
      }

      if (
        nombreEstadoDestino === 'Enviado' &&
        !reparacion.data.SeguimientoEntregaRep?.trim()
      ) {
        return false;
      }

      // Lógica especial para transiciones bidireccionales Repuestos ⇄ Aceptado
      if (estadoActual.nombre === 'Aceptado' && nombreEstadoDestino === 'Repuestos') {
        return true;
      }
      if (estadoActual.nombre === 'Repuestos' && nombreEstadoDestino === 'Aceptado') {
        return true;
      }

      // Lógica especial para los flujos de Aceptado/Rechazado
      if (nombreEstadoDestino === 'Reparado') {
        // REGLA DE NEGOCIO: Para marcar como Reparado, además de estar en Aceptado,
        // todas las asignaciones deben estar completadas
        return estadoActual.nombre === 'Aceptado' && todasAsignacionesCompletadas;
      }
      if (nombreEstadoDestino === 'Diagnosticado') {
        return estadoActual.nombre === 'Rechazado';
      }

      // El rechazo del presupuesto es una decisión previa a la aceptación. Si la reparación ya fue aceptada,
      // la salida coherente es cancelación/abandono, no volver a Rechazado.
      if (estadoActual.nombre === 'Aceptado' && nombreEstadoDestino === 'Rechazado') return false;
      if (estadoActual.nombre === 'Rechazado' && nombreEstadoDestino === 'Aceptado') return false;

      // Abandonado solo se ofrece en los estados de espera definidos por el dominio.
      // Se valida sin comparar etapas para mantener esta salida independiente del orden visual.
      if (nombreEstadoDestino === 'Abandonado') {
        return puedeConfirmarAbandono(reparacion);
      }

      // La transicion debe ser valida segun el mapa de dominio (transicionesPermitidas)
      // ademas de avanzar en etapa. Esto evita saltear estados (p.ej. Aceptado -> Finalizado).
      return (
        estadoDestino.etapa > estadoActual.etapa &&
        esTransicionValida(
          estadoActual.nombre as EstadoReparacion,
          nombreEstadoDestino as EstadoReparacion
        )
      );
    }
  );

/**
 * Selector que determina qué secciones del formulario mostrar según el estado
 * Encapsula la lógica de visibilidad de secciones
 */
export const selectSeccionesVisibles = (reparacionId: string, isAdmin: boolean) =>
  createSelector(
    [(state: RootState) => selectReparacionById(reparacionId)(state)],
    (reparacion) => {
      if (!reparacion) {
        return {
          consulta: false,
          recepcion: false,
          revision: false,
          presupuesto: false,
          repuestos: false,
          reparar: false,
          entrega: false,
          fotos: false,
          documentos: false
        };
      }

      const estadoActual = obtenerEstadoSeguro(reparacion.data.EstadoRep);
      const etapa = estadoActual.etapa;

      // Si es admin, mostrar todo
      if (isAdmin) {
        return {
          consulta: true,
          recepcion: true,
          revision: true,
          presupuesto: true,
          repuestos: true,
          reparar: true,
          entrega: true,
          fotos: true,
          documentos: true
        };
      }

      // Para no-admin, mostrar según el estado
      return {
        consulta: etapa >= 1,
        recepcion: etapa >= 3,
        revision: etapa >= 4,
        presupuesto: etapa >= 5,
        repuestos: etapa >= 7,
        reparar: etapa >= 7,
        entrega: etapa >= 9,
        fotos: etapa >= 1,
        documentos: etapa >= 1
      };
    }
  );

/**
 * Selector que calcula el total de intervenciones de una reparación
 */
export const selectTotalIntervenciones = createSelector(
  [selectIntervencionesPresupuestadas],
  (intervenciones): number => {
    return intervenciones.reduce((total, intervencion) =>
      total + (intervencion.data.PrecioTotal || 0), 0);
  }
);

/**
 * Selector que verifica si el precio final difiere del total de intervenciones
 */
export const selectPrecioManualDifiere = (reparacionId: string) =>
  createSelector(
    [
      (state: RootState) => selectReparacionById(reparacionId)(state),
      selectTotalIntervenciones
    ],
    (reparacion, totalIntervenciones): boolean => {
      if (!reparacion) return false;
      const precioFinal = reparacion.data.PresuFiRep || 0;
      return precioFinal !== totalIntervenciones && totalIntervenciones > 0;
    }
  );

export type EstadoRelacionPresupuestoModelo =
  | 'disponible'
  | 'sin_precio_modelo'
  | 'sin_modelo';

export interface RelacionPresupuestoModelo {
  estado: EstadoRelacionPresupuestoModelo;
  modeloId: string | null;
  nombreModelo: string | null;
  precioReferencia: number | null;
  montoPresupuesto: number;
  porcentaje: number | null;
}

const normalizeModelKey = (valor: string | undefined): string =>
  normalizeString(valor).trim().replace(/\s+/g, ' ');

/**
 * Resuelve el ModeloDrone asociado a una reparación priorizando DroneId -> ModeloDroneId
 * y usando como respaldo coincidencia única por nombre normalizado con ModeloDroneNameRep.
 */
export const resolverModeloDroneDeReparacion = (
  reparacion: ReparacionType,
  drones: Drones,
  modelos: ModelosDrone,
): ModeloDrone | null => {
  if (reparacion.data.DroneId) {
    const drone = drones[reparacion.data.DroneId];
    if (drone?.data.ModeloDroneId && modelos[drone.data.ModeloDroneId]) {
      return modelos[drone.data.ModeloDroneId];
    }
  }

  const claveBuscada = normalizeModelKey(reparacion.data.ModeloDroneNameRep);
  if (!claveBuscada) return null;

  const listaModelos = Object.values(modelos);
  const coincidenciasNombre = listaModelos.filter(
    modelo => normalizeModelKey(modelo.data.NombreModelo) === claveBuscada
  );
  if (coincidenciasNombre.length === 1) {
    return coincidenciasNombre[0];
  }
  if (coincidenciasNombre.length > 1) {
    return null;
  }

  const coincidenciasConFabricante = listaModelos.filter(modelo => {
    const conGuion = normalizeModelKey(`${modelo.data.NombreModelo} - ${modelo.data.Fabricante}`);
    const conPrefijo = normalizeModelKey(`${modelo.data.Fabricante} ${modelo.data.NombreModelo}`);
    return conGuion === claveBuscada || conPrefijo === claveBuscada;
  });

  return coincidenciasConFabricante.length === 1 ? coincidenciasConFabricante[0] : null;
};

/**
 * Calcula la relación porcentual entre el monto presupuestado y el precio de referencia
 * del modelo de drone asociado.
 */
export const calcularRelacionPresupuestoModelo = (
  modelo: ModeloDrone | null,
  montoPresupuestoRaw: number | string | null | undefined,
  nombreFallback?: string,
): RelacionPresupuestoModelo => {
  const numeroMonto = Number(montoPresupuestoRaw);
  const montoPresupuesto = Number.isFinite(numeroMonto) && numeroMonto > 0 ? numeroMonto : 0;

  if (!modelo) {
    return {
      estado: 'sin_modelo',
      modeloId: null,
      nombreModelo: nombreFallback?.trim() || null,
      precioReferencia: null,
      montoPresupuesto,
      porcentaje: null,
    };
  }

  const precioReferencia = Number(modelo.data.PrecioReferencia) || 0;
  if (precioReferencia <= 0) {
    return {
      estado: 'sin_precio_modelo',
      modeloId: modelo.id,
      nombreModelo: modelo.data.NombreModelo,
      precioReferencia: null,
      montoPresupuesto,
      porcentaje: null,
    };
  }

  return {
    estado: 'disponible',
    modeloId: modelo.id,
    nombreModelo: modelo.data.NombreModelo,
    precioReferencia,
    montoPresupuesto,
    porcentaje: (montoPresupuesto / precioReferencia) * 100,
  };
};

/**
 * Selector que retorna el porcentaje del presupuesto respecto al valor del modelo de drone
 * o el motivo por el cual no está disponible.
 */
export const selectRelacionPresupuestoModelo = (
  reparacionId: string,
  montoOverride?: number | string,
) =>
  createSelector(
    [
      (state: RootState) => selectReparacionById(reparacionId)(state),
      (state: RootState) => state.drone?.coleccionDrones || DRONES_VACIOS,
      (state: RootState) => state.modeloDrone?.coleccionModelosDrone || MODELOS_DRONE_VACIOS,
    ],
    (reparacion, drones, modelos): RelacionPresupuestoModelo | null => {
      if (!reparacion) return null;
      const modelo = resolverModeloDroneDeReparacion(reparacion, drones, modelos);
      const montoBase = montoOverride !== undefined ? montoOverride : reparacion.data.PresuFiRep;
      return calcularRelacionPresupuestoModelo(
        modelo,
        montoBase,
        reparacion.data.ModeloDroneNameRep,
      );
    }
  );

/**
 * Selector que retorna el ID del modelo de drone del catálogo asociado a una reparación
 * (priorizando DroneId -> ModeloDroneId y usando como respaldo coincidencia única por nombre).
 */
export const selectModeloDroneResueltoIdByReparacionId = (
  reparacionId: string,
  nombreOverride?: string,
) =>
  createSelector(
    [
      (state: RootState) => selectReparacionById(reparacionId)(state),
      (state: RootState) => state.drone?.coleccionDrones || DRONES_VACIOS,
      (state: RootState) => state.modeloDrone?.coleccionModelosDrone || MODELOS_DRONE_VACIOS,
    ],
    (reparacion, drones, modelos): string | null => {
      if (!reparacion) return null;

      if (reparacion.data.DroneId) {
        const drone = drones[reparacion.data.DroneId];
        if (drone?.data.ModeloDroneId) {
          return drone.data.ModeloDroneId;
        }
      }

      const reparacionEfectiva = nombreOverride !== undefined
        ? {
            ...reparacion,
            data: {
              ...reparacion.data,
              ModeloDroneNameRep: nombreOverride,
            },
          }
        : reparacion;

      const modelo = resolverModeloDroneDeReparacion(reparacionEfectiva, drones, modelos);
      return modelo?.id ?? null;
    }
  );

/**
 * Selector que retorna información completa para el resumen de progreso
 */
export const selectResumenProgreso = (reparacionId: string) =>
  createSelector(
    [(state: RootState) => selectReparacionById(reparacionId)(state)],
    (reparacion) => {
      if (!reparacion) return null;

      const estadoActual = obtenerEstadoSeguro(reparacion.data.EstadoRep);
      
      const estadosOrdenados = [
        'Consulta', 'Respondido', 'Transito', 'Recibido', 'Revisado',
        'Presupuestado', 'Aceptado', 'Esperando adelanto', 'Repuestos', 'Rechazado', 'Reparado',
        'Diagnosticado', 'Cobrado', 'Enviado', 'Finalizado', 'Abandonado', 'Cancelado'
      ];

      const progreso = estadosOrdenados.map(nombreEstado => {
        const estado = estados[nombreEstado];
        const completado = estado.etapa <= estadoActual.etapa && !esEstadoLegacy(reparacion.data.EstadoRep);
        const esActual = estado.nombre === reparacion.data.EstadoRep;

        return {
          nombre: nombreEstado,
          completado,
          esActual,
          color: estado.color,
          etapa: estado.etapa
        };
      });

      return {
        estadoActual: estadoActual.nombre,
        etapaActual: estadoActual.etapa,
        esLegacy: esEstadoLegacy(reparacion.data.EstadoRep),
        progreso
      };
    }
  );

// ============================================================================
// SELECTORES CON CONTROL DE ACCESO POR ROL
// ============================================================================

/**
 * Selector para obtener reparaciones según el rol del usuario
 * - ADMIN: Ve todas las reparaciones
 * - PARTNER: Ve solo sus reparaciones (las que refirió)
 * - CLIENTE: Ve solo sus reparaciones
 * @returns Array de reparaciones según permisos del usuario
 */
export const selectReparacionesByRole = createSelector(
  [
    selectReparacionesArray,
    (state: RootState) => state.app.usuario?.data.Role,
    (state: RootState) => state.app.usuario?.id
  ],
  (reparaciones, role, userId): ReparacionType[] => {
    // Admin ve todas las reparaciones
    if (role === 'admin') {
      return reparaciones;
    }

    console.log('User Role:', role, 'User ID:', userId);
    
    // Cliente y Partner solo ven sus propias reparaciones (filtradas por UsuarioRep)
    if (userId) {
      return reparaciones.filter(reparacion => reparacion.data.UsuarioRep === userId);
    }
    
    return [];
  }
);

/**
 * Selector para verificar si el usuario tiene permisos para editar una reparación
 * @param reparacionId - ID de la reparación
 * @returns Función selector que retorna true si el usuario puede editar
 */
export const selectCanEditReparacion = (reparacionId: string) =>
  createSelector(
    [
      (state: RootState) => selectReparacionById(reparacionId)(state),
      (state: RootState) => state.app.usuario?.data.Role
    ],
    (reparacion, role): boolean => {
      if (!reparacion) return false;
      
      // Solo admin puede editar
      return role === 'admin';
    }
  );

/**
 * Selector que, dado el conjunto global de asignaciones, intervenciones, repuestos y pedidos,
 * devuelve un Set con los IDs de reparaciones que tienen al menos un repuesto faltante crítico:
 * - La disponibilidad proyectada para esa reparación (stock + pedidos activos) no cubre su demanda.
 *
 * NOTA: usa intervencionesDeReparacionActual (asignaciones de la reparación abierta).
 * Para mostrar el indicador en la lista se basa en IntervencionesIds de la propia reparación
 * cruzado con el catálogo de intervenciones y el inventario de pedidos.
 */
export const selectReparacionesConRepuestoFaltante = createSelector(
  [
    selectReparacionesArray,
    (state: RootState) => state.repuesto.coleccionRepuestos,
    selectPedidosRepuestoArray,
    selectCompromisoPorRepuesto,
    selectAsignacionesCompromiso,
  ],
  (reparaciones, coleccionRepuestos, pedidos, compromisoPorRepuesto, asignacionesCompromiso): Set<string> => {
    const resultado = new Set<string>();
    const demandaPorReparacion = new Map<string, Map<string, number>>();

    asignacionesCompromiso.forEach(asignacion => {
      if (!asignacion.incluyeRepuestosTaller) return;
      const demanda = demandaPorReparacion.get(asignacion.reparacionId) || new Map<string, number>();
      asignacion.repuestosSnapshot.forEach(({ partId, quantity }) => {
        const cantidad = Number(quantity) || 0;
        if (cantidad > 0) demanda.set(partId, (demanda.get(partId) || 0) + cantidad);
      });
      demandaPorReparacion.set(asignacion.reparacionId, demanda);
    });

    reparaciones.forEach(reparacion => {
      // No alertar si la reparación ya fue resuelta o aún no fue aceptada (repuestos no relevantes todavía)
      if (esReparacionResuelta(reparacion.data.EstadoRep as EstadoReparacion)) return;
      if (esEstadoPrevioAAceptacion(reparacion.data.EstadoRep as EstadoReparacion)) return;
      if (reparacion.data.EstadoRep === 'Esperando adelanto') return;

      const demandaPorRepuesto = demandaPorReparacion.get(reparacion.id) || new Map<string, number>();

      demandaPorRepuesto.forEach((demandaReparacion, repId) => {
        const repuesto = coleccionRepuestos[repId];
        const stockActual = Number(repuesto?.data?.StockRepu ?? 0);
        const comprometido = Number(compromisoPorRepuesto[repId] ?? 0);
        const compromisoAjeno = Math.max(0, comprometido - demandaReparacion);
        const disponibleInmediata = stockActual - compromisoAjeno;

        const cantidadPedidoActivo = pedidos.reduce((sum: number, p: any) => {
          if (p.data.Estado !== 'pending' && p.data.Estado !== 'in_transit') return sum;

          const cantidadDeEseRepuesto = (p.data.Items || []).reduce((acc: number, i: any) => {
            if (i.data.RepuestoId !== repId) return acc;
            return acc + (Number(i.data.Cantidad) || 0);
          }, 0);

          return sum + cantidadDeEseRepuesto;
        }, 0);

        const disponibleProyectada = disponibleInmediata + cantidadPedidoActivo;
        const tieneFaltanteCritico = disponibleProyectada < demandaReparacion;

        if (tieneFaltanteCritico) {
          resultado.add(reparacion.id);
        }
      });
    });

    return resultado;
  }
);

/**
 * Devuelve un Set con los IDs de reparaciones en estado "Repuestos" que:
 * 1. Tienen al menos un repuesto provisto por el taller (incluyeRepuestosTaller && quantity > 0).
 * 2. Para cada uno de sus repuestos requeridos, el stock físico actual alcanza para cubrir
 *    la cantidad requerida por esa reparación una vez descontada la demanda activa de
 *    reparaciones en estado "Aceptado" (sin contar pedidos aún no recibidos).
 */
export const selectReparacionesConRepuestosDisponibles = createSelector(
  [
    selectReparacionesDictionary,
    (state: RootState) => state.repuesto?.coleccionRepuestos,
    selectAsignacionesCompromiso,
  ],
  (coleccionReparaciones, coleccionRepuestos, asignacionesCompromiso): Set<string> => {
    const resultado = new Set<string>();
    if (!coleccionReparaciones || !coleccionRepuestos) {
      return resultado;
    }

    const demandaPorReparacion = new Map<string, Map<string, number>>();
    const demandaAceptadasPorRepuesto: Record<string, number> = {};

    asignacionesCompromiso.forEach(asignacion => {
      if (!asignacion.incluyeRepuestosTaller) return;

      const estadoEfectivo =
        coleccionReparaciones[asignacion.reparacionId]?.data.EstadoRep ??
        asignacion.estadoReparacion;

      if (estadoEfectivo !== 'Aceptado' && estadoEfectivo !== 'Repuestos') return;

      const demanda = demandaPorReparacion.get(asignacion.reparacionId) || new Map<string, number>();

      asignacion.repuestosSnapshot.forEach(({ partId, quantity }) => {
        const cantidad = Number(quantity) || 0;
        if (cantidad <= 0) return;

        demanda.set(partId, (demanda.get(partId) || 0) + cantidad);
        if (estadoEfectivo === 'Aceptado') {
          demandaAceptadasPorRepuesto[partId] = (demandaAceptadasPorRepuesto[partId] || 0) + cantidad;
        }
      });

      if (demanda.size > 0) {
        demandaPorReparacion.set(asignacion.reparacionId, demanda);
      }
    });

    Object.values(coleccionReparaciones).forEach(reparacion => {
      if (reparacion.data.EstadoRep !== 'Repuestos') return;

      const demandaReparacion = demandaPorReparacion.get(reparacion.id);
      if (!demandaReparacion || demandaReparacion.size === 0) return;

      const todosDisponibles = Array.from(demandaReparacion.entries()).every(
        ([partId, cantidadRequerida]) => {
          const repuesto = coleccionRepuestos[partId];
          if (!repuesto) return false;

          const stockFisico = Math.max(0, Number(repuesto.data?.StockRepu) || 0);
          const reservadoEnAceptado = demandaAceptadasPorRepuesto[partId] || 0;
          const disponibleParaDesbloquear = Math.max(0, stockFisico - reservadoEnAceptado);

          return disponibleParaDesbloquear >= cantidadRequerida;
        }
      );

      if (todosDisponibles) {
        resultado.add(reparacion.id);
      }
    });

    return resultado;
  }
);

// ============================================================================
// SELECTORES PARA DETALLE DE REPUESTOS EN UNA REPARACIÓN
// ============================================================================

export interface RepuestoDeReparacion {
  repuestoId: string;
  nombre: string;
  demandaReparacion: number;
  demandaTotalRepuesto: number;
  faltanteGlobal: number;
  stockRepu: number;
  unidadesPedidas: number;
  stockLibre: number;
  estadoStock: 'En stock' | 'En pedido' | 'Cobertura parcial' | 'Agotado';
  estadoColor: 'success' | 'warning' | 'danger';
  intervencionesNombre: string[];       // qué intervenciones lo requieren
  pedidos: {                            // pedidos activos que lo contienen
    pedidoId: string;
    estado: string;
    proveedorNombre: string;
    numeroPedido: string | null;
  }[];
  tienePedidoActivo: boolean;
  requierePedido: boolean;              // true si no hay cobertura inmediata (independientemente de si hay pedidos)
}

/**
 * Dado el estado actual de asignaciones de la reparación (intervencionesDeReparacionActual),
 * deriva la lista enriquecida de repuestos necesarios con su estado de stock y pedidos.
 */
export const selectRepuestosDeReparacionActual = createSelector(
  [
    selectIntervencionesDeReparacionActual,
    (state: RootState) => state.intervencion.coleccionIntervenciones,
    (state: RootState) => state.repuesto.coleccionRepuestos,
    selectPedidosRepuestoArray,
    selectCompromisoPorRepuesto,
    selectDemandaPorRepuesto,
  ],
  (
    asignaciones,
    catalogoIntervenciones,
    coleccionRepuestos,
    pedidos,
    compromisoPorRepuesto,
    demandaPorRepuesto,
  ): RepuestoDeReparacion[] => {
    // 1. Recopilar IDs únicos de repuestos y las intervenciones que los requieren
    const repuestoMap = new Map<string, { intervencionesNombre: string[]; demandaReparacion: number }>();
    // repuestoId → intervenciones que lo usan + cantidad requerida por la reparación actual
    asignaciones.forEach(asignacion => {
      if (asignacion.data.incluyeRepuestosTaller === false) return;

      const iv = catalogoIntervenciones[asignacion.data.intervencionId];
      const repuestos = Array.isArray(asignacion.data.repuestosSnapshot)
        ? asignacion.data.repuestosSnapshot
        : (iv?.data?.RepuestosIds || []).map(partId => ({ partId, quantity: 1 }));
      repuestos.forEach(({ partId: repId, quantity }) => {
        const ivNombre = iv?.data?.NombreInt || asignacion.data.intervencionId;
        if (!repuestoMap.has(repId)) {
          repuestoMap.set(repId, {
            intervencionesNombre: [],
            demandaReparacion: 0,
          });
        }
        const entry = repuestoMap.get(repId)!;
        const nombres = entry.intervencionesNombre;
        if (!nombres.includes(ivNombre)) nombres.push(ivNombre);
        entry.demandaReparacion += Number(quantity) || 0;
      });
    });

    // 2. Para cada repuesto, enriquecer con datos de stock y pedidos
    return Array.from(repuestoMap.entries()).map(([repuestoId, entry]) => {
      const { intervencionesNombre, demandaReparacion } = entry;
      const repuesto = coleccionRepuestos[repuestoId];
      const stockRepu = repuesto?.data?.StockRepu ?? 0;
      const unidadesPedidas = compromisoPorRepuesto[repuestoId] ?? 0;
      const demandaTotalRepuesto = demandaPorRepuesto[repuestoId] ?? demandaReparacion;
      const faltanteGlobal = Math.max(0, demandaTotalRepuesto - stockRepu);

      const stockLibre = stockRepu - unidadesPedidas;

      const ORDEN_ESTADO_PEDIDO: Record<string, number> = {
        in_transit: 0,
        pending: 1,
        arrived: 2,
        cancelled: 3,
      };

      const pedidosDeRepuesto = pedidos
        .filter((p: any) => p.data.Items.some((i: any) => i.data.RepuestoId === repuestoId))
        .map((p: any) => ({
          pedidoId: p.id,
          estado: p.data.Estado,
          proveedorNombre: p.data.ProveedorNombre,
          numeroPedido: p.data.NumeroPedido ?? null,
        }))
        .sort((a, b) =>
          (ORDEN_ESTADO_PEDIDO[a.estado] ?? 99) - (ORDEN_ESTADO_PEDIDO[b.estado] ?? 99)
        );

      const compromisoAjeno = Math.max(0, unidadesPedidas - demandaReparacion);
      const disponibleInmediata = stockRepu - compromisoAjeno;
      const cantidadPedidoActivo = pedidos.reduce((sum: number, p: any) => {
        if (p.data.Estado !== 'pending' && p.data.Estado !== 'in_transit') return sum;

        const cantidadDeEseRepuesto = (p.data.Items || []).reduce((acc: number, i: any) => {
          if (i.data.RepuestoId !== repuestoId) return acc;
          return acc + (Number(i.data.Cantidad) || 0);
        }, 0);

        return sum + cantidadDeEseRepuesto;
      }, 0);

      const disponibleProyectada = disponibleInmediata + cantidadPedidoActivo;
      const tienePedidoActivo = cantidadPedidoActivo > 0;
      // El stock es compartido entre todas las reparaciones; no se asigna por orden automáticamente.
      const tieneFaltante = faltanteGlobal > 0;

      const estadoStock: RepuestoDeReparacion['estadoStock'] =
        !tieneFaltante
          ? 'En stock'
          : tienePedidoActivo
            ? 'En pedido'
            : stockRepu === 0
              ? 'Agotado'
              : 'Cobertura parcial';
      const estadoColor: RepuestoDeReparacion['estadoColor'] =
        !tieneFaltante ? 'success' : !tienePedidoActivo && stockRepu === 0 ? 'danger' : 'warning';

      return {
        repuestoId,
        nombre: repuesto?.data?.NombreRepu || repuestoId,
        demandaReparacion,
        demandaTotalRepuesto,
        faltanteGlobal,
        stockRepu,
        unidadesPedidas,
        stockLibre,
        estadoStock,
        estadoColor,
        intervencionesNombre,
        pedidos: pedidosDeRepuesto,
        tienePedidoActivo,
        requierePedido: tieneFaltante,
      };
    });
  }
);
