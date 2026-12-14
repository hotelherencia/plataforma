# Hotel Herencia — sitio web y reservas en línea

Sitio de Hotel Herencia (Chillán) con reservas en línea desde la barra del hero y un panel para recepción.

- **Frontend:** HTML, CSS y JavaScript sin frameworks (`public/`).
- **Backend:** Node.js 22 + Express (`server/`).
- **Base de datos:** PostgreSQL.

## Cómo funciona la reserva

1. El huésped elige llegada, salida y huéspedes en el hero y presiona **Reservar**.
2. Ve la disponibilidad real de cada tipo (Single, Doble, Matrimonial, Matrimonial + 1 cama, Triple) y elige hasta **2 habitaciones**.
3. Ingresa nombre, RUT, correo y teléfono del titular (huésped 1) y el **nombre completo de cada acompañante** (huéspedes 2 en adelante). La reserva queda **confirmada al instante**; el pago se hace en el hotel.
4. Recibe un código (ej. `HH-7K3P9Q`) y un correo de confirmación. Recepción recibe un aviso.

Reglas que valida el servidor:

| Regla | Detalle |
|---|---|
| Disponibilidad | Por tipo y por noche: inventario − reservas confirmadas del sitio − reservas por otros canales. Nunca se vende de más, ni con envíos simultáneos. |
| Límite por persona | Máximo **2 habitaciones activas** por RUT **o** por correo, sumando todas sus reservas confirmadas cuya salida es posterior a hoy. Cancelar una reserva o terminar la estadía libera el cupo. |
| Fechas | Llegada desde hoy (hora de Chile), hasta 365 días de anticipación, estadías de 1 a 30 noches. |
| Capacidad | Las habitaciones elegidas deben alcanzar para todos los huéspedes. |
| Datos | RUT válido (dígito verificador), correo, teléfono y aceptación del uso de datos. |
| Anti-abuso | 5 reservas cada 15 minutos por IP y un campo trampa contra bots. |

Además, el sitio guarda las habitaciones para 3 personas (Triple y Matrimonial + 1 cama) para grupos de 3 o más. A 1 o 2 huéspedes solo se las ofrece cuando no queda otra donde quepan, y en ese caso las demás se ven, pero no se pueden elegir. Depende de la capacidad de cada tipo en `/admin/habitaciones`. Esta regla la aplica solo el diálogo de reserva (`public/js/room-offer.js`), no el servidor: así no se rechaza a una pareja que ya eligió la Triple si justo se libera una Doble.

## Panel de recepción — `/admin`

- **Bienvenida** (`/admin/bienvenida`, la página que se abre al ingresar; la antigua `/admin/ocupacion` lleva aquí): la bienvenida al turno de recepción.
  - **Novedad del turno anterior:** la novedad general que dejó el turno anterior, con quién la escribió, la fecha y la hora. Si ese turno terminó sin escribirla, aparece un aviso con enlace a Novedades y, debajo, la última novedad disponible, indicando de qué turno es. La novedad del turno actual (si ya se escribió) no se muestra aquí.
  - **Habitaciones libres por noche:** 30 noches por tipo, navegable (30 días antes, hoy, 30 días después). Se ven las primeras 5 noches; **Mostrar más** despliega el resto y **Mostrar menos** vuelve a la vista previa.
