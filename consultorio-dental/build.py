"""Arma la app para Cloudflare.
Entradas: app/plantilla.html (pantallas, la misma de la demo), app/config.json (marca y textos),
app/semilla.json (tratamientos, dentistas, horarios y datos de ejemplo), app/logo.png, app/icono.png,
src/motor.js y src/logica.js (reglas compartidas con el servidor).
Salidas: public/index.html, public/manifest.webmanifest, public/icons/*, src/semilla.js.
Uso: python3 build.py   (requiere Pillow para los íconos: pip install pillow)
"""
import json, re, base64, pathlib
root = pathlib.Path(__file__).parent
cfg = json.loads((root / 'app/config.json').read_text(encoding='utf-8'))
sem = json.loads((root / 'app/semilla.json').read_text(encoding='utf-8'))
m = cfg['marca']
slot = sem['reglas_reserva'].get('duracion_turno_min', 30)
term = dict(cfg['term']); term.setdefault('servicio', 'Servicio'); term.setdefault('servicios', 'Servicios'); term.setdefault('clientes', term['cliente'] + 's')

# 1) semilla para el servidor
srv = {'slot': slot, 'term': term, 'semilla': sem, 'semillaAleatoria': cfg.get('semillaAleatoria', 1), 'pesos': cfg.get('pesos', {}), 'notasClinicas': cfg.get('notasClinicas', {})}
(root / 'src/semilla.js').write_text('// Generado por build.py desde app/semilla.json y app/config.json. No editar a mano.\nexport default ' + json.dumps(srv, ensure_ascii=False) + ';\n', encoding='utf-8')

# 2) íconos
try:
    from PIL import Image
    ic = Image.open(root / 'app/icono.png').convert('RGBA')
    (root / 'public/icons').mkdir(parents=True, exist_ok=True)
    def lienzo(size, pad, bg=(255, 255, 255, 255)):
        c = Image.new('RGBA', (size, size), bg); i = ic.copy(); i.thumbnail((int(size * (1 - 2 * pad)),) * 2, Image.LANCZOS)
        c.alpha_composite(i, ((size - i.width) // 2, (size - i.height) // 2)); return c.convert('RGB')
    lienzo(192, .1).save(root / 'public/icons/icon-192.png', optimize=True)
    lienzo(512, .1).save(root / 'public/icons/icon-512.png', optimize=True)
    lienzo(512, .2).save(root / 'public/icons/maskable-512.png', optimize=True)
    lienzo(180, .1).save(root / 'public/icons/apple-touch-icon.png', optimize=True)
    lg = Image.open(root / 'app/logo.png'); lg.thumbnail((440, 440)); lg.save(root / 'public/icons/logo.png', optimize=True)
except ImportError:
    print('Aviso: sin Pillow no se regeneran los íconos (se usan los que ya están en public/icons).')

# 3) app
def modulo(f):
    t = (root / 'src' / f).read_text(encoding='utf-8')
    return re.sub(r'^import .*$', '', t, flags=re.M).replace('export default ', '').replace('export ', '')
config = {'id': cfg['id'], 'modo': 'nube', 'term': term, 'slot': slot, 'logo': '/icons/logo.png', 'icono': '/icons/icon-192.png'}
html = (root / 'app/plantilla.html').read_text(encoding='utf-8')
html = html.replace('/*__MOTOR__*/', (modulo('motor.js') + '\n' + modulo('logica.js')).replace('</', '<\\/'))
html = html.replace('/*__CONFIG__*/null', json.dumps(config, ensure_ascii=False))
html = html.replace('__TITULO__', cfg['titulo'])
for var, k in (('--p:#E4067F', 'colorPrimario'), ('--s:#0696B0', 'colorSecundario'), ('--p-l:#fde7f2', 'colorPrimarioClaro'), ('--s-l:#e2f4f8', 'colorSecundarioClaro')):
    if m.get(k): html = html.replace(var, var.split(':')[0] + ':' + m[k], 1)
head = f'''<meta name="theme-color" content="{m['colorPrimario']}">
<meta name="description" content="{cfg['descripcion']}">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icons/icon-192.png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="{cfg['corto']}">
'''
html = html.replace('<title>', head + '<title>', 1)
(root / 'public/index.html').write_text(html, encoding='utf-8')
manifest = {'name': cfg['nombre'], 'short_name': cfg['corto'], 'description': cfg['descripcion'], 'start_url': '/', 'scope': '/', 'id': '/',
            'display': 'standalone', 'background_color': cfg['fondo'], 'theme_color': m['colorPrimario'], 'lang': 'es',
            'icons': [{'src': '/icons/icon-192.png', 'sizes': '192x192', 'type': 'image/png'}, {'src': '/icons/icon-512.png', 'sizes': '512x512', 'type': 'image/png'},
                      {'src': '/icons/maskable-512.png', 'sizes': '512x512', 'type': 'image/png', 'purpose': 'maskable'}]}
(root / 'public/manifest.webmanifest').write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding='utf-8')
print('public/index.html listo (' + str(len(html) // 1024) + ' KB)')
