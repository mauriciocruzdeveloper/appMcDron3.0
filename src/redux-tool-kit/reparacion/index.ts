/**
 * Exportaciones centralizadas del módulo de reparaciones
 * 
 * Este archivo facilita la importación de acciones y selectores del módulo de reparaciones
 * desde otros componentes y módulos de la aplicación.
 * 
 * Ejemplo de uso:
 * ```typescript
 * import { 
 *   selectReparacionById,
 *   selectReparacionesFiltradas,
 *   setReparaciones,
 *   addReparacion 
 * } from '../redux-tool-kit/reparacion';
 * ```
 */

// Re-exportar todas las acciones del slice
export {
  setReparaciones,
  setReparacionesDictionary,
  setFilter,
  setIntervencionesDeReparacionActual,
  addReparacion,
  updateReparacion,
  removeReparacion,
} from './reparacion.slice';

// Re-exportar acciones asíncronas
export {
  guardarReparacionAsync,
  eliminarReparacionAsync,
  getReparacionesPorIntervencionAsync,
  enviarAvisoAbandonoAsync,
  cancelarAvisoAbandonoAsync,
  actualizarRepuestosAsignacionAsync,
} from './reparacion.actions';

// Re-exportar todos los selectores
export {
  // Selectores base
  selectReparacionesDictionary,
  selectReparacionFilter,
  selectIntervencionesDeReparacionActual,
  selectIntervencionesPresupuestadas,
  
  // Selectores de acceso por ID
  selectReparacionById,
  selectReparacionesPorIntervencionId,
  selectEstadoReparacionesPorIntervencionId,
  selectReparacionesByIds,
  
  // Selectores de transformación
  selectReparacionesArray,
  selectReparacionesListasParaAvisoAbandono,
  selectReparacionIds,
  
  // Selectores de filtrado y búsqueda
  selectReparacionesFiltradas,
  selectReparacionesFitradasYOrdenadas,
  selectReparacionesBySearch,
  
  // Selectores de filtrado por estado
  selectReparacionesByEstado,
  selectReparacionesEstadosPrioritarios,
  selectReparacionesPendientes,
  selectReparacionesCompletadas,
  
  // Selectores de filtrado por usuario
  selectReparacionesByUsuario,
  selectReparacionesByEmail,
  
  // Control de acceso por rol
  selectReparacionesByRole,
  selectCanEditReparacion,
  
  // Selectores de filtrado por drone
  selectReparacionesByDrone,
  selectReparacionesByParentId,
  selectReparacionesByNumeroSerie,
  selectFotosByDrone,
  
  // Selectores de ordenamiento
  selectReparacionesOrdenadas,
  selectReparacionesByPrioridad,
  selectReparacionesOrderBy,
  
  // Selectores de estadísticas
  selectTotalReparaciones,
  selectEstadisticasPorEstado,
  selectEstadisticasPorPrioridad,
  selectRankingModelosDrone,
  selectTotalPresupuestos,
  
  // Selectores de filtrado por fechas
  selectReparacionesByFechas,
  selectReparacionesMesActual,
  
  // Selectores de validación
  selectReparacionExists,
  selectHasReparaciones,
  
  // Selectores para componentes específicos
  selectReparacionesPaginadas,
  selectReparacionesDashboard,
  
  // Nuevos selectores para lógica de negocio
  selectTotalIntervenciones,
  selectTodasAsignacionesCompletadas,
  selectPuedeAvanzarA,
  selectSeccionesVisibles,
  selectPrecioManualDifiere,
  selectRelacionPresupuestoModelo,
  selectModeloDroneResueltoIdByReparacionId,
  calcularRelacionPresupuestoModelo,
  resolverModeloDroneDeReparacion,
  selectResumenProgreso,

  // Selectores para repuestos de reparación
  selectReparacionesConRepuestoFaltante,
  selectReparacionesConRepuestosDisponibles,
  selectRepuestosDeReparacionActual,
} from './reparacion.selectors';

// Re-exportar el reducer por defecto
export { default as reparacionReducer } from './reparacion.slice';
