import { createAsyncThunk, Unsubscribe } from "@reduxjs/toolkit";
import { ReparacionType, DataReparacion, ReparacionRelacionada } from "../../types/reparacion";
import {
  setAsignacionesCompromiso,
  setReparaciones,
  setIntervencionesDeReparacionActual,
  updateReparacion,
} from "./reparacion.slice";
import {
  eliminarReparacionPersistencia,
  getReparacionesPersistencia,
  getReparacionPersistencia,
  guardarReparacionPersistencia as guardarReparacionPersistenciaSinValidar,
  actualizarEstadoReparacionPersistencia,
  actualizarFechaAvisoAbandonoPersistencia,
  getIntervencionesPorReparacionPersistencia,
  getReparacionesPorIntervencionPersistencia,
  agregarIntervencionAReparacionPersistencia,
  eliminarIntervencionDeReparacionPersistencia
} from "../../persistencia/persistencia";
import { AppState, isFetchingComplete, isFetchingStart } from "../app/app.slice";
import { Usuario } from "../../types/usuario";
import { enviarEmailAvisoAbandonoAsync, enviarDroneDiagnosticadoAsync, enviarDroneEnviadoAsync, enviarDroneReparadoAsync, enviarReciboAsync, enviarReparacionFinalizadaAsync } from "../app/app.actions";
import { generarAutoDiagnostico, generarNombreUnico, generarPasswordPorDefecto } from "../../utils/utils";
import { PresupuestoProps } from "../../components/Presupuesto.component";
import { Drone } from "../../types/drone";
import { RootState } from "../store";
import { setRepuesto } from "../repuesto/repuesto.slice";
import { EstadoAsignacion, Intervenciones, OrigenAsignacion, RepuestoAsignacionSnapshot } from "../../types/intervencion";
import {
  admiteGestionRepuestosAsignacion,
  evaluarAjusteRepuestosAsignacion,
  generarLineaInformeAjusteRepuestos,
  normalizarRepuestosSnapshot,
  obtenerRepuestosBaseIntervencion,
  sincronizarNotaAjusteEnInforme,
} from "../../usecases/repuestosAsignacion";
import {
  esTelefonoArgentinoValido,
  MENSAJE_TELEFONO_ARGENTINO_INVALIDO,
} from "../../usecases/validarTelefonoArgentino";
import {
  esEmailValido,
  MENSAJE_EMAIL_INVALIDO,
  normalizarEmail,
} from "../../usecases/validarEmail";
import {
  puedeCancelarAvisoAbandono,
  puedeConfirmarAbandono,
  puedeEnviarAvisoAbandono,
} from "../../usecases/abandonoReparacion";

const IDS_INTERVENCIONES_POR_DEFECTO = ['47', '48', '49', '50', '51', '52'];

// Estado inicial de una asignación de intervención recién creada (regla de negocio).
const ESTADO_INICIAL_ASIGNACION_INTERVENCION = 'pendiente';

interface RelacionRepuestoIntervencion {
  part_id?: string | number;
  partId?: string | number;
  quantity?: number | string;
  part?: { price?: number };
}

const sincronizarIntervencionesIdsDeReparacion = (
  reparacionId: string,
  intervencionId: string | undefined,
  operacion: 'add' | 'remove',
  dispatch: any,
  getState: () => RootState,
) => {
  if (!intervencionId) return;

  const state = getState();
  const reparacionActual = state.reparacion.coleccionReparaciones[reparacionId];
  if (!reparacionActual) return;

  const idsActuales = new Set(reparacionActual.data.IntervencionesIds || []);
  if (operacion === 'add') {
    idsActuales.add(intervencionId);
  } else {
    idsActuales.delete(intervencionId);
  }

  dispatch(updateReparacion({
    ...reparacionActual,
    data: {
      ...reparacionActual.data,
      IntervencionesIds: Array.from(idsActuales),
    },
  }));
};

// Reglas de negocio de validación para guardar una reparación (límites de campos).
const validarCamposRepuestosReparacion = (data: DataReparacion): void => {
  if (data.ObsRepuestos && data.ObsRepuestos.length > 2000) {
    throw new Error('Las observaciones de repuestos no pueden superar los 2000 caracteres');
  }

  if (data.RepuestosSolicitados && data.RepuestosSolicitados.length > 50) {
    throw new Error('No se pueden solicitar más de 50 repuestos por reparación');
  }
};

/**
 * Wrapper de guardarReparacionPersistencia que aplica las reglas de validación
 * de negocio antes de persistir. Toda la lógica de negocio vive en esta capa
 * de acciones; la persistencia solo escribe.
 */
const guardarReparacionPersistencia = async (reparacion: ReparacionType): Promise<ReparacionType> => {
  validarCamposRepuestosReparacion(reparacion.data);
  return guardarReparacionPersistenciaSinValidar(reparacion);
};

/**
 * Calcula los costos (mano de obra, repuestos, total) y el estado inicial para
 * asignar una intervención a una reparación. Regla de negocio: una intervención
 * obsoleta no puede asignarse a nuevas reparaciones.
 */
const calcularCostosAsignacionIntervencion = async (
  intervencionId: string,
  origen: OrigenAsignacion = OrigenAsignacion.PRESUPUESTADA,
  incluirRepuesto = true,
) => {
  const { getIntervencionPersistencia } = await import('../../persistencia/persistencia');
  const intervencion = await getIntervencionPersistencia(intervencionId);

  if (intervencion.data.Obsoleta) {
    throw new Error('Esta intervención está marcada como obsoleta y no puede asignarse a nuevas reparaciones');
  }

  const partesRelacionadas = (intervencion.data._partsRelations || []) as RelacionRepuestoIntervencion[];
  const repuestosSnapshot: RepuestoAsignacionSnapshot[] = partesRelacionadas
    .filter(rel => rel.part_id)
    .map(rel => ({
      partId: String(rel.part_id),
      quantity: Number(rel.quantity) || 1,
    }));
  const incluyeRepuestosTaller = Boolean(incluirRepuesto) && repuestosSnapshot.length > 0;
  const partsCost = incluyeRepuestosTaller
    ? partesRelacionadas.reduce((sum: number, rel) => {
        const precio = rel.part?.price || 0;
        const cantidad = Number(rel.quantity) || 1;
        return sum + (precio * cantidad);
      }, 0)
    : 0;

  const laborCost = intervencion.data.PrecioManoObra || 0;
  const totalCost = laborCost + partsCost;

  return {
    laborCost,
    partsCost,
    totalCost,
    estadoInicial: ESTADO_INICIAL_ASIGNACION_INTERVENCION,
    origen,
    repuestosSnapshot,
    incluyeRepuestosTaller,
  };
};

const consolidarCantidadPorRepuesto = (partsRelations: RelacionRepuestoIntervencion[]): Map<string, number> => {
  const requiredByPart = new Map<string, number>();

  (partsRelations || []).forEach(rel => {
    const rawPartId = rel?.partId ?? rel?.part_id;
    const partId = rawPartId ? String(rawPartId) : null;
    if (!partId) return;

    const qty = Number(rel?.quantity) || 1;
    requiredByPart.set(partId, (requiredByPart.get(partId) || 0) + qty);
  });

  return requiredByPart;
};

const obtenerDemandaPorEstadoDeAsignacion = async (
  reparacionId: string,
  catalogoIntervenciones?: Intervenciones,
): Promise<{
  completada: Map<string, number>;
  noCompletada: Map<string, number>;
  notasPorRepuesto: Map<string, string[]>;
}> => {
  const { getIntervencionPersistencia } = await import('../../persistencia/persistencia');
  const asignaciones = await getIntervencionesPorReparacionPersistencia(reparacionId);
  const demandaCompletada = new Map<string, number>();
  const demandaNoCompletada = new Map<string, number>();
  const notasPorRepuesto = new Map<string, string[]>();

  for (const asignacion of asignaciones) {
    if (asignacion.data.incluyeRepuestosTaller === false) continue;

    const intervencionId = asignacion?.data?.intervencionId;
    if (!intervencionId) continue;

    let repuestosAsignados = asignacion.data.repuestosSnapshot;
    if (!Array.isArray(repuestosAsignados)) {
      const intervencion = await getIntervencionPersistencia(intervencionId);
      repuestosAsignados = (intervencion?.data?._partsRelations || []) as RelacionRepuestoIntervencion[];
    }
    const requiredByIntervention = consolidarCantidadPorRepuesto(repuestosAsignados);
    const esCompletada = asignacion.data.estado === EstadoAsignacion.COMPLETADA;
    const demandaDestino = esCompletada ? demandaCompletada : demandaNoCompletada;

    const intervencionCatalogo = catalogoIntervenciones?.[intervencionId];
    const evaluacionAjuste = esCompletada && intervencionCatalogo
      ? evaluarAjusteRepuestosAsignacion(asignacion.data, intervencionCatalogo)
      : null;
    const mapaCatalogo = new Map(
      (evaluacionAjuste?.repuestosCatalogo || []).map(item => [item.partId, item.quantity]),
    );

    Array.from(requiredByIntervention.entries()).forEach(([partId, qty]) => {
      demandaDestino.set(partId, (demandaDestino.get(partId) || 0) + qty);

      if (
        evaluacionAjuste?.esAjustado &&
        evaluacionAjuste.tipoAjuste === 'sustituido' &&
        mapaCatalogo.get(partId) !== qty
      ) {
        const nombreIntervencion = intervencionCatalogo?.data?.NombreInt || intervencionId;
        const nota = `Repuesto ajustado en intervención: ${nombreIntervencion}`;
        const existentes = notasPorRepuesto.get(partId) || [];
        if (!existentes.includes(nota)) {
          notasPorRepuesto.set(partId, [...existentes, nota]);
        }
      }
    });
  }

  return {
    completada: demandaCompletada,
    noCompletada: demandaNoCompletada,
    notasPorRepuesto,
  };
};

