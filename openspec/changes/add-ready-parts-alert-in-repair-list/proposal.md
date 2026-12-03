## Why
Cuando una reparación pasa al estado `Repuestos` y luego ingresa stock físico (por llegada de pedido o ajuste), el administrador debe abrir cada reparación una por una para comprobar si ya cuenta con todas las piezas necesarias. Mostrar este aviso directamente en la lista de reparaciones permite identificar de un vistazo qué equipos en `Repuestos` ya se pueden retomar.

## What Changes
- Agregar el selector de dominio `selectReparacionesConRepuestosDisponibles` en `reparacion.selectors.ts` para identificar las reparaciones en estado `Repuestos` que requieren al menos un repuesto provisto por el taller y cuyas piezas cuentan con stock físico suficiente tras descontar la demanda ya comprometida en reparaciones en estado `Aceptado`.
- Actualizar `ReparacionesLista.component.tsx` (solo para rol `admin`) para:
  - Mostrar badge verde `✅ Repuestos en stock` y borde izquierdo verde en las tarjetas calificadas.
  - Mostrar contador `✅ X con repuestos en stock` en el encabezado del grupo `Repuestos` cuando exista al menos una reparación lista para destrabar.
  - Ordenar primero las reparaciones con repuestos disponibles dentro del grupo `Repuestos`.
- No agregar banner superior en la página ni modificar esquema de base de datos o capa de persistencia.

## Impact
- Affected specs: `inventario-reparaciones`
- Affected code: `src/redux-tool-kit/reparacion/reparacion.selectors.ts`, `src/redux-tool-kit/reparacion/index.ts`, `src/components/ListaReparaciones/ReparacionesLista.component.tsx`, `src/css/estilos.css` y sus pruebas unitarias.
- Database: sin cambios (reutiliza `asignacionesCompromiso` y `coleccionRepuestos` ya sincronizados en Redux).