- **Ocupación y Disponibilidad** (`/admin/mapa`): de arriba abajo, la leyenda, el mapa de piezas y las reservas de la pieza elegida.
  - **Mapa:** plano de los dos pisos (primer piso: piezas 1 a 8; segundo piso: piezas 9 a 17; con el pasillo al medio) con el nombre (`HAB-01`) y el estado de cada pieza la noche elegida (hoy por defecto) y la marca "Sale" si alguien la deja ese día. Al hacer clic en una pieza aparecen el formulario para registrar una reserva y, debajo, su reserva actual y las próximas, con la misma tabla y las mismas acciones de Reservas; después de cada acción se vuelve al mapa. El plano está en `server/lib/floorplan.js`: para cambiar la ubicación de las piezas o agregar un piso se edita ahí.
  - **Registrar reserva desde el mapa:** lo pueden hacer los dos roles. El formulario es el mismo de Reservas (canal, llegada, salida y nota) y trae puesta la habitación; al registrarla, la pieza queda asignada. Si no se puede, no se guarda nada y se indica el motivo.
    - Pieza **Disponible:** se abre solo, con llegada la noche que muestra el mapa (hoy por defecto) y salida al día siguiente. Las dos fechas se pueden cambiar.
    - Pieza **ocupada:** está cerrado en **+ Registrar reserva** y propone como llegada el día en que se desocupa.
    - Pieza **No vendible:** no aparece.
  - **Estados:** cada pieza muestra el nombre y el color de su estado, explicados en la leyenda.

    | Estado | Cuándo |
    |---|---|
    | **Confirmada** | Tiene una reserva esa noche y el huésped todavía no llega |
    | **En estadía** | Tiene una reserva esa noche y recepción registró su llegada |
    | **Disponible** | Sin reserva esa noche: se puede vender |
    | **No vendible** | En mantenimiento o "Fuera de servicio" en Habitaciones |
  - **Hoja de aseo** (`/admin/mapa/aseo`, botón sobre el mapa): las piezas para hacer en el día elegido, en un PDF tamaño carta para imprimir y entregar a la mucama. La pueden sacar los dos roles.
    - Salen las piezas donde alguien durmió la noche anterior o llega alguien ese día, en este orden: las que se desocupan y reciben a otro huésped (para hacerlas primero), las que se desocupan, las que siguen ocupadas y las vacías que reciben a alguien (para revisarlas).
    - En las que siguen ocupadas, recepción anota antes si el huésped quiere aseo (**Sí** o **No**). Es obligatorio en todas, y las que dicen No también salen en la hoja. Las respuestas no se guardan: al salir de la página hay que responder de nuevo.
    - La hoja trae la cantidad de personas, una casilla **Hecha** y espacio para observaciones. No lleva nombres ni datos de contacto. La reserva no dice cuántas personas hay en cada pieza: si tiene varias sale "4 en 2 piezas", y por otros canales, la capacidad ("hasta 2").
    - No salen las reservas sin pieza asignada (la página lo avisa) ni la pieza que dejó un huésped al cambiarse a otra.
  - **Registrar llegada:** botón en la fila de la reserva (aquí y en Reservas), desde el día de llegada y con todas sus piezas asignadas. Vale para la reserva completa y se conserva al cambiar al huésped de pieza. **Anular llegada…** la deshace.
- **Reservas:** el estado de cada habitación en **14 noches**, con las reservas del sitio web y las de otros canales.
  - **Tabla por noches:** una fila por habitación (`HAB-01`, con su tipo y capacidad) y una columna por fecha, desde hoy y navegable de 14 en 14. Usa los mismos estados, colores y marca "Sale" del mapa. Al pasar el mouse por una noche se ven el huésped, el código y las fechas. La última fila, **Sin pieza asignada**, cuenta las piezas vendidas que todavía no tienen número.
  - **Al hacer clic en una noche Disponible** (de hoy en adelante) se abre **Registrar reserva** con esa habitación y esa fecha, por una noche; la salida se puede cambiar. Al registrarla, la pieza queda asignada. Si no se puede (por ejemplo, está ocupada alguna de esas noches), no se guarda nada y se indica el motivo.
  - **Al hacer clic en una habitación**, o en una noche ocupada, aparecen debajo sus reservas vigentes: ahí se registra la llegada, se quita la pieza, se **cancela** una reserva del sitio o se **elimina** una por otro canal. Después de cada acción se vuelve a la misma vista.
  - **Reservas sin pieza asignada:** las que faltan por asignar, de cualquier fecha. El selector solo ofrece piezas libres todas las noches.
  - **Al buscar o filtrar** se ve una lista en lugar de la tabla, agrupada en **Llegada sin registrar** (debían llegar antes de hoy), **Alojados** (con su llegada registrada), **Llegan hoy**, **Llegan mañana** y **Próximas**. Filtros: búsqueda (código, nombre del titular o de un acompañante, RUT, correo, nota o canal), rango de fechas de llegada, origen (sitio web u otros canales) y "Todas", que incluye pasadas y canceladas. **Limpiar** vuelve a la tabla.
  - **+ Registrar reserva** despliega el formulario para lo vendido por **Booking.com, Airbnb, teléfono, en forma física u otro canal** (canal obligatorio, tipo, fechas, cantidad y nota), para que el sitio no lo ofrezca. Abierto con el botón se registra por tipo, sin pieza asignada. Solo ventas: una pieza en mantención se marca "Fuera de servicio" en Habitaciones.
  - Las antiguas direcciones `/admin/llegadas` y `/admin/bloqueos` llevan a esta página.
