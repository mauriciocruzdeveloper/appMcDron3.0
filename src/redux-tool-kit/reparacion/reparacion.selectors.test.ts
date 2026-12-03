/// <reference types="jest" />

import { configureStore } from '@reduxjs/toolkit';
import {
  agregarIntervencionAReparacionPersistencia,
  actualizarFechaAvisoAbandonoPersistencia,
  actualizarEstadoReparacionPersistencia,
  aplicarMovimientoStockPersistencia,
  actualizarPreciosPiezasAsignacionPersistencia,
  eliminarIntervencionDeReparacionPersistencia,
  getIntervencionPersistencia,
  getIntervencionesPorReparacionPersistencia,
  getReparacionesPorIntervencionPersistencia,
  guardarReparacionPersistencia,
} from '../../persistencia/persistencia';
import { EstadoAsignacion, OrigenAsignacion } from '../../types/intervencion';
import { ReparacionRelacionada, ReparacionType } from '../../types/reparacion';
import { enviarEmailAvisoAbandonoAsync, enviarDroneEnviadoAsync, enviarReparacionFinalizadaAsync, enviarReciboAsync, enviarDroneReparadoAsync, enviarDroneDiagnosticadoAsync } from '../app/app.actions';
import repuestoReducer, { setRepuestos } from '../repuesto/repuesto.slice';
import { selectRepuestosArray } from '../repuesto/repuesto.selectors';
import { RootState } from '../store';
import {
  agregarIntervencionAReparacionAsync,
  actualizarIncluirRepuestoAsignacionAsync,
  cancelarAvisoAbandonoAsync,
  cambiarEstadoReparacionAsync,
  eliminarIntervencionDeReparacionAsync,
  enviarAvisoAbandonoAsync,
  getReparacionesPorIntervencionAsync,
} from './reparacion.actions';
import reparacionReducer, { setFilter, setIntervencionesDeReparacionActual, setReparaciones } from './reparacion.slice';
import {
  selectCompromisoPorRepuesto,
  selectDemandaPorRepuesto,
  selectContadorEstados,
  selectReparacionesFiltradas,
  selectReparacionesConRepuestoFaltante,
  selectReparacionesConRepuestosDisponibles,
  selectResumenProgreso,
  selectSeccionesVisibles,
  selectRepuestosDeReparacionActual,
  selectEstadoReparacionesPorIntervencionId,
  selectIntervencionesPresupuestadas,
  selectPuedeAvanzarA,
  selectRelacionPresupuestoModelo,
  selectModeloDroneResueltoIdByReparacionId,
  calcularRelacionPresupuestoModelo,
  resolverModeloDroneDeReparacion,
  selectReparacionesListasParaAvisoAbandono,
  selectReparacionesPorIntervencionId,
  selectTotalIntervenciones,
} from './reparacion.selectors';

describe('compromiso derivado de asignaciones', () => {
  it('consolida cantidades activas y excluye asignaciones ajenas al taller o fuera de estado', () => {
    const state = {
      reparacion: {
        asignacionesCompromiso: [
          {
            id: 'a-1',
            reparacionId: 'r-1',
            estadoReparacion: 'Aceptado',
            incluyeRepuestosTaller: true,
            repuestosSnapshot: [
              { partId: 'parte-a', quantity: 2 },
              { partId: 'parte-compartida', quantity: 1 },
            ],
          },
          {
            id: 'a-2',
            reparacionId: 'r-2',
            estadoReparacion: 'Repuestos',
            incluyeRepuestosTaller: true,
            repuestosSnapshot: [{ partId: 'parte-compartida', quantity: 3 }],
          },
          {
            id: 'a-3',
            reparacionId: 'r-3',
            estadoReparacion: 'Aceptado',
            incluyeRepuestosTaller: false,
            repuestosSnapshot: [{ partId: 'parte-a', quantity: 10 }],
          },
          {
            id: 'a-4',
            reparacionId: 'r-4',
            estadoReparacion: 'Reparado',
            incluyeRepuestosTaller: true,
            repuestosSnapshot: [{ partId: 'parte-a', quantity: 20 }],
          },
          {
            id: 'a-5',
            reparacionId: 'r-5',
            estadoReparacion: 'Aceptado',
            incluyeRepuestosTaller: true,
            repuestosSnapshot: [],
          },
        ],
      },
    } as any;

    expect(selectCompromisoPorRepuesto(state)).toEqual({
      'parte-a': 2,
      'parte-compartida': 4,
    });
  });

  it('reemplaza el cache persistido al exponer el catálogo de repuestos', () => {
    const state = {
      reparacion: {
        asignacionesCompromiso: [{
          id: 'a-1',
          reparacionId: 'r-1',
          estadoReparacion: 'Aceptado',
          incluyeRepuestosTaller: true,
          repuestosSnapshot: [{ partId: 'parte-a', quantity: 2 }],
        }],
      },
      repuesto: {
        coleccionRepuestos: {
          'parte-a': {
            id: 'parte-a',
            data: {
              NombreRepu: 'Parte A',
              StockRepu: 5,
              UnidadesComprometidas: 99,
            },
          },
        },
        filter: '',
      },
    } as any;

    expect(selectRepuestosArray(state)[0].data.UnidadesComprometidas).toBe(2);
  });

  it('refleja alta, exclusión y baja sin depender del catálogo mutable', () => {
    const crearEstado = (asignacionesCompromiso: any[]) => ({
      reparacion: { asignacionesCompromiso },
    } as any);
    const asignacion = {
      id: 'a-1',
      reparacionId: 'r-1',
      estadoReparacion: 'Aceptado',
      incluyeRepuestosTaller: true,
      repuestosSnapshot: [{ partId: 'parte-snapshot', quantity: 2 }],
    };

    expect(selectCompromisoPorRepuesto(crearEstado([asignacion])))
      .toEqual({ 'parte-snapshot': 2 });
    expect(selectCompromisoPorRepuesto(crearEstado([{
      ...asignacion,
      incluyeRepuestosTaller: false,
    }]))).toEqual({});
    expect(selectCompromisoPorRepuesto(crearEstado([]))).toEqual({});
  });

  it('limita el compromiso al stock físico y conserva el faltante implícito', () => {
    const state = {
      reparacion: {
        asignacionesCompromiso: [{
          id: 'a-1',
          reparacionId: 'r-1',
          estadoReparacion: 'Aceptado',
          incluyeRepuestosTaller: true,
          repuestosSnapshot: [{ partId: 'parte-a', quantity: 5 }],
        }],
      },
      repuesto: {
        coleccionRepuestos: {
          'parte-a': {
            id: 'parte-a',
            data: { StockRepu: 2 },
          },
        },
      },
    } as any;

    expect(selectCompromisoPorRepuesto(state)).toEqual({ 'parte-a': 2 });
  });

  it('no compromete unidades cuando el stock físico es cero', () => {
    const state = {
      reparacion: {
        asignacionesCompromiso: [{
          id: 'a-1',
          reparacionId: 'r-1',
          estadoReparacion: 'Aceptado',
          incluyeRepuestosTaller: true,
          repuestosSnapshot: [{ partId: 'parte-a', quantity: 1 }],
        }],
      },
      repuesto: {
        coleccionRepuestos: {
          'parte-a': {
            id: 'parte-a',
            data: { StockRepu: 0 },
          },
        },
      },
    } as any;

    expect(selectCompromisoPorRepuesto(state)).toEqual({});
  });

  it('expone el faltante global cuando varias reparaciones comparten el stock', () => {
    const state = {
      reparacion: {
        asignacionesCompromiso: [
          { reparacionId: 'r-1', estadoReparacion: 'Aceptado', incluyeRepuestosTaller: true, repuestosSnapshot: [{ partId: 'parte-a', quantity: 1 }] },
          { reparacionId: 'r-2', estadoReparacion: 'Aceptado', incluyeRepuestosTaller: true, repuestosSnapshot: [{ partId: 'parte-a', quantity: 1 }] },
          { reparacionId: 'r-3', estadoReparacion: 'Aceptado', incluyeRepuestosTaller: true, repuestosSnapshot: [{ partId: 'parte-a', quantity: 1 }] },
        ],
        intervencionesDeReparacionActual: [{
          data: {
            incluyeRepuestosTaller: true,
            intervencionId: 'intervencion-a',
            repuestosSnapshot: [{ partId: 'parte-a', quantity: 1 }],
          },
        }],
      },
      intervencion: {
        coleccionIntervenciones: {
          'intervencion-a': { data: { NombreInt: 'Intervención A' } },
        },
      },
      repuesto: {
        coleccionRepuestos: {
          'parte-a': { id: 'parte-a', data: { NombreRepu: 'Parte A', StockRepu: 2 } },
        },
      },
      pedidoRepuesto: { coleccionPedidos: {} },
    } as any;

    expect(selectRepuestosDeReparacionActual(state)[0]).toEqual(expect.objectContaining({
      demandaReparacion: 1,
      demandaTotalRepuesto: 3,
      faltanteGlobal: 1,
      unidadesPedidas: 2,
      stockLibre: 0,
      estadoStock: 'Cobertura parcial',
    }));
  });
});

