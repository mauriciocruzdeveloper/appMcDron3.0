/// <reference types="jest" />

import '@testing-library/jest-dom';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import ReparacionesLista from './ReparacionesLista.component';

jest.mock('../../hooks/useHistory', () => ({
  useHistory: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    goBack: jest.fn(),
    location: { pathname: '/inicio/reparaciones', search: '', hash: '', state: null, key: 'test' },
  }),
}));

const createStore = (overrides?: {
  role?: 'admin' | 'cliente' | 'partner';
  coleccionReparaciones?: Record<string, any>;
  asignacionesCompromiso?: any[];
  coleccionRepuestos?: Record<string, any>;
  coleccionPedidos?: Record<string, any>;
}) => configureStore({
  reducer: {
    app: (
      state = {
        usuario: overrides?.role
          ? { id: 'u-1', data: { Role: overrides.role } }
          : null,
      },
      action,
    ) => state,
    drone: (state = { coleccionDrones: {} }, action) => state,
    modeloDrone: (state = { coleccionModelosDrone: {} }, action) => state,
    reparacion: (state = {
      filter: {},
      asignacionesCompromiso: overrides?.asignacionesCompromiso ?? [],
      coleccionReparaciones: overrides?.coleccionReparaciones ?? {
        'rep-1': {
          id: 'rep-1',
          data: {
            EstadoRep: 'Rechazado',
            ModeloDroneNameRep: 'Mini 4 Pro',
            NombreUsu: 'Juan Perez',
            PresuFiRep: 450,
            PresuDiRep: 120,
          },
        },
      },
    }, action) => state,
    intervencion: (state = { coleccionIntervenciones: {} }, action) => state,
    repuesto: (state = { coleccionRepuestos: overrides?.coleccionRepuestos ?? {} }, action) => state,
    pedidoRepuesto: (state = { coleccionPedidos: overrides?.coleccionPedidos ?? {} }, action) => state,
  },
});

