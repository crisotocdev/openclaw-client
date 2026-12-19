# MeriPanel · Roadmap V2

## Contrato y sesión

- `api.ts` centraliza POST /auth/verify con { token } y POST /cmd con { token, message }. La verificación espera hasta 5 segundos y los comandos hasta 30. Un timeout no garantiza que MeriCore haya cancelado el comando. No se reintenta una ejecución automáticamente.
- Una verificación con 401 o rechazo explícito del token invalida la sesión. Un 403, error de transporte, JSON inválido o error HTTP 5xx conserva las credenciales. Un 401 de comando solicita otra verificación.
- Cerrar sesión quita el token. Olvidar MeriCore quita también la URL. Limpiar historial conserva la conexión. Restablecer elimina las tres claves y sus equivalentes antiguas. Limpiar terminal solo afecta la salida en pantalla.
- El historial permanece en el dispositivo entre sesiones y servidores. Guarda argumentos en texto claro. Evita incluir secretos y limpia el historial antes de compartir el dispositivo. El filtrado por catálogo y rol solo afecta a la presentación. MeriCore sigue siendo responsable de autorizar las acciones.

## Historial y catálogo

La migración convierte listas y objetos V2 en V3. Usa la línea normalizada como identificador local, conserva la capitalización de argumentos y registra un resultado desconocido como null. Los argumentos ya perdidos son irrecuperables. Las entradas desconocidas se conservan aunque HELP no las anuncie. Ante un fallo de lectura o migración se suspenden las escrituras hasta recargar o limpiar explícitamente el historial.

El adaptador opcional de loadCatalog debe entregar capacidades validadas con nombres de comando en mayúsculas. Hoy se usa HELP y, si falla, el catálogo local. No se consulta ninguna ruta futura. Tanto el envío manual como los accesos rápidos y las repeticiones pasan por la misma política de confirmación. También se confirman los comandos desconocidos.

STATUS actualiza las métricas al ejecutarlo. Se conserva la convención previa de RAM en MB convertida a GB al dividir por 1024. VERSION puede actualizar la versión por separado.

## Verificación

Con Node 24, ejecutar `node --test panel.test.mjs`, `npx.cmd tsc --noEmit`, `npm.cmd run lint` y `git diff --check`. Las pruebas usan almacenamiento y red simulados.

En una sesión de integración, comprobar los roles USER y ADMIN, desconexión y recuperación, STATUS, VERSION, copiar y limpiar, cancelación de PS, recarga y repetición con argumentos, y las cuatro acciones locales con datos de prueba. Una compilación nativa personalizada anterior a expo-clipboard requiere reconstruirse para incluir el módulo.