jest.mock('../../persistencia/persistencia', () => ({
  agregarIntervencionAReparacionPersistencia: jest.fn(),
  actualizarFechaAvisoAbandonoPersistencia: jest.fn().mockResolvedValue(undefined),
  actualizarEstadoReparacionPersistencia: jest.fn().mockResolvedValue(undefined),
  aplicarMovimientoStockPersistencia: jest.fn(),
  actualizarPreciosPiezasAsignacionPersistencia: jest.fn(),
  eliminarIntervencionDeReparacionPersistencia: jest.fn(),
  getIntervencionPersistencia: jest.fn(),
  getIntervencionesPorReparacionPersistencia: jest.fn(),
  getReparacionesPorIntervencionPersistencia: jest.fn(),
  guardarReparacionPersistencia: jest.fn(),
}));

jest.mock('../app/app.actions', () => {
  return {
    enviarReciboAsync: jest.fn(),
    enviarDroneReparadoAsync: jest.fn(),
    enviarDroneDiagnosticadoAsync: jest.fn(),
    enviarEmailAvisoAbandonoAsync: jest.fn(),
    enviarDroneEnviadoAsync: jest.fn(),
    enviarReparacionFinalizadaAsync: jest.fn(),
  };
});

const getReparacionesMock = getReparacionesPorIntervencionPersistencia as jest.Mock;
const getIntervencionesMock = getIntervencionesPorReparacionPersistencia as jest.Mock;
const getIntervencionMock = getIntervencionPersistencia as jest.Mock;
const agregarIntervencionMock = agregarIntervencionAReparacionPersistencia as jest.Mock;
const eliminarIntervencionMock = eliminarIntervencionDeReparacionPersistencia as jest.Mock;
const guardarReparacionMock = guardarReparacionPersistencia as jest.Mock;
const actualizarEstadoMock = actualizarEstadoReparacionPersistencia as jest.Mock;
const actualizarFechaAvisoMock = actualizarFechaAvisoAbandonoPersistencia as jest.Mock;
const aplicarMovimientoStockMock = aplicarMovimientoStockPersistencia as jest.Mock;
const actualizarPreciosPiezasMock = actualizarPreciosPiezasAsignacionPersistencia as jest.Mock;
const enviarDroneEnviadoMock = enviarDroneEnviadoAsync as unknown as jest.Mock;
const enviarDroneAbandonadoMock = enviarEmailAvisoAbandonoAsync as unknown as jest.Mock;
const enviarReparacionFinalizadaMock = enviarReparacionFinalizadaAsync as unknown as jest.Mock;

const crearResultadoEmail = () => () => {
  const resultado: any = Promise.resolve({});
  resultado.unwrap = () => Promise.resolve({});
  return resultado;
};

const crearStore = () => configureStore({
  reducer: {
    reparacion: reparacionReducer,
    repuesto: repuestoReducer,
  },
  middleware: getDefaultMiddleware => getDefaultMiddleware({
    serializableCheck: false,
  }),
});

const crearReparacion = (id: string): ReparacionType => ({
  id,
  data: {
    EstadoRep: 'Recibido',
    PrioridadRep: 1,
    FeConRep: null,
    ModeloDroneNameRep: 'Mavic Mini',
    DescripcionUsuRep: '',
    UsuarioRep: 'usuario-test',
  },
});

describe('Esperando adelanto en selectores', () => {
  const crearStoreEnEstado = (estado: string) => {
    const store = crearStore();
    const reparacion = crearReparacion('rep-adelanto');
    store.dispatch(setReparaciones([{
      ...reparacion,
      data: { ...reparacion.data, EstadoRep: estado, AdelantoRep: 5000, PresuFiRep: 20000 },
    }]));
    return store;
  };

  it('ofrece pausa solo desde Aceptado y permite retornar sin comparar etapas', () => {
    const aceptada = crearStoreEnEstado('Aceptado');
    const pausada = crearStoreEnEstado('Esperando adelanto');
    const presupuestada = crearStoreEnEstado('Presupuestado');
    const repuestos = crearStoreEnEstado('Repuestos');

    expect(selectPuedeAvanzarA('rep-adelanto', 'Esperando adelanto')(aceptada.getState() as any)).toBe(true);
    expect(selectPuedeAvanzarA('rep-adelanto', 'Aceptado')(pausada.getState() as any)).toBe(true);
    expect(selectPuedeAvanzarA('rep-adelanto', 'Esperando adelanto')(presupuestada.getState() as any)).toBe(false);
    expect(selectPuedeAvanzarA('rep-adelanto', 'Esperando adelanto')(repuestos.getState() as any)).toBe(false);
    expect(selectPuedeAvanzarA('rep-adelanto', 'Repuestos')(pausada.getState() as any)).toBe(false);
    expect(selectPuedeAvanzarA('rep-adelanto', 'Reparado')(pausada.getState() as any)).toBe(false);
    expect(selectPuedeAvanzarA('rep-adelanto', 'Cancelado')(pausada.getState() as any)).toBe(true);
    expect(selectPuedeAvanzarA('rep-adelanto', 'Abandonado')(pausada.getState() as any)).toBe(false);
  });

  it('mantiene presupuesto y tareas visibles y reconoce el progreso actual', () => {
    const state = crearStoreEnEstado('Esperando adelanto').getState() as any;
    expect(selectSeccionesVisibles('rep-adelanto', false)(state)).toEqual(expect.objectContaining({
      presupuesto: true,
      reparar: true,
    }));
    expect(selectResumenProgreso('rep-adelanto')(state)?.progreso).toContainEqual(expect.objectContaining({
      nombre: 'Esperando adelanto', esActual: true,
    }));
  });

  it('filtra y cuenta separadamente Aceptado, Esperando adelanto y Repuestos', () => {
    const store = crearStore();
    store.dispatch(setReparaciones(['Aceptado', 'Esperando adelanto', 'Repuestos'].map(estado => ({
      ...crearReparacion(estado), data: { ...crearReparacion(estado).data, EstadoRep: estado },
    }))));

    ['Aceptado', 'Esperando adelanto', 'Repuestos'].forEach(estado => {
      store.dispatch(setFilter({ search: '', estadosPrioritarios: true, estadosReparacion: [estado] }));
      expect(selectReparacionesFiltradas(store.getState() as any).map(reparacion => reparacion.id)).toEqual([estado]);
    });
    expect(selectContadorEstados(store.getState() as any)).toEqual({
      Aceptado: 1, 'Esperando adelanto': 1, Repuestos: 1,
    });
  });

  it('excluye demanda, compromiso y alerta de faltante durante la pausa', () => {
    const store = crearStoreEnEstado('Esperando adelanto');
    const asignacion = {
      id: 'asignacion-adelanto', reparacionId: 'rep-adelanto', estadoReparacion: 'Esperando adelanto',
      incluyeRepuestosTaller: true, repuestosSnapshot: [{ partId: 'parte-a', quantity: 2 }],
    };
    const state = {
      ...store.getState(),
      reparacion: { ...store.getState().reparacion, asignacionesCompromiso: [asignacion] },
      repuesto: { coleccionRepuestos: { 'parte-a': { data: { StockRepu: 1 } } } },
      pedidoRepuesto: { coleccionPedidos: {} },
    } as any;
    expect(selectDemandaPorRepuesto(state)).toEqual({});
    expect(selectCompromisoPorRepuesto(state)).toEqual({});
    expect(selectReparacionesConRepuestoFaltante(state).size).toBe(0);

    const reanudado = {
      ...state,
      reparacion: {
        ...state.reparacion,
        asignacionesCompromiso: [{ ...asignacion, estadoReparacion: 'Aceptado' }],
        coleccionReparaciones: { 'rep-adelanto': {
          ...state.reparacion.coleccionReparaciones['rep-adelanto'],
          data: { ...state.reparacion.coleccionReparaciones['rep-adelanto'].data, EstadoRep: 'Aceptado' },
        } },
      },
    };
    expect(selectDemandaPorRepuesto(reanudado)).toEqual({ 'parte-a': 2 });
    expect(selectCompromisoPorRepuesto(reanudado)).toEqual({ 'parte-a': 1 });
    expect(selectReparacionesConRepuestoFaltante(reanudado).has('rep-adelanto')).toBe(true);
  });
});

