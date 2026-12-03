## 1. Dominio y Selectores
- [x] 1.1 Implementar `selectReparacionesConRepuestosDisponibles` en `src/redux-tool-kit/reparacion/reparacion.selectors.ts` y reexportarlo en `src/redux-tool-kit/reparacion/index.ts`.
- [x] 1.2 Contemplar reglas de negocio: solo estado `Repuestos`, al menos un repuesto de taller requerido (`incluyeRepuestosTaller` con `quantity > 0`), stock físico suficiente descontando demanda activa de reparaciones en `Aceptado` y exclusión de pedidos aún no recibidos (`pending`/`in_transit`).

## 2. Interfaz de Usuario (`ReparacionesLista`)
- [x] 2.1 Mostrar en tarjetas calificadas (solo rol `admin`) el badge `✅ Repuestos en stock` y borde izquierdo verde.
- [x] 2.2 Mostrar contador `✅ X con repuestos en stock` en el encabezado del grupo `Repuestos` y ordenar primero las reparaciones con repuestos disponibles dentro de ese grupo.

## 3. Validación
- [x] 3.1 Agregar pruebas unitarias del selector en `src/redux-tool-kit/reparacion/reparacion.selectors.test.ts` (cobertura completa, pedido en tránsito sin stock físico, stock compartido con `Aceptado`, stock compartido entre varias en `Repuestos` y reparación sin repuestos de taller).
- [x] 3.2 Agregar pruebas de componente en `src/components/ListaReparaciones/ReparacionesLista.component.test.tsx` (badge, contador en encabezado, orden del grupo `Repuestos` y ocultamiento para no-admin).
- [x] 3.3 Validar con `openspec validate add-ready-parts-alert-in-repair-list --strict --no-interactive` y ejecutar tests focalizados.
