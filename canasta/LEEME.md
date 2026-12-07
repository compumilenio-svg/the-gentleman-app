# Canasta Lista en Cloudflare

Lista de compras del hogar con facturas, comparación de precios, ofertas y reporte mensual. Login propio (teléfono y clave), sin cuenta de Claude. Por ahora sin pago ni suscripción.

## Qué hay aquí
- `src/index.js`: servidor (Worker) + base de datos (Durable Object con SQLite, se crea sola).
- `src/catalogo.js`: catálogo inicial de productos, supermercados, días de oferta y ofertas (generado desde app-mini/catalogo/datos-semilla/lista_compras_hogar.json).
- `public/`: la app (index.html), aviso de privacidad, íconos, manifest y service worker para instalarla en el celular.

## Publicarla (una sola vez)
1. https://dash.cloudflare.com → Workers y Pages → Crear → Importar un repositorio → `the-gentleman-app`.
2. Nombre: `canasta-lista` · Directorio raíz: `canasta` · Comando de despliegue: `npx wrangler deploy`.
3. Desplegar. Luego en el Worker → Configuración → Dominios y rutas → Agregar dominio personalizado → `canasta.appmini.app`.
4. Abrir la app y crear la primera cuenta: es la del operador (pestaña Operación). O poner el teléfono en `ADMIN_TELEFONOS` de `wrangler.toml`.

Cada cambio que se suba a `main` dentro de `canasta/` se publica solo.

## Cómo funciona
- Cada cuenta nueva crea su hogar (titular). Para compartir la lista, el titular envía el código o el enlace `/?hogar=CODIGO`; quien entra con él queda como miembro.
- Facturas: XML del SRI (lectura exacta, varios a la vez, detecta duplicados por clave de acceso) o ticket registrado a mano. Lo que el usuario empareja se guarda como alias del hogar.
- Predicción, comparación, lista del mes y reportes se calculan con las facturas del hogar.
- Ofertas y días de oferta: los carga y corrige el operador (pestaña Operación). Recolección automática desde las webs = Fase 2 (revisar términos de uso de cada cadena).

## Probar en tu computadora
```
cd canasta && npm install && npx wrangler dev
```