describe('Esperando adelanto en el cambio de estado real', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    actualizarEstadoMock.mockResolvedValue(undefined);
  });

  it('persiste pausa y retorno conservando datos, sin consumir stock ni enviar correos', async () => {
    const store = crearStore();
    const reparacion = crearReparacion('rep-adelanto');
    const data = {
      ...reparacion.data, EstadoRep: 'Aceptado', AdelantoRep: 5000, PresuFiRep: 20000,
      FeRecRep: 1000, IntervencionesIds: ['intervencion-1'],
    };
    store.dispatch(setReparaciones([{ ...reparacion, data }]));

    for (const nuevoEstado of ['Esperando adelanto', 'Aceptado']) {
      const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
        reparacionId: reparacion.id, nuevoEstado, enviarEmail: false,
      }) as any);

      expect(resultado.meta.requestStatus).toBe('fulfilled');
      expect(store.getState().reparacion.coleccionReparaciones[reparacion.id].data).toEqual({
        ...data, EstadoRep: nuevoEstado, PrioridadRep: nuevoEstado === 'Aceptado' ? 1 : 3,
      });
      expect(actualizarEstadoMock).toHaveBeenLastCalledWith(reparacion.id, {
        state: nuevoEstado, priority: nuevoEstado === 'Aceptado' ? 1 : 3, reception_date: 1000,
      });
    }

    expect(aplicarMovimientoStockMock).not.toHaveBeenCalled();
    [enviarReciboAsync, enviarDroneReparadoAsync, enviarDroneDiagnosticadoAsync,
      enviarDroneEnviadoAsync, enviarReparacionFinalizadaAsync, enviarEmailAvisoAbandonoAsync]
      .forEach(enviar => expect(enviar).not.toHaveBeenCalled());
  });

  it.each(['Presupuestado', 'Repuestos', 'Reparar'])('rechaza pausar desde %s sin persistir', async estado => {
    const store = crearStore();
    const reparacion = crearReparacion('rep-invalida');
    store.dispatch(setReparaciones([{ ...reparacion, data: { ...reparacion.data, EstadoRep: estado } }]));
    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: reparacion.id, nuevoEstado: 'Esperando adelanto', enviarEmail: false,
    }) as any);
    expect(resultado.meta.requestStatus).toBe('rejected');
    expect(actualizarEstadoMock).not.toHaveBeenCalled();
    expect(aplicarMovimientoStockMock).not.toHaveBeenCalled();
  });

  it.each(['Repuestos', 'Reparado'])('rechaza saltar de la espera a %s sin consumir stock', async nuevoEstado => {
    const store = crearStore();
    const reparacion = crearReparacion('rep-pausada');
    store.dispatch(setReparaciones([{ ...reparacion, data: { ...reparacion.data, EstadoRep: 'Esperando adelanto' } }]));
    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: reparacion.id, nuevoEstado, enviarEmail: false,
    }) as any);
    expect(resultado.meta.requestStatus).toBe('rejected');
    expect(actualizarEstadoMock).not.toHaveBeenCalled();
    expect(aplicarMovimientoStockMock).not.toHaveBeenCalled();
  });
});

describe('reparaciones por intervención', () => {
  beforeEach(() => {
    getReparacionesMock.mockReset();
  });

  it('carga y selecciona las reparaciones para el id solicitado', async () => {
    getReparacionesMock.mockResolvedValue([crearReparacion('rep-1')]);
    const store = crearStore();

    await store.dispatch(getReparacionesPorIntervencionAsync('int-1') as any);

    expect(selectReparacionesPorIntervencionId(store.getState() as any, 'int-1'))
      .toEqual([crearReparacion('rep-1')]);
    expect(selectEstadoReparacionesPorIntervencionId(store.getState() as any, 'int-1'))
      .toBe('succeeded');
  });

  it('ignora una respuesta anterior que llega después para el mismo id', async () => {
    let resolverPrimera: (reparaciones: ReparacionRelacionada[]) => void = () => undefined;
    let resolverSegunda: (reparaciones: ReparacionRelacionada[]) => void = () => undefined;
    getReparacionesMock
      .mockImplementationOnce(() => new Promise(resolve => { resolverPrimera = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolverSegunda = resolve; }));
    const store = crearStore();

    const primera = store.dispatch(getReparacionesPorIntervencionAsync('int-1') as any);
    const segunda = store.dispatch(getReparacionesPorIntervencionAsync('int-1') as any);

    resolverSegunda([crearReparacion('rep-nueva')]);
    await segunda;
    resolverPrimera([crearReparacion('rep-vieja')]);
    await primera;

    expect(selectReparacionesPorIntervencionId(store.getState() as any, 'int-1'))
      .toEqual([crearReparacion('rep-nueva')]);
  });

  it('vacía el resultado y expone el error cuando la consulta falla', async () => {
    getReparacionesMock.mockRejectedValue(new Error('falló la consulta'));
    const store = crearStore();

    await store.dispatch(getReparacionesPorIntervencionAsync('int-1') as any);

    expect(selectReparacionesPorIntervencionId(store.getState() as any, 'int-1')).toEqual([]);
    expect(selectEstadoReparacionesPorIntervencionId(store.getState() as any, 'int-1'))
      .toBe('failed');
  });
});