/**
 * Descuenta stock fisico de los repuestos utilizados por una reparacion.
 * El compromiso se deriva de las asignaciones activas y no se modifica aqui.
 */
const aplicarConsumosDeReparacion = async (
  demanda: Map<string, number>,
  notasPorRepuesto: Map<string, string[]>,
  reparacionId: string,
  dispatch: any,
  getState: () => RootState
): Promise<void> => {
  const { aplicarMovimientoStockPersistencia } = await import('../../persistencia/persistencia');

  for (const [repuestoId, qty] of Array.from(demanda.entries())) {
    if (!qty) continue;
    const notas = notasPorRepuesto.get(repuestoId);
    const actualizado = await aplicarMovimientoStockPersistencia({
      partId: repuestoId,
      onHandDelta: -qty,
      committedDelta: 0,
      kind: 'consumption',
      referenceType: 'repair',
      referenceId: reparacionId,
      note: notas && notas.length > 0 ? notas.join('; ') : null,
    });

    const existente = getState().repuesto.coleccionRepuestos[repuestoId];
    dispatch(setRepuesto({
      id: actualizado.id,
      data: {
        ...(existente?.data || {}),
        ...actualizado.data,
        ModelosDroneIds: existente?.data?.ModelosDroneIds ?? actualizado.data.ModelosDroneIds,
      },
    }));
  }
};

/**
 * Al pasar a Reparado, consume solo las asignaciones completadas incluidas.
 * Regla de negocio: si un repuesto no tiene stock disponible (StockRepu <= 0), no se
 * descuenta para evitar dejar un movimiento de consumo fantasma.
 */
const consumirRepuestosDeReparacion = async (
  reparacionId: string,
  dispatch: any,
  getState: () => RootState
): Promise<void> => {
  const stateInicial = getState();
  const demanda = await obtenerDemandaPorEstadoDeAsignacion(
    reparacionId,
    stateInicial.intervencion?.coleccionIntervenciones,
  );

  const coleccionRepuestos = getState().repuesto.coleccionRepuestos;
  const demandaConStock = new Map<string, number>();

  demanda.completada.forEach((qty, repuestoId) => {
    const stockActual = Number(coleccionRepuestos[repuestoId]?.data?.StockRepu ?? 0);
    if (stockActual > 0) demandaConStock.set(repuestoId, qty);
  });

  await aplicarConsumosDeReparacion(
    demandaConStock,
    demanda.notasPorRepuesto,
    reparacionId,
    dispatch,
    getState,
  );
};

async function guardarReparacionNueva(reparacion: ReparacionType): Promise<ReparacionType> {
  const reparacionGuardada = await guardarReparacionPersistencia(reparacion);

  // Nota: IDS_INTERVENCIONES_POR_DEFECTO son IDs de fila hardcodeados del catálogo
  // 'intervention'. Pueden no existir en todos los ambientes (ej. develop con un
  // catálogo distinto al de producción). Si una intervención por defecto no existe
  // o falla, se omite con un warning en vez de abortar el alta de la reparación
  // (el usuario/drone/reparación ya se guardaron y no deben perderse por esto).
  const resultados = await Promise.allSettled(
    IDS_INTERVENCIONES_POR_DEFECTO.map(async (id) => {
      const costos = await calcularCostosAsignacionIntervencion(id);
      return agregarIntervencionAReparacionPersistencia(reparacionGuardada.id, id, costos);
    })
  );

  resultados.forEach((resultado, index) => {
    if (resultado.status === 'rejected') {
      console.warn(
        `No se pudo asignar la intervención por defecto id=${IDS_INTERVENCIONES_POR_DEFECTO[index]} ` +
        `a la reparación ${reparacionGuardada.id}:`,
        resultado.reason
      );
    }
  });

  return reparacionGuardada;
}

// OBTENER REPARACIONES
export const getReparacionesAsync = createAsyncThunk(
  'app/getReparaciones',
  async (arg, { dispatch, getState }) => {
    try {
      const callbackReparaciones = (reparaciones: ReparacionType[]) => {
        dispatch(setReparaciones(reparaciones));
      }
      const state = getState() as { app: AppState };
      const usuario = state.app.usuario;
      const unsubscribe = await getReparacionesPersistencia(callbackReparaciones, usuario);
      return unsubscribe as Unsubscribe;
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      return;
    }
  },
)