- **Novedades:** el **libro de novedades** de los turnos (Mañana 07:00–15:00, Tarde 15:00–23:00, Noche 23:00–07:00; la Noche es del día en que empieza).
  - Cada turno terminado debe tener su **novedad general**: al terminar, el recepcionista escribe todo lo ocurrido en un solo texto, con su nombre (el panel lo recuerda en ese computador). Hay **una sola por turno** y la hora la pone el servidor.
  - Si un turno termina sin ella, aparece un **aviso** y la puede escribir quien esté en el turno siguiente. Si nadie la escribe, ese turno queda marcado **"Falta novedad general"** en el historial.
  - Como un libro, **no se edita ni se borra**. Lo garantiza la base de datos con un trigger, no solo el panel.
  - Historial de todos los turnos (por defecto los últimos 7 días, desde la primera novedad general del libro), con búsqueda y fechas.
- **Habitaciones:** listado de **piezas** (número, tipo, activa o **fuera de servicio**, que es como se saca una pieza por mantención) y capacidad de cada tipo. La disponibilidad del sitio es la cantidad de piezas activas de cada tipo. ⚠️ El listado inicial (101–105 Single, 106–111 Doble, 112–114 Matrimonial, 115–117 Triple) es **provisional**: corrígelo aquí. En una base que ya tenía piezas, el tipo Triple se agrega sin piezas: cambia aquí el tipo de las piezas triples para que el sitio la ofrezca. El tipo **Matrimonial + 1 cama** (3 personas) parte siempre sin piezas: asígnale las suyas cambiando aquí su tipo; mientras no tenga, el sitio la muestra sin disponibilidad.

### Roles

Hay dos roles. Se ingresa con la misma pantalla, y el rol depende de la contraseña que se escriba. La sesión dura 12 horas.

| Rol | Contraseña | Pestañas |
|---|---|---|
| **Administrador** | `ADMIN_PASSWORD` | Bienvenida, Ocupación y Disponibilidad, Reservas, Novedades y Habitaciones |
| **Recepcionista** | `RECEPCION_PASSWORD` | Bienvenida, Ocupación y Disponibilidad, Reservas y Novedades |

- El rol aparece junto a **Salir**, y cada rol ve solo sus pestañas.
- Si un Recepcionista abre Habitaciones (o envía uno de sus formularios), recibe "Sin acceso" (403) y no se cambia nada. Para sacar una pieza de servicio, se lo pide a un Administrador.
- Sin `RECEPCION_PASSWORD` solo entra el Administrador. Si las dos claves fueran iguales, esa clave entra como Administrador: usa claves distintas.
- La cookie de sesión lleva el rol firmado: cambiarlo la invalida.

### Números de pieza

El sitio vende **por tipo** y nunca asigna ni muestra el número de pieza al huésped. Recepción lo asigna en **Reservas**, normalmente el día anterior o el mismo día de la llegada:

- La asignación es **manual**: en cada reserva, el selector ofrece solo las piezas del tipo reservado que están libres en todas sus noches. Las que faltan aparecen en **Reservas sin pieza asignada**.
- Las **reservas por otros canales** (Booking.com, Airbnb, teléfono, físico) también reciben pieza.
- **Cancelar** una reserva del sitio o **eliminar** una reserva por otro canal libera su pieza. Una pieza con asignaciones futuras no se puede poner fuera de servicio ni cambiar de tipo hasta reasignarla.

## Desarrollo local

Requisitos: Node.js ≥ 22.9 y Docker (o un PostgreSQL propio).