describe('seguimiento requerido para enviar', () => {
  beforeEach(() => {
    actualizarEstadoMock.mockClear();
    enviarDroneEnviadoMock.mockImplementation(crearResultadoEmail);
    enviarReparacionFinalizadaMock.mockImplementation(crearResultadoEmail);
  });

  const cargarReparacionCobrada = (seguimiento: string) => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-envio'),
      data: {
        ...crearReparacion('rep-envio').data,
        EstadoRep: 'Cobrado',
        SeguimientoEntregaRep: seguimiento,
      },
    }]));
    return store;
  };

  it('no permite avanzar a Enviado con seguimiento vacío', () => {
    const store = cargarReparacionCobrada('   ');

    expect(selectPuedeAvanzarA('rep-envio', 'Enviado')(store.getState() as any))
      .toBe(false);
  });

  it('permite avanzar a Enviado con seguimiento informado', () => {
    const store = cargarReparacionCobrada('360003067941120');

    expect(selectPuedeAvanzarA('rep-envio', 'Enviado')(store.getState() as any))
      .toBe(true);
  });

  it('rechaza desde el thunk un intento de envío sin seguimiento', async () => {
    const store = cargarReparacionCobrada('');

    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: 'rep-envio',
      nuevoEstado: 'Enviado',
    }) as any);

    expect(resultado.meta.requestStatus).toBe('rejected');
    expect((resultado.payload as Error).message)
      .toBe('El número de seguimiento es obligatorio para marcar la reparación como Enviado');
  });

  it('envía solamente el email de drone enviado al pasar a Enviado', async () => {
    const store = cargarReparacionCobrada('360003067941120');

    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: 'rep-envio',
      nuevoEstado: 'Enviado',
      enviarEmail: true,
    }) as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(enviarDroneEnviadoMock).toHaveBeenCalledTimes(1);
    expect(enviarReparacionFinalizadaMock).not.toHaveBeenCalled();
  });

  it('informa el fallo del email después de persistir el estado Enviado', async () => {
    enviarDroneEnviadoMock.mockImplementationOnce(() => () => {
      const resultado: any = Promise.resolve({});
      resultado.unwrap = () => Promise.reject(new Error('falló el email'));
      return resultado;
    });
    const store = cargarReparacionCobrada('360003067941120');

    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: 'rep-envio',
      nuevoEstado: 'Enviado',
      enviarEmail: true,
    }) as any);

    expect(actualizarEstadoMock).toHaveBeenCalledTimes(1);
    expect(resultado.meta.requestStatus).toBe('rejected');
    expect(resultado.payload).toEqual({ emailFailed: true });
  });

  it('envía solamente el email de cierre al pasar de Enviado a Finalizado', async () => {
    const store = cargarReparacionCobrada('360003067941120');
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-envio'),
      data: {
        ...crearReparacion('rep-envio').data,
        EstadoRep: 'Enviado',
        SeguimientoEntregaRep: '360003067941120',
        FeEntRep: Date.now(),
      },
    }]));

    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: 'rep-envio',
      nuevoEstado: 'Finalizado',
      enviarEmail: true,
    }) as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(enviarReparacionFinalizadaMock).toHaveBeenCalledTimes(1);
    expect(enviarDroneEnviadoMock).not.toHaveBeenCalled();
  });
});

describe('abandono de reparación', () => {
  beforeEach(() => {
    actualizarEstadoMock.mockClear();
    actualizarFechaAvisoMock.mockClear();
    actualizarFechaAvisoMock.mockResolvedValue(undefined);
    enviarDroneAbandonadoMock.mockReset();
    enviarDroneAbandonadoMock.mockImplementation(crearResultadoEmail);
  });

  const puedeAbandonarDesde = (estado: string) => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-abandono'),
      data: {
        ...crearReparacion('rep-abandono').data,
        EstadoRep: estado,
        FechaAvisoAbandono: Date.now() - 8 * 24 * 60 * 60 * 1000,
      },
    }]));

    return selectPuedeAvanzarA('rep-abandono', 'Abandonado')(store.getState() as any);
  };

  it.each(['Respondido', 'Transito', 'Presupuestado', 'Repuestos', 'Reparado', 'Diagnosticado', 'Cobrado'])(
    'permite abandonar desde el estado de espera %s',
    (estado) => {
      expect(puedeAbandonarDesde(estado)).toBe(true);
    }
  );

  it.each(['Consulta', 'Recibido', 'Revisado', 'Aceptado', 'Rechazado', 'Enviado', 'Finalizado', 'Cancelado', 'Abandonado', 'Entregado'])(
    'no permite abandonar desde el estado excluido %s',
    (estado) => {
      expect(puedeAbandonarDesde(estado)).toBe(false);
    }
  );

  it('rechaza desde el thunk abandonar un estado operativo sin persistir cambios', async () => {
    actualizarEstadoMock.mockClear();
    const store = crearStore();
    store.dispatch(setReparaciones([crearReparacion('rep-abandono')]));

    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: 'rep-abandono',
      nuevoEstado: 'Abandonado',
      enviarEmail: true,
    }) as any);

    expect(resultado.meta.requestStatus).toBe('rejected');
    expect((resultado.payload as Error).message)
      .toBe('Transición no permitida: Recibido → Abandonado');
    expect(actualizarEstadoMock).not.toHaveBeenCalled();
    expect(enviarDroneAbandonadoMock).not.toHaveBeenCalled();
  });

  it('envía el aviso, registra su fecha y conserva el estado', async () => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-abandono'),
      data: {
        ...crearReparacion('rep-abandono').data,
        EstadoRep: 'Presupuestado',
        FeRecRep: new Date(2020, 0, 1).getTime(),
      },
    }]));

    const resultado = await store.dispatch(enviarAvisoAbandonoAsync('rep-abandono') as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(enviarDroneAbandonadoMock).toHaveBeenCalledTimes(1);
    expect(actualizarFechaAvisoMock).toHaveBeenCalledWith('rep-abandono', expect.any(Number));
    expect(store.getState().reparacion.coleccionReparaciones['rep-abandono'].data.EstadoRep)
      .toBe('Presupuestado');
    expect(store.getState().reparacion.coleccionReparaciones['rep-abandono'].data.FechaAvisoAbandono)
      .toEqual(expect.any(Number));
  });

  it('no registra fecha ni cambia estado si falla el email', async () => {
    enviarDroneAbandonadoMock.mockImplementationOnce(() => () => {
      const resultado: any = Promise.resolve({});
      resultado.unwrap = () => Promise.reject(new Error('falló el email'));
      return resultado;
    });
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-abandono'),
      data: {
        ...crearReparacion('rep-abandono').data,
        EstadoRep: 'Presupuestado',
        FeRecRep: new Date(2020, 0, 1).getTime(),
      },
    }]));

    const resultado = await store.dispatch(enviarAvisoAbandonoAsync('rep-abandono') as any);

    expect(actualizarFechaAvisoMock).not.toHaveBeenCalled();
    expect(store.getState().reparacion.coleccionReparaciones['rep-abandono'].data.EstadoRep)
      .toBe('Presupuestado');
    expect(store.getState().reparacion.coleccionReparaciones['rep-abandono'].data.FechaAvisoAbandono)
      .toBeUndefined();
    expect(resultado.meta.requestStatus).toBe('rejected');
  });

  it('cancela el aviso sin cambiar el estado', async () => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-abandono'),
      data: {
        ...crearReparacion('rep-abandono').data,
        EstadoRep: 'Presupuestado',
        FechaAvisoAbandono: Date.now() - 1000,
      },
    }]));

    const resultado = await store.dispatch(cancelarAvisoAbandonoAsync('rep-abandono') as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(actualizarFechaAvisoMock).toHaveBeenCalledWith('rep-abandono', null);
    expect(store.getState().reparacion.coleccionReparaciones['rep-abandono'].data.EstadoRep)
      .toBe('Presupuestado');
    expect(store.getState().reparacion.coleccionReparaciones['rep-abandono'].data.FechaAvisoAbandono)
      .toBeNull();
  });

  it('rechaza el abandono antes de que se cumplan siete días', async () => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-abandono'),
      data: {
        ...crearReparacion('rep-abandono').data,
        EstadoRep: 'Presupuestado',
        FechaAvisoAbandono: Date.now() - 6 * 24 * 60 * 60 * 1000,
      },
    }]));

    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: 'rep-abandono',
      nuevoEstado: 'Abandonado',
      enviarEmail: false,
    }) as any);

    expect(resultado.meta.requestStatus).toBe('rejected');
    expect(actualizarEstadoMock).not.toHaveBeenCalled();
  });

  it('marca definitivamente como abandonado después de siete días sin enviar otro email', async () => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-abandono'),
      data: {
        ...crearReparacion('rep-abandono').data,
        EstadoRep: 'Presupuestado',
        FechaAvisoAbandono: Date.now() - 8 * 24 * 60 * 60 * 1000,
      },
    }]));

    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: 'rep-abandono',
      nuevoEstado: 'Abandonado',
      enviarEmail: false,
    }) as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(actualizarEstadoMock).toHaveBeenCalledTimes(1);
    expect(enviarDroneAbandonadoMock).not.toHaveBeenCalled();
    expect(store.getState().reparacion.coleccionReparaciones['rep-abandono'].data.EstadoRep)
      .toBe('Abandonado');
  });
});