// GUARDA Recibo
export const guardarReciboAsync = createAsyncThunk(
  'app/guardarPresupuesto',
  async (presupuesto: PresupuestoProps, { dispatch, rejectWithValue, getState }) => {
    if (!esTelefonoArgentinoValido(presupuesto.TelefonoUsu)) {
      return rejectWithValue(MENSAJE_TELEFONO_ARGENTINO_INVALIDO);
    }
    if (!esEmailValido(presupuesto.EmailUsu)) {
      return rejectWithValue(MENSAJE_EMAIL_INVALIDO);
    }

    const emailNormalizado = normalizarEmail(presupuesto.EmailUsu);

    const state = getState() as RootState;
    const drones = state.drone.coleccionDrones;
    const dronesArray = Object.values(drones);

    const reparacion: ReparacionType = {
      id: "",
      data: {
        DescripcionUsuRep: presupuesto.DescripcionUsuRep,
        FeRecRep: presupuesto.FeRecRep,
        EstadoRep: presupuesto.EstadoRep,
        PrioridadRep: presupuesto.PrioridadRep,
        FeConRep: presupuesto.FeConRep,
        UsuarioRep: emailNormalizado,
        DroneId: presupuesto.DroneId,
        ModeloDroneNameRep: presupuesto.ModeloDroneNameRep,
      }
    }
    const usuario: Usuario = {
      id: presupuesto.UsuarioRep,
      data: {
        EmailUsu: emailNormalizado,
        NombreUsu: presupuesto.NombreUsu,
        ApellidoUsu: presupuesto.ApellidoUsu,
        TelefonoUsu: presupuesto.TelefonoUsu,
        ProvinciaUsu: presupuesto.ProvinciaUsu,
        CiudadUsu: presupuesto.CiudadUsu,
        Role: 'cliente', // Por defecto, los usuarios creados desde recibo son clientes
        PasswordUsu: generarPasswordPorDefecto(presupuesto.NombreUsu), // Contraseña generada automáticamente
        ObservacionesProfesionales: presupuesto.ObservacionesProfesionales,
      }
    }
    const drone: Drone = {
      id: presupuesto.DroneId,
      data: {
        ModeloDroneId: presupuesto.ModeloDroneIdRep,
        Nombre: generarNombreUnico(dronesArray, presupuesto.ModeloDroneNameRep, presupuesto.NombreUsu, presupuesto.ApellidoUsu),
        Propietario: '',
        NumeroSerie: '',
        Observaciones: '',
      }
    }

    dispatch(isFetchingStart());
    try {
      // 1. Primero guardar el usuario
      const { guardarUsuarioPersistencia } = await import('../../persistencia/persistencia');
      const usuarioGuardado = await guardarUsuarioPersistencia(usuario);

      // 2. Guardar el drone
      const { guardarDronePersistencia } = await import('../../persistencia/persistencia');
      drone.data.Propietario = usuarioGuardado.id;
      const droneGuardado = await guardarDronePersistencia(drone);

      // 3. Guardar la reparación con el usuario y drone guardados
      reparacion.data.UsuarioRep = usuarioGuardado.id.toString();
      reparacion.data.DroneId = droneGuardado.id.toString();
      const reparacionGuardada = await guardarReparacionNueva(reparacion);

      // 4. Enviar el recibo
      const nombreCompleto = presupuesto.ApellidoUsu 
        ? `${presupuesto.NombreUsu} ${presupuesto.ApellidoUsu}` 
        : presupuesto.NombreUsu;
      const response = await dispatch(enviarReciboAsync({
        ...reparacionGuardada,
        data: {
          ...reparacionGuardada.data,
          NombreUsu: nombreCompleto,
          TelefonoUsu: presupuesto.TelefonoUsu,
          EmailUsu: emailNormalizado,
        },
      }));
      if (response.meta.requestStatus === 'rejected') {
        dispatch(isFetchingComplete());
        return rejectWithValue('Error al enviar recibo');
      }
      dispatch(isFetchingComplete());
      return { reparacion: reparacionGuardada, usuario: usuarioGuardado };
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  },
);

// GUARDA Transito
export const guardarTransitoAsync = createAsyncThunk(
  'app/guardarTransito',
  async (presupuesto: PresupuestoProps, { dispatch, rejectWithValue, getState }) => {
    if (!esTelefonoArgentinoValido(presupuesto.TelefonoUsu)) {
      return rejectWithValue(MENSAJE_TELEFONO_ARGENTINO_INVALIDO);
    }
    if (!esEmailValido(presupuesto.EmailUsu)) {
      return rejectWithValue(MENSAJE_EMAIL_INVALIDO);
    }

    const emailNormalizado = normalizarEmail(presupuesto.EmailUsu);

    const state = getState() as RootState;
    const drones = state.drone.coleccionDrones;
    const dronesArray = Object.values(drones);

    const reparacion: ReparacionType = {
      id: "",
      data: {
        DescripcionUsuRep: presupuesto.DescripcionUsuRep,
        EstadoRep: presupuesto.EstadoRep,
        PrioridadRep: presupuesto.PrioridadRep,
        FeConRep: presupuesto.FeConRep,
        UsuarioRep: emailNormalizado,
        DroneId: presupuesto.DroneId,
        ModeloDroneNameRep: presupuesto.ModeloDroneNameRep,
      }
    }
    const usuario: Usuario = {
      id: presupuesto.UsuarioRep,
      data: {
        EmailUsu: emailNormalizado,
        NombreUsu: presupuesto.NombreUsu,
        ApellidoUsu: presupuesto.ApellidoUsu,
        TelefonoUsu: presupuesto.TelefonoUsu,
        ProvinciaUsu: presupuesto.ProvinciaUsu,
        CiudadUsu: presupuesto.CiudadUsu,
        Role: 'cliente', // Por defecto, los usuarios creados desde tránsito son clientes
        PasswordUsu: generarPasswordPorDefecto(presupuesto.NombreUsu), // Contraseña generada automáticamente
        ObservacionesProfesionales: presupuesto.ObservacionesProfesionales,
      }
    }
    const drone: Drone = {
      id: presupuesto.DroneId,
      data: {
        ModeloDroneId: presupuesto.ModeloDroneIdRep,
        Nombre: generarNombreUnico(dronesArray, presupuesto.ModeloDroneNameRep, presupuesto.NombreUsu, presupuesto.ApellidoUsu),
        Propietario: '',
        NumeroSerie: '',
        Observaciones: '',
      }
    }

    dispatch(isFetchingStart());
    try {
      // 1. Primero guardar el usuario
      const { guardarUsuarioPersistencia } = await import('../../persistencia/persistencia');
      const usuarioGuardado = await guardarUsuarioPersistencia(usuario);

      // 2. Guardar el drone
      const { guardarDronePersistencia } = await import('../../persistencia/persistencia');
      drone.data.Propietario = usuarioGuardado.id;
      const droneGuardado = await guardarDronePersistencia(drone);

      // 3. Guardar la reparación con el usuario y drone guardados
      reparacion.data.UsuarioRep = usuarioGuardado.id.toString();
      reparacion.data.DroneId = droneGuardado.id.toString();
      const reparacionGuardada = await guardarReparacionNueva(reparacion);

      dispatch(isFetchingComplete());
      return { reparacion: reparacionGuardada, usuario: usuarioGuardado };
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  },
);

// GUARDA REPARACION
export const guardarReparacionAsync = createAsyncThunk(
  'app/guardarReparacion',
  async (reparacion: ReparacionType, { dispatch }) => {
    try {
      dispatch(isFetchingStart());
      let diagnostico = '';
      if (reparacion.data.EstadoRep === 'Revisado' && !reparacion.data.DiagnosticoRep) {
        diagnostico = await dispatch(generarAutoDiagnostico(reparacion));
      }
      const newReparacion = {
        ...reparacion,
        data: {
          ...reparacion.data,
          DiagnosticoRep: diagnostico || reparacion.data.DiagnosticoRep,
        },
      }
      
      // 🚀 ACTUALIZACIÓN OPTIMISTA: Actualizar Redux antes de guardar en BD
      const { updateReparacion } = await import('./reparacion.slice');
      dispatch(updateReparacion(newReparacion));
      
      const reparacionGuardada = await guardarReparacionPersistencia(newReparacion);
      dispatch(isFetchingComplete());
      return reparacionGuardada;
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      dispatch(isFetchingComplete());
      console.error(error);
      throw error;
    }
  },
);

// ELIMINAR REPARACION
export const eliminarReparacionAsync = createAsyncThunk(
  'app/eliminarReparacion',
  async (id: string, { dispatch }) => {
    try {
      dispatch(isFetchingStart());

      const reparacionEliminada = await eliminarReparacionPersistencia(id);

      dispatch(isFetchingComplete());
      return reparacionEliminada;
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      console.error(error);
      dispatch(isFetchingComplete());
      throw error;
    }
  },
)

// GET Reparación por id
export const getReparacionAsync = createAsyncThunk(
  'app/getReparacion',
  async (id: string, { dispatch }) => {
    try {
      dispatch(isFetchingStart());
      const reparacion = await getReparacionPersistencia(id);
      dispatch(isFetchingComplete());
      return reparacion;
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      dispatch(isFetchingComplete());
      throw error;
    }
  },
);

// GET Intervenciones de una Reparación
export const getIntervencionesPorReparacionAsync = createAsyncThunk(
  'app/getIntervencionesPorReparacion',
  async (reparacionId: string, { dispatch }) => {
    try {
      dispatch(isFetchingStart());
      const intervenciones = await getIntervencionesPorReparacionPersistencia(reparacionId);
      dispatch(setIntervencionesDeReparacionActual(intervenciones));
      dispatch(isFetchingComplete());
      return intervenciones;
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      dispatch(isFetchingComplete());
      throw error;
    }
  },
);

// GET Reparaciones donde se usó una intervención (consulta directa a persistencia,
// no depende de que IntervencionesIds ya esté sincronizado en el store global).
export const getReparacionesPorIntervencionAsync = createAsyncThunk(
  'app/getReparacionesPorIntervencion',
  async (intervencionId: string, { dispatch }) => {
    try {
      dispatch(isFetchingStart());
      const reparaciones: ReparacionRelacionada[] = await getReparacionesPorIntervencionPersistencia(intervencionId);
      dispatch(isFetchingComplete());
      return { intervencionId, reparaciones };
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      dispatch(isFetchingComplete());
      throw error;
    }
  },
);

// Agregar Intervención a una Reparación
export const agregarIntervencionAReparacionAsync = createAsyncThunk(
  'app/agregarIntervencionAReparacion',
  async ({ reparacionId, intervencionId, origen = OrigenAsignacion.PRESUPUESTADA, incluirRepuesto = true }: {
    reparacionId: string,
    intervencionId: string,
    origen?: OrigenAsignacion,
    incluirRepuesto?: boolean,
  }, { dispatch, getState }) => {
    try {
      dispatch(isFetchingStart());

      const stateInicial = getState() as RootState;
      const reparacion = stateInicial.reparacion.coleccionReparaciones[reparacionId];
      if (origen === OrigenAsignacion.ADICIONAL &&
          reparacion?.data.EstadoRep !== 'Aceptado' &&
          reparacion?.data.EstadoRep !== 'Repuestos') {
        throw new Error('Solo se pueden agregar intervenciones adicionales en reparaciones aceptadas o esperando repuestos');
      }

      // Calcular costos y validar reglas de negocio (intervención obsoleta) ANTES
      // de persistir. La capa de persistencia solo escribe los valores ya resueltos.
      const costos = await calcularCostosAsignacionIntervencion(intervencionId, origen, incluirRepuesto);
      const resultado = await agregarIntervencionAReparacionPersistencia(reparacionId, intervencionId, costos);

      if (!resultado.success) {
        throw new Error(resultado.error);
      }

      sincronizarIntervencionesIdsDeReparacion(reparacionId, intervencionId, 'add', dispatch, getState as () => RootState);

      // Recargar intervenciones
      await dispatch(getIntervencionesPorReparacionAsync(reparacionId));
      
      if (origen !== OrigenAsignacion.ADICIONAL) {
        const state = getState() as RootState;
        const totalIntervenciones = state.reparacion.intervencionesDeReparacionActual
          .filter(a => a.data.origen !== OrigenAsignacion.ADICIONAL)
          .reduce((sum, a) => sum + (a.data.PrecioTotal || 0), 0);

        await dispatch(actualizarCampoReparacionAsync({
          reparacionId,
          campo: 'PresuFiRep',
          valor: totalIntervenciones
        }));
      }
      
      dispatch(isFetchingComplete());
      return true;
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      dispatch(isFetchingComplete());
      throw error;
    }
  },
);

// Eliminar Intervención de una Reparación
export const eliminarIntervencionDeReparacionAsync = createAsyncThunk(
  'app/eliminarIntervencionDeReparacion',
  async ({ reparacionId, intervencionId }: { reparacionId: string, intervencionId: string }, { dispatch, getState }) => {
    try {
      dispatch(isFetchingStart());

      const stateAntes = getState() as RootState;
      const asignacionEliminada = stateAntes.reparacion.intervencionesDeReparacionActual.find(a => a.id === intervencionId);
      const esAdicional = asignacionEliminada?.data?.origen === OrigenAsignacion.ADICIONAL;
      if (esAdicional && asignacionEliminada?.data?.estado === EstadoAsignacion.COMPLETADA) {
        throw new Error('No se puede eliminar una intervención adicional completada');
      }

      const resultadoEliminacion = await eliminarIntervencionDeReparacionPersistencia(reparacionId, intervencionId);
      if (!resultadoEliminacion.success) {
        throw new Error(resultadoEliminacion.error);
      }

      const intervencionCatalogId = asignacionEliminada?.data?.intervencionId;
      sincronizarIntervencionesIdsDeReparacion(
        reparacionId,
        intervencionCatalogId,
        'remove',
        dispatch,
        getState as () => RootState,
      );

      // Recargar intervenciones
      await dispatch(getIntervencionesPorReparacionAsync(reparacionId));
      
      if (!esAdicional) {
        const state = getState() as RootState;
        const totalIntervenciones = state.reparacion.intervencionesDeReparacionActual
          .filter(a => a.data.origen !== OrigenAsignacion.ADICIONAL)
          .reduce((sum, a) => sum + (a.data.PrecioTotal || 0), 0);

        await dispatch(actualizarCampoReparacionAsync({
          reparacionId,
          campo: 'PresuFiRep',
          valor: totalIntervenciones
        }));
      }
      
      dispatch(isFetchingComplete());
      return true;
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      dispatch(isFetchingComplete());
      throw error;
    }
  },
);

// Cambiar estado de una asignación de intervención
export const cambiarEstadoAsignacionAsync = createAsyncThunk(
  'reparacion/cambiarEstadoAsignacion',
  async ({ asignacionId, nuevoEstado }: { asignacionId: string, nuevoEstado: string }, { dispatch, getState }) => {
    try {
      dispatch(isFetchingStart());

      const { actualizarEstadoAsignacionPersistencia } = await import('../../persistencia/persistencia');
      const resultado = await actualizarEstadoAsignacionPersistencia(asignacionId, nuevoEstado);

      if (!resultado.success) {
        throw new Error(resultado.error);
      }

      // Obtener la reparación actual para recargar sus intervenciones
      const state = getState() as RootState;
      const asignaciones = state.reparacion.intervencionesDeReparacionActual;
      const asignacion = asignaciones.find(a => a.id === asignacionId);

      if (asignacion) {
        await dispatch(getIntervencionesPorReparacionAsync(asignacion.data.reparacionId));
      }

      dispatch(isFetchingComplete());
      return resultado.data;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      throw error;
    }
  },
);

// Actualizar descripción de una asignación de intervención
export const actualizarDescripcionAsignacionAsync = createAsyncThunk(
  'reparacion/actualizarDescripcionAsignacion',
  async ({ asignacionId, descripcion }: { asignacionId: string, descripcion: string }, { dispatch, getState }) => {
    try {
      dispatch(isFetchingStart());

      const { actualizarDescripcionAsignacionPersistencia } = await import('../../persistencia/persistencia');
      const resultado = await actualizarDescripcionAsignacionPersistencia(asignacionId, descripcion);

      if (!resultado.success) {
        throw new Error(resultado.error);
      }

      // Recargar las intervenciones de la reparación
      const state = getState() as RootState;
      const asignaciones = state.reparacion.intervencionesDeReparacionActual;
      const asignacion = asignaciones.find(a => a.id === asignacionId);

      if (asignacion) {
        await dispatch(getIntervencionesPorReparacionAsync(asignacion.data.reparacionId));
      }

      dispatch(isFetchingComplete());
      return resultado.data;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      throw error;
    }
  },
);

// Actualizar fotos de una asignación de intervención
export const actualizarFotosAsignacionAsync = createAsyncThunk(
  'reparacion/actualizarFotosAsignacion',
  async ({ asignacionId, fotos }: { asignacionId: string, fotos: string[] }, { dispatch, getState }) => {
    try {
      dispatch(isFetchingStart());

      const { actualizarFotosAsignacionPersistencia } = await import('../../persistencia/persistencia');
      const resultado = await actualizarFotosAsignacionPersistencia(asignacionId, fotos);

      if (!resultado.success) {
        throw new Error(resultado.error);
      }

      // Recargar las intervenciones de la reparación
      const state = getState() as RootState;
      const asignaciones = state.reparacion.intervencionesDeReparacionActual;
      const asignacion = asignaciones.find(a => a.id === asignacionId);

      if (asignacion) {
        await dispatch(getIntervencionesPorReparacionAsync(asignacion.data.reparacionId));
      }

      dispatch(isFetchingComplete());
      return resultado.data;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      throw error;
    }
  },
);

// Actualizar si se incluye el repuesto del taller en una asignación.
// Toda la lógica de cálculo se resuelve aquí con datos del store; la persistencia solo escribe.
export const actualizarIncluirRepuestoAsignacionAsync = createAsyncThunk(
  'reparacion/actualizarIncluirRepuestoAsignacion',
  async ({ asignacionId, intervencionId, incluirRepuesto }: { asignacionId: string, intervencionId: string, incluirRepuesto: boolean }, { dispatch, getState }) => {
    const state = getState() as RootState;
    const asignaciones = state.reparacion.intervencionesDeReparacionActual;
    const asignacion = asignaciones.find(a => a.id === asignacionId);
    if (!asignacion) throw new Error('Asignación no encontrada en el store');

    const reparacionId = asignacion.data.reparacionId;

    if (asignacion.data.origen === OrigenAsignacion.ADICIONAL) {
      if (asignacion.data.estado === EstadoAsignacion.COMPLETADA) {
        throw new Error('No se puede modificar el uso de repuestos de una intervención adicional completada');
      }
      const reparacion = state.reparacion.coleccionReparaciones[reparacionId];
      if (reparacion && reparacion.data.EstadoRep !== 'Aceptado' && reparacion.data.EstadoRep !== 'Repuestos') {
        throw new Error('Solo se puede modificar el uso de repuestos de intervenciones adicionales en reparaciones aceptadas o esperando repuestos');
      }
    }

    const intervencion = state.intervencion?.coleccionIntervenciones?.[intervencionId];
    const tieneSnapshot = Array.isArray(asignacion.data.repuestosSnapshot);
    const repuestosBase: RepuestoAsignacionSnapshot[] = tieneSnapshot
      ? (asignacion.data.repuestosSnapshot || [])
      : (intervencion?.data?.RepuestosIds || []).map(partId => ({ partId, quantity: 1 }));
    const tieneRepuestos = tieneSnapshot
      ? repuestosBase.length > 0
      : (intervencion ? repuestosBase.length > 0 : true);
    const incluyeRepuestosTaller = Boolean(incluirRepuesto) && tieneRepuestos;

    let parts_cost = 0;
    if (incluyeRepuestosTaller) {
      parts_cost = repuestosBase.reduce((sum, item) => {
        const precio = state.repuesto?.coleccionRepuestos?.[item.partId]?.data?.PrecioRepu || 0;
        const cantidad = Number(item.quantity) || 1;
        return sum + (precio * cantidad);
      }, 0);
    }

    const total_cost = (asignacion.data.PrecioManoObra || 0) + parts_cost;

    const nuevoPrecioReparacion = asignacion.data.origen === OrigenAsignacion.ADICIONAL
      ? null
      : asignaciones
        .filter(a => a.data.origen !== OrigenAsignacion.ADICIONAL)
        .reduce((sum, a) => {
          return sum + (a.id === asignacionId ? total_cost : (a.data.PrecioTotal || 0));
        }, 0);

    const { actualizarPreciosPiezasAsignacionPersistencia } = await import('../../persistencia/persistencia');
    const resultado = await actualizarPreciosPiezasAsignacionPersistencia(
      asignacionId,
      reparacionId,
      parts_cost,
      total_cost,
      nuevoPrecioReparacion,
      incluyeRepuestosTaller,
    );

    if (!resultado.success) throw new Error(resultado.error);

    await dispatch(getIntervencionesPorReparacionAsync(reparacionId));

    return resultado.data;
  },
);

export interface ActualizarRepuestosAsignacionParams {
  asignacionId: string;
  repuestos?: RepuestoAsignacionSnapshot[];
  restaurarOriginal?: boolean;
  textoInformeActual?: string;
}

/**
 * Actualiza los repuestos efectivos (`repuestosSnapshot` e `incluyeRepuestosTaller`) de
 * una asignación pendiente durante el trabajo activo (`Aceptado` o `Repuestos`),
 * preservando intacto el presupuesto acordado (`PresuFiRep` y precios congelados de
 * asignaciones presupuestadas) y sincronizando la aclaración en `DescripcionTecRep`.
 */
export const actualizarRepuestosAsignacionAsync = createAsyncThunk(
  'reparacion/actualizarRepuestosAsignacion',
  async (
    {
      asignacionId,
      repuestos = [],
      restaurarOriginal = false,
      textoInformeActual,
    }: ActualizarRepuestosAsignacionParams,
    { dispatch, getState },
  ) => {
    const state = getState() as RootState;
    const asignacion = state.reparacion.intervencionesDeReparacionActual.find(
      a => a.id === asignacionId,
    );
    if (!asignacion) {
      throw new Error('Asignación no encontrada en el store');
    }

    if (asignacion.data.estado === EstadoAsignacion.COMPLETADA) {
      throw new Error('No se pueden modificar los repuestos de una intervención completada');
    }

    const reparacionId = asignacion.data.reparacionId;
    const reparacion = state.reparacion.coleccionReparaciones[reparacionId];
    if (
      !reparacion ||
      (reparacion.data.EstadoRep !== 'Aceptado' && reparacion.data.EstadoRep !== 'Repuestos')
    ) {
      throw new Error(
        'Solo se pueden modificar los repuestos de una asignación en reparaciones aceptadas o esperando repuestos',
      );
    }

    const intervencionEnStore =
      state.intervencion?.coleccionIntervenciones?.[asignacion.data.intervencionId];
    let intervencionEfectiva = intervencionEnStore;

    if (restaurarOriginal || !intervencionEfectiva) {
      const { getIntervencionPersistencia } = await import('../../persistencia/persistencia');
      const intervencionRemota = await getIntervencionPersistencia(
        asignacion.data.intervencionId,
      ).catch(() => null);
      if (intervencionRemota) {
        intervencionEfectiva = intervencionRemota;
      }
    }

    if (!admiteGestionRepuestosAsignacion(asignacion.data, intervencionEfectiva)) {
      throw new Error(
        'Esta intervención no tiene repuestos asociados; agregue una intervención adicional si utilizó piezas de inventario',
      );
    }

    let nuevosRepuestosSnapshot: RepuestoAsignacionSnapshot[];
    if (restaurarOriginal) {
      nuevosRepuestosSnapshot = obtenerRepuestosBaseIntervencion(intervencionEfectiva);
    } else {
      nuevosRepuestosSnapshot = normalizarRepuestosSnapshot(repuestos);
      const idsPrevios = new Set(
        (asignacion.data.repuestosSnapshot || []).map(item => item.partId),
      );

      nuevosRepuestosSnapshot.forEach(({ partId }) => {
        const repuestoCat = state.repuesto?.coleccionRepuestos?.[partId];
        if (repuestoCat?.data?.Obsoleta && !idsPrevios.has(partId)) {
          throw new Error(
            `El repuesto "${repuestoCat.data.NombreRepu || partId}" está marcado como obsoleto y no puede seleccionarse`,
          );
        }
      });
    }

    const incluyeRepuestosTaller = nuevosRepuestosSnapshot.length > 0;
    const esAdicional = asignacion.data.origen === OrigenAsignacion.ADICIONAL;

    let parts_cost: number | undefined;
    let total_cost: number | undefined;

    if (esAdicional) {
      parts_cost = incluyeRepuestosTaller
        ? nuevosRepuestosSnapshot.reduce((sum, item) => {
            const precio = state.repuesto?.coleccionRepuestos?.[item.partId]?.data?.PrecioRepu || 0;
            const cantidad = Number(item.quantity) || 1;
            return sum + precio * cantidad;
          }, 0)
        : 0;
      total_cost = (asignacion.data.PrecioManoObra || 0) + parts_cost;
    }

    const obtenerNombreRepuesto = (partId: string): string =>
      state.repuesto?.coleccionRepuestos?.[partId]?.data?.NombreRepu || partId;
    const nombreIntervencion = intervencionEfectiva?.data?.NombreInt || 'Intervención';

    const evaluacionAnterior = evaluarAjusteRepuestosAsignacion(
      asignacion.data,
      intervencionEfectiva,
    );
    const evaluacionNueva = evaluarAjusteRepuestosAsignacion(
      {
        repuestosSnapshot: nuevosRepuestosSnapshot,
        incluyeRepuestosTaller,
        PrecioPiezas: asignacion.data.PrecioPiezas,
      },
      intervencionEfectiva,
    );

    const lineaAnterior = generarLineaInformeAjusteRepuestos(
      nombreIntervencion,
      evaluacionAnterior,
      obtenerNombreRepuesto,
    );
    const lineaNueva = generarLineaInformeAjusteRepuestos(
      nombreIntervencion,
      evaluacionNueva,
      obtenerNombreRepuesto,
    );

    const textoBase =
      textoInformeActual !== undefined
        ? textoInformeActual
        : (reparacion.data.DescripcionTecRep || '');
    const descripcionTecActualizada = sincronizarNotaAjusteEnInforme(textoBase, {
      nombreIntervencion,
      lineaAnterior,
      lineaNueva,
    });

    const { actualizarRepuestosAsignacionPersistencia } = await import(
      '../../persistencia/persistencia'
    );
    const resultado = await actualizarRepuestosAsignacionPersistencia(asignacionId, {
      repuestosSnapshot: nuevosRepuestosSnapshot,
      incluyeRepuestosTaller,
      parts_cost,
      total_cost,
    });

    if (!resultado.success) {
      throw new Error(resultado.error);
    }

    // Actualizar optimistamente el read model de compromiso para reflejar al instante
    // cambios en REPUESTOS, faltantes y lista de compras antes de que llegue Realtime.
    const stateTrasPersistencia = getState() as RootState;
    const compromisosActuales = stateTrasPersistencia.reparacion.asignacionesCompromiso || [];
    if (compromisosActuales.some(item => item.id === asignacionId)) {
      dispatch(
        setAsignacionesCompromiso(
          compromisosActuales.map(item =>
            item.id === asignacionId
              ? {
                  ...item,
                  incluyeRepuestosTaller,
                  repuestosSnapshot: nuevosRepuestosSnapshot,
                }
              : item,
          ),
        ),
      );
    }

    await dispatch(getIntervencionesPorReparacionAsync(reparacionId));

    const informeEnStore =
      (getState() as RootState).reparacion.coleccionReparaciones[reparacionId]?.data
        .DescripcionTecRep || '';

    if (descripcionTecActualizada !== informeEnStore) {
      await dispatch(
        actualizarCampoReparacionAsync({
          reparacionId,
          campo: 'DescripcionTecRep',
          valor: descripcionTecActualizada,
        }),
      ).unwrap();
    }

    return {
      asignacion: resultado.data,
      descripcionTecActualizada,
    };
  },
);

// GUARDA Presupuestado (nuevo estado)
export const guardarPresupuestadoAsync = createAsyncThunk(
  'app/guardarPresupuestado',
  async (presupuesto: PresupuestoProps, { dispatch, rejectWithValue, getState }) => {
    if (!esTelefonoArgentinoValido(presupuesto.TelefonoUsu)) {
      return rejectWithValue(MENSAJE_TELEFONO_ARGENTINO_INVALIDO);
    }
    if (!esEmailValido(presupuesto.EmailUsu)) {
      return rejectWithValue(MENSAJE_EMAIL_INVALIDO);
    }

    const emailNormalizado = normalizarEmail(presupuesto.EmailUsu);

    const state = getState() as RootState;
    const drones = state.drone.coleccionDrones;
    const dronesArray = Object.values(drones);

    const reparacion: ReparacionType = {
      id: "",
      data: {
        DescripcionUsuRep: presupuesto.DescripcionUsuRep,
        EstadoRep: presupuesto.EstadoRep,
        PrioridadRep: presupuesto.PrioridadRep,
        FeConRep: presupuesto.FeConRep,
        UsuarioRep: emailNormalizado,
        DroneId: presupuesto.DroneId,
        ModeloDroneNameRep: presupuesto.ModeloDroneNameRep,
      }
    }
    const usuario: Usuario = {
      id: presupuesto.UsuarioRep,
      data: {
        EmailUsu: emailNormalizado,
        NombreUsu: presupuesto.NombreUsu,
        ApellidoUsu: presupuesto.ApellidoUsu,
        TelefonoUsu: presupuesto.TelefonoUsu,
        ProvinciaUsu: presupuesto.ProvinciaUsu,
        CiudadUsu: presupuesto.CiudadUsu,
        Role: 'cliente', // Por defecto, los usuarios creados desde presupuestado son clientes
        PasswordUsu: generarPasswordPorDefecto(presupuesto.NombreUsu), // Contraseña generada automáticamente
      }
    }
    const drone: Drone = {
      id: presupuesto.DroneId,
      data: {
        ModeloDroneId: presupuesto.ModeloDroneIdRep,
        Nombre: generarNombreUnico(dronesArray, presupuesto.ModeloDroneNameRep, presupuesto.NombreUsu, presupuesto.ApellidoUsu),
        Propietario: '',
        NumeroSerie: '',
        Observaciones: '',
      }
    }

    dispatch(isFetchingStart());
    try {
      // 1. Primero guardar el usuario
      const { guardarUsuarioPersistencia } = await import('../../persistencia/persistencia');
      const usuarioGuardado = await guardarUsuarioPersistencia(usuario);

      // 2. Guardar el drone
      const { guardarDronePersistencia } = await import('../../persistencia/persistencia');
      drone.data.Propietario = usuarioGuardado.id;
      const droneGuardado = await guardarDronePersistencia(drone);

      // 3. Guardar la reparación con el usuario y drone guardados
      reparacion.data.UsuarioRep = usuarioGuardado.id.toString();
      reparacion.data.DroneId = droneGuardado.id.toString();
      const reparacionGuardada = await guardarReparacionNueva(reparacion);

      dispatch(isFetchingComplete());
      return { reparacion: reparacionGuardada, usuario: usuarioGuardado };
    } catch (error: unknown) { // TODO: Hacer tipo de dato para el error
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  },
);

// ACEPTAR Presupuesto
export const aceptarPresupuestoAsync = createAsyncThunk(
  'app/aceptarPresupuesto',
  async (reparacion: ReparacionType, { dispatch, rejectWithValue }) => {
    dispatch(isFetchingStart());
    try {
      const reparacionActualizada = {
        ...reparacion,
        data: {
          ...reparacion.data,
          EstadoRep: "Aceptado",
          PrioridadRep: 1,
        }
      };

      const reparacionGuardada = await guardarReparacionPersistencia(reparacionActualizada);

      dispatch(isFetchingComplete());
      return reparacionGuardada;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  }
);

// RECHAZAR Presupuesto
export const rechazarPresupuestoAsync = createAsyncThunk(
  'app/rechazarPresupuesto',
  async (reparacion: ReparacionType, { dispatch, rejectWithValue }) => {
    dispatch(isFetchingStart());
    try {
      const reparacionActualizada = {
        ...reparacion,
        data: {
          ...reparacion.data,
          EstadoRep: "Rechazado",
          PrioridadRep: 1,
        }
      };

      const reparacionGuardada = await guardarReparacionPersistencia(reparacionActualizada);

      dispatch(isFetchingComplete());
      return reparacionGuardada;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  }
);

// DIAGNOSTICAR (cuando presupuesto fue rechazado)
export const diagnosticarAsync = createAsyncThunk(
  'app/diagnosticar',
  async (reparacion: ReparacionType, { dispatch, rejectWithValue }) => {
    dispatch(isFetchingStart());
    try {
      const reparacionActualizada = {
        ...reparacion,
        data: {
          ...reparacion.data,
          EstadoRep: "Diagnosticado",
          PrioridadRep: 3,
        }
      };

      const reparacionGuardada = await guardarReparacionPersistencia(reparacionActualizada);
      dispatch(isFetchingComplete());
      return reparacionGuardada;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  }
);

// COBRAR Reparación (después de reparado)
export const cobrarReparacionAsync = createAsyncThunk(
  'app/cobrarReparacion',
  async (reparacion: ReparacionType, { dispatch, rejectWithValue }) => {
    dispatch(isFetchingStart());
    try {
      const reparacionActualizada = {
        ...reparacion,
        data: {
          ...reparacion.data,
          EstadoRep: "Cobrado",
          PrioridadRep: 4,
        }
      };

      const reparacionGuardada = await guardarReparacionPersistencia(reparacionActualizada);
      dispatch(isFetchingComplete());
      return reparacionGuardada;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  }
);

// MIGRAR Estado Legacy
export const migrarEstadoLegacyAsync = createAsyncThunk(
  'app/migrarEstadoLegacy',
  async ({ reparacionId, nuevoEstado }: { reparacionId: string, nuevoEstado: string }, { dispatch, rejectWithValue }) => {
    dispatch(isFetchingStart());
    try {
      // Primero obtener la reparación actual
      const reparacionActual = await getReparacionPersistencia(reparacionId);

      const reparacionActualizada = {
        ...reparacionActual,
        data: {
          ...reparacionActual.data,
          EstadoRep: nuevoEstado,
          // Ajustar prioridad según el nuevo estado
          PrioridadRep: nuevoEstado === "Aceptado" ? 1 :
            nuevoEstado === "Reparado" ? 3 :
              nuevoEstado === "Finalizado" ? 10 :
                nuevoEstado === "Cancelado" ? 10 :
                  nuevoEstado === "Abandonado" ? 10 : 5,
        }
      };

      const reparacionGuardada = await guardarReparacionPersistencia(reparacionActualizada);
      dispatch(isFetchingComplete());
      return reparacionGuardada;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  }
);

// ============================================================================
// NUEVAS ACCIONES PARA REFACTORIZACIÓN
// ============================================================================

/**
 * Actualiza un campo específico de la reparación
 * Esta acción encapsula la lógica de actualización de campos individuales
 */
export const actualizarCampoReparacionAsync = createAsyncThunk(
  'reparacion/actualizarCampo',
  async ({
    reparacionId,
    campo,
    valor
  }: {
    reparacionId: string;
    campo: keyof DataReparacion;
    valor: any
  }, { dispatch, rejectWithValue, getState }) => {
    try {
      dispatch(isFetchingStart());
      const state = getState() as RootState;
      const reparacionActual = state.reparacion.coleccionReparaciones[reparacionId];

      if (!reparacionActual) {
        throw new Error('Reparación no encontrada');
      }

      const reparacionActualizada = {
        ...reparacionActual,
        data: {
          ...reparacionActual.data,
          [campo]: valor
        }
      };

      // 🚀 ACTUALIZACIÓN OPTIMISTA: Actualizar Redux antes de guardar en BD
      const { updateReparacion } = await import('./reparacion.slice');
      dispatch(updateReparacion(reparacionActualizada));

      const reparacionGuardada = await guardarReparacionPersistencia(reparacionActualizada);
      dispatch(isFetchingComplete());
      return reparacionGuardada;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  }
);

export const enviarAvisoAbandonoAsync = createAsyncThunk(
  'reparacion/enviarAvisoAbandono',
  async (reparacionId: string, { dispatch, rejectWithValue, getState }) => {
    try {
      dispatch(isFetchingStart());
      const state = getState() as RootState;
      const reparacion = state.reparacion.coleccionReparaciones[reparacionId];

      if (!reparacion) throw new Error('Reparación no encontrada');
      if (!puedeEnviarAvisoAbandono(reparacion)) {
        throw new Error('La reparación no cumple las condiciones para enviar el aviso de abandono');
      }

      await dispatch(enviarEmailAvisoAbandonoAsync(reparacion)).unwrap();

      const fechaAviso = Date.now();
      await actualizarFechaAvisoAbandonoPersistencia(reparacionId, fechaAviso);

      const reparacionActualizada: ReparacionType = {
        ...reparacion,
        data: {
          ...reparacion.data,
          FechaAvisoAbandono: fechaAviso,
        },
      };
      dispatch(updateReparacion(reparacionActualizada));

      return reparacionActualizada;
    } catch (error: unknown) {
      return rejectWithValue(error);
    } finally {
      dispatch(isFetchingComplete());
    }
  }
);

export const cancelarAvisoAbandonoAsync = createAsyncThunk(
  'reparacion/cancelarAvisoAbandono',
  async (reparacionId: string, { dispatch, rejectWithValue, getState }) => {
    try {
      dispatch(isFetchingStart());
      const state = getState() as RootState;
      const reparacion = state.reparacion.coleccionReparaciones[reparacionId];

      if (!reparacion) throw new Error('Reparación no encontrada');
      if (!puedeCancelarAvisoAbandono(reparacion)) {
        throw new Error('La reparación no tiene un aviso de abandono activo');
      }

      await actualizarFechaAvisoAbandonoPersistencia(reparacionId, null);

      const reparacionActualizada: ReparacionType = {
        ...reparacion,
        data: {
          ...reparacion.data,
          FechaAvisoAbandono: null,
        },
      };
      dispatch(updateReparacion(reparacionActualizada));

      return reparacionActualizada;
    } catch (error: unknown) {
      return rejectWithValue(error);
    } finally {
      dispatch(isFetchingComplete());
    }
  }
);

/**
 * Cambia el estado de una reparación con toda la lógica de negocio
 * Incluye: validaciones, seteo automático de fechas, generación de diagnóstico, envío de emails
 */
export const cambiarEstadoReparacionAsync = createAsyncThunk(
  'reparacion/cambiarEstado',
  async ({
    reparacionId,
    nuevoEstado,
    enviarEmail = false
  }: {
    reparacionId: string;
    nuevoEstado: string;
    enviarEmail?: boolean;
  }, { dispatch, rejectWithValue, getState }) => {
    try {
      dispatch(isFetchingStart());
      const state = getState() as RootState;
      const reparacionActual = state.reparacion.coleccionReparaciones[reparacionId];

      if (!reparacionActual) {
        throw new Error('Reparación no encontrada');
      }

      const { estados } = await import('../../datos/estados');
      const estadoDestino = estados[nuevoEstado];

      if (!estadoDestino) {
        throw new Error(`Estado desconocido: ${nuevoEstado}`);
      }

      // Defensa en profundidad: rechazar transiciones no permitidas por el mapa de dominio.
      const { esTransicionValida } = await import('../../usecases/estadosReparacion');
      if (!esTransicionValida(reparacionActual.data.EstadoRep as any, nuevoEstado as any)) {
        throw new Error(`Transición no permitida: ${reparacionActual.data.EstadoRep} → ${nuevoEstado}`);
      }

      if (nuevoEstado === 'Abandonado' && !puedeConfirmarAbandono(reparacionActual)) {
        throw new Error('Deben transcurrir 7 días desde el aviso antes de marcar la reparación como abandonada');
      }

      if (nuevoEstado === 'Enviado' && !reparacionActual.data.SeguimientoEntregaRep?.trim()) {
        throw new Error('El número de seguimiento es obligatorio para marcar la reparación como Enviado');
      }

      // Determinar el campo de fecha a actualizar
      type CampoFecha = 'FeConRep' | 'FeFinRep' | 'FeRecRep' | 'FeEntRep';
      let campoFecha: CampoFecha | null = null;
      let usedDeliveryDateAsFallback = false;

      switch (nuevoEstado) {
        case "Consulta":
          campoFecha = "FeConRep";
          break;
        case "Recibido":
          campoFecha = "FeRecRep";
          break;
        case "Reparado":
          campoFecha = "FeFinRep";
          break;
        case "Enviado":
        case "Finalizado":
          campoFecha = "FeEntRep";
          break;
      }

      // Preparar la actualización
      const dataActualizada = {
        ...reparacionActual.data,
        EstadoRep: nuevoEstado,
        PrioridadRep: estadoDestino.prioridad,
      };

      // Setear fecha si corresponde y no está ya seteada
      if (campoFecha && !dataActualizada[campoFecha]) {
        dataActualizada[campoFecha] = new Date().getTime();
      }

      // ⚡ LÓGICA ESPECIAL PARA REPARADO: completion_date es OBLIGATORIA
      if (nuevoEstado === 'Reparado' && !dataActualizada.FeFinRep) {
        dataActualizada.FeFinRep = new Date().getTime();
      }

      // ⚡ LÓGICA ESPECIAL PARA FINALIZADO: completion_date y delivery_date son OBLIGATORIAS
      if (nuevoEstado === 'Finalizado') {
        // Asegurar que tiene delivery_date
        if (!dataActualizada.FeEntRep) {
          dataActualizada.FeEntRep = new Date().getTime();
        }

        // Si no tiene completion_date, usar delivery_date como fallback
        if (!dataActualizada.FeFinRep) {
          dataActualizada.FeFinRep = dataActualizada.FeEntRep;
          usedDeliveryDateAsFallback = true;
        }
      }

      let reparacionActualizada = {
        ...reparacionActual,
        data: dataActualizada
      };

      // Al pasar a Reparado por primera vez, consumir solamente stock fisico.
      if (nuevoEstado === 'Reparado' && reparacionActual.data.EstadoRep !== 'Reparado') {
        await consumirRepuestosDeReparacion(reparacionId, dispatch, getState as () => RootState);
      }

      // Generar diagnóstico automático si es necesario
      if (nuevoEstado === 'Recibido' && !reparacionActualizada.data.DiagnosticoRep) {
        const diagnostico = await dispatch(generarAutoDiagnostico(reparacionActualizada));
        reparacionActualizada = {
          ...reparacionActualizada,
          data: {
            ...reparacionActualizada.data,
            DiagnosticoRep: diagnostico as string
          }
        };
      }

      // 🚀 ACTUALIZACIÓN OPTIMISTA: Actualizar Redux antes de guardar en BD
      const { updateReparacion } = await import('./reparacion.slice');
      dispatch(updateReparacion(reparacionActualizada));

      // Guardar SOLO estado, prioridad y fechas en la BD.
      // Los campos de precio NO se incluyen para evitar sobrescribir valores correctos
      // con el estado potencialmente desactualizado de Redux (debounce pendiente).
      const camposEstado: Record<string, any> = {
        state: nuevoEstado,
        priority: estadoDestino.prioridad,
      };
      if (dataActualizada.FeConRep) camposEstado.contact_date = dataActualizada.FeConRep;
      if (dataActualizada.FeRecRep) camposEstado.reception_date = dataActualizada.FeRecRep;
      if (dataActualizada.FeFinRep) camposEstado.completion_date = dataActualizada.FeFinRep;
      if (dataActualizada.FeEntRep) camposEstado.delivery_date = dataActualizada.FeEntRep;
      if (dataActualizada.DiagnosticoRep) camposEstado.diagnosis = dataActualizada.DiagnosticoRep;

      await actualizarEstadoReparacionPersistencia(reparacionActualizada.id, camposEstado);

      // Construir reparacionGuardada desde el estado optimista (para uso en emails)
      const reparacionGuardada: ReparacionType = {
        id: reparacionActualizada.id,
        data: reparacionActualizada.data
      };

      // Enviar emails según el estado si se solicita
      if (enviarEmail) {
        try {
          switch (nuevoEstado) {
            case 'Recibido':
              await dispatch(enviarReciboAsync(reparacionGuardada)).unwrap();
              break;
            case 'Reparado':
              await dispatch(enviarDroneReparadoAsync(reparacionGuardada)).unwrap();
              break;
            case 'Diagnosticado':
              await dispatch(enviarDroneDiagnosticadoAsync(reparacionGuardada)).unwrap();
              break;
            case 'Enviado':
              await dispatch(enviarDroneEnviadoAsync(reparacionGuardada)).unwrap();
              break;
            case 'Finalizado':
              await dispatch(enviarReparacionFinalizadaAsync(reparacionGuardada)).unwrap();
              break;
          }
        } catch (_err) {
          return rejectWithValue({ emailFailed: true });
        }
      }

      return {
        reparacion: reparacionGuardada,
        usedDeliveryDateAsFallback
      };
    } catch (error: unknown) {
      return rejectWithValue(error);
    } finally {
      dispatch(isFetchingComplete());
    }
  }
);

/**
 * Actualiza el precio final de la reparación basándose en las intervenciones
 */
export const actualizarPrecioFinalAsync = createAsyncThunk(
  'reparacion/actualizarPrecioFinal',
  async ({
    reparacionId,
    totalIntervenciones
  }: {
    reparacionId: string;
    totalIntervenciones: number;
  }, { dispatch, rejectWithValue, getState }) => {
    try {
      const state = getState() as RootState;
      const reparacionActual = state.reparacion.coleccionReparaciones[reparacionId];

      if (!reparacionActual) {
        throw new Error('Reparación no encontrada');
      }

      // Solo actualizar si no hay un precio manual establecido
      if (reparacionActual.data.PresuFiRep && reparacionActual.data.PresuFiRep > 0) {
        return reparacionActual; // Ya tiene un precio, no sobrescribir
      }

      const reparacionActualizada = {
        ...reparacionActual,
        data: {
          ...reparacionActual.data,
          PresuFiRep: totalIntervenciones
        }
      };

      const reparacionGuardada = await guardarReparacionPersistencia(reparacionActualizada);
      return reparacionGuardada;
    } catch (error: unknown) {
      return rejectWithValue(error);
    }
  }
);

/**
 * Selecciona/deselecciona una foto como "Antes" de la reparación
 */
export const seleccionarFotoAntesAsync = createAsyncThunk(
  'reparacion/seleccionarFotoAntes',
  async ({
    reparacionId,
    fotoUrl
  }: {
    reparacionId: string;
    fotoUrl: string;
  }, { dispatch, rejectWithValue, getState }) => {
    try {
      dispatch(isFetchingStart());
      const state = getState() as RootState;
      const reparacionActual = state.reparacion.coleccionReparaciones[reparacionId];

      if (!reparacionActual) {
        throw new Error('Reparación no encontrada');
      }

      const reparacionActualizada = {
        ...reparacionActual,
        data: {
          ...reparacionActual.data,
          FotoAntes: reparacionActual.data.FotoAntes === fotoUrl ? undefined : fotoUrl
        }
      };

      const reparacionGuardada = await guardarReparacionPersistencia(reparacionActualizada);
      dispatch(isFetchingComplete());
      return reparacionGuardada;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  }
);

/**
 * Selecciona/deselecciona una foto como "Después" de la reparación
 */
export const seleccionarFotoDespuesAsync = createAsyncThunk(
  'reparacion/seleccionarFotoDespues',
  async ({
    reparacionId,
    fotoUrl
  }: {
    reparacionId: string;
    fotoUrl: string;
  }, { dispatch, rejectWithValue, getState }) => {
    try {
      dispatch(isFetchingStart());
      const state = getState() as RootState;
      const reparacionActual = state.reparacion.coleccionReparaciones[reparacionId];

      if (!reparacionActual) {
        throw new Error('Reparación no encontrada');
      }

      const reparacionActualizada = {
        ...reparacionActual,
        data: {
          ...reparacionActual.data,
          FotoDespues: reparacionActual.data.FotoDespues === fotoUrl ? undefined : fotoUrl
        }
      };

      const reparacionGuardada = await guardarReparacionPersistencia(reparacionActualizada);
      dispatch(isFetchingComplete());
      return reparacionGuardada;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  }
);

/**
 * Genera automáticamente el diagnóstico y lo guarda en la reparación
 */
export const generarYGuardarDiagnosticoAsync = createAsyncThunk(
  'reparacion/generarYGuardarDiagnostico',
  async (reparacionId: string, { dispatch, rejectWithValue, getState }) => {
    try {
      dispatch(isFetchingStart());
      const state = getState() as RootState;
      const reparacionActual = state.reparacion.coleccionReparaciones[reparacionId];

      if (!reparacionActual) {
        throw new Error('Reparación no encontrada');
      }

      const diagnostico = await dispatch(generarAutoDiagnostico(reparacionActual));

      const reparacionActualizada = {
        ...reparacionActual,
        data: {
          ...reparacionActual.data,
          DiagnosticoRep: diagnostico as string
        }
      };

      const reparacionGuardada = await guardarReparacionPersistencia(reparacionActualizada);
      dispatch(isFetchingComplete());
      return reparacionGuardada;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  }
);

/**
 * Cambia el modelo del drone asociado a una reparación.
 * Actualiza en cascada:
 * 1. El drone: drone_model_id y nombre regenerado
 * 2. ModeloDroneNameRep en la reparación actual
 * 3. ModeloDroneNameRep en TODAS las demás reparaciones que referencian el mismo drone
 */
export const cambiarModeloDroneEnReparacionAsync = createAsyncThunk(
  'reparacion/cambiarModeloDrone',
  async ({
    reparacionId,
    nuevoModeloDroneId,
  }: {
    reparacionId: string;
    nuevoModeloDroneId: string;
  }, { dispatch, rejectWithValue, getState }) => {
    try {
      const state = getState() as RootState;
      const reparacion = state.reparacion.coleccionReparaciones[reparacionId];

      if (!reparacion) {
        throw new Error('Reparación no encontrada');
      }

      const droneId = reparacion.data.DroneId;
      if (!droneId) {
        throw new Error('La reparación no tiene un drone asociado');
      }

      const drone = state.drone.coleccionDrones[droneId];
      if (!drone) {
        throw new Error('Drone no encontrado');
      }

      const nuevoModelo = state.modeloDrone.coleccionModelosDrone[nuevoModeloDroneId];
      if (!nuevoModelo) {
        throw new Error('Modelo de drone no encontrado');
      }

      const nombreModelo = nuevoModelo.data.NombreModelo;
      const nombreUsu = reparacion.data.NombreUsu || '';
      const apellidoUsu = reparacion.data.ApellidoUsu || '';

      // Regenerar nombre único del drone
      const dronesList = Object.values(state.drone.coleccionDrones);
      const nuevoNombre = generarNombreUnico(dronesList, nombreModelo, nombreUsu, apellidoUsu);

      // 1. Actualizar el drone (modelo y nombre)
      const { guardarDroneAsync } = await import('../drone/drone.actions');
      const droneActualizado: Drone = {
        ...drone,
        data: {
          ...drone.data,
          ModeloDroneId: nuevoModeloDroneId,
          Nombre: nuevoNombre,
        },
      };
      await dispatch(guardarDroneAsync(droneActualizado)).unwrap();

      // 2. Actualizar ModeloDroneNameRep en la reparación actual
      await dispatch(actualizarCampoReparacionAsync({
        reparacionId,
        campo: 'ModeloDroneNameRep',
        valor: nombreModelo,
      })).unwrap();

      // 3. Actualizar ModeloDroneNameRep en todas las demás reparaciones del mismo drone
      const { selectReparacionesByDrone } = await import('./reparacion.selectors');
      const reparacionesDelDrone = selectReparacionesByDrone(droneId)(state);
      const otrasReparaciones = reparacionesDelDrone.filter(r => r.id !== reparacionId);

      await Promise.all(
        otrasReparaciones.map(r =>
          dispatch(actualizarCampoReparacionAsync({
            reparacionId: r.id,
            campo: 'ModeloDroneNameRep',
            valor: nombreModelo,
          })).unwrap()
        )
      );

      return { droneId, nuevoModeloDroneId, nombreModelo, nuevoNombre };
    } catch (error: unknown) {
      return rejectWithValue(error);
    }
  }
);

// CREAR AMPLIACIÓN
// Crea una reparación nueva en estado "Recibido" vinculada a una reparación padre.
// Hereda drone, usuario y modelo para no tener que rellenarlos de cero.
export const crearAmpliacionReparacionAsync = createAsyncThunk(
  'reparacion/crearAmpliacion',
  async (parentReparacionId: string, { dispatch, rejectWithValue, getState }) => {
    try {
      const state = getState() as RootState;
      const parent = state.reparacion.coleccionReparaciones[parentReparacionId];

      if (!parent) {
        return rejectWithValue('Reparación padre no encontrada');
      }

      const ampliacion: ReparacionType = {
        id: '',
        data: {
          EstadoRep: 'Recibido',
          PrioridadRep: parent.data.PrioridadRep,
          FeConRep: Date.now(),
          FeRecRep: Date.now(),
          UsuarioRep: parent.data.UsuarioRep,
          DroneId: parent.data.DroneId,
          ModeloDroneNameRep: parent.data.ModeloDroneNameRep,
          DescripcionUsuRep: '',
          ParentRepairId: parentReparacionId,
        },
      };

      dispatch(isFetchingStart());
      const nuevaReparacion = await guardarReparacionNueva(ampliacion);
      dispatch(isFetchingComplete());
      return nuevaReparacion;
    } catch (error: unknown) {
      dispatch(isFetchingComplete());
      return rejectWithValue(error);
    }
  }
);