describe('ReparacionesLista', () => {
  it('muestra el nombre y apellido del cliente', () => {
    const store = createStore();

    render(
      <Provider store={store}>
        <ReparacionesLista reparaciones={[{
          id: 'rep-cliente',
          data: {
            EstadoRep: 'Diagnosticado',
            ModeloDroneNameRep: 'Mini 4 Pro',
            NombreUsu: 'Juan',
            ApellidoUsu: 'Perez',
          },
        }]} />
      </Provider>
    );

    expect(screen.getByText('Juan Perez')).toBeInTheDocument();
  });

  it('muestra el precio del diagnóstico cuando la reparación está rechazada', () => {
    const store = createStore();

    render(
      <Provider store={store}>
        <ReparacionesLista reparaciones={[{
          id: 'rep-1',
          data: {
            EstadoRep: 'Rechazado',
            ModeloDroneNameRep: 'Mini 4 Pro',
            NombreUsu: 'Juan Perez',
            PresuFiRep: 450,
            PresuDiRep: 120,
          },
        }]} />
      </Provider>
    );

    expect(screen.getByText('$120')).toBeInTheDocument();
    expect(screen.queryByText('$450')).not.toBeInTheDocument();
  });

  it('mantiene el precio del diagnóstico cuando la reparación ya está diagnosticada', () => {
    const store = createStore();

    render(
      <Provider store={store}>
        <ReparacionesLista reparaciones={[{
          id: 'rep-2',
          data: {
            EstadoRep: 'Diagnosticado',
            ModeloDroneNameRep: 'Mini 4 Pro',
            NombreUsu: 'Juan Perez',
            PresuFiRep: 450,
            PresuDiRep: 120,
          },
        }]} />
      </Provider>
    );

    expect(screen.getByText('$120')).toBeInTheDocument();
    expect(screen.queryByText('$450')).not.toBeInTheDocument();
  });

  it.each(['Cobrado', 'Enviado', 'Finalizado', 'Abandonado', 'Cancelado'])(
    'prioriza el precio del diagnóstico en estado %s cuando tiene valor',
    (estado) => {
    const store = createStore();

    render(
      <Provider store={store}>
        <ReparacionesLista reparaciones={[{
          id: `rep-${estado}`,
          data: {
            EstadoRep: estado,
            ModeloDroneNameRep: 'Mini 4 Pro',
            NombreUsu: 'Juan Perez',
            PresuFiRep: 450,
            PresuDiRep: 120,
          },
        }]} />
      </Provider>
    );

    expect(screen.getByText('$120')).toBeInTheDocument();
    expect(screen.queryByText('$450')).not.toBeInTheDocument();
    }
  );

  it('muestra el precio total cuando no existe precio de diagnóstico', () => {
    const store = createStore();

    render(
      <Provider store={store}>
        <ReparacionesLista reparaciones={[{
          id: 'rep-aceptada',
          data: {
            EstadoRep: 'Finalizado',
            ModeloDroneNameRep: 'Mini 4 Pro',
            NombreUsu: 'Juan Perez',
            PresuFiRep: 450,
            PresuDiRep: 0,
          },
        }]} />
      </Provider>
    );

    expect(screen.getByText('$450')).toBeInTheDocument();
  });

  it('destaca, cuenta en el encabezado y ordena primero las reparaciones en Repuestos con stock disponible para admin', () => {
    const reparaciones = [
      {
        id: 'rep-esperando',
        data: {
          EstadoRep: 'Repuestos',
          ModeloDroneNameRep: 'Air 2S',
          NombreUsu: 'Carlos',
          ApellidoUsu: 'Gomez',
        },
      },
      {
        id: 'rep-lista',
        data: {
          EstadoRep: 'Repuestos',
          ModeloDroneNameRep: 'Mavic 3',
          NombreUsu: 'Ana',
          ApellidoUsu: 'Lopez',
        },
      },
    ];

    const store = createStore({
      role: 'admin',
      coleccionReparaciones: {
        'rep-esperando': reparaciones[0],
        'rep-lista': reparaciones[1],
      },
      asignacionesCompromiso: [
        {
          id: 'a-esperando',
          reparacionId: 'rep-esperando',
          estadoReparacion: 'Repuestos',
          incluyeRepuestosTaller: true,
          repuestosSnapshot: [{ partId: 'gimbal', quantity: 1 }],
        },
        {
          id: 'a-lista',
          reparacionId: 'rep-lista',
          estadoReparacion: 'Repuestos',
          incluyeRepuestosTaller: true,
          repuestosSnapshot: [{ partId: 'motor', quantity: 1 }],
        },
      ],
      coleccionRepuestos: {
        gimbal: { id: 'gimbal', data: { NombreRepu: 'Gimbal', StockRepu: 0 } },
        motor: { id: 'motor', data: { NombreRepu: 'Motor', StockRepu: 2 } },
      },
    });

    render(
      <Provider store={store}>
        <ReparacionesLista reparaciones={reparaciones} />
      </Provider>
    );

    expect(screen.getByText('✅ 1 con repuestos en stock')).toBeInTheDocument();
    expect(screen.getByText('✅ Repuestos en stock')).toBeInTheDocument();

    const titulosModelos = screen.getAllByRole('heading', { level: 5 }).map(h => h.textContent);
    expect(titulosModelos).toEqual(['Mavic 3', 'Air 2S']);
  });

  it('oculta los avisos de repuestos en stock para usuarios no administradores', () => {
    const reparaciones = [
      {
        id: 'rep-lista',
        data: {
          EstadoRep: 'Repuestos',
          ModeloDroneNameRep: 'Mavic 3',
          NombreUsu: 'Ana',
          ApellidoUsu: 'Lopez',
        },
      },
    ];

    const store = createStore({
      role: 'cliente',
      coleccionReparaciones: { 'rep-lista': reparaciones[0] },
      asignacionesCompromiso: [
        {
          id: 'a-lista',
          reparacionId: 'rep-lista',
          estadoReparacion: 'Repuestos',
          incluyeRepuestosTaller: true,
          repuestosSnapshot: [{ partId: 'motor', quantity: 1 }],
        },
      ],
      coleccionRepuestos: {
        motor: { id: 'motor', data: { NombreRepu: 'Motor', StockRepu: 2 } },
      },
    });

    render(
      <Provider store={store}>
        <ReparacionesLista reparaciones={reparaciones} />
      </Provider>
    );

    expect(screen.queryByText(/con repuestos en stock/i)).not.toBeInTheDocument();
    expect(screen.queryByText('✅ Repuestos en stock')).not.toBeInTheDocument();
  });
});