describe('reparaciones listas para aviso de abandono', () => {
  const ahora = new Date(2026, 8, 20, 12, 0).getTime();
  const haceCuatroMeses = new Date(2026, 4, 20, 12, 0).getTime();
  const haceDosMeses = new Date(2026, 6, 20, 12, 0).getTime();

  it('filtra por antigüedad, estado elegible y ausencia de aviso', () => {
    const store = crearStore();
    store.dispatch(setReparaciones([
      {
        ...crearReparacion('lista-1'),
        data: {
          ...crearReparacion('lista-1').data,
          EstadoRep: 'Presupuestado',
          FeRecRep: haceCuatroMeses,
        },
      },
      {
        ...crearReparacion('lista-2'),
        data: {
          ...crearReparacion('lista-2').data,
          EstadoRep: 'Cobrado',
          FeRecRep: haceCuatroMeses - 1,
        },
      },
      {
        ...crearReparacion('reciente'),
        data: {
          ...crearReparacion('reciente').data,
          EstadoRep: 'Presupuestado',
          FeRecRep: haceDosMeses,
        },
      },
      {
        ...crearReparacion('avisada'),
        data: {
          ...crearReparacion('avisada').data,
          EstadoRep: 'Presupuestado',
          FeRecRep: haceCuatroMeses,
          FechaAvisoAbandono: ahora - 1000,
        },
      },
      {
        ...crearReparacion('estado-excluido'),
        data: {
          ...crearReparacion('estado-excluido').data,
          EstadoRep: 'Recibido',
          FeRecRep: haceCuatroMeses,
        },
      },
    ]));

    const resultado = selectReparacionesListasParaAvisoAbandono(
      store.getState() as any,
      ahora
    );

    expect(resultado.map(reparacion => reparacion.id)).toEqual(['lista-2', 'lista-1']);
  });

  it('mantiene la referencia para los mismos argumentos', () => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('lista-1'),
      data: {
        ...crearReparacion('lista-1').data,
        EstadoRep: 'Presupuestado',
        FeRecRep: haceCuatroMeses,
      },
    }]));

    const primero = selectReparacionesListasParaAvisoAbandono(store.getState() as any, ahora);
    const segundo = selectReparacionesListasParaAvisoAbandono(store.getState() as any, ahora);

    expect(segundo).toBe(primero);
  });
});

describe('consumo de repuestos al reparar', () => {
  beforeEach(() => {
    actualizarEstadoMock.mockClear();
    getIntervencionesMock.mockReset();
    getIntervencionMock.mockReset();
    aplicarMovimientoStockMock.mockReset();
    aplicarMovimientoStockMock.mockImplementation(({ partId, onHandDelta, committedDelta }) =>
      Promise.resolve({
        id: partId,
        data: {
          NombreRepu: partId,
          DescripcionRepu: '',
          ModelosDroneIds: [],
          ProveedorRepu: '',
          PrecioRepu: 0,
          StockRepu: 10 + onHandDelta,
          UnidadesComprometidas: Math.max(0, 10 + committedDelta),
        },
      })
    );
  });

  it('consume solo el stock físico de asignaciones completadas e incluidas', async () => {
    getIntervencionesMock.mockResolvedValue([
      {
        id: 'asignacion-completada',
        data: {
          reparacionId: 'rep-stock',
          intervencionId: 'intervencion-completada',
          estado: EstadoAsignacion.COMPLETADA,
          origen: OrigenAsignacion.PRESUPUESTADA,
          repuestosSnapshot: [
            { partId: 'parte-completada', quantity: 2 },
            { partId: 'parte-compartida', quantity: 1 },
          ],
        },
      },
      {
        id: 'asignacion-pendiente',
        data: {
          reparacionId: 'rep-stock',
          intervencionId: 'intervencion-pendiente',
          estado: EstadoAsignacion.PENDIENTE,
          origen: OrigenAsignacion.PRESUPUESTADA,
          repuestosSnapshot: [
            { partId: 'parte-pendiente', quantity: 3 },
            { partId: 'parte-compartida', quantity: 4 },
          ],
        },
      },
      {
        id: 'asignacion-excluida',
        data: {
          reparacionId: 'rep-stock',
          intervencionId: 'intervencion-excluida',
          estado: EstadoAsignacion.COMPLETADA,
          origen: OrigenAsignacion.PRESUPUESTADA,
          incluyeRepuestosTaller: false,
          repuestosSnapshot: [{ partId: 'parte-excluida', quantity: 5 }],
        },
      },
    ]);

    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-stock'),
      data: {
        ...crearReparacion('rep-stock').data,
        EstadoRep: 'Aceptado',
      },
    }]));
    store.dispatch(setRepuestos(['parte-completada', 'parte-pendiente', 'parte-compartida', 'parte-excluida'].map(id => ({
      id,
      data: {
        NombreRepu: id,
        DescripcionRepu: '',
        ModelosDroneIds: [],
        ProveedorRepu: '',
        PrecioRepu: 0,
        StockRepu: 10,
        UnidadesComprometidas: 10,
      },
    }))));

    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: 'rep-stock',
      nuevoEstado: 'Reparado',
    }) as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(aplicarMovimientoStockMock).toHaveBeenCalledWith(expect.objectContaining({
      partId: 'parte-completada',
      onHandDelta: -2,
      committedDelta: 0,
      kind: 'consumption',
    }));
    expect(aplicarMovimientoStockMock).toHaveBeenCalledWith(expect.objectContaining({
      partId: 'parte-compartida',
      onHandDelta: -1,
      committedDelta: 0,
      kind: 'consumption',
    }));
    expect(aplicarMovimientoStockMock).toHaveBeenCalledTimes(2);
    expect(aplicarMovimientoStockMock).not.toHaveBeenCalledWith(expect.objectContaining({
      partId: 'parte-excluida',
    }));
    expect(getIntervencionMock).not.toHaveBeenCalled();
  });

  it('aceptar una reparación no crea movimientos de compromiso', async () => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-aceptada'),
      data: {
        ...crearReparacion('rep-aceptada').data,
        EstadoRep: 'Presupuestado',
      },
    }]));

    const resultado = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: 'rep-aceptada',
      nuevoEstado: 'Aceptado',
    }) as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(aplicarMovimientoStockMock).not.toHaveBeenCalled();
  });

  it('cancelaciones concurrentes no crean liberaciones ni acumulan efectos', async () => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-cancelada'),
      data: {
        ...crearReparacion('rep-cancelada').data,
        EstadoRep: 'Aceptado',
      },
    }]));

    await Promise.all([
      store.dispatch(cambiarEstadoReparacionAsync({
        reparacionId: 'rep-cancelada',
        nuevoEstado: 'Cancelado',
      }) as any),
      store.dispatch(cambiarEstadoReparacionAsync({
        reparacionId: 'rep-cancelada',
        nuevoEstado: 'Cancelado',
      }) as any),
    ]);

    expect(aplicarMovimientoStockMock).not.toHaveBeenCalled();
  });
});

