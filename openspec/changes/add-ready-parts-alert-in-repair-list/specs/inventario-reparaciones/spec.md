## ADDED Requirements

### Requirement: Advertencia de repuestos disponibles en lista de reparaciones

El sistema SHALL identificar y destacar en la lista de reparaciones (solo para usuarios administradores) aquellas reparaciones en estado `Repuestos` cuyos repuestos requeridos del taller ya cuentan con stock físico suficiente para destrabarlas, descontando primero la demanda de reparaciones en estado `Aceptado`.

#### Scenario: Pedido recibido cubre todos los repuestos de una reparación en espera

- **WHEN** una reparación en estado `Repuestos` requiere repuestos provistos por el taller y el stock físico disponible tras descontar la demanda de reparaciones en `Aceptado` cubre todas las cantidades requeridas
- **THEN** la tarjeta de la reparación mostrará el indicador `✅ Repuestos en stock` con borde destacado verde, se ubicará al inicio del grupo `Repuestos` y el encabezado del grupo mostrará la cantidad de reparaciones con repuestos en stock

#### Scenario: Pedido aún en tránsito no marca repuestos disponibles

- **WHEN** una reparación en estado `Repuestos` tiene repuestos con stock físico insuficiente aunque exista un pedido en estado `pending` o `in_transit`
- **THEN** la reparación NO será marcada con `✅ Repuestos en stock`

#### Scenario: Stock compartido entre reparaciones en Repuestos y Aceptado

- **WHEN** dos reparaciones en estado `Repuestos` requieren una unidad del mismo repuesto y existe una unidad libre en stock físico (no comprometida por reparaciones en `Aceptado`)
- **THEN** ambas reparaciones en `Repuestos` se mostrarán como destrabables con `✅ Repuestos en stock`
- **AND** al pasar una de ellas a `Aceptado`, la unidad quedará reservada para `Aceptado` y la otra reparación dejará de mostrarse con `✅ Repuestos en stock`

#### Scenario: Reparación en Repuestos sin piezas de taller asociadas

- **WHEN** una reparación está en estado `Repuestos` pero no tiene asignaciones con repuestos provistos por el taller (`incluyeRepuestosTaller` con cantidad mayor a cero)
- **THEN** la reparación NO será marcada con `✅ Repuestos en stock`

#### Scenario: Ocultamiento para usuarios no administradores

- **WHEN** un usuario con rol distinto de `admin` visualiza la lista de reparaciones
- **THEN** no se mostrarán badges ni contadores de disponibilidad interna de stock
