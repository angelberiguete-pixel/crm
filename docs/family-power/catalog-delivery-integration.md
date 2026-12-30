# Family Power — biblioteca y respuestas por canal

El catálogo es la fuente de selección. Los enlaces privados de origen no se
envían a un cliente ni se publican en el repositorio. Los productos y las fichas
se validan de forma independiente de precio o stock.

## Flujo
1. En **Productos**, seleccionar el modelo. Se muestra la versión, el tipo de
   imagen (referencial o ilustrativa), y las copias privadas disponibles.
2. El propietario carga la versión exacta de cada ficha PDF o foto. La aplicación
   verifica SHA-256, reserva un archivo de ventas en `tenant_files`, usa el
   bucket privado `crm-documents`, finaliza por el RPC existente y vincula el ID al producto.
3. En **Conversaciones**, el panel interpreta solicitudes explícitas de ficha
   y/o foto del último mensaje entrante y muestra los productos del mismo tenant.
   Las solicitudes ambiguas requieren revisión. No se inserta un enlace privado en el texto.
4. Un trabajador de envío futuro debe leer desde la base de datos el mensaje de
   origen, conversación, canal, identidad del destinatario, ventana de respuesta,
   autorización de automatización, ficha aprobada, foto aprobada y archivo privado listo.
   `planCatalogDelivery` bloquea ante cualquier dato faltante.
5. `executeCatalogDelivery` recibe transporte y registro persistente inyectados,
   valida el mismo canal/conversación, reserva una clave única y marca aceptación
   (no entrega). No reintenta un envío parcial o ambiguo. Las pruebas usan dobles
   de prueba, no proveedores reales.

## Pendiente antes de activar
- Cargar copias privadas y confirmar visual/descarga desde Android con un miembro autorizado.
- Validar con Family Power las especificaciones y correspondencia real de los
  gabinetes antes de liberar documentos. No acoplar la aprobación técnica a un
  precio todavía desconocido.
- Completar los adaptadores de archivos y el registro persistente de reserva y
  estado. WhatsApp: PDF y foto; Instagram/Messenger: usar el formato admitido
  por la API vigente (imagen o enlace autorizado de alcance limitado si no
  admite PDF); correo: adjuntos MIME en respuesta al remitente verificado;
  chat web: archivo autorizado para la conversación. No cambiar de canal por defecto.
- Conectar cuentas, verificar identidad de conversación/ventana y probar
  entrega con destinatario de prueba autorizado. No desplegar automáticamente
  ni enviar a clientes durante QA. Mantener una línea de auditoría por versión.