describe('intervenciones adicionales', () => {
  beforeEach(() => {
    agregarIntervencionMock.mockReset();
    eliminarIntervencionMock.mockReset();
    getIntervencionesMock.mockReset();
    getIntervencionMock.mockReset();
    guardarReparacionMock.mockReset();
    aplicarMovimientoStockMock.mockReset();
    actualizarPreciosPiezasMock.mockReset();
    guardarReparacionMock.mockImplementation((reparacion: ReparacionType) => Promise.resolve(reparacion));
    actualizarPreciosPiezasMock.mockResolvedValue({ success: true, data: {} });
    aplicarMovimientoStockMock.mockImplementation(({ partId, onHandDelta, committedDelta }) =>
      Promise.resolve({
        id: partId,
        data: {
          NombreRepu: partId,
          DescripcionRepu: '',
          ModelosDroneIds: [],
          ProveedorRepu: '',
          PrecioRepu: 0,
          StockRepu: 10 + onHandDelta,
          UnidadesComprometidas: Math.max(0, committedDelta),
        },
      })
    );
  });

  it('persiste origen, inclusión y snapshot sin crear una reserva', async () => {
    getIntervencionMock.mockResolvedValue({
      id: 'intervencion-extra',
      data: {
        PrecioManoObra: 100,
        _partsRelations: [
          { part_id: 'parte-a', quantity: 2, part: { price: 50 } },
          { part_id: 'parte-b', quantity: 1, part: { price: 25 } },
        ],
      },
    });
    agregarIntervencionMock.mockResolvedValue({ success: true, data: { id: 'asignacion-extra' } });
    getIntervencionesMock.mockResolvedValue([{
      id: 'asignacion-extra',
      data: {
        reparacionId: 'rep-adicional',
        intervencionId: 'intervencion-extra',
        estado: EstadoAsignacion.PENDIENTE,
        origen: OrigenAsignacion.ADICIONAL,
        repuestosSnapshot: [
          { partId: 'parte-a', quantity: 2 },
          { partId: 'parte-b', quantity: 1 },
        ],
        PrecioManoObra: 100,
        PrecioPiezas: 125,
        PrecioTotal: 225,
      },
    }]);

    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-adicional'),
      data: { ...crearReparacion('rep-adicional').data, EstadoRep: 'Aceptado' },
    }]));
    store.dispatch(setRepuestos(['parte-a', 'parte-b'].map(id => ({
      id,
      data: {
        NombreRepu: id,
        DescripcionRepu: '',
        ModelosDroneIds: [],
        ProveedorRepu: '',
        PrecioRepu: 0,
        StockRepu: 10,
        UnidadesComprometidas: 0,
      },
    }))));

    const resultado = await store.dispatch(agregarIntervencionAReparacionAsync({
      reparacionId: 'rep-adicional',
      intervencionId: 'intervencion-extra',
      origen: OrigenAsignacion.ADICIONAL,
    }) as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(agregarIntervencionMock).toHaveBeenCalledWith(
      'rep-adicional',
      'intervencion-extra',
      expect.objectContaining({
        origen: OrigenAsignacion.ADICIONAL,
        incluyeRepuestosTaller: true,
        repuestosSnapshot: [
          { partId: 'parte-a', quantity: 2 },
          { partId: 'parte-b', quantity: 1 },
        ],
      }),
    );
    expect(aplicarMovimientoStockMock).not.toHaveBeenCalled();
    expect(guardarReparacionMock).not.toHaveBeenCalled();
  });

  it('elimina una intervención adicional pendiente sin crear una liberación', async () => {
    eliminarIntervencionMock.mockResolvedValue({ success: true });
    getIntervencionesMock.mockResolvedValue([]);

    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-adicional'),
      data: { ...crearReparacion('rep-adicional').data, EstadoRep: 'Aceptado' },
    }]));
    store.dispatch(setIntervencionesDeReparacionActual([{
      id: 'asignacion-extra',
      data: {
        reparacionId: 'rep-adicional',
        intervencionId: 'intervencion-extra',
        estado: EstadoAsignacion.PENDIENTE,
        origen: OrigenAsignacion.ADICIONAL,
        repuestosSnapshot: [{ partId: 'parte-a', quantity: 2 }],
        PrecioManoObra: 100,
        PrecioPiezas: 100,
        PrecioTotal: 200,
      },
    }]));
    store.dispatch(setRepuestos([{
      id: 'parte-a',
      data: {
        NombreRepu: 'parte-a',
        DescripcionRepu: '',
        ModelosDroneIds: [],
        ProveedorRepu: '',
        PrecioRepu: 0,
        StockRepu: 10,
        UnidadesComprometidas: 2,
      },
    }]));

    const resultado = await store.dispatch(eliminarIntervencionDeReparacionAsync({
      reparacionId: 'rep-adicional',
      intervencionId: 'asignacion-extra',
    }) as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(aplicarMovimientoStockMock).not.toHaveBeenCalled();
    expect(eliminarIntervencionMock).toHaveBeenCalledWith('rep-adicional', 'asignacion-extra');
    expect(guardarReparacionMock).not.toHaveBeenCalled();
  });

  it('excluye las adicionales de la lista y del total del presupuesto', () => {
    const store = crearStore();
    store.dispatch(setIntervencionesDeReparacionActual([
      {
        id: 'asignacion-presupuestada',
        data: {
          reparacionId: 'rep-adicional',
          intervencionId: 'intervencion-original',
          estado: EstadoAsignacion.PENDIENTE,
          origen: OrigenAsignacion.PRESUPUESTADA,
          PrecioManoObra: 100,
          PrecioPiezas: 50,
          PrecioTotal: 150,
        },
      },
      {
        id: 'asignacion-extra',
        data: {
          reparacionId: 'rep-adicional',
          intervencionId: 'intervencion-extra',
          estado: EstadoAsignacion.PENDIENTE,
          origen: OrigenAsignacion.ADICIONAL,
          PrecioManoObra: 200,
          PrecioPiezas: 75,
          PrecioTotal: 275,
        },
      },
    ]));

    const state = store.getState() as unknown as RootState;
    expect(selectIntervencionesPresupuestadas(state)).toHaveLength(1);
    expect(selectIntervencionesPresupuestadas(state)[0].id).toBe('asignacion-presupuestada');
    expect(selectTotalIntervenciones(state)).toBe(150);
  });

  it('actualiza el costo propio de una adicional sin modificar el presupuesto final', async () => {
    const store = crearStore();
    const asignacionAdicional = {
      id: 'asignacion-extra',
      data: {
        reparacionId: 'rep-adicional',
        intervencionId: 'intervencion-extra',
        estado: EstadoAsignacion.PENDIENTE,
        origen: OrigenAsignacion.ADICIONAL,
        PrecioManoObra: 100,
        PrecioPiezas: 50,
        PrecioTotal: 150,
      },
    };
    store.dispatch(setIntervencionesDeReparacionActual([asignacionAdicional]));
    getIntervencionesMock.mockResolvedValue([asignacionAdicional]);

    const resultado = await store.dispatch(actualizarIncluirRepuestoAsignacionAsync({
      asignacionId: 'asignacion-extra',
      intervencionId: 'intervencion-extra',
      incluirRepuesto: false,
    }) as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(actualizarPreciosPiezasMock).toHaveBeenCalledWith(
      'asignacion-extra',
      'rep-adicional',
      0,
      100,
      null,
      false,
    );
  });

  it('permite agregar una intervención adicional sin repuesto del taller conservando snapshot y sin consumir stock', async () => {
    getIntervencionMock.mockResolvedValue({
      id: 'intervencion-extra',
      data: {
        PrecioManoObra: 100,
        _partsRelations: [
          { part_id: 'parte-a', quantity: 2, part: { price: 50 } },
        ],
      },
    });
    agregarIntervencionMock.mockResolvedValue({ success: true, data: { id: 'asignacion-sin-repuesto' } });
    getIntervencionesMock.mockResolvedValue([{
      id: 'asignacion-sin-repuesto',
      data: {
        reparacionId: 'rep-adicional',
        intervencionId: 'intervencion-extra',
        estado: EstadoAsignacion.COMPLETADA,
        origen: OrigenAsignacion.ADICIONAL,
        incluyeRepuestosTaller: false,
        repuestosSnapshot: [{ partId: 'parte-a', quantity: 2 }],
        PrecioManoObra: 100,
        PrecioPiezas: 0,
        PrecioTotal: 100,
      },
    }]);

    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-adicional'),
      data: { ...crearReparacion('rep-adicional').data, EstadoRep: 'Aceptado' },
    }]));
    store.dispatch(setRepuestos([{
      id: 'parte-a',
      data: {
        NombreRepu: 'parte-a',
        DescripcionRepu: '',
        ModelosDroneIds: [],
        ProveedorRepu: '',
        PrecioRepu: 50,
        StockRepu: 10,
        UnidadesComprometidas: 0,
      },
    }]));

    const alta = await store.dispatch(agregarIntervencionAReparacionAsync({
      reparacionId: 'rep-adicional',
      intervencionId: 'intervencion-extra',
      origen: OrigenAsignacion.ADICIONAL,
      incluirRepuesto: false,
    }) as any);

    expect(alta.meta.requestStatus).toBe('fulfilled');
    expect(agregarIntervencionMock).toHaveBeenCalledWith(
      'rep-adicional',
      'intervencion-extra',
      expect.objectContaining({
        laborCost: 100,
        partsCost: 0,
        totalCost: 100,
        origen: OrigenAsignacion.ADICIONAL,
        incluyeRepuestosTaller: false,
        repuestosSnapshot: [{ partId: 'parte-a', quantity: 2 }],
      }),
    );
    expect(guardarReparacionMock).not.toHaveBeenCalled();

    actualizarEstadoMock.mockResolvedValue({
      ...crearReparacion('rep-adicional'),
      data: { ...crearReparacion('rep-adicional').data, EstadoRep: 'Reparado' },
    });

    const cierre = await store.dispatch(cambiarEstadoReparacionAsync({
      reparacionId: 'rep-adicional',
      nuevoEstado: 'Reparado',
      enviarEmail: false,
    }) as any);

    expect(cierre.meta.requestStatus).toBe('fulfilled');
    expect(aplicarMovimientoStockMock).not.toHaveBeenCalled();
  });

  it('recalcula parts_cost con cantidades del snapshot al reactivar repuesto en adicional pendiente', async () => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-adicional'),
      data: { ...crearReparacion('rep-adicional').data, EstadoRep: 'Aceptado' },
    }]));
    store.dispatch(setRepuestos([
      {
        id: 'parte-a',
        data: {
          NombreRepu: 'parte-a',
          DescripcionRepu: '',
          ModelosDroneIds: [],
          ProveedorRepu: '',
          PrecioRepu: 50,
          StockRepu: 10,
          UnidadesComprometidas: 0,
        },
      },
      {
        id: 'parte-b',
        data: {
          NombreRepu: 'parte-b',
          DescripcionRepu: '',
          ModelosDroneIds: [],
          ProveedorRepu: '',
          PrecioRepu: 25,
          StockRepu: 10,
          UnidadesComprometidas: 0,
        },
      },
    ]));
    const asignacionAdicional = {
      id: 'asignacion-extra',
      data: {
        reparacionId: 'rep-adicional',
        intervencionId: 'intervencion-extra',
        estado: EstadoAsignacion.PENDIENTE,
        origen: OrigenAsignacion.ADICIONAL,
        incluyeRepuestosTaller: false,
        repuestosSnapshot: [
          { partId: 'parte-a', quantity: 2 },
          { partId: 'parte-b', quantity: 1 },
        ],
        PrecioManoObra: 100,
        PrecioPiezas: 0,
        PrecioTotal: 100,
      },
    };
    store.dispatch(setIntervencionesDeReparacionActual([asignacionAdicional]));
    getIntervencionesMock.mockResolvedValue([asignacionAdicional]);

    const resultado = await store.dispatch(actualizarIncluirRepuestoAsignacionAsync({
      asignacionId: 'asignacion-extra',
      intervencionId: 'intervencion-extra',
      incluirRepuesto: true,
    }) as any);

    expect(resultado.meta.requestStatus).toBe('fulfilled');
    expect(actualizarPreciosPiezasMock).toHaveBeenCalledWith(
      'asignacion-extra',
      'rep-adicional',
      125,
      225,
      null,
      true,
    );
  });

  it('rechaza cambiar inclusión de repuestos en una adicional completada', async () => {
    const store = crearStore();
    store.dispatch(setReparaciones([{
      ...crearReparacion('rep-adicional'),
      data: { ...crearReparacion('rep-adicional').data, EstadoRep: 'Aceptado' },
    }]));
    store.dispatch(setIntervencionesDeReparacionActual([{
      id: 'asignacion-extra',
      data: {
        reparacionId: 'rep-adicional',
        intervencionId: 'intervencion-extra',
        estado: EstadoAsignacion.COMPLETADA,
        origen: OrigenAsignacion.ADICIONAL,
        incluyeRepuestosTaller: true,
        repuestosSnapshot: [{ partId: 'parte-a', quantity: 1 }],
        PrecioManoObra: 100,
        PrecioPiezas: 50,
        PrecioTotal: 150,
      },
    }]));

    const resultado = await store.dispatch(actualizarIncluirRepuestoAsignacionAsync({
      asignacionId: 'asignacion-extra',
      intervencionId: 'intervencion-extra',
      incluirRepuesto: false,
    }) as any);

    expect(resultado.meta.requestStatus).toBe('rejected');
    expect(actualizarPreciosPiezasMock).not.toHaveBeenCalled();
  });
});