```bash
cp .env.example .env          # completa ADMIN_PASSWORD, RECEPCION_PASSWORD y SESSION_SECRET
docker compose up -d          # PostgreSQL de desarrollo en el puerto 55432
npm install
npm run db:setup              # crea las tablas
npm run dev                   # http://localhost:3000  ·  panel: http://localhost:3000/admin
```

El sitio ya no se abre haciendo doble clic en `index.html`: lo sirve Node.

| Script | Qué hace |
|---|---|
| `npm run dev` | Servidor con recarga automática al cambiar `server/` |
| `npm start` | Servidor para producción |
| `npm run db:setup` | Crea o actualiza las tablas (se puede repetir sin perder datos) |
| `npm run db:demo` | Solo desarrollo: crea reservas ficticias con fechas relativas a hoy (en curso, que salen y llegan hoy, futuras, una cancelada y por otros canales, con piezas asignadas). No envía correos. Usan correos `@ejemplo.test` y notas "Ficticia:"; al repetirlo se recrean. `npm run db:demo -- --borrar` solo las borra |
| `npm test` | Tests de reglas, API y panel contra la base de prueba (`TEST_DATABASE_URL`). No envía correos, aunque haya SMTP en `.env` |

Sin `SMTP_HOST`, los correos no se envían: se registran en la consola del servidor.

## Variables de entorno

Ver `.env.example`. Las principales:

| Variable | Uso |
|---|---|
| `DATABASE_URL` | Conexión a PostgreSQL |
| `ADMIN_PASSWORD`, `SESSION_SECRET` | Acceso al panel como Administrador (sin ellas, el panel queda deshabilitado) |
| `RECEPCION_PASSWORD` | Acceso al panel como Recepcionista (sin ella, solo entra el Administrador) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Envío de correos |
| `HOTEL_EMAIL` | Correo de recepción que recibe cada reserva nueva |
| `NODE_ENV=production`, `TRUST_PROXY=1` | En producción detrás de un proxy (Render, Railway, Nginx) |
| `PGSSL=true` | Si el Postgres administrado exige SSL |

## Producción

1. Crea un PostgreSQL administrado (Render, Railway, Neon u otro) y copia su `DATABASE_URL`.
2. Configura las variables de entorno en el hosting (Node 22).
3. Ejecuta `npm install`, luego `npm run db:setup` (una vez) y `npm start`.
4. Activa HTTPS. Con `NODE_ENV=production` la cookie del panel solo viaja por HTTPS.

## Estructura

```
public/            sitio (index.html, css/, js/, img/)
  js/main.js       interacciones generales
  js/booking.js    diálogo de reserva
  js/room-offer.js qué tipos se ofrecen según la cantidad de huéspedes
  js/rut.js        validación de RUT (la usan el navegador y el servidor)
  css/admin.css    estilos del panel
server/
  app.js           Express: sitio, /api y /admin
  schema.sql       tablas
  lib/bookings.js  disponibilidad, reservas y reglas
  lib/admin-data.js reservas por otros canales, inventario y listados
  lib/channels.js  canales de venta (Booking.com, Airbnb, Teléfono, Físico, Otro)
  lib/floorplan.js plano de las piezas para la pestaña Ocupación y Disponibilidad
  lib/housekeeping.js hoja de aseo: piezas para hacer en un día
  lib/logbook.js   libro de novedades: turnos y novedad general de cada turno
  lib/mailer.js    correos
  lib/roles.js     roles del panel (Administrador, Recepcionista) y sus pestañas
  routes/          API pública y panel
  views/           páginas del panel y hoja de aseo en PDF
test/              tests (node:test)
maqueta/           capturas del diseño original
```

## Pendientes

- Listado real de piezas (número y tipo) y capacidad por tipo: se ajustan en `/admin/habitaciones`.
- Datos SMTP y `HOTEL_EMAIL` para enviar los correos.
- Foto de la habitación Single: `public/img/hab single.webp`.
- Foto de la habitación Matrimonial + 1 cama: `public/img/hab matrimonial plus.webp`.
- Piezas de la Matrimonial + 1 cama: asignarlas en `/admin/habitaciones`.
- El formulario de "Consultas generales y grupos" sigue sin envío real (`submitInquiry` en `public/js/main.js`).