describe('selectRelacionPresupuestoModelo', () => {
  const modelos = {
    'mod-1': {
      id: 'mod-1',
      data: {
        NombreModelo: 'Mavic 3',
        Fabricante: 'DJI',
        DescripcionModelo: '',
        PrecioReferencia: 2000000,
        code: 'MAV3',
      },
    },
    'mod-sin-precio': {
      id: 'mod-sin-precio',
      data: {
        NombreModelo: 'Mini 4 Pro',
        Fabricante: 'DJI',
        DescripcionModelo: '',
        PrecioReferencia: 0,
        code: 'M4P',
      },
    },
  };

  it('calcula el porcentaje usando el modelo vinculado por DroneId', () => {
    const state = {
      reparacion: {
        coleccionReparaciones: {
          'rep-1': {
            ...crearReparacion('rep-1'),
            data: {
              ...crearReparacion('rep-1').data,
              DroneId: 'drone-1',
              PresuFiRep: 300000,
            },
          },
        },
      },
      drone: {
        coleccionDrones: {
          'drone-1': {
            id: 'drone-1',
            data: {
              ModeloDroneId: 'mod-1',
              Propietario: 'usuario-test',
              NumeroSerie: 'SN1',
              Nombre: 'Drone 1',
            },
          },
        },
      },
      modeloDrone: { coleccionModelosDrone: modelos },
    } as unknown as RootState;

    expect(selectRelacionPresupuestoModelo('rep-1')(state)).toEqual({
      estado: 'disponible',
      modeloId: 'mod-1',
      nombreModelo: 'Mavic 3',
      precioReferencia: 2000000,
      montoPresupuesto: 300000,
      porcentaje: 15,
    });
  });

  it('permite evaluar un monto editado en vivo y resuelve fallback por ModeloDroneNameRep', () => {
    const reparacion = {
      ...crearReparacion('rep-fallback'),
      data: {
        ...crearReparacion('rep-fallback').data,
        DroneId: '',
        ModeloDroneNameRep: '  mavic   3 ',
        PresuFiRep: 100000,
      },
    };
    const state = {
      reparacion: { coleccionReparaciones: { 'rep-fallback': reparacion } },
      drone: { coleccionDrones: {} },
      modeloDrone: { coleccionModelosDrone: modelos },
    } as unknown as RootState;

    expect(selectRelacionPresupuestoModelo('rep-fallback', '500000')(state)).toEqual({
      estado: 'disponible',
      modeloId: 'mod-1',
      nombreModelo: 'Mavic 3',
      precioReferencia: 2000000,
      montoPresupuesto: 500000,
      porcentaje: 25,
    });
  });

  it('indica sin_precio_modelo cuando PrecioReferencia es 0 o menor', () => {
    const state = {
      reparacion: {
        coleccionReparaciones: {
          'rep-sin-precio': {
            ...crearReparacion('rep-sin-precio'),
            data: {
              ...crearReparacion('rep-sin-precio').data,
              ModeloDroneNameRep: 'Mini 4 Pro - DJI',
              PresuFiRep: 80000,
            },
          },
        },
      },
      drone: { coleccionDrones: {} },
      modeloDrone: { coleccionModelosDrone: modelos },
    } as unknown as RootState;

    expect(selectRelacionPresupuestoModelo('rep-sin-precio')(state)).toEqual({
      estado: 'sin_precio_modelo',
      modeloId: 'mod-sin-precio',
      nombreModelo: 'Mini 4 Pro',
      precioReferencia: null,
      montoPresupuesto: 80000,
      porcentaje: null,
    });
  });

  it('indica sin_modelo cuando no hay coincidencia única en el catálogo', () => {
    const reparacion = {
      ...crearReparacion('rep-desconocido'),
      data: {
        ...crearReparacion('rep-desconocido').data,
        ModeloDroneNameRep: 'Autel Evo Lite',
        PresuFiRep: 50000,
      },
    };
    expect(resolverModeloDroneDeReparacion(reparacion, {}, modelos)).toBeNull();
    expect(calcularRelacionPresupuestoModelo(null, 50000, 'Autel Evo Lite')).toEqual({
      estado: 'sin_modelo',
      modeloId: null,
      nombreModelo: 'Autel Evo Lite',
      precioReferencia: null,
      montoPresupuesto: 50000,
      porcentaje: null,
    });
  });

  it('resuelve el ID del modelo por DroneId o por nombre (incluyendo override en vivo)', () => {
    const state = {
      reparacion: {
        coleccionReparaciones: {
          'rep-con-drone': {
            ...crearReparacion('rep-con-drone'),
            data: { ...crearReparacion('rep-con-drone').data, DroneId: 'drone-1' },
          },
          'rep-por-nombre': {
            ...crearReparacion('rep-por-nombre'),
            data: { ...crearReparacion('rep-por-nombre').data, ModeloDroneNameRep: 'Autel Evo' },
          },
        },
      },
      drone: {
        coleccionDrones: {
          'drone-1': {
            id: 'drone-1',
            data: {
              Nombre: 'Mavic 3',
              ModeloDroneId: 'mod-1',
              Propietario: 'usu-1',
              NumeroSerie: '',
              Observaciones: '',
            },
          },
        },
      },
      modeloDrone: { coleccionModelosDrone: modelos },
    } as unknown as RootState;

    expect(selectModeloDroneResueltoIdByReparacionId('rep-con-drone')(state)).toBe('mod-1');
    expect(selectModeloDroneResueltoIdByReparacionId('rep-por-nombre')(state)).toBeNull();
    expect(selectModeloDroneResueltoIdByReparacionId('rep-por-nombre', 'Mavic 3')(state)).toBe('mod-1');
  });
});

describe('selectReparacionesConRepuestosDisponibles', () => {
  const crearEstadoRepuestos = ({
    reparaciones,
    asignacionesCompromiso,
    repuestos,
    pedidos = {},
  }: {
    reparaciones: Record<string, any>;
    asignacionesCompromiso: any[];
    repuestos: Record<string, { StockRepu: number; NombreRepu?: string }>;
    pedidos?: Record<string, any>;
  }) => ({
    reparacion: {
      coleccionReparaciones: reparaciones,
      asignacionesCompromiso,
    },
    repuesto: {
      coleccionRepuestos: Object.fromEntries(
        Object.entries(repuestos).map(([id, data]) => [
          id,
          { id, data: { NombreRepu: data.NombreRepu || id, StockRepu: data.StockRepu } },
        ]),
      ),
    },
    pedidoRepuesto: {
      coleccionPedidos: pedidos,
    },
  } as unknown as RootState);

  it('marca la reparación en Repuestos cuando tiene stock físico para todos sus repuestos', () => {
    const state = crearEstadoRepuestos({
      reparaciones: {
        'rep-lista': { id: 'rep-lista', data: { EstadoRep: 'Repuestos' } },
      },
      asignacionesCompromiso: [
        {
          id: 'a-1',
          reparacionId: 'rep-lista',
          estadoReparacion: 'Repuestos',
          incluyeRepuestosTaller: true,
          repuestosSnapshot: [
            { partId: 'motor', quantity: 2 },
            { partId: 'brazo', quantity: 1 },
          ],
        },
      ],
      repuestos: {
        motor: { StockRepu: 2 },
        brazo: { StockRepu: 3 },
      },
    });

    expect(Array.from(selectReparacionesConRepuestosDisponibles(state))).toEqual(['rep-lista']);
  });

  it('no marca la reparación si el stock físico no alcanza aunque haya pedido en tránsito', () => {
    const state = crearEstadoRepuestos({
      reparaciones: {
        'rep-en-viaje': { id: 'rep-en-viaje', data: { EstadoRep: 'Repuestos' } },
      },
      asignacionesCompromiso: [
        {
          id: 'a-1',
          reparacionId: 'rep-en-viaje',
          estadoReparacion: 'Repuestos',
          incluyeRepuestosTaller: true,
          repuestosSnapshot: [{ partId: 'motor', quantity: 1 }],
        },
      ],
      repuestos: {
        motor: { StockRepu: 0 },
      },
      pedidos: {
        'ped-1': {
          id: 'ped-1',
          data: {
            Estado: 'in_transit',
            Items: [{ data: { RepuestoId: 'motor', Cantidad: 5 } }],
          },
        },
      },
    });

    expect(selectReparacionesConRepuestosDisponibles(state).size).toBe(0);
  });

  it('permite destrabar entre varias en Repuestos, pero descuenta primero lo reservado en Aceptado', () => {
    const baseAsignaciones = [
      {
        id: 'a-1',
        reparacionId: 'rep-esp-1',
        estadoReparacion: 'Repuestos',
        incluyeRepuestosTaller: true,
        repuestosSnapshot: [{ partId: 'motor', quantity: 1 }],
      },
      {
        id: 'a-2',
        reparacionId: 'rep-esp-2',
        estadoReparacion: 'Repuestos',
        incluyeRepuestosTaller: true,
        repuestosSnapshot: [{ partId: 'motor', quantity: 1 }],
      },
    ];

    const antesDeRetomar = crearEstadoRepuestos({
      reparaciones: {
        'rep-esp-1': { id: 'rep-esp-1', data: { EstadoRep: 'Repuestos' } },
        'rep-esp-2': { id: 'rep-esp-2', data: { EstadoRep: 'Repuestos' } },
      },
      asignacionesCompromiso: baseAsignaciones,
      repuestos: { motor: { StockRepu: 1 } },
    });

    // Con 1 motor libre y ninguna en Aceptado, ambas en Repuestos son candidatas destrabables
    expect(Array.from(selectReparacionesConRepuestosDisponibles(antesDeRetomar))).toEqual([
      'rep-esp-1',
      'rep-esp-2',
    ]);

    // Al pasar rep-esp-1 a Aceptado, ese motor queda comprometido y rep-esp-2 deja de marcarse
    const despuesDeRetomarUna = crearEstadoRepuestos({
      reparaciones: {
        'rep-esp-1': { id: 'rep-esp-1', data: { EstadoRep: 'Aceptado' } },
        'rep-esp-2': { id: 'rep-esp-2', data: { EstadoRep: 'Repuestos' } },
      },
      asignacionesCompromiso: baseAsignaciones,
      repuestos: { motor: { StockRepu: 1 } },
    });

    expect(selectReparacionesConRepuestosDisponibles(despuesDeRetomarUna).size).toBe(0);
  });

  it('no marca reparaciones en Repuestos sin piezas provistas por el taller', () => {
    const state = crearEstadoRepuestos({
      reparaciones: {
        'rep-sin-asignacion': { id: 'rep-sin-asignacion', data: { EstadoRep: 'Repuestos', ObsRepuestos: 'Esperar tornillo especial' } },
        'rep-cliente-provee': { id: 'rep-cliente-provee', data: { EstadoRep: 'Repuestos' } },
      },
      asignacionesCompromiso: [
        {
          id: 'a-cliente',
          reparacionId: 'rep-cliente-provee',
          estadoReparacion: 'Repuestos',
          incluyeRepuestosTaller: false,
          repuestosSnapshot: [{ partId: 'motor', quantity: 1 }],
        },
      ],
      repuestos: { motor: { StockRepu: 10 } },
    });

    expect(selectReparacionesConRepuestosDisponibles(state).size).toBe(0);
  });
});
